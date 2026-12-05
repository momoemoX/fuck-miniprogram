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

function project(files: Record<string, string | object>): string {
  const dir = createProject(files);
  projects.push(dir);
  return dir;
}

function build(dir: string): string {
  const output = path.join(dir, 'output');
  execFileSync(process.execPath, [compiler, dir, output], { stdio: 'pipe' });
  return output;
}

function buildNpm(dir: string): string {
  return execFileSync(process.execPath, [compiler, '--npm', dir], { encoding: 'utf8' });
}

function bootConfig(output: string): any {
  const text = fs.readFileSync(path.join(output, 'boot.js'), 'utf8');
  return JSON.parse(text.slice(text.indexOf('{ config: ') + 10, text.lastIndexOf('});')));
}

async function open(output: string): Promise<Page> {
  const next = await browser!.newPage();
  await next.route('http://fmp.test/**', route => {
    const url = new URL(route.request().url());
    const file = path.join(output, decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html');
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return route.fulfill({ status: 404, body: '' });
    const type = file.endsWith('.js')
      ? 'text/javascript'
      : file.endsWith('.css')
        ? 'text/css'
        : file.endsWith('.json')
          ? 'application/json'
          : 'text/html';
    return route.fulfill({ status: 200, contentType: type, body: fs.readFileSync(file) });
  });
  await next.goto('http://fmp.test/');
  await next.waitForFunction(() => (window as any).__FMP__?.currentPage?.());
  return next;
}

const text = (id: string) => page!.evaluate(selector => document.querySelector(selector)?.textContent ?? '', id);

describe.skipIf(!fs.existsSync(compiler))('项目源码约定', () => {
  it('tsconfig 的 paths 变成 resolveAlias，require 走别名', () => {
    const dir = project({
      'project.config.json': { appid: 'wx0000000000000001' },
      'tsconfig.json': `{
        // 官方 TS 模板的写法
        "compilerOptions": {
          "baseUrl": ".",
          "paths": { "@/*": ["./*"], "@utils": ["./utils/index.ts"] },
        },
      }`,
      'package.json': { name: 'alias-app', dependencies: {} },
      'app.json': { pages: ['pages/index/index'] },
      'app.js': 'App({})',
      'utils/index.ts': 'export const label = "alias-ok";',
      'utils/math.js': 'module.exports = { double: (n) => n * 2 };',
      'pages/index/index.js': [
        'const { label } = require("@utils");',
        'const { double } = require("@/utils/math");',
        'Page({ data: { text: label + ":" + double(4) } });'
      ].join('\n'),
      'pages/index/index.wxml': '<text id="out">{{text}}</text>'
    });
    const output = build(dir);
    const config = bootConfig(output);
    expect(config.resolveAlias).toMatchObject({ '@/*': '*', '@utils': 'utils/index' });
    expect(fs.readFileSync(path.join(output, 'modules.js'), 'utf8')).toContain('__FMP__.module("utils/index"');
  });

  it('theme.json 的 token 在 WXSS 里变成 CSS 变量，dark 段进媒体查询', () => {
    const dir = project({
      'app.json': { pages: ['pages/index/index'], darkmode: true, themeLocation: 'theme.json' },
      'theme.json': { light: { brand: '#07c160', surface: '#ffffff' }, dark: { brand: '#0cc160', surface: '#191919' } },
      'app.js': 'App({})',
      'app.wxss': '.box { color: @brand; background: @surface; }',
      'pages/index/index.js': 'Page({ data: {} });',
      'pages/index/index.wxml': '<view class="box">themed</view>'
    });
    const css = fs.readFileSync(path.join(build(dir), 'app.css'), 'utf8');
    expect(css).toContain(':root{--fmp-theme-brand:#07c160;--fmp-theme-surface:#ffffff}');
    expect(css).toContain('@media (prefers-color-scheme: dark){:root{--fmp-theme-brand:#0cc160;');
    expect(css).toContain('var(--fmp-theme-brand)');
    expect(css).not.toContain('@brand');
  });

  it('theme.json dark 段产出原生 chrome 变体，外观切换与冷启动都生效', async () => {
    const dir = project({
      'app.json': {
        pages: ['pages/index/index'],
        darkmode: true,
        themeLocation: 'theme.json',
        window: { navigationBarBackgroundColor: '@navBg', navigationBarTextStyle: '@navText', navigationBarTitleText: 'T' },
        tabBar: {
          color: '@tabColor',
          selectedColor: '@tabSelected',
          backgroundColor: '@tabBg',
          list: [{ pagePath: 'pages/index/index', text: 'home' }]
        }
      },
      'theme.json': {
        light: { navBg: '#ffffff', navText: 'black', tabColor: '#7a7e83', tabSelected: '#07c160', tabBg: '#f7f7f7', pageBg: '#f6f6f6' },
        dark: { navBg: '#1f1f1f', navText: 'white', tabColor: '#8a8a8a', tabSelected: '#0cc160', tabBg: '#2f2f2f', pageBg: '#111111' }
      },
      'app.js': 'App({})',
      'pages/index/index.json': { backgroundColor: '@pageBg' },
      'pages/index/index.js': 'Page({ data: {} });',
      'pages/index/index.wxml': '<view>dark</view>'
    });
    const output = build(dir);
    const config = bootConfig(output);
    expect(config.windowDark).toMatchObject({ navigationBarBackgroundColor: '#1f1f1f', navigationBarTextStyle: 'white' });
    expect(config.tabBarDark).toMatchObject({ backgroundColor: '#2f2f2f', selectedColor: '#0cc160' });
    expect(config.pageConfigDark['pages/index/index'].backgroundColor).toBe('#111111');

    page = await open(output);
    const chrome = () =>
      page!.evaluate(() => ({
        nav: getComputedStyle(document.querySelector('.fmp-navbar')!).backgroundColor,
        tab: getComputedStyle(document.querySelector('.fmp-tabbar')!).backgroundColor,
        page: getComputedStyle(document.querySelector('fmp-page')!).backgroundColor
      }));
    expect(await chrome()).toEqual({ nav: 'rgb(255, 255, 255)', tab: 'rgb(247, 247, 247)', page: 'rgb(246, 246, 246)' });

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.fmp-navbar')!).backgroundColor === 'rgb(31, 31, 31)');
    expect(await chrome()).toEqual({ nav: 'rgb(31, 31, 31)', tab: 'rgb(47, 47, 47)', page: 'rgb(17, 17, 17)' });

    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.fmp-navbar')!).backgroundColor === 'rgb(255, 255, 255)');
    expect(await chrome()).toEqual({ nav: 'rgb(255, 255, 255)', tab: 'rgb(247, 247, 247)', page: 'rgb(246, 246, 246)' });

    // 暗色冷启动：boot 时就是 dark
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.reload();
    await page.waitForFunction(() => (window as any).__FMP__?.currentPage?.());
    expect(await chrome()).toEqual({ nav: 'rgb(31, 31, 31)', tab: 'rgb(47, 47, 47)', page: 'rgb(17, 17, 17)' });
  });

  it('scss 编译：嵌套、partial 导入、主题 token，且优先于同名 wxss', () => {
    const dir = project({
      'app.json': { pages: ['pages/index/index'], themeLocation: 'theme.json' },
      'theme.json': { light: { brand: '#07c160' } },
      'app.js': 'App({})',
      'app.scss': '.global { padding: 8px; }',
      'styles/_vars.scss': '$w: 100rpx;',
      'pages/index/index.scss': '@import "../../styles/vars";\n.box { color: @brand; width: $w; .inner { font-size: 28rpx; } }',
      'pages/index/index.wxss': '.box { color: red; }',
      'pages/index/index.js': 'Page({ data: {} });',
      'pages/index/index.wxml': '<view class="box"><view class="inner">scss</view></view>'
    });
    const css = fs.readFileSync(path.join(build(dir), 'app.css'), 'utf8');
    expect(css).toContain('.inner');
    expect(css).toContain('var(--fmp-theme-brand)');
    expect(css).toContain('calc(100 * var(--fmp-rpx))');
    expect(css).toContain('calc(28 * var(--fmp-rpx))');
    expect(css).not.toContain('color: red');
    expect(css).not.toContain('@brand');
  });

  it('.sass 缩进语法在浏览器里生效', async () => {
    const dir = project({
      'app.json': { pages: ['pages/index/index'] },
      'app.js': 'App({})',
      'pages/index/index.sass': '.box\n  color: rgb(7, 193, 96)\n  width: 200rpx\n',
      'pages/index/index.js': 'Page({ data: {} });',
      'pages/index/index.wxml': '<view class="box" id="out">sass</view>'
    });
    page = await open(build(dir));
    const color = await page.evaluate(() => getComputedStyle(document.querySelector('#out')!).color);
    expect(color).toBe('rgb(7, 193, 96)');
  });

  it('内部构建器的 --npm 把依赖摊平到 miniprogram_npm，非 index 入口补转发文件', () => {
    const dir = project({
      'app.json': { pages: ['pages/index/index'] },
      'app.js': 'App({})',
      'package.json': { name: 'npm-app', dependencies: { 'demo-pkg': '1.0.0' } },
      'node_modules/demo-pkg/package.json': { name: 'demo-pkg', version: '1.0.0', main: './lib/main.js' },
      'node_modules/demo-pkg/lib/main.js': 'module.exports = () => "pkg-ok";',
      'node_modules/demo-pkg/readme.md': 'ignored',
      'pages/index/index.js': 'Page({ data: {} });',
      'pages/index/index.wxml': '<view/>'
    });
    const summary = buildNpm(dir);
    expect(summary).toContain('1 个 npm 包');
    const copied = path.join(dir, 'miniprogram_npm/demo-pkg');
    expect(fs.readFileSync(path.join(copied, 'lib/main.js'), 'utf8')).toContain('pkg-ok');
    expect(fs.readFileSync(path.join(copied, 'index.js'), 'utf8')).toBe("module.exports = require('./lib/main.js');\n");
    expect(fs.existsSync(path.join(copied, 'readme.md'))).toBe(false);
  });

  it('构建产物里别名与 npm 包都能加载', async () => {
    const dir = project({
      'app.json': { pages: ['pages/index/index'] },
      'app.js': 'App({})',
      'tsconfig.json': { compilerOptions: { paths: { '@/*': ['./*'] } } },
      'package.json': { name: 'mixed-app', dependencies: { 'demo-pkg': '1.0.0' } },
      'node_modules/demo-pkg/package.json': { name: 'demo-pkg', version: '1.0.0', miniprogram: 'dist' },
      'node_modules/demo-pkg/dist/index.js': 'module.exports = { tag: "dist-ok" };',
      'utils/greeting.ts': 'export const greeting = "hello";',
      'pages/index/index.js': [
        'const { greeting } = require("@/utils/greeting");',
        'const demo = require("demo-pkg");',
        'Page({ data: { text: greeting + "/" + demo.tag } });'
      ].join('\n'),
      'pages/index/index.wxml': '<text id="out">{{text}}</text>'
    });
    buildNpm(dir);
    page = await open(build(dir));
    expect(await text('#out')).toBe('hello/dist-ok');
  });
});
