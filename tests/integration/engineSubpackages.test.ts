import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { launchBrowser } from '../browser';
import { createProject } from '../helpers';

const compiler = path.resolve('tools/build/dist/build.js');
const projects: string[] = [];
let browser: Browser | undefined;
let page: Page | undefined;

beforeAll(async () => {
  if (fs.existsSync(compiler)) browser = await launchBrowser();
});
afterEach(async () => {
  await page?.close();
  page = undefined;
});
afterAll(async () => {
  await browser?.close();
  for (const project of projects) fs.rmSync(project, { recursive: true, force: true });
});

function compile(files: Record<string, string | object>): string {
  const project = createProject(files);
  projects.push(project);
  const output = path.join(project, 'output');
  execFileSync(process.execPath, [compiler, project, output], { stdio: 'pipe' });
  return output;
}

function bootConfig(dir: string): any {
  const text = fs.readFileSync(path.join(dir, 'boot.js'), 'utf8');
  return JSON.parse(text.slice(text.indexOf('{ config: ') + 10, text.lastIndexOf('});')));
}

/** 把若干个产物目录挂到同一个源的不同子路径下，记录每个请求 */
async function serve(apps: Record<string, string>, requests: string[] = []): Promise<Page> {
  const next = await browser!.newPage();
  next.on('pageerror', error => requests.push(`pageerror:${error.message}`));
  await next.route('http://fmp.test/**', route => {
    const url = new URL(route.request().url());
    requests.push(url.pathname);
    const [, app, ...rest] = decodeURIComponent(url.pathname).split('/');
    const dir = apps[app];
    const file = dir && path.join(dir, rest.join('/') || 'index.html');
    if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return route.fulfill({ status: 404, body: 'not found' });
    const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html';
    return route.fulfill({ contentType: `${type}; charset=utf-8`, body: fs.readFileSync(file) });
  });
  return next;
}

async function open(target: Page, url: string) {
  await target.goto(url);
  await target.waitForFunction(() => (window as any).__FMP__?.currentPage?.());
}

const SUBPACKAGE_PROJECT = {
  'project.config.json': { appid: 'wx1234567890abcdef' },
  'app.json': {
    pages: ['pages/home/index'],
    subPackages: [
      { root: 'shop', name: 'store', pages: ['list/index'] },
      { root: 'extra', pages: ['detail/index'] }
    ],
    preloadRule: {}
  },
  'app.js': 'App({ globalData: { boot: [] } })',
  'pages/home/index.js': 'Page({})',
  'pages/home/index.wxml': '<view id="home">home</view>',
  'pages/home/index.wxss': '.home-rule { color: red; }',
  'components/shared/index.wxml': '<text>shared</text>',
  'components/shared/index.js': 'Component({})',
  'shop/list/index.json': { usingComponents: { badge: '../badge/index', shared: '/components/shared/index' } },
  'shop/list/index.js': [
    'const price = require("../utils/price");',
    'getApp().globalData.boot.push("shop-page");',
    'Page({ data: { label: price.format(42) } });'
  ].join('\n'),
  'shop/list/index.wxml': '<view class="shop-title" id="title">{{label}}</view><badge /><shared />',
  'shop/list/index.wxss': '.shop-title { color: rgb(0, 128, 0); }',
  'shop/badge/index.wxml': '<text>badge</text>',
  'shop/badge/index.js': 'Component({})',
  'shop/utils/price.js': 'module.exports = { format: n => "¥" + n };',
  'shop/async-mod.js': 'getApp().globalData.boot.push("async-mod"); module.exports = { tag: "shop-async" };',
  'extra/detail/index.js': 'Page({})',
  'extra/detail/index.wxml': '<view id="detail">detail</view>'
};

