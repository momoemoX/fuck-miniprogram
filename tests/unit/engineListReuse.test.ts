import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { launchBrowser, openRuntime } from '../browser';

/**
 * 列表复用语义：视图数据是快照，项对象换了引用才允许刷新作用域；
 * 重排只移动真正错位的节点。
 */

const pageDefinition = `
Page({
  data: {
    rows: [
      { code: 'a', label: 'Alpha' },
      { code: 'b', label: 'Beta' },
      { code: 'c', label: 'Gamma' }
    ]
  },
  onLoad() { globalThis.__page = this; }
});
`;

const itemDefinition = `
Component({
  properties: { code: String, label: String },
  data: { draft: '-' },
  lifetimes: {
    attached() { (globalThis.__trace = globalThis.__trace || []).push('attached:' + this.properties.code); },
    detached() { (globalThis.__trace = globalThis.__trace || []).push('detached:' + this.properties.code); },
    moved() { (globalThis.__trace = globalThis.__trace || []).push('moved:' + this.properties.code); }
  }
});
`;

const template = `
<view>
  <block wx:for="{{rows}}" wx:key="code">
    <my-item class="keyed" id="k-{{item.code}}" code="{{item.code}}" label="{{item.label}}" />
    <text class="plain">{{item.label}}</text>
  </block>
</view>`;

let browser: Browser;
let page: Page;

const settle = () => page.evaluate(() => new Promise<void>(resolve => setTimeout(() => resolve(), 40)));
const labels = () =>
  page.evaluate(() => ({
    props: ((globalThis as any).__page.selectAllComponents('.keyed') as any[]).map(item => item.properties.label),
    plain: Array.from(document.querySelectorAll('.plain')).map(node => node.textContent)
  }));
const trace = () => page.evaluate(() => ((globalThis as any).__trace as string[]).slice());

describe('列表复用与快照', () => {
  beforeAll(async () => {
    browser = await launchBrowser();
    page = await openRuntime(browser, {
      'pages/home/index': {
        definition: pageDefinition,
        template,
        options: { components: { 'my-item': 'components/my-item/index' } }
      },
      'components/my-item/index': { definition: itemDefinition, template: '<view>{{label}}</view>' }
    });
  });

  afterAll(async () => {
    await browser?.close();
  });

  it('改列表项的内部字段时，只刷新这一项', async () => {
    await page.evaluate(() => ((globalThis as any).__page.setData({ 'rows[1].label': 'Updated' })));
    await settle();
    expect(await labels()).toEqual({
      props: ['Alpha', 'Updated', 'Gamma'],
      plain: ['Alpha', 'Updated', 'Gamma']
    });
    const before = await labels();
    // 其它项的对象引用没变，不该被重新绑定
    await page.evaluate(() => ((globalThis as any).__page.setData({ 'rows[0].label': 'Alpha2' })));
    await settle();
    expect((await labels()).props).toEqual(['Alpha2', 'Updated', 'Gamma']);
    expect(before.props[2]).toBe('Gamma');
  });

  it('重排列表只移动错位的节点，moved 只触发一次', async () => {
    await page.evaluate(() => {
      (globalThis as any).__trace = [];
      const page = (globalThis as any).__page;
      page.setData({ rows: [page.data.rows[2], page.data.rows[0], page.data.rows[1]] });
    });
    await settle();
    expect((await trace()).filter(entry => entry.startsWith('moved:'))).toEqual(['moved:c']);
    expect((await labels()).props).toEqual(['Gamma', 'Alpha2', 'Updated']);
  });

  it('key 变化替换实例，detached 里读到的是旧属性', async () => {
    await page.evaluate(() => {
      (globalThis as any).__trace = [];
      (globalThis as any).__page.setData({ 'rows[1].code': 'z' });
    });
    await settle();
    const events = await trace();
    expect(events).toContain('detached:a');
    expect(events).toContain('attached:z');
    expect(events).not.toContain('detached:z');
    expect((await labels()).props).toEqual(['Gamma', 'Alpha2', 'Updated']);
  });
});
