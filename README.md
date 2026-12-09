# fuck-miniprogram

English · [中文](README.zh-CN.md)

An independent pure-Web runtime and compiler for Mini Program source code (`WXML` / `WXSS` / `WXS` / `JS`), plus a local dev server. It runs projects in standard browsers.

> **Independence & trademarks.** This is an independent open-source project. It has no affiliation with, and no authorization, sponsorship or endorsement from, Tencent; Tencent has not produced, reviewed or approved it. "WeChat", "Mini Program", "WXML", "WXSS" and "WXS" are trademarks of Tencent Holdings Ltd., used here only to describe interoperability — the file formats this project reads and the runtime behavior it targets.

## How it works

- **Pure-Web runtime** — WXML compiles into render functions that build the DOM directly; `setData` patches the page through a path trie.
- **Compiler entry points** — `parse` / `generate` turn WXML into `__FMP__.define` render functions, `compileWxss` rewrites `rpx`, `page` and tag selectors, `compileWxs` / `compileModule` emit runtime-ready sources.
- **Dev server included** — `fmp dev <project-dir>` builds a project and live-reloads it in the browser; `examples/starter` and `examples/showcase` run as-is.

## Usage

The runtime is a plain IIFE that installs the global `__FMP__`. The compiled output registers in this order, and `boot` runs once at the end:

```js
// 1. Load dist/runtime.js — it defines the global `__FMP__`.

// 2. Register templates; `generate()` emits exactly these calls.
__FMP__.define('pages/index/index', function ($, parent) { /* render function */ });

// 3. Register business modules; each compiled module is registered like this.
__FMP__.module('pages/index/index.js', function (require, module, exports) { /* compiled module */ });

// 4. Boot once, after every registration.
__FMP__.boot({ config: { pages: ['pages/index/index'] } });
```

[`tests/browser.ts`](./tests/browser.ts) exercises this wiring end-to-end in a headless browser, and both examples are complete reference projects. Host capabilities (`wx.login`, payment, …) are mocked through the platform bridge and network fixtures through `CacheManager` — see [Mocking host capabilities & network](#mocking-host-capabilities--network).

## Getting the engine

**Not yet published to npm** — `@fuck-miniprogram/engine` does not resolve on the registry as of 2026-12-07. Until the first release, build from source:

```bash
pnpm install
pnpm build
```

| Artifact | Format | Role |
| --- | --- | --- |
| `packages/engine/dist/runtime.js` | IIFE, global `__FMP__` | Browser runtime |
| `packages/engine/dist/heavy.js` | IIFE, global `__FMP_HEAVY__` | Optional pdfjs / lamejs script, injected on first use |
| `packages/engine/dist/compiler.js` | ESM (Node) | Compiler entry points below |

`@fuck-miniprogram/engine` is the only public package (MIT). `@fuck-miniprogram/cli` (dev server) and `@fuck-miniprogram/internal-build` (project builder) are private and never published.

## Compiler API

All entry points are exported from `@fuck-miniprogram/engine/compiler`:

| Area | Entry points |
| --- | --- |
| WXML | `parse`, `attr`, `hasAttr`, `tokenize`, `generate`, `compileExpr`, `splitExpression`, `findExpressionEnd`, `isDynamic` |
| WXSS | `compileWxss`, `scopeWxss`, `inlineImports`, `rebaseAssetUrls`, `rpxToCalc` |
| WXS | `compileWxs` |
| JS / TS modules | `compileModule`, `hasModuleSyntax`, `isTypeScriptFile`, `requiredJsonFiles`, `scriptModuleId` |
| Workers | `bundleWorker`, `collectWorkerPaths`, `workerBundleScript` |

## Development

Requires Node.js 20.19+ or 22.12+ and pnpm 10 (CI runs Node 24).

```bash
pnpm install
pnpm build            # build every workspace package
pnpm typecheck
pnpm test             # Vitest suites; browser cases launch headless Chrome

pnpm dev:starter      # examples/starter with live reload
pnpm dev:showcase     # examples/showcase
node packages/cli/dist/index.js dev ./examples/starter --port 3000

pnpm conformance      # black-box conformance suite (reads ../fuck-miniprogram-conformance-tests)
pnpm bench            # performance benchmarks
```

`node tools/build/dist/build.js <project-dir> <out-dir>` compiles a project into a static site. It is private tooling used by the tests, the conformance runner and `fmp dev`.

## Repository layout

| Path | Package | Published | Role |
| --- | --- | --- | --- |
| `packages/engine` | `@fuck-miniprogram/engine` | yes (MIT) | Browser runtime + Node compiler |
| `packages/cli` | `@fuck-miniprogram/cli` | no (private) | `fmp dev` dev server |
| `tools/build` | `@fuck-miniprogram/internal-build` | no (private) | Project builder |
| `examples/starter`, `examples/showcase` | — | — | Sample projects |
| `tests/` | — | — | Unit, integration and browser harness |

## Mocking host capabilities & network

Downstream apps mock host-capability APIs (`wx.login`, payment, phone number) through the platform bridge, and network data through `CacheManager` — wrapped by `createMockPlatform({ routes })` for route fixtures. The dev server's `--platform <file>` loads a mock script after the runtime boots but before the app launches, so project code stays untouched. Contract and lifecycle rules: [`docs/mocking.md`](./docs/mocking.md).

## Conformance & roadmap

Black-box conformance is tracked against [`fuck-miniprogram-conformance-tests`](https://github.com/momoemoX/fuck-miniprogram-conformance-tests). See [`ROADMAP.md`](./ROADMAP.md) for the implementation backlog.

## Style provenance & legal

The native/host style layer's provenance record, value baseline and legal-review brief are in [`docs/style-provenance.md`](./docs/style-provenance.md), [`docs/style-rewrite-checklist.md`](./docs/style-rewrite-checklist.md) and [`docs/legal-review-brief.md`](./docs/legal-review-brief.md).

## Third-party notices

Third-party library attributions and licenses are documented in [`packages/engine/THIRD_PARTY_NOTICES.md`](./packages/engine/THIRD_PARTY_NOTICES.md).

## License

[MIT](./LICENSE) © 2026 momoemoX.
