import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { launchBrowser, openRuntime } from '../browser';

let browser: Browser;
let page: Page;
beforeAll(async () => { browser = await launchBrowser(); });
afterEach(async () => { await page?.close(); });
afterAll(async () => { browser?.close(); });

const definition = `Page({
  data: { gestureMounted: false, fixedTop: 40, contentTop: 400, movableX: 0, movableY: 0 },
  onMovable(e) { (this.movableTrace || (this.movableTrace = [])).push(e.detail); },
  onPageScroll(e) { (this.scrollTrace || (this.scrollTrace = [])).push(e.scrollTop); }
})`;

const template =
  '<view wx:if="{{gestureMounted}}" id="fixed-viewport-probe" style="position:fixed;top:{{fixedTop}}px;left:0;width:20px;height:20px"/>' +
  '<view wx:if="{{gestureMounted}}" id="scroll-content-probe" style="position:absolute;top:{{contentTop}}px;left:0;width:20px;height:20px"/>' +
  '<view style="height:2000px">spacer</view>' +
  '<movable-area id="movable-area-box" style="width:200px;height:200px">' +
  '<movable-view id="movable-view-probe" x="{{movableX}}" y="{{movableY}}" direction="all" bindchange="onMovable" style="width:20px;height:20px"/>' +
  '</movable-area>';

const setData = (data: Record<string, unknown>) =>
  page.evaluate(d => new Promise<void>(resolve => (window as any).__FMP__.currentPage().setData(d, resolve)), data);

const query = (id: string) =>
  page.evaluate(
    selector =>
      new Promise<any>(resolve => {
        const current = (window as any).__FMP__.currentPage();
        current.createSelectorQuery().select(selector).fields({ rect: true }, resolve).exec();
      }),
    `#${id}`
  );

// 与用例一致：不传 duration，走官方默认的 300ms
const scrollTo = (scrollTop: number) =>
  page.evaluate(
    top => new Promise((resolve, reject) => (window as any).wx.pageScrollTo({ scrollTop: top, success: resolve, fail: reject })),
    scrollTop
  );

const movableTrace = () =>
  page.evaluate(() => ((window as any).__FMP__.currentPage().movableTrace ?? []) as any[]);

describe('pageScrollTo 默认 duration', () => {
  it('success 回调时内容已经滚到位，fixed 元素不动', async () => {
    page = await openRuntime(browser, { 'pages/home/index': { definition, template } });
    await setData({ gestureMounted: true, fixedTop: 40, contentTop: 400 });

    const fixedBefore = await query('fixed-viewport-probe');
    const contentBefore = await query('scroll-content-probe');
    await scrollTo(300);
    const fixedAfter = await query('fixed-viewport-probe');
    const contentAfter = await query('scroll-content-probe');

    expect([Math.round(contentBefore.top - contentAfter.top), contentAfter.top < contentBefore.top]).toEqual([300, true]);
    expect(Math.round(fixedAfter.top - fixedBefore.top)).toBe(0);

    await setData({ gestureMounted: false });
    await scrollTo(0);
  });

  it('滚动过程触发 onPageScroll，并停在目标位置', async () => {
    page = await openRuntime(browser, { 'pages/home/index': { definition, template } });
    await scrollTo(300);
    const trace = await page.evaluate(() => ((window as any).__FMP__.currentPage().scrollTrace ?? []) as number[]);
    expect(trace.length).toBeGreaterThan(0);
    expect(trace.at(-1)).toBe(300);
    await scrollTo(0);
  });
});

describe('movable-view 程序化 x / y', () => {
  it('挂载不派发 change，改 x / y 后 change 给出新位置与空 source', async () => {
    page = await openRuntime(browser, { 'pages/home/index': { definition, template } });
    await page.waitForTimeout(200);
    expect(await movableTrace()).toEqual([]);

    await setData({ movableX: 24, movableY: 18 });
    await expect
      .poll(async () => {
        const area = await query('movable-area-box');
        const view = await query('movable-view-probe');
        return [Math.round(view.left - area.left), Math.round(view.top - area.top)];
      })
      .toEqual([24, 18]);

    await expect.poll(async () => (await movableTrace()).length).toBeGreaterThan(0);
    await page.waitForTimeout(150);
    const detail = (await movableTrace()).at(-1);
    expect([Math.round(detail.x), Math.round(detail.y), detail.source]).toEqual([24, 18, '']);
  });
});
