/**
 * 把一个小程序目录编译成静态站点（内部工具，不随引擎发布）
 *
 * 产物：runtime.js（引擎）+ templates.js（主包页面/组件的渲染函数）
 *      + modules.js（主包业务 JS，按模块注册）+ app.css + index.html
 *      + 每个分包一份 `<root>/__fmp_package__.js|.css`，进入分包时才加载
 * 不需要开发服务器也能打开。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generate } from '../../../packages/engine/src/compiler/codegen';
import { compileModule, isTypeScriptFile, requiredJsonFiles, scriptModuleId } from '../../../packages/engine/src/compiler/js';
import { attr, parse, type WxmlNode, type TemplateDefinition, type TemplateMap } from '../../../packages/engine/src/compiler/parser';
import { collectWorkerPaths, workerBundleScript } from '../../../packages/engine/src/compiler/worker';
import { compileWxss, inlineImports, rebaseAssetUrls, scopeWxss } from '../../../packages/engine/src/compiler/wxss';
import { compileWxs } from '../../../packages/engine/src/compiler/wxs';
import { tsconfigAliases } from './tsconfig';
import { buildNpmPackages } from './npm';

const here = path.dirname(fileURLToPath(import.meta.url));
// less / sass 各自几 MB，只有工程里真的用了 .less / .scss 才加载
const requireModule = createRequire(import.meta.url);
let lessModule: typeof import('less') | undefined;
let sassModule: typeof import('sass') | undefined;
const less = () => (lessModule ??= requireModule('less'));
const sass = () => (sassModule ??= requireModule('sass'));
// 引擎产物仍在 packages/engine/dist；内部构建器只负责把项目翻译成静态站点
const engineDist = path.resolve(here, '../../../packages/engine/dist');

function readWxss(file: string, root: string): string {
  const expand = (targetFile: string, visited: Set<string>): string => {
    const key = path.resolve(targetFile);
    if (visited.has(key)) return '';
    const nextVisited = new Set(visited);
    nextVisited.add(key);
    const base = path.relative(root, key).replace(/\\/g, '/');
    const source = rebaseAssetUrls(fs.readFileSync(key, 'utf8'), base);
    return inlineImports(
      source,
      specifier => {
        const target = specifier.startsWith('/')
          ? path.join(root, specifier)
          : path.resolve(path.dirname(key), specifier);
        return expand(target, nextVisited);
      },
      new Set()
    );
  };
  return compileWxss(expand(file, new Set()));
}

/**
 * 与开发者工具一致：有 .less 时用 .less，其余 .less 自动引用根目录的 app.less
 * （reference 方式，只借变量和 mixin，不重复产出 app.less 里的规则）
 */
async function compileLess(file: string, root: string): Promise<string> {
  const dir = path.dirname(file);
  const appLess = path.join(root, 'app.less');
  let source = fs.readFileSync(file, 'utf8');

  if (path.basename(file) !== 'app.less' && fs.existsSync(appLess)) {
    const relative = path.relative(dir, appLess).replace(/\\/g, '/');
    source = `@import (reference) "${relative.startsWith('.') ? relative : `./${relative}`}";\n${source}`;
  }

  const result = await less().render(source, { filename: file, paths: [root, dir] });
  return compileWxss(result.css);
}

/**
 * .scss/.sass 编译成 wxss。主题 `@token` 在编译前换成 CSS 变量（sass 不认识该语法）。
 * 与 less 不同，sass 没有 reference 导入，不自动注入 app.scss——全局变量用 partial
 * （`@use "vars" as *`）共享，否则 app 的规则会重复进每个页面。
 */
async function compileSass(file: string, root: string, theme: Record<string, string>): Promise<string> {
  const source = substituteTheme(fs.readFileSync(file, 'utf8'), theme);
  const result = await sass().compileStringAsync(source, {
    syntax: file.endsWith('.sass') ? 'indented' : 'scss',
    url: pathToFileURL(file),
    loadPaths: [path.dirname(file), root],
    silenceDeprecations: ['import', 'global-builtin', 'color-functions']
  });
  return compileWxss(result.css);
}

async function styleFor(base: string, root: string, theme: Record<string, string> = {}): Promise<string | null> {
  for (const ext of ['.scss', '.sass']) {
    if (fs.existsSync(`${base}${ext}`)) return compileSass(`${base}${ext}`, root, theme);
  }
  if (fs.existsSync(`${base}.less`)) return substituteTheme(await compileLess(`${base}.less`, root), theme);
  if (fs.existsSync(`${base}.wxss`)) return substituteTheme(readWxss(`${base}.wxss`, root), theme);
  return null;
}

