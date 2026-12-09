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

const classesOf = (id: string) =>
  page.evaluate(sel => Array.from((document.getElementById(sel) as HTMLElement).classList), id);

describe('动态 class 绑定', () => {
  it('数组与对象形式渲染为独立的类名，不产生逗号串', async () => {
    page = await openRuntime(browser, {
      'pages/home/index': {
        definition: `Page({ data: { cond: true, list: ['from-data'] } })`,
        template: `<view id="a" class="{{['alpha', 'beta', cond ? 'gamma' : '']}}">a</view>
          <view id="b" class="{{['alpha', { beta: cond, hidden: !cond }]}}">b</view>
          <view id="c" class="{{list}}">c</view>`
      }
    });
    const a = await classesOf('a');
    const b = await classesOf('b');
    const c = await classesOf('c');
    expect(a).toEqual(expect.arrayContaining(['alpha', 'beta', 'gamma']));
    expect(a.join(' ')).not.toContain(',');
    expect(b).toEqual(expect.arrayContaining(['alpha', 'beta']));
    expect(b).not.toContain('hidden');
    expect(c).toContain('from-data');
    await page.close();
  });

  it('数据变化后按最新数组增删类名', async () => {
    page = await openRuntime(browser, {
      'pages/home/index': {
        definition: `Page({ data: { cond: true } })`,
        template: `<view id="a" class="{{['alpha', cond ? 'beta' : '']}}">a</view>`
      }
    });
    expect(await classesOf('a')).toEqual(expect.arrayContaining(['alpha', 'beta']));
    await page.evaluate(() => (window as any).getCurrentPages()[0].setData({ cond: false }));
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    const after = await classesOf('a');
    expect(after).toContain('alpha');
    expect(after).not.toContain('beta');
    await page.close();
  });
});
