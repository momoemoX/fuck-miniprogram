import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { createProject } from '../helpers';

const compiler = path.resolve('tools/build/dist/build.js');
const projects: string[] = [];
afterAll(() => {
  for (const project of projects) fs.rmSync(project, { recursive: true, force: true });
});

function compile(files: Record<string, string | object>): { dir: string; modules: string; templates: string } {
  const project = createProject(files);
  projects.push(project);
  const output = path.join(project, 'output');
  execFileSync(process.execPath, [compiler, project, output], { stdio: 'pipe' });
  return {
    dir: output,
    modules: fs.readFileSync(path.join(output, 'modules.js'), 'utf8'),
    templates: fs.readFileSync(path.join(output, 'templates.js'), 'utf8')
  };
}

describe.skipIf(!fs.existsSync(compiler))('业务 JS 模块编译', () => {
  it('把 ES Module 降级成 require / exports', () => {
    const { modules } = compile({
      'app.json': { pages: ['pages/index/index'] },
      'app.js': 'export default App({ onLaunch() {} });',
      'utils/format.js': [
        'export const suffix = "!";',
        'export default function greet(name) { return "hi " + name + suffix; }'
      ].join('\n'),
      'pages/index/index.js': [
        'import greet, { suffix } from "../../utils/format";',
        'Page({ data: { text: greet("esm") + suffix } });'
      ].join('\n'),
      'pages/index/index.wxml': '<text>{{text}}</text>'
    });

    // 产物里不能残留 ESM 语法，否则整段 modules.js 解析失败
    expect(modules).not.toMatch(/^\s*import\s/m);
    expect(modules).not.toMatch(/^\s*export\s/m);
    expect(modules).toContain('require("../../utils/format")');
    expect(modules).toContain('exports.default = greet');
  });

  it('纯 CommonJS 模块保持原文', () => {
    const source = 'const a = 1;\nmodule.exports = { a };\n';
    const { modules } = compile({
      'app.json': { pages: ['pages/index/index'] },
      'app.js': 'App({})',
      'utils/plain.js': source,
      'pages/index/index.js': 'Page({ data: { a: require("../../utils/plain").a } });',
      'pages/index/index.wxml': '<text>{{a}}</text>'
    });
    expect(modules).toContain(source.trim());
    expect(modules).not.toContain('Object.defineProperty(exports, "__esModule"');
  });

  it('把 require 到的 JSON 注册成模块', () => {
    const { modules } = compile({
      'app.json': { pages: ['pages/index/index'] },
      'app.js': 'App({})',
      'data/list.json': { items: ['a', 'b'] },
      'pages/index/index.js': 'Page({ data: { list: require("../../data/list.json") } });',
      'pages/index/index.wxml': '<text>{{list.items[0]}}</text>'
    });
    expect(modules).toContain('__FMP__.module("data/list.json"');
    expect(modules).toContain('module.exports = {"items":["a","b"]}');
  });

  it('usingComponents 支持不带 ./ 的相对路径，并拷贝字体资源', () => {
    const { dir, templates } = compile({
      'app.json': { pages: ['pages/index/index'] },
      'app.js': 'App({})',
      'pages/index/index.json': { usingComponents: { 'my-card': 'components/my-card/index' } },
      'pages/index/index.js': 'Page({})',
      'pages/index/index.wxml': '<my-card />',
      'pages/index/components/my-card/index.wxml': '<view>card</view>',
      'pages/index/components/my-card/index.js': 'Component({})',
      'assets/iconfont.ttf': 'font-bytes',
      'assets/clip.mp4': 'video-bytes'
    });
    expect(templates).toContain('"pages/index/components/my-card/index"');
    expect(fs.readFileSync(path.join(dir, 'assets/iconfont.ttf'), 'utf8')).toBe('font-bytes');
    expect(fs.readFileSync(path.join(dir, 'assets/clip.mp4'), 'utf8')).toBe('video-bytes');
  });

  it('按 themeLocation 展开 window / tabBar 里的 @token', () => {
    const { dir } = compile({
      'app.json': {
        pages: ['pages/index/index'],
        themeLocation: 'demo.theme.json',
        darkmode: true,
        window: { navigationBarBackgroundColor: '@navBg', navigationBarTitleText: 'Demo' },
        tabBar: {
          color: '@tabColor',
          list: [{ pagePath: 'pages/index/index', text: '首页', iconPath: '@homeIcon' }]
        }
      },
      'demo.theme.json': {
        light: { navBg: '#f7f7f7', tabColor: '#7a7e83', homeIcon: 'image/home.png' },
        dark: { navBg: '#1f1f1f', tabColor: '#ffffff', homeIcon: 'image/home-dark.png' }
      },
      'app.js': 'App({})',
      'pages/index/index.js': 'Page({})',
      'pages/index/index.wxml': '<view>home</view>',
      'image/home.png': 'png'
    });
    const boot = fs.readFileSync(path.join(dir, 'boot.js'), 'utf8');
    expect(boot).toContain('"navigationBarBackgroundColor":"#f7f7f7"');
    expect(boot).toContain('"color":"#7a7e83"');
    expect(boot).toContain('"iconPath":"image/home.png"');
  });

  it('未定义的同名变量原样保留，不当成主题变量', () => {
    const { dir } = compile({
      'app.json': {
        pages: ['pages/index/index'],
        themeLocation: 'theme.json',
        tabBar: {
          color: '#333',
          list: [{ pagePath: 'pages/index/index', text: '首页', iconPath: '@scope/icon.png' }]
        }
      },
      'theme.json': { light: { brand: '#07c160' } },
      'app.js': 'App({})',
      'pages/index/index.js': 'Page({})',
      'pages/index/index.wxml': '<view>home</view>'
    });
    const boot = fs.readFileSync(path.join(dir, 'boot.js'), 'utf8');
    expect(boot).toContain('"iconPath":"@scope/icon.png"');
  });

  it('单个组件缺失只警告，不中断整个构建', () => {
    const { templates } = compile({
      'app.json': { pages: ['pages/index/index'] },
      'app.js': 'App({})',
      'pages/index/index.json': { usingComponents: { ghost: 'components/ghost/index' } },
      'pages/index/index.js': 'Page({})',
      'pages/index/index.wxml': '<ghost /><view class="ok">ok</view>'
    });
    // 缺失的组件按未知标签渲染，页面其余部分照常编译
    expect(templates).toContain('"ghost"');
    expect(templates).toContain('"ok"');
  });
});
