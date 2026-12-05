import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { launchBrowser, openRuntime } from '../browser';

let browser: Browser;
let page: Page;
beforeAll(async () => { browser = await launchBrowser(); });
afterEach(async () => { await page?.close(); });
afterAll(async () => { browser?.close(); });

const definition = `Page({
  data: { plain: 'abcd', echo: '', sel: 'abcdef', selFocus: false, selStart: -1, selEnd: -1 },
  rec(name, e) { (this.trace || (this.trace = [])).push({ name, value: e.detail.value, cursor: e.detail.cursor }); },
  onPlain(e) { this.rec('plain', e); },
  onEcho(e) { this.rec('echo', e); this.setData({ echo: e.detail.value }); },
  onSel(e) { this.rec('sel', e); this.setData({ sel: e.detail.value }); },
  onZero(e) { this.rec('zero', e); },
  onCap(e) { this.rec('cap', e); },
  onFree(e) { this.rec('free', e); },
  onHold(e) { this.rec('hold', e); },
  onConfirm(e) { this.rec('confirm', e); },
  onUpper(e) { this.rec('upper', e); return e.detail.value.toUpperCase(); },
  onFocus(e) { this.rec('focus', e); },
  onBlur(e) { this.rec('blur', e); },
  onArea(e) { this.rec('area', e); }
})`;

const template = [
  '<input id="plain" value="{{plain}}" bindinput="onPlain" bindfocus="onFocus" bindblur="onBlur"/>',
  '<input id="echo" value="{{echo}}" bindinput="onEcho" bindfocus="onFocus" bindblur="onBlur"/>',
  '<input id="sel" value="{{sel}}" focus="{{selFocus}}" selection-start="{{selStart}}" selection-end="{{selEnd}}" bindinput="onSel"/>',
  '<input id="zero" maxlength="0" bindinput="onZero"/>',
  '<input id="cap" maxlength="3" bindinput="onCap"/>',
  '<input id="free" maxlength="-1" bindinput="onFree"/>',
  '<input id="hold" confirm-hold bindconfirm="onConfirm" bindinput="onHold"/>',
  '<input id="upper" bindinput="onUpper"/>',
  '<textarea id="area" bindinput="onArea" bindconfirm="onConfirm"/>',
  '<textarea id="area-send" confirm-type="send" bindinput="onArea" bindconfirm="onConfirm"/>'
].join('');

async function fixture() {
  page = await openRuntime(browser, { 'pages/home/index': { definition, template } });
}

const trace = () => page.evaluate(() => (window as any).__FMP__.currentPage().trace ?? []) as Promise<any[]>;
const value = (id: string) => page.evaluate(sel => (document.querySelector(sel) as any).value, `#${id}`);
const focusedId = () => page.evaluate(() => document.activeElement?.closest('fmp-input,fmp-textarea')?.id ?? null);
const range = () =>
  page.evaluate(() => new Promise<any>(resolve => (window as any).wx.getSelectedTextRange({ success: resolve, fail: resolve })));
const setData = (data: Record<string, unknown>) =>
  page.evaluate(d => new Promise<void>(resolve => (window as any).__FMP__.currentPage().setData(d, resolve)), data);

/** 全选后左箭头把光标折叠到开头，避免依赖 Home 键的平台差异 */
async function caretToStart() {
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ArrowLeft');
}

