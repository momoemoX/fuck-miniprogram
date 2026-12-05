import { readFile } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { launchBrowser, openRuntime, type Fixture } from '../browser';

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await launchBrowser();
});
afterEach(async () => {
  await page?.close();
});
afterAll(async () => {
  await browser?.close();
});

async function open(fixture: Fixture, config: Record<string, any> = {}, extra: Record<string, Fixture> = {}) {
  page = await openRuntime(browser, { 'pages/home/index': fixture, ...extra }, config);
  return page;
}

/** 以回调形态调用 wx API，按实际顺序记录 success/fail/complete 及 errMsg */
async function call(name: string, options: Record<string, any> = {}) {
  return page.evaluate(
    ({ name, options }) =>
      new Promise<string[][]>(resolve => {
        const trace: string[][] = [];
        (window as any).wx[name]({
          ...options,
          success: (res: any) => trace.push(['success', res.errMsg]),
          fail: (res: any) => trace.push(['fail', res.errMsg]),
          complete: (res: any) => {
            trace.push(['complete', res.errMsg]);
            resolve(trace);
          }
        });
      }),
    { name, options }
  );
}

const svg = (width: number) =>
  'data:image/svg+xml,' +
  encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="300"><rect width="100%" height="100%" fill="red"/></svg>`);

async function tempImagePath() {
  return page.evaluate(async src => (await (window as any).wx.getImageInfo({ src })).path as string, svg(320));
}

describe('wx.makePhoneCall 拨号确认', () => {
  it('缺少 phoneNumber 时直接 fail，不弹确认框', async () => {
    await open({ definition: 'Page({})', template: '<view/>' });
    const trace = await call('makePhoneCall', {});
    expect(trace).toEqual([
      ['fail', 'makePhoneCall:fail parameter error: "phoneNumber" is required'],
      ['complete', 'makePhoneCall:fail parameter error: "phoneNumber" is required']
    ]);
    expect(await page.locator('.fmp-modal').count()).toBe(0);
  });

  it('用户取消确认框时 fail cancel 且不拨号', async () => {
    await open({ definition: 'Page({})', template: '<view/>' });
    await page.evaluate(() => {
      (window as any).__opened = [];
      (window as any).open = (url: string) => {
        (window as any).__opened.push(url);
        return null;
      };
    });
    const pending = call('makePhoneCall', { phoneNumber: '13800000000' });
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    expect(await dialog.locator('.fmp-modal-content').textContent()).toContain('13800000000');
    await dialog.getByRole('button', { name: '取消' }).click();
    const trace = await pending;
    expect(trace.map(entry => entry[0])).toEqual(['fail', 'complete']);
    expect(trace[0][1]).toBe('makePhoneCall:fail cancel');
    expect(await page.evaluate(() => (window as any).__opened)).toEqual([]);
    await expect.poll(() => dialog.count()).toBe(0);
  });

  it('用户确认后拨号并 success', async () => {
    await open({ definition: 'Page({})', template: '<view/>' });
    await page.evaluate(() => {
      (window as any).__opened = [];
      (window as any).open = (url: string) => {
        (window as any).__opened.push(url);
        return null;
      };
    });
    const pending = call('makePhoneCall', { phoneNumber: '13800000000' });
    await page.getByRole('button', { name: '呼叫' }).click();
    const trace = await pending;
    expect(trace).toEqual([
      ['success', 'makePhoneCall:ok'],
      ['complete', 'makePhoneCall:ok']
    ]);
    expect(await page.evaluate(() => (window as any).__opened)).toEqual(['tel:13800000000']);
    await expect.poll(() => page.locator('.fmp-modal').count()).toBe(0);
  });
});

describe('button open-type="share" 调用 onShareAppMessage', () => {
  it('把页面返回值作为分享内容落到 bindshare 事件，并传入 from/target', async () => {
    await open({
      definition: `Page({
        onShare(e) { globalThis.__shareDetail = e.detail; },
        onShareAppMessage(e) {
          globalThis.__shareArgs = { from: e.from, targetId: e.target && e.target.id, tagName: e.target && e.target.tagName };
          return { title: '自定义标题', path: '/pages/detail/index?id=9' };
        }
      })`,
      template: '<button id="shareBtn" open-type="share" bindshare="onShare">分享</button>'
    });
    await page.locator('#shareBtn').click();
    const observed = await page.evaluate(() => {
      const detail = (globalThis as any).__shareDetail;
      return {
        from: detail.from,
        title: detail.title,
        path: detail.path,
        imageUrl: detail.imageUrl,
        args: (globalThis as any).__shareArgs
      };
    });
    expect(observed).toEqual({
      from: 'button',
      title: '自定义标题',
      path: '/pages/detail/index?id=9',
      imageUrl: undefined,
      args: { from: 'button', targetId: 'shareBtn', tagName: 'FMP-BUTTON' }
    });
  });

  it('只返回 title 时默认 path 为当前页面路由并带 query', async () => {
    await open(
      {
        definition: `Page({
          onShare(e) { globalThis.__shareDetail = e.detail; },
          onShareAppMessage() { return { title: '只有标题' }; }
        })`,
        template: '<button id="shareBtn" open-type="share" bindshare="onShare">分享</button>'
      },
      { entry: '/pages/home/index?foo=1' }
    );
    await page.locator('#shareBtn').click();
    const detail = await page.evaluate(() => {
      const value = (globalThis as any).__shareDetail;
      return { title: value.title, path: value.path, imageUrl: value.imageUrl };
    });
    expect(detail).toEqual({ title: '只有标题', path: '/pages/home/index?foo=1', imageUrl: undefined });
  });

  it('页面未定义 onShareAppMessage 时仍给出官方默认分享内容', async () => {
    await open({
      definition: `Page({ onShare(e) { globalThis.__shareDetail = e.detail; } })`,
      template: '<button id="shareBtn" open-type="share" bindshare="onShare">分享</button>'
    });
    await page.locator('#shareBtn').click();
    const detail = await page.evaluate(() => {
      const value = (globalThis as any).__shareDetail;
      return { from: value.from, title: value.title, path: value.path, imageUrl: value.imageUrl };
    });
    expect(detail).toEqual({ from: 'button', title: '', path: '/pages/home/index', imageUrl: undefined });
  });

  it('默认 path 原样透传已编码的 query，不做二次编码', async () => {
    await open(
      {
        definition: `Page({ onShare(e) { globalThis.__shareDetail = e.detail; } })`,
        template: '<button id="shareBtn" open-type="share" bindshare="onShare">分享</button>'
      },
      { entry: '/pages/home/index?name=%E5%BC%A0%E4%B8%89&q=a%20b' }
    );
    await page.locator('#shareBtn').click();
    const path = await page.evaluate(() => (globalThis as any).__shareDetail.path);
    expect(path).toBe('/pages/home/index?name=%E5%BC%A0%E4%B8%89&q=a%20b');
  });

  it('onShareAppMessage 抛错时不中断分享链，仍分发默认内容', async () => {
    await open({
      definition: `Page({
        onShare(e) { globalThis.__shareDetail = e.detail; },
        onShareAppMessage() { throw new Error('boom'); }
      })`,
      template: '<button id="shareBtn" open-type="share" bindshare="onShare">分享</button>'
    });
    await page.locator('#shareBtn').click();
    const detail = await page.evaluate(() => {
      const value = (globalThis as any).__shareDetail;
      return { from: value.from, title: value.title, path: value.path, imageUrl: value.imageUrl };
    });
    expect(detail).toEqual({ from: 'button', title: '', path: '/pages/home/index', imageUrl: undefined });
  });

  it('onShareAppMessage 返回 undefined 时仍走默认内容', async () => {
    await open({
      definition: `Page({
        onShare(e) { globalThis.__shareDetail = e.detail; },
        onShareAppMessage() { return undefined; }
      })`,
      template: '<button id="shareBtn" open-type="share" bindshare="onShare">分享</button>'
    });
    await page.locator('#shareBtn').click();
    const detail = await page.evaluate(() => {
      const value = (globalThis as any).__shareDetail;
      return { title: value.title, path: value.path, imageUrl: value.imageUrl };
    });
    expect(detail).toEqual({ title: '', path: '/pages/home/index', imageUrl: undefined });
  });

  it('onShareAppMessage 返回的 imageUrl 原样透传', async () => {
    await open({
      definition: `Page({
        onShare(e) { globalThis.__shareDetail = e.detail; },
        onShareAppMessage() { return { imageUrl: 'https://example.com/share.png' }; }
      })`,
      template: '<button id="shareBtn" open-type="share" bindshare="onShare">分享</button>'
    });
    await page.locator('#shareBtn').click();
    const detail = await page.evaluate(() => {
      const value = (globalThis as any).__shareDetail;
      return { title: value.title, path: value.path, imageUrl: value.imageUrl };
    });
    expect(detail).toEqual({ title: '', path: '/pages/home/index', imageUrl: 'https://example.com/share.png' });
  });

  it('组件内按钮解析到所属页面的 onShareAppMessage', async () => {
    await open(
      {
        definition: `Page({
          onShareAppMessage(e) {
            globalThis.__shareArgs = { from: e.from, targetId: e.target && e.target.id };
            return { title: '组件分享' };
          }
        })`,
        template: '<share-btn id="host"/>',
        options: { components: { 'share-btn': 'components/share-btn/index' } }
      },
      {},
      {
        'components/share-btn/index': {
          definition: `Component({
            methods: { onShare(e) { globalThis.__shareDetail = e.detail; } }
          })`,
          template: '<button id="innerShare" open-type="share" bindshare="onShare">子分享</button>'
        }
      }
    );
    await page.locator('#innerShare').click();
    const observed = await page.evaluate(() => ({
      args: (globalThis as any).__shareArgs,
      detail: {
        title: (globalThis as any).__shareDetail.title,
        path: (globalThis as any).__shareDetail.path
      }
    }));
    expect(observed).toEqual({
      args: { from: 'button', targetId: 'innerShare' },
      detail: { title: '组件分享', path: '/pages/home/index' }
    });
  });
});

describe('wx.addPhoneContact', () => {
  it('缺少 firstName 时直接 fail，不弹授权框', async () => {
    await open({ definition: 'Page({})', template: '<view/>' });
    const trace = await call('addPhoneContact', {});
    expect(trace).toEqual([
      ['fail', 'addPhoneContact:fail parameter error: "firstName" is required'],
      ['complete', 'addPhoneContact:fail parameter error: "firstName" is required']
    ]);
    expect(await page.locator('.fmp-modal').count()).toBe(0);
  });

  it('首次调用拒绝授权走 fail auth deny，不出现联系人表单', async () => {
    await open({ definition: 'Page({})', template: '<view/>' });
    const pending = call('addPhoneContact', { firstName: '张三' });
    await page.getByRole('dialog').waitFor();
    await page.getByRole('button', { name: '拒绝' }).click();
    const trace = await pending;
    expect(trace.map(entry => entry[0])).toEqual(['fail', 'complete']);
    expect(trace[0][1]).toBe('addPhoneContact:fail auth deny');
    await expect.poll(() => page.locator('.fmp-modal').count()).toBe(0);
    expect(await page.getByLabel('名字').count()).toBe(0);
  });

  it('允许授权后出现预填的联系人表单，取消走 fail cancel', async () => {
    await open({ definition: 'Page({})', template: '<view/>' });
    const pending = call('addPhoneContact', {
      firstName: '张三',
      lastName: '李',
      mobilePhoneNumber: '13800000000',
      email: 'a@example.com',
      organization: '示例公司',
      title: '工程师'
    });
    await page.getByRole('button', { name: '允许' }).click();
    await page.getByLabel('名字').waitFor();
    expect(await page.getByLabel('名字').inputValue()).toBe('张三');
    expect(await page.getByLabel('姓氏').inputValue()).toBe('李');
    expect(await page.getByLabel('手机号').inputValue()).toBe('13800000000');
    expect(await page.getByLabel('邮箱').inputValue()).toBe('a@example.com');
    expect(await page.getByLabel('公司').inputValue()).toBe('示例公司');
    expect(await page.getByLabel('职位').inputValue()).toBe('工程师');
    await page.getByRole('button', { name: '取消' }).click();
    const trace = await pending;
    expect(trace.map(entry => entry[0])).toEqual(['fail', 'complete']);
    expect(trace[0][1]).toBe('addPhoneContact:fail cancel');
  });

  it('已允许后直接编辑表单，确认生成含编辑值的 vCard 并 success', async () => {
    await open({ definition: 'Page({})', template: '<view/>' });
    const granted = call('addPhoneContact', { firstName: '张三' });
    await page.getByRole('button', { name: '允许' }).click();
    await page.getByLabel('名字').waitFor();
    await page.getByRole('button', { name: '取消' }).click();
    await granted;
    await expect.poll(() => page.locator('.fmp-modal').count()).toBe(0);

    const download = page.waitForEvent('download');
    const pending = call('addPhoneContact', { firstName: '张三', lastName: '李' });
    await page.getByLabel('名字').waitFor();
    expect(await page.locator('.fmp-modal-title').textContent()).toBe('添加联系人');
    expect(await page.getByRole('button', { name: '允许' }).count()).toBe(0);
    await page.getByLabel('名字').fill('李四');
    await page.getByLabel('姓氏').fill('王');
    await page.getByLabel('手机号').fill('13900000000');
    await page.getByRole('button', { name: '完成' }).click();
    const trace = await pending;
    expect(trace).toEqual([
      ['success', 'addPhoneContact:ok'],
      ['complete', 'addPhoneContact:ok']
    ]);
    const file = await download;
    expect(file.suggestedFilename()).toBe('李四.vcf');
    const content = await readFile(await file.path(), 'utf8');
    expect(content).toContain('FN:李四 王');
    expect(content).toContain('TEL;TYPE=CELL:13900000000');
  });

  it('已拒绝后再次调用不再弹授权框，立即 fail auth deny', async () => {
    await open({ definition: 'Page({})', template: '<view/>' });
    const rejected = call('addPhoneContact', { firstName: '张三' });
    await page.getByRole('button', { name: '拒绝' }).click();
    await rejected;
    await expect.poll(() => page.locator('.fmp-modal').count()).toBe(0);

    const trace = await call('addPhoneContact', { firstName: '张三' });
    expect(trace.map(entry => entry[0])).toEqual(['fail', 'complete']);
    expect(trace[0][1]).toBe('addPhoneContact:fail auth deny');
    expect(await page.locator('.fmp-modal').count()).toBe(0);
  });
});

describe('保存到相册授权', () => {
  it('首次保存允许授权后下载并 success，getSetting 反映已允许', async () => {
    await open({ definition: 'Page({})', template: '<view/>' });
    const filePath = await tempImagePath();
    const download = page.waitForEvent('download');
    const pending = call('saveImageToPhotosAlbum', { filePath });
    await page.getByRole('button', { name: '允许' }).click();
    const trace = await pending;
    expect(trace).toEqual([
      ['success', 'saveImageToPhotosAlbum:ok'],
      ['complete', 'saveImageToPhotosAlbum:ok']
    ]);
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^image-.*\.png$/);
    const setting = await page.evaluate(() => (window as any).wx.getSetting({}));
    expect(setting.authSetting['scope.writePhotosAlbum']).toBe(true);
  });

  it('拒绝授权时 fail auth deny、不下载，getSetting 为 false', async () => {
    await open({ definition: 'Page({})', template: '<view/>' });
    const filePath = await tempImagePath();
    let downloads = 0;
    page.on('download', () => downloads++);
    const pending = call('saveImageToPhotosAlbum', { filePath });
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    expect(await dialog.locator('.fmp-modal-content').textContent()).toContain('保存到相册');
    await dialog.getByRole('button', { name: '拒绝' }).click();
    const trace = await pending;
    expect(trace.map(entry => entry[0])).toEqual(['fail', 'complete']);
    expect(trace[0][1]).toBe('saveImageToPhotosAlbum:fail auth deny');
    expect(downloads).toBe(0);
    const setting = await page.evaluate(() => (window as any).wx.getSetting({}));
    expect(setting.authSetting['scope.writePhotosAlbum']).toBe(false);
  });

  it('拒绝后再次保存不再弹授权框，立即同形状 fail', async () => {
    await open({ definition: 'Page({})', template: '<view/>' });
    const filePath = await tempImagePath();
    const first = call('saveImageToPhotosAlbum', { filePath });
    await page.getByRole('button', { name: '拒绝' }).click();
    await first;
    await expect.poll(() => page.locator('.fmp-modal').count()).toBe(0);

    const trace = await call('saveImageToPhotosAlbum', { filePath });
    expect(trace.map(entry => entry[0])).toEqual(['fail', 'complete']);
    expect(trace[0][1]).toBe('saveImageToPhotosAlbum:fail auth deny');
    expect(await page.locator('.fmp-modal').count()).toBe(0);
  });

  it('openSetting 打开保存到相册开关后保存直接成功，不再弹授权框', async () => {
    await open({ definition: 'Page({})', template: '<view/>' });
    const filePath = await tempImagePath();
    const denied = call('saveImageToPhotosAlbum', { filePath });
    await page.getByRole('button', { name: '拒绝' }).click();
    await denied;

    const opened = call('openSetting', {});
    const dialog = page.getByRole('dialog', { name: '权限设置' });
    await dialog.waitFor();
    await dialog.getByRole('switch', { name: '保存到相册' }).click();
    await dialog.getByRole('button', { name: '完成' }).click();
    await opened;
    await expect.poll(() => page.locator('.fmp-modal').count()).toBe(0);

    const download = page.waitForEvent('download');
    const trace = await call('saveImageToPhotosAlbum', { filePath });
    expect(trace).toEqual([
      ['success', 'saveImageToPhotosAlbum:ok'],
      ['complete', 'saveImageToPhotosAlbum:ok']
    ]);
    await download;
  });

  it('视频保存拒绝授权时 fail auth deny', async () => {
    await open({ definition: 'Page({})', template: '<view/>' });
    const filePath = await tempImagePath();
    const pending = call('saveVideoToPhotosAlbum', { filePath });
    await page.getByRole('button', { name: '拒绝' }).click();
    const trace = await pending;
    expect(trace.map(entry => entry[0])).toEqual(['fail', 'complete']);
    expect(trace[0][1]).toBe('saveVideoToPhotosAlbum:fail auth deny');
  });

  it('视频保存允许授权后下载并 success', async () => {
    await open({ definition: 'Page({})', template: '<view/>' });
    const filePath = await tempImagePath();
    const download = page.waitForEvent('download');
    const pending = call('saveVideoToPhotosAlbum', { filePath });
    await page.getByRole('button', { name: '允许' }).click();
    const trace = await pending;
    expect(trace).toEqual([
      ['success', 'saveVideoToPhotosAlbum:ok'],
      ['complete', 'saveVideoToPhotosAlbum:ok']
    ]);
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^video-.*\.mp4$/);
  });

  it('未请求过的 scope 不出现在 getSetting 中（含系统 scope，初始 authSetting 为空）', async () => {
    await open({ definition: 'Page({})', template: '<view/>' });
    const setting = await page.evaluate(() => (window as any).wx.getSetting({}));
    expect(setting.authSetting).not.toHaveProperty('scope.writePhotosAlbum');
    expect(setting.authSetting).not.toHaveProperty('scope.camera');
    expect(setting.authSetting).toEqual({});
  });
});

describe('wx.createMapContext 地图组件缺失', () => {
  it('回调按官方 fail 交付，而不是永远不结算', async () => {
    await open({ definition: 'Page({})', template: '<view/>' });
    const trace = await page.evaluate(
      () =>
        new Promise<string[][]>(resolve => {
          const rows: string[][] = [];
          (window as any).wx.createMapContext('missing-map').getCenterLocation({
            success: () => rows.push(['success', 'ok']),
            fail: (err: any) => rows.push(['fail', err.errMsg]),
            complete: (err: any) => {
              rows.push(['complete', err.errMsg]);
              resolve(rows);
            }
          });
        })
    );
    expect(trace).toEqual([
      ['fail', 'getMapCenterLocation:fail map component is not found'],
      ['complete', 'getMapCenterLocation:fail map component is not found']
    ]);
  });

  it('Promise 形态同样 reject', async () => {
    await open({ definition: 'Page({})', template: '<view/>' });
    const message = await page.evaluate(() =>
      (window as any).wx.createMapContext('missing-map').getCenterLocation().then(
        () => 'resolved',
        (err: any) => err.errMsg
      )
    );
    expect(message).toBe('getMapCenterLocation:fail map component is not found');
  });

  it('地图节点存在时成功路径不变', async () => {
    await open({
      definition: 'Page({})',
      template: '<map id="live-map" latitude="31.2" longitude="121.5" scale="14"></map>'
    });
    const result = await page.evaluate(() => (window as any).wx.createMapContext('live-map').getCenterLocation());
    expect(result).toMatchObject({
      errMsg: 'getMapCenterLocation:ok',
      latitude: 31.2,
      longitude: 121.5
    });
  });
});
