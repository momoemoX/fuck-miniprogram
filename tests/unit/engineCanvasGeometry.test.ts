import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { launchBrowser, openRuntime } from '../browser';

let browser: Browser;
let page: Page;
beforeAll(async () => { browser = await launchBrowser(); });
afterEach(async () => { await page?.close(); });
afterAll(async () => { browser?.close(); });

// dpr=2：旧版 canvas-id 的 draw 批次会重置 canvas.width，必须补回 dpr 缩放才能按 CSS 坐标铺满
async function open(template: string, definition = 'Page({})') {
  page = await openRuntime(browser, { 'pages/home/index': { definition, template } }, {}, {}, 2);
}

describe('canvas 几何与触点（dpr2）', () => {
  it('旧版 canvas-id 绘制铺满整个 CSS 画布（远角像素非空）', async () => {
    await open('<canvas canvas-id="legacy" style="width:100px;height:50px"></canvas>');
    await page.evaluate(
      () =>
        new Promise<void>(resolve => {
          const wx = (window as any).wx;
          const ctx = wx.createCanvasContext('legacy', (window as any).__FMP__.currentPage());
          ctx.setFillStyle('#ff0000');
          ctx.fillRect(0, 0, 100, 50);
          ctx.draw(false, () => resolve());
        })
    );
    // backing 为 200x100（dpr2），远角 (190,90) 应被红色铺满；半尺寸 bug 下此处透明
    const pixel = await page.evaluate(() => {
      const canvas = document.querySelector('canvas') as HTMLCanvasElement;
      return Array.from(canvas.getContext('2d')!.getImageData(190, 90, 1, 1).data);
    });
    expect(pixel).toEqual([255, 0, 0, 255]);
  });

  it('canvas 触点携带相对画布左上角的 x/y', async () => {
    await open(
      '<canvas canvas-id="c" style="width:100px;height:50px" bindtouchstart="onTouch"></canvas>',
      `Page({ data: {}, onTouch(e) { const t = e.touches[0]; (this.trace || (this.trace = [])).push({ hasX: 'x' in t, x: t.x, y: t.y }); } })`
    );
    const box = (await page.locator('canvas').boundingBox())!;
    await page.mouse.move(box.x + 30, box.y + 20);
    await page.mouse.down();
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => (window as any).__FMP__.currentPage().trace?.length ?? 0)).toBeGreaterThan(0);
    const touch = await page.evaluate(() => (window as any).__FMP__.currentPage().trace[0]);
    expect(touch.hasX).toBe(true);
    expect(touch.x).toBeCloseTo(30, 0);
    expect(touch.y).toBeCloseTo(20, 0);
  });
});