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
    'pages/home/index': {
      definition: `Page({
        data: { mode: 'selector', value: 0, range: ['Alpha', 'Beta', 'Gamma'] },
        result: '',
        openModal() {
          wx.showModal({
            title: '标题',
            content: '内容',
            success: res => { this.result = res.confirm ? 'confirm' : 'cancel'; }
          });
        },
        openSheet() {
          wx.showActionSheet({
            itemList: ['第一项', '第二项', '第三项'],
            success: res => { this.result = 'tap' + res.tapIndex; },
            fail: () => { this.result = 'sheet-cancel'; }
          });
        },
        openPicker() {
          this.setData({ mode: 'selector', value: 0 });
        },
        picked(event) {
          this.result = 'pick:' + event.detail.value;
        },
        cancelled() {
          this.result = 'picker-cancel';
        }
      })`,
      template: `<button id="modal" bindtap="openModal">modal</button>
        <button id="sheet" bindtap="openSheet">sheet</button>
        <picker id="picker" mode="{{mode}}" value="{{value}}" range="{{range}}" bindchange="picked" bindcancel="cancelled">选择</picker>`
    }
  });
});

afterEach(async () => {
  await page?.close();
});

afterAll(async () => {
  await browser?.close();
});

const result = () => page.evaluate(() => (window as any).getCurrentPages()[0].result);
const dialog = () => page.getByRole('dialog');

async function drag(from: { x: number; y: number }, dy: number) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + dy, { steps: 10 });
  await page.mouse.up();
}

describe('弹层手势与动效', () => {
  it('modal 居中打开，点背景不关闭，按钮结束', async () => {
    await page.locator('#modal').click();
    await expect.poll(() => dialog().count()).toBe(1);
    await page.waitForTimeout(350);
    const box = (await dialog().boundingBox())!;
    const device = (await page.locator('.fmp-device').boundingBox())!;
    expect(Math.abs(box.x + box.width / 2 - (device.x + device.width / 2))).toBeLessThan(2);

    const mask = (await page.locator('.fmp-mask.is-dim').boundingBox())!;
    await page.mouse.click(mask.x + mask.width / 2, mask.y + 20);
    await page.waitForTimeout(400);
    expect(await dialog().count()).toBe(1);

    await page.getByRole('button', { name: '确定', exact: true }).click();
    await expect.poll(result).toBe('confirm');
    await expect.poll(() => dialog().count()).toBe(0);
  });

  it('actionSheet 下拉超过阈值关闭并回调失败', async () => {
    await page.locator('#sheet').click();
    const panel = page.locator('.fmp-actionsheet');
    await expect.poll(() => panel.count()).toBe(1);
    await page.waitForTimeout(350);
    const box = (await panel.boundingBox())!;
    await drag({ x: box.x + box.width / 2, y: box.y + 30 }, 200);

    await expect.poll(result).toBe('sheet-cancel');
    await expect.poll(() => panel.count()).toBe(0);
  });

  it('actionSheet 点背景关闭，选项仍可点击', async () => {
    await page.locator('#sheet').click();
    const mask = (await page.locator('.fmp-mask.is-dim').boundingBox())!;
    await page.mouse.click(mask.x + mask.width / 2, mask.y + 20);
    await expect.poll(result).toBe('sheet-cancel');
    await expect.poll(() => dialog().count()).toBe(0);

    await page.locator('#sheet').click();
    await page.getByRole('button', { name: '第二项', exact: true }).click();
    await expect.poll(result).toBe('tap1');
  });

  it('picker 只在标题栏起手时下拉关闭，滚轮仍可滚动', async () => {
    await page.locator('#picker').click();
    const panel = page.locator('.fmp-picker');
    await expect.poll(() => panel.count()).toBe(1);
    await page.waitForTimeout(350);
    const header = (await page.locator('.fmp-picker-header').boundingBox())!;
    await drag({ x: header.x + header.width / 2, y: header.y + 8 }, 220);

    await expect.poll(result).toBe('picker-cancel');
    await expect.poll(() => panel.count()).toBe(0);

    await page.locator('#picker').click();
    await page.getByRole('option', { name: 'Beta', exact: true }).click();
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await expect.poll(result).toBe('pick:1');
  });
});
