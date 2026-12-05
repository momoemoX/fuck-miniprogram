import { buildSync } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { generate } from '../../packages/engine/src/compiler/codegen';
import { parse } from '../../packages/engine/src/compiler/parser';
import { launchBrowser, openRuntime, type Fixture } from '../browser';

/**
 * 和 tests/browser.ts 的 openRuntime 同一种装配方式，但刷新后要重新注入运行时，
 * 所以这里自己维护路由和启动；分包脚本按路径从 packages 里取。
 */
interface App {
  fixtures: Record<string, Fixture>;
  config?: Record<string, any>;
  boot?: Record<string, any>;
  packages?: Record<string, Record<string, Fixture>>;
}

const ORIGIN = 'http://localhost:9876/';
let bundle: string | null = null;
let browser: Browser;
let page: Page;

function runtimeBundle() {
  return (bundle ??= buildSync({
    entryPoints: ['packages/engine/src/runtime/index.ts'], bundle: true, write: false,
    format: 'iife', globalName: '__FMP__', platform: 'browser', loader: { '.css': 'text' }
  }).outputFiles[0].text);
}

function moduleScript(fixtures: Record<string, Fixture>) {
  return Object.entries(fixtures)
    .map(([id, fixture]) =>
      `__FMP__.module(${JSON.stringify(id)}, function(require,module,exports){${fixture.definition}\n});\n` +
      (fixture.template === undefined ? '' : generate(id, parse(fixture.template), fixture.options)))
    .join('\n');
}

async function start(target: Page, app: App) {
  await target.addScriptTag({ content: runtimeBundle() });
  await target.addScriptTag({ content: moduleScript(app.fixtures) });
  await target.evaluate(
    ([config, options]) =>
      (window as any).__FMP__.boot({ history: true, ...options, config: { pages: ['pages/home/index'], ...config } }),
    [app.config ?? {}, app.boot ?? {}] as const
  );
  await target.waitForFunction(() => (window as any).__FMP__.currentPage());
  await target.evaluate(() => ((window as any).__baseLength ??= history.length));
  await target.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
}

async function open(app: App, url = ORIGIN) {
  const next = await browser.newPage();
  await next.route('**/*', route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const pkg = app.packages?.[path];
    if (pkg) return route.fulfill({ contentType: 'text/javascript', body: moduleScript(pkg) });
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' });
  });
  await next.goto(url);
  await start(next, app);
  return next;
}

async function reload(app: App) {
  await page.reload();
  await start(page, app);
}

function traced(route: string) {
  return `Page({
    onLoad:function(q){(window.__trace=window.__trace||[]).push('load:${route}:'+JSON.stringify(q))},
    onShow:function(){window.__trace.push('show:${route}')},
    onHide:function(){window.__trace.push('hide:${route}')},
    onUnload:function(){window.__trace.push('unload:${route}')}
  })`;
}

const pages = ['pages/home/index', 'pages/a/index', 'pages/b/index', 'pages/c/index'];
const basic: App = {
  fixtures: Object.fromEntries(pages.map(route => [route, { definition: traced(route), template: '<view/>' }])),
  config: { pages }
};

const routes = () => page.evaluate(() => (window as any).getCurrentPages().map((p: any) => p.route));
const trace = () => page.evaluate(() => (window as any).__trace.splice(0));
const hashIs = (hash: string) => page.waitForFunction(expected => location.hash === expected, hash);
const call = (method: string, options: Record<string, any>) =>
  page.evaluate(([name, value]) => (window as any).wx[name](value), [method, options] as const);
/** 新开的标签页里 about:blank 也占一条，比较相对启动时的增量 */
const added = () => page.evaluate(() => history.length - (window as any).__baseLength);
const idle = () => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 150)));

beforeAll(async () => {
  browser = await launchBrowser();
});
afterEach(async () => {
  await page?.close();
});
afterAll(async () => {
  await browser?.close();
});

