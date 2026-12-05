import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { launchBrowser, openRuntime } from '../browser';
let browser: Browser;
let page: Page;
beforeAll(async () => { browser = await launchBrowser(); });
beforeEach(async () => { page = await openRuntime(browser, { 'pages/home/index': { definition: 'Page({})', template: '<button id="choose">选择文件</button>' } }); });
afterEach(async () => { await page?.close(); });
afterAll(async () => { await browser?.close(); });
const image = (width: number) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="300"><rect width="100%" height="100%" fill="red"/></svg>`);

describe('媒体宿主交互', () => {
  it.each([
    ['previewImage', { urls: [] }], ['previewImage', {}], ['previewMedia', { sources: [] }],
    ['openLocation', {}], ['openLocation', { latitude: 31 }], ['openLocation', { longitude: 121 }]
  ])('%s 缺少必要参数时按 fail、complete 顺序结束', async (method, options) => {
    const result = await page.evaluate(async ({ method, options }) => {
      const events: string[] = []; let failure = '';
      await new Promise<void>(resolve => {
        (window as any).wx[method as string]({ ...options as object,
          success: () => events.push('success'), fail: (res: any) => { events.push('fail'); failure = res.errMsg; },
          complete: (res: any) => { events.push('complete'); events.push(String(res.errMsg === failure)); resolve(); }
        });
      });
      return { events, failure };
    }, { method, options });
    expect(result.events).toEqual(['fail', 'complete', 'true']);
    expect(result.failure).toMatch(new RegExp('^' + method + ':fail'));
  });

  it.each([0, 1, 'url'])('用户按 current=%s 打开预览，能切换、缩放和关闭', async current => {
    const urls = [image(400), image(480), image(520)];
    await page.evaluate(({ urls, current }) => (window as any).wx.previewImage({ urls, current: current === 'url' ? urls[1] : current }), { urls, current });
    const dialog = page.getByRole('dialog');
    expect(await dialog.count()).toBe(1);
    const start = current === 0 ? 400 : 480;
    await expect.poll(() => dialog.locator('img').evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(start);
    expect(await dialog.locator('.fmp-preview-counter').textContent()).toBe(current === 0 ? '1/3' : '2/3');

    await dialog.getByRole('button', { name: '下一张' }).click();
    await expect.poll(() => dialog.locator('img').evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(current === 0 ? 480 : 520);
    await dialog.getByRole('button', { name: '上一张' }).click();
    await expect.poll(() => dialog.locator('img').evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(start);

    // 双击放大而不是关闭：官方预览里单击只切换控件显隐
    await dialog.locator('img').dblclick();
    await expect.poll(() => dialog.locator('.fmp-preview-zoom').evaluate(el => (el as HTMLElement).style.transform)).toContain('scale(2.4)');
    await dialog.getByRole('button', { name: '关闭' }).click();
    await expect.poll(() => dialog.count()).toBe(0);
  });

  it('用户选择图片后获得可读取并可解码的虚拟文件', async () => {
    await page.locator('#choose').evaluate(el => el.addEventListener('click', () => {
      (window as any).wx.chooseImage({ count: 1, success: (res: any) => { (window as any).chosen = res; } });
    }));
    await page.locator('#choose').click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('dialog').getByRole('button', { name: '从手机相册选择' }).click();
    await (await chooser).setFiles({ name: 'photo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(decodeURIComponent(image(400).split(',')[1])) });
    await page.waitForFunction(() => !!(window as any).chosen);
    const path = await page.evaluate(() => (window as any).chosen.tempFilePaths[0]);
    expect(path).toMatch(/^wxfile:\/\/tmp\//);
    const result = await page.evaluate(async path => {
      const wx = (window as any).wx;
      const info = await wx.getImageInfo({ src: path });
      const bytes = await new Promise<any>((resolve, reject) => wx.getFileSystemManager().readFile({ filePath: path, success: resolve, fail: reject }));
      return [info.width, info.height, bytes.data.byteLength];
    }, path);
    expect(result.slice(0, 2)).toEqual([400, 300]);
    expect(result[2]).toBeGreaterThan(0);
  });

  it('默认双来源选图先弹「拍摄/从手机相册选择」菜单，取消走 fail cancel', async () => {
    const result = page.evaluate(() => new Promise<any>(resolve => {
      (window as any).wx.chooseMedia({ success: resolve, fail: resolve });
    }));
    const sheet = page.getByRole('dialog');
    await expect.poll(() => sheet.locator('button').allTextContents()).toEqual(['拍摄', '从手机相册选择', '取消']);
    await sheet.getByRole('button', { name: '取消' }).click();
    expect((await result).errMsg).toBe('chooseMedia:fail cancel');
    await expect.poll(() => sheet.count()).toBe(0);
  });

  it('菜单选「拍摄」打开相机采集', async () => {
    await page.locator('#choose').evaluate(el => el.addEventListener('click', () => (window as any).wx.chooseImage({})));
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#choose').click();
    await page.getByRole('dialog').getByRole('button', { name: '拍摄' }).click();
    await chooser;
    expect(await page.evaluate(() => document.querySelector('input[type=file]')?.getAttribute('capture'))).toBe('environment');
  });

  it('sourceType 仅 album 时不弹菜单直接打开文件选择', async () => {
    await page.locator('#choose').evaluate(el => el.addEventListener('click', () => (window as any).wx.chooseVideo({ sourceType: ['album'] })));
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#choose').click();
    await chooser;
    expect(await page.getByRole('dialog').count()).toBe(0);
  });
});
