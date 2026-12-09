# fuck-miniprogram

[English](README.md) · 中文

一个独立的纯 Web 小程序运行时与编译器（`WXML` / `WXSS` / `WXS` / `JS`），附带本地开发服务器。项目在标准浏览器里直接运行小程序源码。

> **独立性与商标声明。** 本项目是独立开源项目，与腾讯没有任何隶属、授权、赞助或背书关系；腾讯未参与制作、审阅或认可本项目。“微信”“小程序”“WXML”“WXSS”“WXS” 是腾讯控股有限公司的商标，此处仅用于说明互操作性——即本项目读取的文件格式和对标的运行时行为。

## 工作原理

- **纯 Web 运行时** —— WXML 编译成直接构建 DOM 的渲染函数；`setData` 通过路径 trie 打补丁。
- **编译器入口** —— `parse` / `generate` 把 WXML 变成 `__FMP__.define` 渲染函数；`compileWxss` 重写 `rpx`、`page` 与标签选择器；`compileWxs` / `compileModule` 产出运行时可直接消费的源码。
- **自带开发服务器** —— `fmp dev <project-dir>` 构建项目并在浏览器里 live reload；`examples/starter` 和 `examples/showcase` 开箱即跑。

## 用法

运行时是一个普通 IIFE，加载后挂出全局 `__FMP__`。编译产物按下面的顺序注册，最后 boot 一次：

```js
// 1. 加载 dist/runtime.js，它会定义全局 `__FMP__`。

// 2. 注册模板；`generate()` 生成的就是这种调用。
__FMP__.define('pages/index/index', function ($, parent) { /* 渲染函数 */ });

// 3. 注册业务模块；每个编译后的模块按这样注册。
__FMP__.module('pages/index/index.js', function (require, module, exports) { /* 编译后的模块 */ });

// 4. 所有注册完成后 boot 一次。
__FMP__.boot({ config: { pages: ['pages/index/index'] } });
```

[`tests/browser.ts`](./tests/browser.ts) 在无头浏览器里端到端跑通这套接线，两个 example 都是完整的参考项目。宿主能力（`wx.login`、支付等）通过平台桥接 mock，网络数据通过 `CacheManager` mock，详见 [Mock 宿主能力与网络](#mock-宿主能力与网络)。

## 获取引擎

**尚未发布到 npm** —— 截至 2026-12-07，`@fuck-miniprogram/engine` 在 registry 上无法解析。首个版本发布前，从源码构建：

```bash
pnpm install
pnpm build
```

| 产物 | 格式 | 用途 |
| --- | --- | --- |
| `packages/engine/dist/runtime.js` | IIFE，全局 `__FMP__` | 浏览器运行时 |
| `packages/engine/dist/heavy.js` | IIFE，全局 `__FMP_HEAVY__` | 可选的 pdfjs / lamejs 脚本，首次用到时注入 |
| `packages/engine/dist/compiler.js` | ESM（Node） | 下文的编译入口 |

`@fuck-miniprogram/engine` 是唯一的公开包（MIT）。`@fuck-miniprogram/cli`（开发服务器）和 `@fuck-miniprogram/internal-build`（项目构建器）是私有包，不会发布。

## 编译器 API

全部入口从 `@fuck-miniprogram/engine/compiler` 导出：

| 领域 | 入口 |
| --- | --- |
| WXML | `parse`、`attr`、`hasAttr`、`tokenize`、`generate`、`compileExpr`、`splitExpression`、`findExpressionEnd`、`isDynamic` |
| WXSS | `compileWxss`、`scopeWxss`、`inlineImports`、`rebaseAssetUrls`、`rpxToCalc` |
| WXS | `compileWxs` |
| JS / TS 模块 | `compileModule`、`hasModuleSyntax`、`isTypeScriptFile`、`requiredJsonFiles`、`scriptModuleId` |
| Worker | `bundleWorker`、`collectWorkerPaths`、`workerBundleScript` |

## 本地开发

需要 Node.js 20.19+ 或 22.12+，以及 pnpm 10（CI 使用 Node 24）。

```bash
pnpm install
pnpm build            # 构建所有 workspace 包
pnpm typecheck
pnpm test             # Vitest 套件；浏览器用例会拉起无头 Chrome

pnpm dev:starter      # 运行 examples/starter，live reload
pnpm dev:showcase     # 运行 examples/showcase
node packages/cli/dist/index.js dev ./examples/starter --port 3000

pnpm conformance      # 黑盒一致性套件（默认读取 ../fuck-miniprogram-conformance-tests）
pnpm bench            # 性能基准
```

`node tools/build/dist/build.js <project-dir> <out-dir>` 把项目编译成静态站点。这是私有工具，测试、conformance runner 和 `fmp dev` 都依赖它。

## 仓库结构

| 路径 | 包 | 是否发布 | 职责 |
| --- | --- | --- | --- |
| `packages/engine` | `@fuck-miniprogram/engine` | 是（MIT） | 浏览器运行时 + Node 编译器 |
| `packages/cli` | `@fuck-miniprogram/cli` | 否（private） | `fmp dev` 开发服务器 |
| `tools/build` | `@fuck-miniprogram/internal-build` | 否（private） | 项目构建器 |
| `examples/starter`、`examples/showcase` | — | — | 示例项目 |
| `tests/` | — | — | 单元、集成与浏览器 harness |

## Mock 宿主能力与网络

下游应用通过平台桥接 mock 宿主能力 API（`wx.login`、支付、手机号），通过 `CacheManager` mock 网络数据——路由 fixture 可用 `createMockPlatform({ routes })` 封装。dev server 的 `--platform <file>` 会在运行时启动后、app 启动前加载 mock 脚本，业务代码不用改动。契约与生命周期规则见 [`docs/mocking.md`](./docs/mocking.md)。

## 一致性与路线图

黑盒一致性对照 [`fuck-miniprogram-conformance-tests`](https://github.com/momoemoX/fuck-miniprogram-conformance-tests)。实现 backlog 见 [`ROADMAP.md`](./ROADMAP.md)。

## 样式来源与法律

原生/宿主样式层的来源记录、取值基线与法律评审简报见 [`docs/style-provenance.md`](./docs/style-provenance.md)、[`docs/style-rewrite-checklist.md`](./docs/style-rewrite-checklist.md) 和 [`docs/legal-review-brief.md`](./docs/legal-review-brief.md)。

## 第三方声明

第三方库的署名与许可证记录在 [`packages/engine/THIRD_PARTY_NOTICES.md`](./packages/engine/THIRD_PARTY_NOTICES.md)。

## 许可证

[MIT](./LICENSE) © 2026 momoemoX。
