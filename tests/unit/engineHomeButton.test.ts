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

describe('wx.hideHomeButton', () => {
  it('无宿主按钮时仍是成功的空操作，且不带回调调用不抛错', async () => {
    page = await openRuntime(browser, {
      'pages/home/index': {
        definition: `Page({})`,
        template: `<view/>`
      }
    });
    const result = await page.evaluate(
      () =>
        new Promise<any>(resolve => {
          (window as any).wx.hideHomeButton({ success: resolve });
        })
    );
    expect(result.errMsg).toBe('hideHomeButton:ok');
    expect(await page.evaluate(() => {
      (window as any).wx.hideHomeButton();
      return true;
    })).toBe(true);
    await page.close();
  });
});