describe('input/textarea 真实按键路径', () => {
  it('光标中段插入：bindinput 给出 value 与 cursor，getSelectedTextRange 跟随', async () => {
    await fixture();
    await page.click('#plain');
    await caretToStart();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.type('X');
    expect(await value('plain')).toBe('abXcd');
    expect((await trace()).filter(entry => entry.name === 'plain')).toEqual([{ name: 'plain', value: 'abXcd', cursor: 3 }]);
    expect(await range()).toMatchObject({ start: 3, end: 3 });
  });

  it('Shift+方向键选出选区后输入替换选区', async () => {
    await fixture();
    await page.click('#plain');
    await caretToStart();
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    expect(await range()).toMatchObject({ start: 0, end: 2 });
    await page.keyboard.type('Z');
    expect(await value('plain')).toBe('Zcd');
    expect((await trace()).filter(entry => entry.name === 'plain')).toEqual([{ name: 'plain', value: 'Zcd', cursor: 1 }]);
  });

  it('selection-start/end 聚焦时生效，受控回写不会把光标拉回旧选区', async () => {
    await fixture();
    await setData({ selFocus: true, selStart: 1, selEnd: 3 });
    expect(await focusedId()).toBe('sel');
    expect(await range()).toMatchObject({ start: 1, end: 3 });
    await page.keyboard.type('Z');
    expect(await value('sel')).toBe('aZdef');
    await page.keyboard.type('Y');
    expect(await value('sel')).toBe('aZYdef');
    expect((await trace()).map(entry => [entry.value, entry.cursor])).toEqual([['aZdef', 2], ['aZYdef', 3]]);
    // 选区属性本身变化时仍要生效
    await setData({ selStart: 0, selEnd: 1 });
    expect(await range()).toMatchObject({ start: 0, end: 1 });
  });

  it('Enter 触发 bindconfirm，confirm-hold 保持焦点且不改值', async () => {
    await fixture();
    await page.click('#hold');
    await page.keyboard.type('ok');
    await page.keyboard.press('Enter');
    expect(await value('hold')).toBe('ok');
    expect(await focusedId()).toBe('hold');
    expect((await trace()).filter(entry => entry.name === 'confirm')).toEqual([{ name: 'confirm', value: 'ok', cursor: undefined }]);
  });

  it('maxlength：0 拒绝输入、3 截断、-1 不限、缺省 140', async () => {
    await fixture();
    await page.click('#zero');
    await page.keyboard.type('abc');
    expect(await value('zero')).toBe('');
    expect(await trace()).toEqual([]);

    await page.click('#cap');
    await page.keyboard.type('abcde');
    expect(await value('cap')).toBe('abc');
    expect((await trace()).filter(entry => entry.name === 'cap').map(entry => entry.value)).toEqual(['a', 'ab', 'abc']);

    await page.click('#free');
    await page.keyboard.insertText('x'.repeat(150));
    expect((await value('free')).length).toBe(150);

    await page.click('#hold');
    await page.keyboard.insertText('y'.repeat(150));
    expect((await value('hold')).length).toBe(140);
  });

  it('受控 input：setData 回写不打断连续输入，bindinput 返回字符串替换内容', async () => {
    await fixture();
    await page.click('#echo');
    await page.keyboard.type('hello');
    expect(await value('echo')).toBe('hello');
    expect((await trace()).filter(entry => entry.name === 'echo').map(entry => entry.value)).toEqual(['h', 'he', 'hel', 'hell', 'hello']);
    expect(await range()).toMatchObject({ start: 5, end: 5 });

    await page.click('#upper');
    await page.keyboard.type('ab');
    expect(await value('upper')).toBe('AB');
    // detail.value 是替换前的字段原值：第二键时字段里已是上一轮返回的 'A'
    expect((await trace()).filter(entry => entry.name === 'upper').map(entry => entry.value)).toEqual(['a', 'Ab']);
  });

  it('focus/blur 事件带当前值，wx.hideKeyboard 收起焦点', async () => {
    await fixture();
    await page.click('#plain');
    await page.click('#echo');
    await page.evaluate(() => new Promise(resolve => (window as any).wx.hideKeyboard({ success: resolve, fail: resolve })));
    expect(await focusedId()).toBe(null);
    expect(await trace()).toEqual([
      { name: 'focus', value: 'abcd', cursor: undefined },
      { name: 'blur', value: 'abcd', cursor: undefined },
      { name: 'focus', value: '', cursor: undefined },
      { name: 'blur', value: '', cursor: undefined }
    ]);
  });

  it('textarea 回车插入换行而不触发 confirm', async () => {
    await fixture();
    await page.click('#area');
    await page.keyboard.type('ab');
    await page.keyboard.press('Enter');
    await page.keyboard.type('c');
    expect(await value('area')).toBe('ab\nc');
    expect((await trace()).some(entry => entry.name === 'confirm')).toBe(false);
  });

  it('textarea confirm-type 非 return 时回车触发 bindconfirm 且不插入换行', async () => {
    await fixture();
    await page.click('#area-send');
    await page.keyboard.type('go');
    await page.keyboard.press('Enter');
    expect(await value('area-send')).toBe('go');
    expect((await trace()).filter(entry => entry.name === 'confirm')).toEqual([
      { name: 'confirm', value: 'go', cursor: undefined }
    ]);
    // 确认后焦点保留，后续输入接着当前内容
    await page.keyboard.type('!');
    expect(await value('area-send')).toBe('go!');
  });
});