describe.skipIf(!fs.existsSync(compiler))('分包按需拆包', () => {
  it('分包代码与样式输出到各自目录，主包产物不含分包内容', () => {
    const dir = compile(SUBPACKAGE_PROJECT);
    const modules = fs.readFileSync(path.join(dir, 'modules.js'), 'utf8');
    const templates = fs.readFileSync(path.join(dir, 'templates.js'), 'utf8');
    const css = fs.readFileSync(path.join(dir, 'app.css'), 'utf8');
    const shopScript = fs.readFileSync(path.join(dir, 'shop/__fmp_package__.js'), 'utf8');
    const shopStyle = fs.readFileSync(path.join(dir, 'shop/__fmp_package__.css'), 'utf8');

    // 主包：自己的页面 + 被分包引用的主包组件
    expect(templates).toContain('"pages/home/index"');
    expect(templates).toContain('"components/shared/index"');
    expect(templates).not.toContain('"shop/');
    expect(modules).not.toContain('"shop/');
    expect(css).toContain('home-rule');
    expect(css).not.toContain('shop-title');

    expect(shopScript).toContain('__FMP__.define("shop/list/index"');
    expect(shopScript).toContain('__FMP__.define("shop/badge/index"');
    expect(shopScript).toContain('__FMP__.module("shop/utils/price"');
    expect(shopScript).toContain('__FMP__.module("shop/async-mod"');
    expect(shopScript).not.toContain('__FMP__.define("components/shared/index"');
    expect(shopStyle).toContain('shop-title');
    // 没有样式的分包不产出空 css
    expect(fs.existsSync(path.join(dir, 'extra/__fmp_package__.js'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'extra/__fmp_package__.css'))).toBe(false);

    const config = bootConfig(dir);
    expect(config.subpackages).toEqual([
      { root: 'shop', name: 'store', pages: ['list/index'], independent: false, script: 'shop/__fmp_package__.js', style: 'shop/__fmp_package__.css' },
      { root: 'extra', pages: ['detail/index'], independent: false, script: 'extra/__fmp_package__.js' }
    ]);
  });

  it.skipIf(!fs.existsSync(compiler))('进入分包页面时才请求分包脚本，样式与模块随之生效', async () => {
    const dir = compile(SUBPACKAGE_PROJECT);
    const requests: string[] = [];
    page = await serve({ app: dir }, requests);
    await open(page, 'http://fmp.test/app/index.html');
    expect(requests.some(url => url.includes('__fmp_package__'))).toBe(false);

    const result = await page.evaluate(async () => {
      const w = window as any;
      const res = await w.wx.navigateTo({ url: '/shop/list/index' });
      const current = w.__FMP__.currentPage();
      const title = document.querySelector('fmp-page:not([hidden]) #title') as HTMLElement;
      return {
        errMsg: res.errMsg,
        hasChannel: !!res.eventChannel,
        route: current.route,
        label: current.data.label,
        color: getComputedStyle(title).color,
        boot: w.getApp().globalData.boot.slice()
      };
    });
    expect(result).toEqual({
      errMsg: 'navigateTo:ok',
      hasChannel: true,
      route: 'shop/list/index',
      label: '¥42',
      color: 'rgb(0, 128, 0)',
      boot: ['shop-page']
    });
    expect(requests).toContain('/app/shop/__fmp_package__.js');
    expect(requests).toContain('/app/shop/__fmp_package__.css');
    // 别的分包仍未加载
    expect(requests.some(url => url.includes('/extra/'))).toBe(false);
    expect(requests.filter(url => url.startsWith('pageerror'))).toEqual([]);
  });

  it.skipIf(!fs.existsSync(compiler))('require.async 跨分包先加载分包；preDownloadSubpackage 只下载不执行页面', async () => {
    const dir = compile(SUBPACKAGE_PROJECT);
    const requests: string[] = [];
    page = await serve({ app: dir }, requests);
    await open(page, 'http://fmp.test/app/index.html');

    const result = await page.evaluate(async () => {
      const w = window as any;
      const mod = await w.require.async('shop/async-mod.js');
      const afterAsync = w.getApp().globalData.boot.slice();
      const pre = await w.wx.preDownloadSubpackage({ name: 'extra' });
      const byName = await w.wx.preDownloadSubpackage({ name: 'store' });
      let missing = '';
      try {
        await w.wx.preDownloadSubpackage({ name: 'nope' });
      } catch (error: any) {
        missing = error.errMsg;
      }
      return { tag: mod.tag, afterAsync, pre: pre.errMsg, byName: byName.errMsg, missing, stack: w.getCurrentPages().length };
    });
    expect(result).toEqual({
      tag: 'shop-async',
      afterAsync: ['async-mod'],
      pre: 'preDownloadSubpackage:ok',
      byName: 'preDownloadSubpackage:ok',
      missing: 'preDownloadSubpackage:fail module not found',
      stack: 1
    });
    expect(requests).toContain('/app/extra/__fmp_package__.js');
    // 同一个分包只请求一次
    expect(requests.filter(url => url === '/app/shop/__fmp_package__.js')).toHaveLength(1);

    // 已预下载的分包：导航同步完成，页面逻辑此时才执行
    const detail = await page.evaluate(async () => {
      const w = window as any;
      await w.wx.navigateTo({ url: '/extra/detail/index' });
      return w.__FMP__.currentPage().route;
    });
    expect(detail).toBe('extra/detail/index');
  });

  it.skipIf(!fs.existsSync(compiler))('分包脚本加载失败：navigateTo 失败、派发 onLazyLoadError，页面栈不变', async () => {
    const dir = compile(SUBPACKAGE_PROJECT);
    fs.rmSync(path.join(dir, 'extra/__fmp_package__.js'));
    page = await serve({ app: dir });
    await open(page, 'http://fmp.test/app/index.html');
    const result = await page.evaluate(async () => {
      const w = window as any;
      const events: any[] = [];
      w.wx.onLazyLoadError((res: any) => events.push(res));
      let errMsg = '';
      try {
        await w.wx.navigateTo({ url: '/extra/detail/index' });
      } catch (error: any) {
        errMsg = error.errMsg;
      }
      return { errMsg, events, stack: w.getCurrentPages().map((p: any) => p.route) };
    });
    expect(result.errMsg).toMatch(/^navigateTo:fail /);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({ type: 'subpackage', subpackage: ['extra'] });
    expect(result.stack).toEqual(['pages/home/index']);
  });

  it.skipIf(!fs.existsSync(compiler))('preloadRule 在进入页面后预下载声明的分包', async () => {
    const dir = compile({
      ...SUBPACKAGE_PROJECT,
      'app.json': { ...SUBPACKAGE_PROJECT['app.json'], preloadRule: { 'pages/home/index': { network: 'all', packages: ['store'] } } }
    });
    const requests: string[] = [];
    page = await serve({ app: dir }, requests);
    await open(page, 'http://fmp.test/app/index.html');
    await page.waitForFunction(() => !!document.querySelector('script[src$="shop/__fmp_package__.js"]'));
    expect(requests.some(url => url.includes('/extra/'))).toBe(false);
    // 预下载不执行页面逻辑
    expect(await page.evaluate(() => (window as any).getApp().globalData.boot)).toEqual([]);
  });

  it.skipIf(!fs.existsSync(compiler))('入口页在分包里时先加载分包再启动', async () => {
    const dir = compile({
      ...SUBPACKAGE_PROJECT,
      'app.json': { ...SUBPACKAGE_PROJECT['app.json'], entryPagePath: 'shop/list/index' }
    });
    page = await serve({ app: dir });
    await open(page, 'http://fmp.test/app/index.html');
    expect(await page.evaluate(() => (window as any).__FMP__.currentPage().data.label)).toBe('¥42');
  });
});

