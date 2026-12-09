import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { launchBrowser, openRuntime } from '../browser';

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await launchBrowser();
});

afterAll(async () => {
  await browser?.close();
});

describe('视口单位按页面可用视口换算', () => {
  it('vw 对应 windowWidth，vh 对应 windowHeight（不是浏览器窗口或屏幕高度）', async () => {
    page = await openRuntime(browser, {
      'pages/home/index': {
        definition: `Page({})`,
        template: `<view id="box" style="width:100vw;height:10vh"></view>`
      }
    });
    const result = await page.evaluate(() => {
      const el = document.getElementById('box') as HTMLElement;
      const rect = el.getBoundingClientRect();
      const info = (window as any).wx.getWindowInfo();
      const root = getComputedStyle(document.documentElement);
      return {
        width: rect.width,
        height: rect.height,
        windowWidth: info.windowWidth,
        windowHeight: info.windowHeight,
        vw: parseFloat(root.getPropertyValue('--fmp-vw')),
        vh: parseFloat(root.getPropertyValue('--fmp-vh'))
      };
    });
    expect(result.width).toBe(result.windowWidth);
    expect(Math.round(result.height * 10)).toBe(result.windowHeight);
    expect(result.vw).toBeCloseTo(result.windowWidth / 100, 5);
    expect(result.vh).toBeCloseTo(result.windowHeight / 100, 5);
    await page.close();
  });
});
