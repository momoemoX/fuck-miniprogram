import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { launchBrowser, openRuntime } from '../browser';

let browser: Browser;
let page: Page;
beforeAll(async () => { browser = await launchBrowser(); });
afterEach(async () => { await page?.close(); });
afterAll(async () => { browser?.close(); });

async function open(definition: string, template: string) {
  page = await openRuntime(browser, { 'pages/home/index': { definition, template } });
}
const trace = () => page.evaluate(() => (window as any).__FMP__.currentPage().trace ?? []) as Promise<any[]>;
const setData = (data: Record<string, unknown>) =>
  page.evaluate(d => new Promise<void>(resolve => (window as any).__FMP__.currentPage().setData(d, resolve)), data);
const recorder = `Page({ data: {}, rec(e) { (this.trace || (this.trace = [])).push(e.detail); } })`;

describe('input/textarea 事件 payload', () => {
  it('bindinput 携带 keyCode（与按键对应）', async () => {
    await open(recorder, '<input id="inp" bindinput="rec"/>');
    await page.click('#inp');
    await page.keyboard.type('ab');
    await expect.poll(async () => (await trace()).length).toBe(2);
    const detail = await trace();
    expect(detail.map(d => d.value)).toEqual(['a', 'ab']);
    expect(detail.map(d => d.keyCode)).toEqual([65, 66]);
  });

  it('textarea auto-height 挂载与换行都触发 linechange', async () => {
    await open(recorder, '<textarea id="ta" auto-height style="width:200px" bindlinechange="rec"/>');
    await expect.poll(async () => (await trace()).length).toBeGreaterThan(0);
    const first = (await trace())[0];
    expect(first.height).toBeGreaterThan(0);
    expect(first.heightRpx).toBeGreaterThan(0);
    expect(first.lineCount).toBeGreaterThanOrEqual(1);
    await page.click('#ta');
    await page.keyboard.type('aaaa');
    await page.keyboard.press('Enter');
    await page.keyboard.type('bbbb');
    await expect.poll(async () => (await trace()).at(-1)?.lineCount).toBeGreaterThanOrEqual(2);
  });
});

describe('swiper currentItemId', () => {
  it('change/animationfinish 携带当前项的 item-id', async () => {
    await open(
      `Page({ data: { cur: 0 }, rec(e) { (this.trace || (this.trace = [])).push(e.detail); } })`,
      '<swiper id="sw" current="{{cur}}" style="width:200px;height:100px" bindchange="rec" bindanimationfinish="rec">' +
        '<swiper-item item-id="a"><view>1</view></swiper-item>' +
        '<swiper-item item-id="b"><view>2</view></swiper-item>' +
        '</swiper>'
    );
    await setData({ cur: 1 });
    await expect.poll(async () => (await trace()).some(d => d.current === 1)).toBe(true);
    const detail = await trace();
    expect(detail.every(d => d.currentItemId === 'b')).toBe(true);
  });
});

describe('picker-view 初始挂载', () => {
  it('对齐初始 value 不触发 change，用户滚动才触发', async () => {
    await open(
      `Page({ data: { val: [1] }, rec(e) { (this.trace || (this.trace = [])).push(e.detail); } })`,
      '<picker-view id="pv" value="{{val}}" style="width:200px;height:100px" bindchange="rec">' +
        '<picker-view-column><view>0</view><view>1</view><view>2</view></picker-view-column>' +
        '</picker-view>'
    );
    await page.waitForTimeout(450);
    expect(await trace()).toEqual([]);
    await page.evaluate(() => {
      const column = document.querySelector('#pv fmp-picker-view-column') as any;
      const viewport = column.shadowRoot.querySelector('.viewport') as HTMLElement;
      viewport.scrollTop = 67;
    });
    await expect.poll(async () => (await trace()).length).toBeGreaterThan(0);
    expect((await trace()).at(-1).value).toEqual([2]);
  });
});

describe('scroll-view scroll-into-view 对齐', () => {
  it('滚到目标内容坐标而非 offsetParent 偏移（不滚到底）', async () => {
    await open(
      `Page({ data: { rows: Array.from({ length: 30 }, (_, i) => i), target: '' } })`,
      '<view style="height:200px">header</view>' +
        '<scroll-view id="sv" scroll-y scroll-into-view="{{target}}" style="height:100px;width:200px">' +
        '<view wx:for="{{rows}}" wx:key="*this" id="r{{item}}" style="height:40px">{{item}}</view>' +
        '</scroll-view>'
    );
    await setData({ target: 'r20' });
    await expect.poll(() => page.evaluate(() => (document.querySelector('#sv') as HTMLElement).scrollTop)).toBe(800);
  });
});

describe('movable-view inertia', () => {
  it('带惯性松手后以 friction 滑行并停在边界内', async () => {
    await open(
      recorder,
      '<movable-area style="width:300px;height:300px;position:relative">' +
        '<movable-view id="mv" direction="all" inertia out-of-bounds style="width:50px;height:50px" bindchange="rec">拖</movable-view>' +
        '</movable-area>'
    );
    const box = (await page.locator('#mv').boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) {
      await page.mouse.move(cx + (60 * i) / 8, cy + (40 * i) / 8);
      await page.waitForTimeout(35);
    }
    await page.mouse.up();
    await expect.poll(async () => (await trace()).some(d => d.source === 'friction')).toBe(true);
    const last = (await trace()).at(-1);
    expect(last.x).toBeGreaterThan(60);
    expect(last.x).toBeLessThanOrEqual(250);
  });
});