describe.skipIf(!fs.existsSync(compiler))('TypeScript 源码', () => {
  it('编译 .ts 页面、工具与 app，跳过 .d.ts，.ts 优先于同名 .js', async () => {
    const dir = compile({
      'project.config.json': { appid: 'wxts', miniprogramRoot: 'miniprogram/' },
      'miniprogram/app.json': { pages: ['pages/index/index'] },
      'miniprogram/app.ts': 'interface IAppOption { globalData: { user: string } }\nApp<IAppOption>({ globalData: { user: "ts" } });',
      'typings/index.d.ts': 'interface Unused { a: string }',
      'miniprogram/typings/types.d.ts': 'export interface Item { id: number }',
      'miniprogram/utils/math.ts': [
        'import type { Item } from "../typings/types";',
        'export enum Mode { Sum = 2 }',
        'export const total = (items: Item[]): number => items.reduce((n, item) => n + item.id, 0) * Mode.Sum;'
      ].join('\n'),
      'miniprogram/utils/math.js': 'module.exports = { total: () => -1 };',
      'miniprogram/pages/index/index.ts': [
        'import { total } from "../../utils/math";',
        'const app = getApp<IAppOption>();',
        'Page({ data: { sum: total([{ id: 1 }, { id: 2 }]) as number, user: app.globalData.user as string } });'
      ].join('\n'),
      'miniprogram/pages/index/index.wxml': '<text id="out">{{user}}:{{sum}}</text>'
    });
    const modules = fs.readFileSync(path.join(dir, 'modules.js'), 'utf8');
    expect(modules).toContain('__FMP__.module("utils/math"');
    expect(modules).not.toContain('() => -1');
    expect(modules).not.toContain('typings/');
    expect(modules).not.toMatch(/:\s*Item\[\]/);
    expect(bootConfig(dir).appId).toBe('wxts');

    page = await serve({ app: dir });
    await open(page, 'http://fmp.test/app/index.html');
    expect(await page.evaluate(() => (window as any).__FMP__.currentPage().data)).toMatchObject({ sum: 6, user: 'ts' });
  });

  it('worker 入口与依赖可以是 .ts', () => {
    const dir = compile({
      'app.json': { pages: ['pages/index/index'], workers: 'workers' },
      'app.js': 'App({})',
      'pages/index/index.js': 'Page({ onLoad() { wx.createWorker("workers/index.js"); } })',
      'pages/index/index.wxml': '<view/>',
      'workers/index.ts': 'import { double } from "./util";\nworker.onMessage((n: number) => worker.postMessage(double(n)));',
      'workers/util.ts': 'export const double = (n: number): number => n * 2;'
    });
    const workers = fs.readFileSync(path.join(dir, 'workers.js'), 'utf8');
    expect(workers).toContain('"workers/index.js"');
    expect(workers).toContain('\\"workers/util\\"');
    expect(workers).not.toContain('n: number');
  });
});

