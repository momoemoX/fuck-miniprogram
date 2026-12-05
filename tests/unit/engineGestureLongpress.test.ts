import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { launchBrowser, openRuntime } from '../browser';

let browser: Browser;
let page: Page;
beforeAll(async () => { browser = await launchBrowser(); });
afterEach(async () => { await page?.close(); });
afterAll(async () => { browser?.close(); });

const definition = `Page({
  data: {},
  onTap() { (this.tapTrace || (this.tapTrace = [])).push('tap'); },
  onLong() { (this.longTrace || (this.longTrace = [])).push('longpress'); }
})`;

const template =
  '<view id="tap-only" bindtap="onTap" style="width:80px;height:30px">tap only</view>' +
  '<view id="lp-bound" bindtap="onTap" bindlongpress="onLong" style="width:80px;height:30px">longpress bound</view>' +
  '<view id="lp-ancestor" bindlongpress="onLong" style="width:120px;height:60px">' +
  '<view id="lp-inner" bindtap="onTap" style="width:80px;height:30px">inner tap</view>' +
  '</view>';

const trace = () =>
  page.evaluate(() => {
    const current = (window as any).__FMP__.currentPage();
    return { tap: (current.tapTrace ?? []).slice(), long: (current.longTrace ?? []).slice() };
  });

const resetTrace = () =>
  page.evaluate(() => {
    const current = (window as any).__FMP__.currentPage();
    current.tapTrace = [];
    current.longTrace = [];
  });

async function press(selector: string, holdMs: number) {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel)!;
    el.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 10,
    }));
  }, selector);
  await page.waitForTimeout(holdMs);
  await page.evaluate((sel) => {
    const el = document.querySelector(sel)!;
    el.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 10,
    }));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
  }, selector);
}

describe('长按与 tap 的互斥条件', () => {
  it('只绑 tap 的 view 按住 450ms 后仍触发 tap', async () => {
    page = await openRuntime(browser, { 'pages/home/index': { definition, template } });
    await resetTrace();
    await press('#tap-only', 450);
    await expect.poll(trace).toEqual({ tap: ['tap'], long: [] });
  });

  it('绑了 longpress 的 view 触发 longpress，且不再触发 tap', async () => {
    page = await openRuntime(browser, { 'pages/home/index': { definition, template } });
    await resetTrace();
    await press('#lp-bound', 450);
    await expect.poll(trace).toEqual({ tap: [], long: ['longpress'] });
  });

  it('祖先绑定 longpress 时，内部 view 的慢点击也被吞掉', async () => {
    page = await openRuntime(browser, { 'pages/home/index': { definition, template } });
    await resetTrace();
    await press('#lp-inner', 450);
    await expect.poll(trace).toEqual({ tap: [], long: ['longpress'] });
  });
});