describe('页面栈与浏览器 history', () => {
  it('没有 hash 启动时不改 URL；navigateTo 把栈顶写进 hash', async () => {
    page = await open(basic);
    expect(await page.evaluate(() => [location.hash, history.state])).toEqual(['', null]);
    await call('navigateTo', { url: '/pages/a/index?id=7&tag=x' });
    await hashIs('#/pages/a/index?id=7&tag=x');
    expect(await added()).toBe(1);
  });

  it('刷新只恢复首页和最近页（homePageAndLatestPage），被覆盖的中间页不再 onLoad', async () => {
    page = await open(basic);
    await call('navigateTo', { url: '/pages/a/index?id=1' });
    await call('navigateTo', { url: '/pages/b/index?id=2' });
    await hashIs('#/pages/b/index?id=2');
    await reload(basic);
    expect(await routes()).toEqual(['pages/home/index', 'pages/b/index']);
    expect(await page.evaluate(() => (window as any).getCurrentPages().map((p: any) => p.options))).toEqual([{}, { id: '2' }]);
    expect(await trace()).toEqual([
      'load:pages/home/index:{}', 'show:pages/home/index', 'hide:pages/home/index',
      'load:pages/b/index:{"id":"2"}', 'show:pages/b/index'
    ]);
    // 运行时后退回到首页：只换当前条目，不触发整页加载，也不会重新加载中间页 a
    await call('navigateBack', {});
    await page.waitForFunction(() => (window as any).getCurrentPages().length === 1);
    expect(await routes()).toEqual(['pages/home/index']);
    expect(await trace()).toEqual(['unload:pages/b/index', 'show:pages/home/index']);
  });

  it('最近页就是首页时只恢复一层并保留它的 query', async () => {
    page = await open(basic);
    await call('navigateTo', { url: '/pages/a/index' });
    await call('reLaunch', { url: '/pages/home/index?x=1' });
    await hashIs('#/pages/home/index?x=1');
    await reload(basic);
    expect(await routes()).toEqual(['pages/home/index']);
    expect(await page.evaluate(() => (window as any).getCurrentPages()[0].options)).toEqual({ x: '1' });
  });

  it('最近页是 tab 页时不能叠在首页之上，只恢复该 tab 页', async () => {
    const tabs: App = {
      ...basic,
      config: { pages, tabBar: { list: [{ pagePath: 'pages/home/index', text: 'home' }, { pagePath: 'pages/c/index', text: 'c' }] } }
    };
    page = await open(tabs);
    await page.evaluate(() => {
      const stack = [
        { route: 'pages/home/index', query: {}, key: 'k0' },
        { route: 'pages/a/index', query: {}, key: 'k1' },
        { route: 'pages/c/index', query: {}, key: 'k2' }
      ];
      history.replaceState({ __fmp_history__: { doc: 'old', depth: 0, stack } }, '', '#/pages/c/index');
    });
    await reload(tabs);
    expect(await routes()).toEqual(['pages/c/index']);
    expect(await trace()).not.toContain('load:pages/a/index:{}');
  });

  it('刷新后浏览器后退到旧条目，同样只重建首页和该条目的最近页', async () => {
    page = await open(basic);
    await call('navigateTo', { url: '/pages/a/index?id=1' });
    await call('navigateTo', { url: '/pages/b/index?id=2' });
    await call('navigateTo', { url: '/pages/c/index?id=3' });
    await hashIs('#/pages/c/index?id=3');
    await reload(basic);
    expect(await routes()).toEqual(['pages/home/index', 'pages/c/index']);
    // 旧条目属于刷新前的文档：后退会整页加载，再按该条目的记录恢复
    await page.goBack();
    await start(page, basic);
    expect(await routes()).toEqual(['pages/home/index', 'pages/b/index']);
    expect(await trace()).not.toContain('load:pages/a/index:{"id":"1"}');
  });

  it('浏览器后退映射到 navigateBack，前进重新进入，两边不会互相触发', async () => {
    page = await open(basic);
    await call('navigateTo', { url: '/pages/a/index?id=1' });
    await call('navigateTo', { url: '/pages/b/index?id=2' });
    await hashIs('#/pages/b/index?id=2');
    await page.evaluate(() => {
      (window as any).__routes = 0;
      (window as any).wx.onAppRoute(() => (window as any).__routes++);
      (window as any).__trace.length = 0;
    });
    await page.goBack();
    await hashIs('#/pages/a/index?id=1');
    await idle();
    expect(await routes()).toEqual(['pages/home/index', 'pages/a/index']);
    expect(await trace()).toEqual(['unload:pages/b/index', 'show:pages/a/index']);
    await page.goForward();
    await page.waitForFunction(() => (window as any).getCurrentPages().length === 3);
    await idle();
    expect(await trace()).toEqual(['hide:pages/a/index', 'load:pages/b/index:{"id":"2"}', 'show:pages/b/index']);
    expect(await page.evaluate(() => [(window as any).__routes, location.hash])).toEqual([2, '#/pages/b/index?id=2']);
    expect(await added()).toBe(2);
  });

  it('navigateBack 的 delta>1 让浏览器同步后退同样的层数', async () => {
    page = await open(basic);
    await call('navigateTo', { url: '/pages/a/index' });
    await call('navigateTo', { url: '/pages/b/index' });
    await call('navigateTo', { url: '/pages/c/index' });
    await hashIs('#/pages/c/index');
    await call('navigateBack', { delta: 2 });
    await hashIs('#/pages/a/index');
    await idle();
    expect(await routes()).toEqual(['pages/home/index', 'pages/a/index']);
    // 后退留下的前进条目就是刚关掉的页面
    await page.goForward();
    await page.waitForFunction(() => (window as any).getCurrentPages().length === 3);
    expect(await routes()).toEqual(['pages/home/index', 'pages/a/index', 'pages/b/index']);
    await page.goBack();
    await page.goBack();
    await page.waitForFunction(() => (window as any).getCurrentPages().length === 1);
    expect(await page.evaluate(() => [location.hash, history.state])).toEqual(['', null]);
  });

  it('redirectTo 替换当前条目，reLaunch 先退回栈底条目再替换', async () => {
    page = await open(basic);
    await call('navigateTo', { url: '/pages/a/index' });
    await call('redirectTo', { url: '/pages/b/index?r=1' });
    await hashIs('#/pages/b/index?r=1');
    expect(await added()).toBe(1);
    await call('navigateTo', { url: '/pages/c/index' });
    await hashIs('#/pages/c/index');
    await call('reLaunch', { url: '/pages/a/index?fresh=1' });
    await hashIs('#/pages/a/index?fresh=1');
    expect(await page.evaluate(() => history.state.__fmp_history__.depth)).toBe(0);
    expect(await routes()).toEqual(['pages/a/index']);
  });

  it('switchTab 不新增条目；回到 reLaunch 之前的条目时 tab 页复用缓存实例', async () => {
    const tabs: App = {
      ...basic,
      config: { pages, tabBar: { list: [{ pagePath: 'pages/home/index', text: 'home' }, { pagePath: 'pages/c/index', text: 'c' }] } }
    };
    page = await open(tabs);
    await call('navigateTo', { url: '/pages/a/index' });
    await hashIs('#/pages/a/index');
    await call('switchTab', { url: '/pages/c/index' });
    await hashIs('#/pages/c/index');
    expect(await added()).toBe(1);
    await trace();
    // 前进条目是 [home, a]：home 从 tab 缓存恢复（不再 onLoad），a 重新进入
    await page.goForward();
    await page.waitForFunction(() => (window as any).getCurrentPages().length === 2);
    expect(await routes()).toEqual(['pages/home/index', 'pages/a/index']);
    const lifecycle = await trace();
    expect(lifecycle).not.toContain('load:pages/home/index:{}');
    expect(lifecycle).toContain('load:pages/a/index:{}');
  });

  it('URL hash 作为入口页（含 query 与启动参数），不存在的页面派发 onPageNotFound 后回到入口', async () => {
    page = await open(basic, `${ORIGIN}#/pages/b/index?from=share`);
    expect(await routes()).toEqual(['pages/b/index']);
    expect(await page.evaluate(() => {
      const launch = (window as any).wx.getLaunchOptionsSync();
      return [launch.path, launch.query, history.state.__fmp_history__.stack.length];
    })).toEqual(['pages/b/index', { from: 'share' }, 1]);
    await page.close();

    const app: App = { ...basic, fixtures: { ...basic.fixtures, app: { definition: `App({onPageNotFound:function(e){window.__notFound=e}})` } } };
    page = await open(app, `${ORIGIN}#/pages/missing/index?x=1`);
    expect(await routes()).toEqual(['pages/home/index']);
    expect(await page.evaluate(() => (window as any).__notFound)).toEqual({ path: 'pages/missing/index', query: { x: '1' }, isEntryPage: true });
    await hashIs('#/pages/home/index');
  });

  it('超过 10 层的记录刷新后也只恢复首页和最近页', async () => {
    page = await open(basic);
    await page.evaluate(() => {
      const stack = Array.from({ length: 12 }, (_, i) => ({ route: i ? 'pages/a/index' : 'pages/home/index', query: { n: String(i) }, key: `k${i}` }));
      history.replaceState({ __fmp_history__: { doc: 'old', depth: 0, stack } }, '', '#/pages/a/index?n=11');
    });
    await reload(basic);
    const options = await page.evaluate(() => (window as any).getCurrentPages().map((p: any) => [p.route, p.options.n ?? null]));
    expect(options).toEqual([['pages/home/index', null], ['pages/a/index', '11']]);
  });

  it('分包页面异步加载后才写 URL，刷新时等分包加载完再恢复', async () => {
    const app: App = {
      fixtures: { 'pages/home/index': { definition: traced('pages/home/index'), template: '<view/>' } },
      config: { pages: ['pages/home/index', 'pack/page'], subpackages: [{ root: 'pack', pages: ['page'], script: 'pack/__fmp_package__.js' }] },
      packages: { 'pack/__fmp_package__.js': { 'pack/page': { definition: traced('pack/page'), template: '<view/>' } } }
    };
    page = await open(app);
    await page.evaluate(() => (window as any).wx.navigateTo({ url: '/pack/page?q=1' }));
    await hashIs('#/pack/page?q=1');
    await reload(app);
    await page.waitForFunction(() => (window as any).getCurrentPages().length === 2);
    expect(await routes()).toEqual(['pages/home/index', 'pack/page']);
  });

  it('restartMiniProgram 清掉页面栈记录和 hash，重启后从入口冷启动', async () => {
    page = await open(basic);
    await call('navigateTo', { url: '/pages/a/index' });
    await hashIs('#/pages/a/index');
    await call('restartMiniProgram', {});
    await page.waitForFunction(() => (window as any).getCurrentPages().length === 1);
    expect(await page.evaluate(() => [location.hash, history.state])).toEqual(['', null]);
    await reload(basic);
    expect(await routes()).toEqual(['pages/home/index']);
  });

  it('history:false 与缺省的直接 boot 都不碰 URL', async () => {
    page = await open({ ...basic, boot: { history: false }, config: { pages, history: true } });
    await call('navigateTo', { url: '/pages/a/index' });
    await idle();
    expect(await page.evaluate(() => location.hash)).toBe('');
    expect(await added()).toBe(0);
    await page.close();

    page = await openRuntime(browser, basic.fixtures, { pages });
    const before = await page.evaluate(() => history.length);
    await call('navigateTo', { url: '/pages/a/index' });
    await idle();
    expect(await page.evaluate(() => [location.hash, history.length])).toEqual(['', before]);
  });
});