function write(file: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/**
 * app.json / 页面 json 里的 `@token` 是主题变量，值来自 `themeLocation`
 * （默认 theme.json）。WXSS 侧以 CSS 变量输出；JSON 侧（原生导航栏、tabBar）
 * 同时产出 light / dark 两份解析结果，运行时按外观切换。
 */
function loadTheme(app: any, root: string): { light: Record<string, string>; dark: Record<string, string> } {
  const location = typeof app.themeLocation === 'string' && app.themeLocation ? app.themeLocation : 'theme.json';
  const file = path.join(root, location);
  if (!fs.existsSync(file)) return { light: {}, dark: {} };
  try {
    const theme = JSON.parse(fs.readFileSync(file, 'utf8'));
    const light = theme.light ?? theme;
    const dark = theme.dark ?? {};
    return {
      light: light && typeof light === 'object' ? light : {},
      dark: dark && typeof dark === 'object' ? dark : {}
    };
  } catch (error) {
    console.warn(`[fmp-engine] 主题文件解析失败：${location}`);
    return { light: {}, dark: {} };
  }
}

// sass 的 @use/@mixin 等 at-rule 同样不能被当成主题变量
const CSS_AT_RULES = new Set([
  'import', 'media', 'keyframes', 'font-face', 'supports', 'charset', 'namespace', 'page', 'use',
  'forward', 'mixin', 'include', 'function', 'return', 'if', 'else', 'each', 'for', 'while',
  'extend', 'at-root', 'debug', 'warn', 'error', 'content'
]);

/** WXSS 里的 `@token` 换成 CSS 变量，具体值在主题块里按外观切换 */
function substituteTheme(css: string, light: Record<string, string>): string {
  if (!Object.keys(light).length || !css.includes('@')) return css;
  return css.replace(/@([A-Za-z_][\w-]*)/g, (match, token: string) =>
    CSS_AT_RULES.has(token) || !Object.prototype.hasOwnProperty.call(light, token) ? match : `var(--fmp-theme-${token})`
  );
}

function themeVariables(light: Record<string, string>, dark: Record<string, string>): string {
  const entries = Object.entries(light);
  if (!entries.length) return '';
  const block = (values: Record<string, string>) =>
    Object.entries(values)
      .map(([name, value]) => `--fmp-theme-${name}:${value}`)
      .join(';');
  const darkEntries = Object.entries(dark);
  return [
    `:root{${block(light)}}`,
    darkEntries.length ? `@media (prefers-color-scheme: dark){:root{${block(dark)}}}` : ''
  ]
    .filter(Boolean)
    .join('\n');
}

/** 展开 `"@token"` / `"@token fallback"`，其余值原样保留 */
function applyTheme<T>(value: T, variables: Record<string, string>): T {
  if (!Object.keys(variables).length) return value;
  const walk = (input: any): any => {
    if (typeof input === 'string') {
      if (!input.startsWith('@')) return input;
      const token = input.slice(1).split(/\s+/)[0];
      // 没定义的同名变量原样保留：`@vant/weapp/button/index` 这类 npm 路径不能当成主题变量
      if (!Object.prototype.hasOwnProperty.call(variables, token)) return input;
      return variables[token];
    }
    if (Array.isArray(input)) return input.map(walk);
    if (input && typeof input === 'object') {
      return Object.fromEntries(Object.entries(input).map(([key, item]) => [key, walk(item)]));
    }
    return input;
  };
  return walk(value);
}

interface LoadedTemplate {
  nodes: WxmlNode[];
  templates: TemplateMap;
  ownTemplates: TemplateMap;
  wxsMap: Record<string, string>;
}

function loadTemplate(
  file: string,
  root: string,
  modules: string[],
  cache = new Map<string, LoadedTemplate>(),
  loading = new Set<string>()
): LoadedTemplate {
  const key = path.resolve(file);
  const cached = cache.get(key);
  if (cached) return cached;
  const nodes = parse(fs.readFileSync(key, 'utf8'));
  const loaded: LoadedTemplate = { nodes: [], templates: {}, ownTemplates: {}, wxsMap: collectWxs(nodes, key, root, modules) };
  cache.set(key, loaded);
  loading.add(key);
  const definitions = new Map<WxmlNode, TemplateDefinition>();
  const collect = (nodes: WxmlNode[]) => {
    for (const node of nodes) {
      if (node.type !== 'element') continue;
      const name = node.tag === 'template' ? attr(node, 'name') : null;
      if (name) {
        const definition = { nodes: [] as WxmlNode[], templates: loaded.templates, wxsMap: loaded.wxsMap };
        loaded.ownTemplates[String(name)] = definition;
        definitions.set(node, definition);
      }
      collect(node.children);
    }
  };
  collect(nodes);
  const expand = (nodes: WxmlNode[]): WxmlNode[] => {
    const result: WxmlNode[] = [];
    for (const node of nodes) {
      if (node.type !== 'element') {
        result.push(node);
        continue;
      }
      if (node.tag === 'import' || node.tag === 'include') {
        const src = attr(node, 'src');
        if (typeof src !== 'string' || !src) continue;
        const target = src.startsWith('/') ? path.join(root, src) : path.resolve(path.dirname(key), src);
        if (node.tag === 'include' && loading.has(path.resolve(target))) continue;
        const imported = loadTemplate(target, root, modules, cache, loading);
        if (node.tag === 'import') Object.assign(loaded.templates, imported.ownTemplates);
        else
          result.push({
            type: 'element',
            tag: 'block',
            attrs: [],
            children: [],
            templateScope: { nodes: imported.nodes, templates: imported.templates, wxsMap: loaded.wxsMap }
          });
        continue;
      }
      const definition = definitions.get(node);
      if (definition) definition.nodes = expand(node.children);
      else result.push({ ...node, children: expand(node.children) });
    }
    return result;
  };
  loaded.nodes = expand(nodes);
  Object.assign(loaded.templates, loaded.ownTemplates);
  loading.delete(key);
  return loaded;
}

function collectWxs(nodes: WxmlNode[], file: string, root: string, modules: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  const walk = (nodes: WxmlNode[]) => {
    for (const node of nodes) {
      if (node.type !== 'element') continue;
      if (node.tag !== 'wxs') {
        walk(node.children);
        continue;
      }
      const name = attr(node, 'module');
      const src = attr(node, 'src');
      if (typeof name !== 'string') continue;
      if (typeof src === 'string') {
        const target = src.startsWith('/') ? path.join(root, src) : path.resolve(path.dirname(file), src);
        result[name] = path.relative(root, target).replace(/\\/g, '/');
      } else {
        const id =
          path
            .relative(root, file)
            .replace(/\\/g, '/')
            .replace(/\.wxml$/, '') +
          '$wxs$' +
          name;
        const source = node.children
          .filter(node => node.type === 'text')
          .map(node => node.value)
          .join('');
        modules.push(`__FMP__.module(${JSON.stringify(id)}, function (require, module, exports) {\n${compileWxs(source)}\n});`);
        result[name] = id;
      }
    }
  };
  walk(nodes);
  return result;
}

/** 组件路径归一化成相对项目根、不带扩展名的 id */
function normalizeComponentPath(specifier: string, baseDir: string, root: string): string {
  const candidates: string[] = [];
  if (specifier.startsWith('/')) candidates.push(path.join(root, specifier));
  else if (specifier.startsWith('.')) candidates.push(path.resolve(baseDir, specifier));
  else {
    // 官方把不带 ./ 的写法也当相对路径解析（`"x": "components/x/x"`），
    // 找不到才按 npm 包处理。
    candidates.push(path.resolve(baseDir, specifier));
    let dir = baseDir;
    while (dir.startsWith(root)) {
      candidates.push(path.join(dir, 'miniprogram_npm', specifier));
      if (dir === root) break;
      dir = path.dirname(dir);
    }
    candidates.push(path.join(root, specifier));
  }
  for (const candidate of candidates) {
    for (const target of [candidate, path.join(candidate, 'index')]) {
      if (fs.existsSync(`${target}.wxml`)) return path.relative(root, target).replace(/\\/g, '/');
    }
  }
  throw new Error(`找不到组件 ${specifier}（引用目录：${baseDir}）`);
}

function resolveComponents(value: Record<string, string> | undefined, baseDir: string, root: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [tag, specifier] of Object.entries(value ?? {})) {
    try {
      result[tag] = normalizeComponentPath(specifier, baseDir, root);
    } catch (error) {
      // 和开发者工具一致：单个组件缺失只警告，按未知标签渲染，不拖垮整个项目
      console.warn(`[fmp-engine] ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return result;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
}

const HTML = (title: string, scripts: string[]) => `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="./app.css">
</head>
<body>
<div id="app"></div>
<script src="./runtime.js"></script>
${scripts.map(src => `<script src="${src}"></script>`).join('\n')}
</body>
</html>
`;

export interface BuildResult {
  outDir: string;
  pages: string[];
  components: string[];
}

const PACKAGE_BUNDLE = '__fmp_package__';

interface Bundle {
  css: string[];
  templates: string[];
  modules: string[];
}

const readJson = (file: string) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});

/**
 * project.config.json：`miniprogramRoot` 指向真正的小程序目录（官方 TS 模板是
 * `miniprogram/`），`appid` 决定本地数据的隔离命名空间。
 */
function readProject(projectDir: string) {
  const base = path.resolve(projectDir);
  let config: any = {};
  try {
    config = readJson(path.join(base, 'project.config.json'));
  } catch {
    console.warn('[fmp-engine] project.config.json 解析失败，按默认配置构建');
  }
  let root = base;
  if (typeof config.miniprogramRoot === 'string' && config.miniprogramRoot) {
    const candidate = path.resolve(base, config.miniprogramRoot);
    if (fs.existsSync(path.join(candidate, 'app.json'))) root = candidate;
  }
  const appId = typeof config.appid === 'string' && config.appid.trim() ? config.appid.trim() : 'touristappid';
  // 游客 appid 人人相同，同源部署多个项目时会互相覆盖：改用项目目录派生的稳定命名空间
  const storageNamespace =
    appId === 'touristappid'
      ? `tourist-${crypto.createHash('sha1').update(root).digest('hex').slice(0, 12)}`
      : appId;
  return { root, appId, storageNamespace };
}

export async function buildProject(projectDir: string, outDir: string): Promise<BuildResult> {
  const { root, appId, storageNamespace } = readProject(projectDir);
  if (root === path.resolve(outDir)) throw new Error('输出目录必须与小程序源目录不同');
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  const { light: theme, dark: themeDark } = loadTheme(app, root);
  const pages: string[] = [...(app.pages ?? [])];
  if (!pages.length) throw new Error('app.json 里没有 pages');

  // 分包页面与主包页面一起编译，运行时按需加载模块
  const subpackages: Array<{ root: string; name?: string; pages?: string[]; independent?: boolean }> =
    app.subpackages ?? app.subPackages ?? [];
  for (const pkg of subpackages) {
    const base = String(pkg.root ?? '').replace(/^\/+|\/+$/g, '');
    for (const page of pkg.pages ?? []) pages.push(base ? `${base}/${page}` : page);
  }

  // 文件归属按目录：位于分包 root 下的页面、组件、模块、样式都进该分包的产物，
  // 其余留在主包（与官方打包规则一致，主包组件可被任意分包使用）
  const packageRoots = subpackages
    .map(pkg => String(pkg.root ?? '').replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  const packageKey = (id: string) => packageRoots.find(base => id === base || id.startsWith(`${base}/`)) ?? '';
  const bundles = new Map<string, Bundle>();
  const bundleOf = (id: string): Bundle => {
    const key = packageKey(id);
    let bundle = bundles.get(key);
    if (!bundle) bundles.set(key, (bundle = { css: [], templates: [], modules: [] }));
    return bundle;
  };
  const main = bundleOf('');

  // 不整目录删除：沙箱 / 安全删除钩子对批量删除会拦截，直接覆盖写即可
  fs.mkdirSync(outDir, { recursive: true });
  fs.copyFileSync(path.join(engineDist, 'runtime.js'), path.join(outDir, 'runtime.js'));
  // 重依赖（pdfjs / lamejs）单独成文件，引擎首次用到时才注入
  fs.copyFileSync(path.join(engineDist, 'heavy.js'), path.join(outDir, 'heavy.js'));
  fs.copyFileSync(path.join(engineDist, '../THIRD_PARTY_NOTICES.md'), path.join(outDir, 'THIRD_PARTY_NOTICES.md'));
  fs.cpSync(path.join(engineDist, '../licenses'), path.join(outDir, 'licenses'), { recursive: true });

  const componentIds = new Set<string>();
  const pageConfig: Record<string, any> = {};
  const pageConfigDark: Record<string, any> = {};
  const componentConfig: Record<string, any> = {};

  // 原生 chrome 的 dark 变体：dark 段未定义的 token 回落到 light；只在解析结果确实不同时输出
  const darkTheme = { ...theme, ...themeDark };
  const darkVariant = <T>(source: T, lightResolved: T): T | undefined => {
    if (!Object.keys(themeDark).length || source == null) return undefined;
    const resolved = applyTheme(source, darkTheme);
    return JSON.stringify(resolved) === JSON.stringify(lightResolved) ? undefined : resolved;
  };

  // 页面 / 组件样式各带作用域（等价于 styleIsolation: isolated），app.wxss 是全局的
  const scopes = { pages: {} as Record<string, string>, components: {} as Record<string, string> };

  const themeCss = themeVariables(theme, themeDark);
  if (themeCss) main.css.push(themeCss);
  const appStyle = await styleFor(path.join(root, 'app'), root, theme);
  if (appStyle) main.css.push(scopeWxss(rebaseAssetUrls(appStyle, undefined, ''), 'fmp-style~', 'global'));

  // 页面
  pages.forEach((page, pageIndex) => {
    scopes.pages[page] = String(pageIndex);
  });

  for (const page of pages) {
    const base = path.join(root, page);
    const dir = path.dirname(base);
    const pageJson = readJson(`${base}.json`);
    const components = {
      ...resolveComponents(app.usingComponents, root, root),
      ...resolveComponents(pageJson.usingComponents, dir, root)
    };
    const bundle = bundleOf(page);
    const loaded = loadTemplate(`${base}.wxml`, root, bundle.modules);
    const nodes = loaded.nodes;
    const wxs = loaded.wxsMap;

    bundle.templates.push(
      generate(page, nodes, {
        templates: loaded.templates,
        wxs: Object.keys(wxs),
        components,
        wxsMap: wxs
      })
    );

    const pageSource = { ...pageJson, usingComponents: components };
    pageConfig[page] = applyTheme(pageSource, theme);
    const pageDark = darkVariant(pageSource, pageConfig[page]);
    if (pageDark) pageConfigDark[page] = pageDark;

    const pageStyle = await styleFor(base, root, theme);
    if (pageStyle) bundle.css.push(scopeWxss(rebaseAssetUrls(pageStyle, page, packageKey(page)), 'fmp-style~', `p${scopes.pages[page]}`));
  }

  // 组件（递归：组件里可能再用组件）
  const pending = new Set<string>();
  for (const id of Object.values(pageConfig).flatMap((item: any) => Object.values(item.usingComponents ?? {}) as string[])) {
    pending.add(id);
  }
  for (const id of Object.values(resolveComponents(app.usingComponents, root, root))) pending.add(id);
  // 自定义 tabBar 不在 usingComponents 里，需要单独编译
  if (app.tabBar?.custom && fs.existsSync(path.join(root, 'custom-tab-bar/index.wxml'))) {
    pending.add('custom-tab-bar/index');
  }

  while (pending.size) {
    const id = pending.values().next().value as string;
    pending.delete(id);
    if (componentIds.has(id)) continue;
    componentIds.add(id);
    scopes.components[id] = String(componentIds.size - 1);

    const base = path.join(root, id);
    if (!fs.existsSync(`${base}.wxml`)) {
      console.warn(`[fmp-engine] 组件缺少 wxml：${id}`);
      continue;
    }
    const dir = path.dirname(base);
    const json = readJson(`${base}.json`);
    const components = {
      ...resolveComponents(app.usingComponents, root, root),
      ...resolveComponents(json.usingComponents, dir, root)
    };
    const generics = Object.fromEntries(
      Object.entries<any>(json.componentGenerics ?? {}).map(([name, spec]) => [
        name,
        spec?.default ? normalizeComponentPath(spec.default, dir, root) : null
      ])
    );
    componentConfig[id] = { ...json, usingComponents: components, generics };
    for (const child of Object.values(generics)) if (child && !componentIds.has(child)) pending.add(child);
    for (const child of Object.values(components)) if (!componentIds.has(child)) pending.add(child);

    const bundle = bundleOf(id);
    const loaded = loadTemplate(`${base}.wxml`, root, bundle.modules);
    const nodes = loaded.nodes;
    const wxs = loaded.wxsMap;

    bundle.templates.push(
      generate(id, nodes, {
        templates: loaded.templates,
        wxs: Object.keys(wxs),
        components,
        generics: Object.keys(generics),
        wxsMap: wxs
      })
    );
    const componentStyle = await styleFor(base, root, theme);
    if (componentStyle) {
      const own = `c${scopes.components[id]}`;
      const rebased = rebaseAssetUrls(componentStyle, id, packageKey(id));
      bundle.css.push(scopeWxss(rebased, 'fmp-style~', own));
      bundle.css.push(scopeWxss(rebased, 'fmp-style~', 'shared', `:where(fmp-page[fmp-shared~="${own}"]) `));
    }
  }

  // 业务 JS：整棵目录下的 .js 都包成模块，require 的相对路径不用改
  const ASSET_EXT = [
    '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.json', '.txt', '.pdf', '.br', '.zip', '.bin',
    // 图标字体与音视频：wxss 里的 @font-face、audio/video 的 src 都直接指向它们
    '.ttf', '.otf', '.woff', '.woff2', '.eot', '.mp3', '.mp4', '.webm', '.mov', '.m4a', '.aac', '.wav', '.ogg', '.caf', '.csv', '.xml'
  ];
  const jsFiles: string[] = [];
  const assetFiles: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (path.resolve(full) === path.resolve(outDir)) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js') || entry.name.endsWith('.wxs') || isTypeScriptFile(entry.name)) jsFiles.push(full);
      else if (ASSET_EXT.some(ext => entry.name.endsWith(ext))) assetFiles.push(full);
    }
  };
  walk(root);
  // 同名的 .ts 与 .js（例如 tsc 产物与源码并存）以 .ts 源码为准
  const tsIds = new Set(jsFiles.filter(file => isTypeScriptFile(file)).map(file => scriptModuleId(file, root)));
  for (let i = jsFiles.length - 1; i >= 0; i--) {
    if (jsFiles[i].endsWith('.js') && tsIds.has(scriptModuleId(jsFiles[i], root))) jsFiles.splice(i, 1);
  }

  // require('x.json') 用到的 JSON 才注册成模块，避免把页面配置全塞进产物
  const jsonModules = new Map<string, string>();
  for (const file of jsFiles) {
    const id = scriptModuleId(file, root);
    const rawSource = fs.readFileSync(file, 'utf8');
    const source = file.endsWith('.wxs') ? compileWxs(rawSource) : compileModule(rawSource, file);
    for (const request of requiredJsonFiles(source)) {
      const target = request.startsWith('/')
        ? path.join(root, request)
        : path.resolve(path.dirname(file), request);
      if (!fs.existsSync(target)) continue;
      jsonModules.set(
        path.relative(root, target).replace(/\\/g, '/'),
        fs.readFileSync(target, 'utf8')
      );
    }
    bundleOf(id).modules.push(`__FMP__.module(${JSON.stringify(id)}, function (require, module, exports) {\n${source}\n});`);
  }

  for (const [id, text] of jsonModules) {
    let body: string;
    try {
      body = JSON.stringify(JSON.parse(text));
    } catch {
      console.warn(`[fmp-engine] ${id} 不是合法 JSON，按原文内联`);
      body = text.trim();
    }
    bundleOf(id).modules.push(`__FMP__.module(${JSON.stringify(id)}, function (require, module, exports) {\nmodule.exports = ${body};\n});`);
  }

  // 静态资源原样拷过去（图片、音视频等）
  for (const file of assetFiles) {
    const relative = path.relative(root, file);
    const target = path.join(outDir, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(file, target);
  }

  write(path.join(outDir, 'app.css'), main.css.join('\n'));
  write(path.join(outDir, 'templates.js'), main.templates.join('\n'));
  write(path.join(outDir, 'modules.js'), main.modules.join('\n'));

  // 分包产物：模板在前、模块在后（与主包 templates.js → modules.js 的顺序一致）
  const packageFiles = new Map<string, { script?: string; style?: string }>();
  for (const [key, bundle] of bundles) {
    if (!key) continue;
    const url = (file: string) => [...key.split('/'), file].map(encodeURIComponent).join('/');
    const files: { script?: string; style?: string } = {};
    const script = [...bundle.templates, ...bundle.modules];
    if (script.length) {
      write(path.join(outDir, key, `${PACKAGE_BUNDLE}.js`), script.join('\n'));
      files.script = url(`${PACKAGE_BUNDLE}.js`);
    }
    if (bundle.css.length) {
      write(path.join(outDir, key, `${PACKAGE_BUNDLE}.css`), bundle.css.join('\n'));
      files.style = url(`${PACKAGE_BUNDLE}.css`);
    }
    packageFiles.set(key, files);
  }

  // Worker：app.json 的 workers 与业务代码里的 wx.createWorker('...')
  const workerPaths = collectWorkerPaths(app, jsFiles, root);
  write(path.join(outDir, 'workers.js'), workerBundleScript(workerPaths, root));

  // 插件：app.json.plugins 里带 path 的按本地源码编译（官方插件包无法离线获取）
  const pluginEntries: Record<string, string> = {};
  for (const [name, plugin] of Object.entries<any>(app.plugins ?? {})) {
    if (!plugin?.path) continue;
    let entryFile = path.join(root, String(plugin.path), String(plugin.export ?? 'index.js'));
    if (!fs.existsSync(entryFile) && fs.existsSync(entryFile.replace(/\.js$/, '.ts'))) entryFile = entryFile.replace(/\.js$/, '.ts');
    if (!fs.existsSync(entryFile)) {
      console.warn(`[fmp-engine] 插件 ${name} 的入口不存在：${path.relative(root, entryFile)}`);
      continue;
    }
    pluginEntries[name] = scriptModuleId(entryFile, root);
  }

  // ext.json：第三方平台代管的扩展配置
  const extJson = readJson(path.join(root, 'ext.json'));
  const extConfig = extJson.extEnable === false ? {} : (extJson.ext ?? {});

  const windowLight = applyTheme(app.window ?? {}, theme);
  const tabBarLight = applyTheme(app.tabBar, theme);
  const windowDark = darkVariant(app.window ?? {}, windowLight);
  const tabBarDark = darkVariant(app.tabBar, tabBarLight);

  const config = {
    pages,
    entry: app.entryPagePath ?? pages[0],
    window: windowLight,
    tabBar: tabBarLight,
    ...(windowDark ? { windowDark } : {}),
    ...(tabBarDark ? { tabBarDark } : {}),
    ...(Object.keys(pageConfigDark).length ? { pageConfigDark } : {}),
    subpackages: subpackages.map(pkg => {
      const key = String(pkg.root ?? '').replace(/^\/+|\/+$/g, '');
      return {
        root: pkg.root,
        ...(typeof pkg.name === 'string' && pkg.name ? { name: pkg.name } : {}),
        pages: pkg.pages ?? [],
        independent: !!pkg.independent,
        ...packageFiles.get(key)
      };
    }),
    preloadRule: app.preloadRule ?? {},
    appId,
    debug: app.debug === true,
    storageNamespace,
    networkTimeout: app.networkTimeout ?? {},
    resolveAlias: { ...tsconfigAliases(projectDir, root), ...(app.resolveAlias ?? {}) },
    lazyCodeLoading: app.lazyCodeLoading,
    requiredPrivateInfos: app.requiredPrivateInfos ?? [],
    permission: app.permission ?? {},
    workers: workerPaths,
    pluginEntries,
    extConfig,
    history: true,
    pageConfig,
    componentConfig,
    scopes
  };
  write(path.join(outDir, 'boot.js'), `__FMP__.boot({ config: ${JSON.stringify(config)} });\n`);
  write(
    path.join(outDir, 'index.html'),
    HTML(app.window?.navigationBarTitleText ?? 'fmp-engine', ['./templates.js', './modules.js', './workers.js', './boot.js'])
  );

  return { outDir, pages, components: Array.from(componentIds) };
}

const invokedDirectly = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  const [projectArg, outArg] = process.argv.slice(2);
  if (projectArg === '--npm') {
    const target = path.resolve(process.argv[3] ?? '.');
    try {
      const result = buildNpmPackages(target);
      const skipped = result.skipped.length ? `，缺包：${result.skipped.join(', ')}` : '';
      console.log(`已构建 ${result.built.length} 个 npm 包 → ${path.join(result.root, 'miniprogram_npm')}${skipped}`);
    } catch (error) {
      console.error(`[fmp-engine] ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
    process.exit(0);
  }
  if (!projectArg || !outArg) {
    console.error('用法：node dist/build.js <小程序目录> <输出目录>');
    process.exit(1);
  }
  const result = await buildProject(path.resolve(projectArg), path.resolve(outArg));
  console.log(`已生成 ${result.pages.length} 个页面、${result.components.length} 个组件 → ${result.outDir}`);
}
