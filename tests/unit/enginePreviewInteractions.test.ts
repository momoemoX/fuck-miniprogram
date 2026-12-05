import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { launchBrowser, openRuntime } from '../browser';

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await launchBrowser();
});

beforeEach(async () => {
  page = await openRuntime(browser, {
    'pages/home/index': { definition: 'Page({})', template: '<view id="host">preview</view>' }
  });
});

afterEach(async () => {
  await page?.close();
});

afterAll(async () => {
  await browser?.close();
});

const image = (width: number) =>
  'data:image/svg+xml,' +
  encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="600"><rect width="100%" height="100%" fill="red"/></svg>`);

const urls = [image(400), image(480), image(520)];

async function openPreview(options: Record<string, any> = {}) {
  await page.evaluate(options => (window as any).wx.previewImage(options), { urls, ...options });
  const dialog = page.getByRole('dialog');
  await expect.poll(() => dialog.count()).toBe(1);
  return dialog;
}

describe('预览浮层手势', () => {
  it('向左滑动切换到下一张', async () => {
    const dialog = await openPreview();
    const box = (await dialog.boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width - 60, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, y, { steps: 8 });
    await page.mouse.up();

    await expect.poll(() => dialog.locator('.fmp-preview-counter').textContent()).toBe('2/3');
    await expect.poll(() => dialog.locator('img').evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(480);
  });

  it('第一张向右滑动只回弹，不切换', async () => {
    const dialog = await openPreview();
    const box = (await dialog.boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 60, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 60, y, { steps: 8 });
    await page.mouse.up();

    await page.waitForTimeout(700);
    expect(await dialog.locator('.fmp-preview-counter').textContent()).toBe('1/3');
    const transform = await dialog.locator('.fmp-preview-track').evaluate(el => (el as HTMLElement).style.transform);
    expect(transform).toContain('translate3d(0px');
  });

  it('向下拖动超过阈值关闭预览', async () => {
    const dialog = await openPreview();
    const box = (await dialog.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 220, { steps: 8 });
    await page.mouse.up();

    await expect.poll(() => dialog.count(), { timeout: 3000 }).toBe(0);
  });

  it('触摸单击切换控件显隐，鼠标单击关闭', async () => {
    const dialog = await openPreview();
    const tap = () =>
      page.evaluate(() => {
        const stage = document.querySelector('.fmp-preview-stage') as HTMLElement;
        const rect = stage.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        for (const type of ['pointerdown', 'pointerup']) {
          stage.dispatchEvent(new PointerEvent(type, {
            pointerId: 9,
            pointerType: 'touch',
            clientX: x,
            clientY: y,
            bubbles: true,
            cancelable: true,
            button: 0
          }));
        }
      });

    await tap();
    expect(await dialog.evaluate(el => el.classList.contains('is-chrome-hidden'))).toBe(true);
    await page.waitForTimeout(320);
    await tap();
    expect(await dialog.evaluate(el => el.classList.contains('is-chrome-hidden'))).toBe(false);
    expect(await dialog.count()).toBe(1);

    await page.waitForTimeout(400);
    await dialog.locator('img').click();
    await expect.poll(() => dialog.count()).toBe(0);
  });

  it('长按打开保存菜单，showmenu=false 时不打开', async () => {
    const dialog = await openPreview();
    const box = (await dialog.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(650);
    await page.mouse.up();
    expect(await page.getByRole('menu').count()).toBe(1);
    await page.getByRole('menuitem', { name: '取消' }).click();
    expect(await page.getByRole('menu').count()).toBe(0);

    await dialog.getByRole('button', { name: '关闭' }).click();
    await expect.poll(() => dialog.count()).toBe(0);

    await openPreview({ showmenu: false });
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(650);
    await page.mouse.up();
    expect(await page.getByRole('menu').count()).toBe(0);
  });

  it('双指捏合放大图片', async () => {
    await openPreview();
    await page.evaluate(() => {
      const stage = document.querySelector('.fmp-preview-stage') as HTMLElement;
      const rect = stage.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const fire = (type: string, id: number, x: number, y: number) => {
        stage.dispatchEvent(new PointerEvent(type, {
          pointerId: id,
          pointerType: 'touch',
          clientX: x,
          clientY: y,
          bubbles: true,
          cancelable: true,
          button: 0
        }));
      };
      fire('pointerdown', 1, cx - 30, cy);
      fire('pointerdown', 2, cx + 30, cy);
      for (let step = 1; step <= 6; step++) {
        fire('pointermove', 1, cx - 30 - step * 15, cy);
        fire('pointermove', 2, cx + 30 + step * 15, cy);
      }
      fire('pointerup', 1, cx - 120, cy);
      fire('pointerup', 2, cx + 120, cy);
    });

    const scale = await page.locator('.fmp-preview-zoom').evaluate(el => {
      const match = /scale\(([\d.]+)\)/.exec((el as HTMLElement).style.transform);
      return match ? Number(match[1]) : 1;
    });
    expect(scale).toBeGreaterThan(2);
  });
});