describe.skipIf(!fs.existsSync(compiler))('多应用存储隔离', () => {
  const app = (appid: string | undefined, marker: string) => ({
    ...(appid ? { 'project.config.json': { appid } } : {}),
    'app.json': { pages: ['pages/index/index'] },
    'app.js': 'App({})',
    'pages/index/index.js': `Page({ marker: ${JSON.stringify(marker)} })`,
    'pages/index/index.wxml': '<view/>'
  });

  it('同源下不同 appid 的 storage、授权与文件互不可见', async () => {
    const a = compile(app('wxaaaaaaaaaaaaaaaa', 'a'));
    const b = compile(app('wxbbbbbbbbbbbbbbbb', 'b'));
    expect(bootConfig(a).storageNamespace).toBe('wxaaaaaaaaaaaaaaaa');

    page = await serve({ a, b });
    await open(page, 'http://fmp.test/a/index.html');
    const written = await page.evaluate(async () => {
      const w = window as any;
      w.wx.setStorageSync('token', 'secret-a');
      const fs = w.wx.getFileSystemManager();
      fs.writeFileSync(`${w.wx.env.USER_DATA_PATH}/note.txt`, 'from-a', 'utf8');
      await new Promise(resolve => setTimeout(resolve, 100));
      return { info: w.wx.getStorageInfoSync().keys, account: w.wx.getAccountInfoSync().miniProgram.appId };
    });
    expect(written).toEqual({ info: ['token'], account: 'wxaaaaaaaaaaaaaaaa' });

    await open(page, 'http://fmp.test/b/index.html');
    const other = await page.evaluate(async () => {
      const w = window as any;
      await new Promise(resolve => setTimeout(resolve, 100));
      const fs = w.wx.getFileSystemManager();
      let file = 'missing';
      try {
        file = fs.readFileSync(`${w.wx.env.USER_DATA_PATH}/note.txt`, 'utf8');
      } catch {
        /* 预期读不到 */
      }
      const before = w.wx.getStorageSync('token');
      w.wx.setStorageSync('token', 'secret-b');
      w.wx.clearStorageSync();
      return { before, file, keys: w.wx.getStorageInfoSync().keys, account: w.wx.getAccountInfoSync().miniProgram.appId };
    });
    expect(other).toEqual({ before: '', file: 'missing', keys: [], account: 'wxbbbbbbbbbbbbbbbb' });

    // B 的 clearStorage 不会清掉 A 的数据
    await open(page, 'http://fmp.test/a/index.html');
    const back = await page.evaluate(async () => {
      const w = window as any;
      await new Promise(resolve => setTimeout(resolve, 100));
      return { token: w.wx.getStorageSync('token'), file: w.wx.getFileSystemManager().readFileSync(`${w.wx.env.USER_DATA_PATH}/note.txt`, 'utf8') };
    });
    expect(back).toEqual({ token: 'secret-a', file: 'from-a' });
  });

  it('游客 appid 的不同项目按项目目录区分命名空间', async () => {
    const a = compile(app('touristappid', 'a'));
    const b = compile(app(undefined, 'b'));
    const nsA = bootConfig(a).storageNamespace;
    const nsB = bootConfig(b).storageNamespace;
    expect(nsA).toMatch(/^tourist-[0-9a-f]{12}$/);
    expect(nsB).toMatch(/^tourist-[0-9a-f]{12}$/);
    expect(nsA).not.toBe(nsB);
    // 重复构建命名空间稳定，刷新后数据还在
    execFileSync(process.execPath, [compiler, path.dirname(a), a], { stdio: 'pipe' });
    expect(bootConfig(a).storageNamespace).toBe(nsA);

    page = await serve({ a, b });
    await open(page, 'http://fmp.test/a/index.html');
    await page.evaluate(() => (window as any).wx.setStorageSync('k', 'from-a'));
    await open(page, 'http://fmp.test/b/index.html');
    expect(await page.evaluate(() => (window as any).wx.getStorageSync('k'))).toBe('');
    await open(page, 'http://fmp.test/a/index.html');
    expect(await page.evaluate(() => (window as any).wx.getStorageSync('k'))).toBe('from-a');
  });
});
