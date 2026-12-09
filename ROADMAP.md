# Roadmap

This repository implements a pure-Web Mini Program runtime and template compiler as a library
(`@fuck-miniprogram/engine`: `./runtime` + `./compiler`), plus a dev server (`@fuck-miniprogram/cli`, `fmp dev`).
Assembling a project into a site is the host bundler's job; the project builder in `tools/build` is private
tooling used by the tests, the conformance runner and the dev server.

> **2026-12-04**: the product-level project build layer was removed. `fmp build` and `fmp npm` are gone, and so
> are the `./compiler` → `dist/build.js` export, npm flattening, subpackage splitting and asset copying from the
> published package. `compiler/build.ts`, `npm.ts` and `tsconfig.ts` moved to `tools/build` as private tooling,
> `./compiler` now exposes only the template-compiler primitives, and `packages/cli` keeps `fmp dev`
> (dev server + hot reload + same-origin proxy) on top of that builder. Both `packages/cli` and `tools/build`
> are `private: true`.

## Standard hardening: certifiable 3.7.12 corpus and engine API completion (2026-12-05)

The conformance suite is now specified as a standalone standard: [`STANDARD.md`](https://github.com/momoemoX/fuck-miniprogram-conformance-tests/blob/main/STANDARD.md) defines layers, pass criteria, the host capability/bridge contract, the runner protocol, profile semantics, the disposition ledger and a third-party claim checklist. Details and evidence are in `docs/standard-hardening-report.md`.

- **Corpus.** 798 cases / 115 in-scope clauses (108 covered / 7 partial / 0 missing), 798/798 mapped; 746 mutations + 52 reviewed unmutable, 0 unaccounted; 3 strict `web.*` contracts reviewed separately.
- **11 new 3.7.12 cases.** Settings shape and subscriptions gating, keyboard no-focus, legacy/background audio families, MapContext attributes, share menu, accelerometer surface, missing-canvas image data, and catchtouchstart propagation. Every case was recorded on 3.7.12 first; 3 mutable cases are mutation-caught, 8 unmutable cases passed the stability/shuffle gate.
- **Engine.** Engine now matches 3.7.12 for the settings/audio/map/share/accelerometer/canvas fail surfaces, plumbed `app.json` `debug` into `getAppBaseInfo().enableDebug`, and fixed textarea `confirm-type` Enter handling.
- **Verification.** `pnpm typecheck` and `pnpm test` → **63 files / 654 tests**; `pnpm conformance` → Layer 1 **798/798**, visual **60/60**, interactive **48/48**; usage-weighted coverage **95.6%** (API 96.8%, components 100%, framework 89.9%).

## Tiny backlog delivery: rpx tokenizer, longpress arbitration, wx:for-items (2026-12-05)

The Tiny audit (`docs/tiny-learnings.md`) became seven conformance cases and three engine fixes; details and evidence are in `docs/tiny-remediation-report.md`.

- **rpx tokenizer.** A shared lexer (`src/rpx.ts`) now copies quoted strings, comments and `url(...)` payloads verbatim and only converts real length tokens. It replaces the naive regex in `compileWxss`, static inline styles, dynamic `style` attributes and WXS `setStyle`; selector/identifier text such as `.w-10rpx` is left alone.
- **Longpress/tap arbitration.** Elements with `bindlongpress` / `catchlongpress` (including WXS responders) are marked when bound. A 350 ms press only consumes the trailing tap when the target or an ancestor has such a binding; a slow press on a tap-only view still fires tap.
- **`wx:for-items`.** The legacy alias now compiles exactly like `wx:for`; this surfaced as the only failure in the first full run (`alias.for-items-matches-for`).
- **Suite.** Seven new cases record the 3.7.12 behavior: `css.rpx-tokenizer`, `event.longpress-tap-arbitration`, `component.ready-first-render-geometry`, `setdata.callback-sees-rendered-geometry`, `page.instance-data-isolation`, `query.fields-contract` and `render.style-matrix`; observations 780 → 787, `RENDER-08` added, seven mutations caught by the gate.
- **Verification.** `pnpm build && pnpm typecheck && pnpm test` → **63 files / 642 tests**; Layer 1 conformance → **787 / 787**; `pnpm conformance` → Layer 1 **787/787**, visual **60/60**, interactive **48/48**; the suite's `npm run check` is green (787/787 cases mapped, 743 mutations + 44 unmutable, 0 unaccounted).

## Canvas 1:1 fixes vs official wxa-runner (2026-12-03)

Ran the official `wxa-runner` (base library 3.7.0) on `open-wxa/wxa-runner/examples/showcase` and compared the
`pages/canvas` page 1:1 against our runtime. The 2d node API (gradient/arc/text/`createImage`/`drawImage`), the
webgl triangle and `canvasToTempFilePath` export already matched. Two real defects were found and fixed:

- **Legacy `canvas-id` drew at 1/dpr size.** `WxCanvas.sync()` dpr-scales the backing store and applies
  `ctx.scale(dpr)`, but `CanvasApi.submit()` resets `canvas.width` for a fresh batch, which wipes that transform;
  the CSS-coordinate draw commands then landed on the unscaled backing. `submit()` now re-applies the dpr scale
  after the reset (legacy path only — the 2d node draws directly, not through `submit`). The green rect / logo /
  text now fill the same CSS area as the official (186×60 span, ~18% ink vs official 18.4%).
- **Canvas touch events lacked `x`/`y`.** WeChat canvas `touches[0]` carries canvas-relative `x`/`y`; our
  `WxTouch` only had root-relative `clientX/pageX`, so `bindtouchstart` drawing read `undefined` and never drew.
  `toTouch()` now adds `x`/`y` relative to the canvas for `CANVAS`/`FMP-CANVAS` targets only (non-canvas touch
  shape unchanged). Freehand drawing now produces a pixel delta identical to the official (5778 px).

Verified: `pnpm build && pnpm typecheck && pnpm test` → 48 files / 516 tests; conformance canvas + touch-event
subset 24/24 (incl. `canvas2d.dpr-scale-alignment`, `event.touch-object-fields`). The legacy backing stays
dpr-scaled (crisp, consistent with the real baseline); the official simulator's dpr-1 legacy export size is a
simulator simplification, not a target.

## Layer 3 host interaction delivery (2026-11-22)

Verified against conformance suite `c33dec4`, without changing its expectations or driver:

| Layer | Executed result | Usage-weighted coverage |
| --- | --- | --- |
| Layer 1 semantics | 706 / 718; all 6 new parameter-error cases pass; no new failures | 30.6% |
| Layer 2 static visuals | 25 / 61 with default Chrome capture | 67.3% |
| Layer 3 real host interactions | **38 / 38**, up from 16 / 35 | **100%** |

The suite's three-dimensional overall usage coverage is **33.1%**. Layer 1 ran with core/http/socket enabled and driver disabled; strict optional Web contracts are separate and are not counted as passed. The visual score uses default Chrome capture and must not be compared directly to the earlier Display-P3 style snapshot below.

- `pnpm build && pnpm typecheck && pnpm test`: passed, **34 files / 405 tests**, including 25 new browser interaction scenarios.
- Media/files: real preview hit testing, both navigation directions, numeric/URL current, mixed video preview, virtual temporary paths, selected bytes to image info/preview, and actual downloads.
- Documents: PDF assets are included in CLI output; PDF.js renders real file content in a closable viewer, with worker and URL teardown and an Apache-2.0 notice.
- Location: coordinate selection is immediately interactive without waiting for permission; users can request geolocation explicitly, confirm/cancel a point, or view and close supplied location details. Host controls are mapped by public button text in `scripts/interactive-controls.json`.
- Feedback/pickers: masked input interception, physical DOM unmount, viewport-safe cancel controls, immediate selections, stable column linkage, and numeric time/date controls.
- Viewport/gestures: all 7 real scrolling, fixed-position, refresh, swiper and movable scenarios pass.

Reproduce all three layers with `node scripts/run-conformance.mjs --interactive --visual`. Use `--interactive-only` or `--interactive-ids <comma-separated ids>` for focused runs; `--interactive-out`, `--interactive-screenshots`, `--interactive-controls`, and `--work-dir` select reports, host labels and an isolated temporary build directory.

The following conformance snapshot records the preceding style pass.

## Native overlay core (2026-11-30)

`wx.previewImage` / `wx.previewMedia` used to be a static `<img>` plus two arrow buttons. They now run on a
small native-UI layer under `packages/engine/src/runtime/native/`:

- **`gestures.ts`** — one pointer state machine for tap, double-tap, long-press, drag and pinch. It reports
  velocity in px/ms, so the settle step can inherit the release speed. Chrome opts out with
  `data-gesture-ignore`.
- **`motion.ts`** — rAF tween plus a damped spring, with an injectable clock. A gesture can interrupt an
  animation at any frame instead of restarting from a fixed origin.
- **`preview.ts`** — follow-finger swipe between images, pinch zoom (1–4×), double-tap zoom, pan while
  zoomed, drag-down dismiss with distance/velocity thresholds, tap-to-toggle chrome on touch, long-press
  menu (`showmenu`, save), `referrerPolicy` passthrough, and Esc/←/→ on desktop.

Platform choices that are deliberate, not accidental:

- Touch tap toggles the chrome, as in the client. Mouse click still closes, delayed by 260 ms so a
  double-click can cancel it and zoom instead.
- The peek slide used during a swipe is a `background-image` element, not a second `<img>`. The observable
  DOM therefore keeps exactly one media element, which both Layer 3 hit testing and the documented
  `dismiss-media` contract rely on.
- “发送给朋友”, 收藏 and 二维码识别 are shown as unavailable in the menu. They depend on the WeChat client
  and cannot be reproduced on the Web; save is a real download.

Layer 3 is back to **38 / 38**. The preview scenarios (`interactive.preview-image.{url,index,local}`,
`interactive.chooseImage.file-loop`, `interactive.chooseMedia.file-loop`) pass with the new viewer. The
mixed-media case also caught a build regression: the earlier font/audio extension rewrite had dropped
`.mp3/.mp4/.webm` from the copy list, so `previewMedia` videos 404'd. The list now includes them again,
with an integration assertion on `.mp4` output.

`actionSheet`, `modal` and `picker` now share `native/sheet.ts`: rAF enter/exit, mask fade, spring-backed
drag-to-dismiss, and a per-surface backdrop policy.

- **ActionSheet** drags from anywhere on the panel; a drag-end click guard keeps items from firing after a
  dismissed drag.
- **Modal** stays centered and ignores backdrop clicks, matching the client; only its buttons resolve.
- **Picker** only drags from the title bar, so the wheel columns keep native scrolling. The conformance
  driver drives them with real `mouse.wheel` plus option clicks, and all five modes still pass.

One pointer detail worth recording: `setPointerCapture` moved from `pointerdown` to the moment a drag or
pinch is confirmed. Capturing on `pointerdown` retargets the following `click` to the panel, so buttons
inside a sheet stop receiving it.

## Platform tokens (2026-12-01)

Durations and thresholds no longer sit in three files. `native/tokens.ts` holds two token sets and the
runtime picks one from `systemInfo.platform` at boot:

| | iOS (`ios` / `devtools` / `mac`) | Android (`android` / `ohos`) |
| --- | --- | --- |
| sheet enter / exit | 300 / 200 ms | 250 / 200 ms |
| dialog enter / exit, scale | 220 / 180 ms, 0.92 | 200 / 150 ms, 0.94 |
| drag dismiss | 96 px or 0.5 px/ms | 120 px or 0.4 px/ms |
| preview dismiss | 120 px or 0.55 px/ms | 140 px or 0.45 px/ms |
| spring | 210 / 26 | 260 / 30 |
| navbar height / dialog radius | 44 px / 12 px | 48 px / 4 px |

`Toast` moved onto the same kernel: opacity + scale tween in, reverse tween out, `prefers-reduced-motion`
jumps to the end state. During the exit tween the mask and wrapper drop `pointer-events` immediately —
`hideToast()` must release the screen at once even though the toast is still fading, otherwise a tap
right after hiding is swallowed.

The shell CSS is now generated per boot (`shellCss()`), so the navigation bar and dialog radius follow the
device profile instead of module-load constants.

Three documented feedback contracts were missing from Layer 3 and are now covered
(`interactive.modal.backdrop`, `interactive.showToast.auto-hide`, `interactive.feedback.exclusive`),
taking the suite from 35 to 38 scenarios. Each one was mutation-checked: flipping the modal to
dismiss on backdrop, raising the default toast duration, or dropping the immediate replacement each
made exactly its own case fail. The new `text-exclusive` assertion compares the two labels in the
same instant, because polling for removal would also accept a 160 ms cross-fade of two stacked toasts.

What deliberately stays out of the suite: enter/exit durations, dismiss thresholds, spring constants
and per-platform radii. Those are implementation choices, not observable client contracts — encoding
them would rebuild the "suite and implementation share one assumption" problem.

Three documented feedback contracts were missing from Layer 3 and are now covered
(`interactive.modal.backdrop`, `interactive.showToast.auto-hide`, `interactive.feedback.exclusive`),
taking the suite from 35 to 38 scenarios. Each one was mutation-checked: flipping the modal to
dismiss on backdrop, raising the default toast duration, or dropping the immediate replacement each
made exactly its own case fail. The new `text-exclusive` assertion compares the two labels in the
same instant, because polling for removal would also accept a 160 ms cross-fade of two stacked toasts.

What deliberately stays out of the suite: enter/exit durations, dismiss thresholds, spring constants
and per-platform radii. Those are implementation choices, not observable client contracts — encoding
them would rebuild the "suite and implementation share one assumption" problem.

Still approximate: no haptics, no system share sheet, and the native long-press menu uses a DOM sheet
rather than the platform menu. Thresholds remain fitted by eye; a real-device recording is the next input.

## Subpackages, TypeScript and storage isolation (2026-12-01)

**Real on-demand subpackages.** Subpackage code used to be compiled into the main `templates.js` /
`modules.js` / `app.css`, and "loading" a subpackage was an empty `Promise`. The compiler now assigns
every page, component, script, JSON module and stylesheet to the package whose `root` contains it
(everything else stays in the main package, as in the devtools) and emits
`<root>/__fmp_package__.js` (templates, then modules) plus `<root>/__fmp_package__.css` when the
package has styles. `boot.js` keeps all page/component configs, as the client's `app-config.json` does,
plus `script` / `style` per subpackage.

The runtime loads a package with `<script>` / `<link>` (no `fetch`, so `file://` output still works) when:

- navigating to a page whose package, or a cross-package component it uses without a
  `componentPlaceholder`, is not loaded. Navigation stays synchronous when everything is ready and
  returns a Promise otherwise. Relative URLs are resolved before waiting, and the opener `eventChannel`
  is kept across the wait;
- a placeholder component is swapped for the real one;
- `require.async` / `require(path, cb, errCb)` targets a module in an unloaded package;
- `wx.preDownloadSubpackage({ name })` is called, with `name` being either `root` or the package
  `name`. It now **only downloads**: page logic runs when the page opens. The previous implementation
  executed the page modules early, and its unit test was updated to match;
- `preloadRule` lists the package for the page just opened. This runs at idle time and skips
  `network: "wifi"` rules when `navigator.connection` reports a non-wifi link.

A failed load rejects the navigation (`navigateTo:fail loadSubpackage: …`), leaves the page stack
unchanged, emits `onLazyLoadError({ type: 'subpackage', subpackage: [root], errMsg })`, and is not
cached, so the next attempt retries. Loaded URLs are remembered across `restartMiniProgram`. Package
CSS is inserted before the runtime's built-in `<style data-fmp>` so it keeps the same cascade position as
`app.css`. Packages without `script` / `style` (direct `boot()` in tests, older output) behave as before.

**TypeScript.** `.ts` files are transpiled with `ts.transpileModule` (CommonJS, ES2020,
`isolatedModules`, no type checking, same as the devtools compiler plugin). Type-only imports are
elided, `.d.ts` files are skipped, and when `x.ts` and `x.js` both exist the `.ts` source wins. The `.ts`
support also covers pages, components, `app.ts`, plugin entries and worker entries/dependencies.
`project.config.json` `miniprogramRoot` (the official TS template uses `miniprogram/`) is honoured.

**Per-app storage isolation.** Browsers isolate by origin, but one origin can serve several mini
programs. The compiler reads `appid` from `project.config.json`. `touristappid` and a missing appid are
shared by everyone, so in that case it derives `tourist-<sha1(project root)[0..12]>` instead. The runtime
prefixes every persisted key with that namespace: `wx.*Storage*` (`fmp:app:<ns>:storage:`), authorization
records, the `wxfile://` IndexedDB (`fmp-engine-fs@<ns>`) and the `encrypt: true` key store.
`clearStorage` only touches the current app. `getAccountInfoSync().miniProgram.appId` returns the real
appid. Without a namespace (direct `boot()`), the old unprefixed keys are used. Data written by builds
from before this change, under the shared keys, is intentionally **not** migrated into any app's
namespace, because there is no way to tell which app owned it.

Verification: `pnpm build && pnpm typecheck && pnpm test` passed with 43 files / 456 tests (baseline 41 / 442); the new
`tests/integration/engineSubpackages.test.ts` serves real build output in Chromium and
`tests/unit/engineStorageNamespace.test.ts` was added. Conformance is unchanged at Layer 1 **711 / 718**
(same 7 known failures) and Layer 3 **38 / 38**. All six `subpackage.*` / `route.subpackage-*` cases now
run against real split bundles (`pack/__fmp_package__.js`, `indie/__fmp_package__.js`).

## Real-project gaps: proxy, honest APIs, driver, history, visuals (2026-12-01)

Five gaps from the real-project audit were implemented in parallel and verified together on the final tree.

**Dev request proxy (`fmp dev`).** `wx.request` / `downloadFile` / `uploadFile` used to `fetch` the target
directly, so backends needed CORS, `cookies` was always `[]` and Cookie / Referer / User-Agent were dropped.
The dev server now forwards them through a same-origin `POST /__fmp_proxy` (`packages/cli/src/proxy.ts`).
The upstream URL, method and app headers go in `x-fmp-*` request headers, which forces a CORS preflight on
any other origin. The upstream status and headers come back in `x-fmp-*` response headers, so the browser
never follows redirects or stores cookies itself. Rules:
- Referer is fixed to `https://servicewechat.com/{appid}/devtools/page-frame.html`, as the network docs
  specify.
- Cookies live in an RFC 6265 jar keyed by `storageNamespace`, so two apps on one dev server cannot see each
  other's cookies, and redirects are followed manually so every hop's Set-Cookie is kept.
- The proxy binds `127.0.0.1` and only forwards http/https.

Static `fmp build` output and direct `boot()` have no `devProxy` and still connect directly. The in-memory-only
jar, missing WebSocket proxy and unmitigated DNS rebinding listed as limits here were closed on 2026-12-02
(see below); the domain allow-list is still out of scope. The conformance runner serves static output, so
`upload.header-formdata-server` and `http.method-full-set` still fail there even though the proxy integration
test covers the same contract.

**No more silent `:ok`.** About 25 APIs returned success without doing anything. They now fall into three
groups:
- Real Web behaviour: `setEnableDebug` toggles a debug switch with an in-page log panel; `openPrivacyContract`
  and `requirePrivacyAuthorize` work together with `getPrivacySetting` / `onNeedPrivacyAuthorization`; Wi-Fi
  and beacon stop calls follow a state machine with the documented error codes (`12000`, `11004`).
- Official-format failures, with parameter errors reported first: payments, cards, `checkSession`,
  customer-service conversation, group/WeRun data, HCE, Bluetooth pairing and the rest. The full table is in
  the T-920e4c notes.
- A host bridge: when the page sets `globalThis.__FMP_PLATFORM__ = { login, requestPayment, getPhoneNumber,
  ... }` before boot, those APIs call the host. The `button open-type` events (`getPhoneNumber`,
  `getRealtimePhoneNumber`, `contact`) use the same bridge.

Without a bridge, `wx.login` keeps returning a local code and warns once. Many apps log in from `onLaunch`,
and failing there would stop them from starting. `checkSession` fails instead, which sends standard login
flows back to `wx.login`.

**Driver profile.** `node scripts/run-conformance.mjs --driver` implements the suite's
`__driverQueue` / `__driverSettle` protocol with Playwright (`scripts/driver/`). Taps and long presses are real
CDP touches. Coordinate-based touch steps are injected as touch PointerEvents on the element, and `input` steps
write the value directly; both follow miniprogram-automator, whose semantics the expectations were recorded
with. Hit-test failures are reported, not silently mis-clicked. The cold-start checks and the native-tabBar
profile run as well. The 28 driver cases had never run against this implementation; all 28 now pass. One
runtime bug was found and fixed: after `wx.restartMiniProgram`, `onPageNotFound` reported
`isEntryPage: true`, while 3.7.12 reports `false`.

**Browser history.** The page stack is synced to the URL hash (`#/pages/x/index?id=7`) and `history.state`,
so browser back/forward map to `navigateBack` / re-entry, and a hash link opens that page as the entry
(`onPageNotFound` applies if it is missing). It is on in build output and off for direct `boot()`;
`boot({ history: false })` disables it. `restartMiniProgram` clears the record. If Chrome's history
throttling drops writes, sync stops with one warning.

A refresh follows the client's `restartStrategy: homePageAndLatestPage`: it opens the home page (the
configured entry) and then the latest page. Covered pages in between are not restored and do not run
`onLoad`. Edge cases:
- If the latest page is the home page, only that page is restored, with its query.
- If the latest page is a tab page, it is restored alone, because it cannot be opened with `navigateTo` on
  top of the home page.
- Going back with the browser to an entry written before the refresh reloads the document and also rebuilds
  only the home page plus that entry's latest page.

Back/forward inside one document still walks the real stack.

**Visuals.** The default-profile score went from 25/61 to **28/61**: video controls and both picker-view
cells now pass, and radio and audio improved. The remaining failures were checked against the references
pixel by pixel and come from how the references were recorded, not from our styles:
- Display-P3 8-bit round-trip shifts `#07c160` to `#0cc160` and causes every "missing #0ec262" failure. The
  brand colour was deliberately left unchanged.
- The simulator resamples the page when capturing. In plain button, checkbox and switch the geometry matches
  and the differences are confined to blurred 1px edges. The slider track has the same colours, position and
  2px thickness, offset by about 0.3px.

The P3-capture equivalent of 42/61 is an estimate, not a measured run.

**Final verification** on the combined tree:
- `pnpm build && pnpm typecheck && pnpm test`: **46 files / 498 tests**.
- Conformance with `--driver --interactive`: Layer 1 **740 / 746**, Layer 3 **38 / 38**. Without `--driver`,
  Layer 1 is 712 / 718.
- Visual: 28 / 61.
- Either way, the only Layer 1 failures are the 6 known cases.

Usage-weighted coverage with all three layers measured is **86.3%** (semantic 90.9%, visual 67.9%,
interactive 100%; API 90.2%, components 90.2%, framework 80.8%). The earlier 38.9% figure was a
measurement artefact of the suite, not a gap in this implementation: every built-in component shared one
`RENDER-01` clause, so `render.input` failing on a 0.01px height difference removed the weight of all 61
components. The suite now carries one clause per component (`RENDER-01.<tag>`) and compares box sizes
within one layout unit, and it scores that same failure as 0.8 points blocking `input` alone (85.5%).
The measured 22.3906 against the recorded 22.4 is LayoutUnit quantisation, not a style difference: the
recording tool renders at 1.4 zoom, where 22.4px reads back as 22.4, and no CSS value can be laid out as
exactly 22.4 at zoom 1. Mutating the height to 22.3px still fails, so the tolerance only absorbs the unit.

## Engineering Principles

1. **Specification-driven**: implement behavior from public documentation and black-box conformance tests ([`fuck-miniprogram-conformance-tests`](https://github.com/momoemoX/fuck-miniprogram-conformance-tests)).
2. **Build before testing bundles**: run `pnpm build && pnpm typecheck && pnpm test` after modifying `packages/engine/src/`.
3. **Real implementations only**: do not add no-op API stubs that silently return `{ errMsg: '*:ok' }`.

## Conformance Status

Latest local verification against the 3.7.12 suite (re-run 2026-12-04, `pnpm conformance`):
- **Automated suite**: **744 / 751** passed
  - `behavior`: **719 / 725**
  - `shape`: **21 / 21**
  - `quirk`: **4 / 5**
- **Interactive (Layer 3)**: **48 / 48** passed with `--driver`.
- **Visual references**: **58 / 61** matched. The remaining three are `state.button.plain=true`
  (49.4% + 44 local defects: the reference's resampled hairline border), `slider` and
  `state.slider.show-value=true` (track anti-aliasing).
- **Unit & integration tests**: **50 files / 561 tests** (`pnpm build && pnpm typecheck && pnpm test`).
  A full parallel run intermittently times out 3 browser cases — a different file every time — and
  the next run is fully green; every affected file passes in isolation.

Usage-weighted coverage with all three layers measured is **89.8% overall** (semantic 90.9%,
visual **90.5%**, interactive 100%; API 90.2%, components 97.1%, framework 80.8%), reproduced by
`pnpm conformance && pnpm conformance:coverage`. The visual layer reached 90.5% after the suite
gained a recorded colour-drift ledger and per-reference rasterisation tolerances with negative
controls (`research/quality/visual-reference-drift.json`,
`research/quality/visual-raster-tolerance.json`, `tools/visual/reference-drift.cjs`,
`tools/visual/tolerance-controls.cjs`), and after this runtime started painting the default
scroll-view scrollbar and matched the 3.7.12 checkbox tick width.

Remaining seven failures, by cause:

| Case | Cause |
| --- | --- |
| `upload.header-formdata-server` | Browsers forbid setting `Referer`; `fetch` cannot reproduce it |
| `http.method-full-set` | CORS preflight response cannot advertise arbitrary methods |
| `network.udp-loopback-roundtrip`, `network.tcp-fixture-http-read` | No raw UDP/TCP sockets in a Web page |
| `channel.off-listener` | Reference quirk: 3.7.12 cannot remove a listener by reference. We keep the correct behavior instead of reproducing the bug |
| `wxs.object-argument-path-update` | Reference quirk: WXS text computed from an object argument stays stale when only a nested field changes. We re-render, because a faithful copy would need argument paths in the expression evaluator |
| `font.load-face-failure` | 3.7.12 fails with `status: "error"` and an errMsg whose text already carries the `loadFontFace:fail` prefix. We return one prefix and no `status`; adding `status: "error"` is spec-backed, the doubled prefix is the 3.7.12 quirk |

`render.input` left this table on 2026-12-01: the 0.01px difference was the suite comparing a LayoutUnit-
quantised box against a recording made at 1.4 zoom, and the suite now compares box sizes within one unit.


## Web-host compatibility (2026-11-30)

The compiler previously emitted business JavaScript verbatim into `function (require, module, exports) { ... }`,
so any project written with ES Modules failed at parse time. Measured on the official
`miniprogram-demo` clone: **176 files** use `import ... from`, and none of them could run.

After the fixes below, the same clone (356 pages / 155 components) compiles in ~30 s and its first page
renders 213 logical nodes with the theme colours, icons and tab bar intact. The only remaining console
message is the demo's own cloud-capability warning.

Fixed:

- **ES Module → CommonJS** (`compiler/js.ts`): files that contain top-level `import` / `export` are
  transpiled with the TypeScript compiler (`isolatedModules`, `esModuleInterop`); plain CommonJS
  files are left byte-for-byte untouched, so stacks and line numbers do not move. Worker bundles
  use the same transform.
- **`require('*.json')`**: required JSON files are registered as modules at build time (only the
  reachable ones), instead of throwing `找不到模块`.
- **Asset copy list**: fonts (`.ttf` `.otf` `.woff` `.woff2` `.eot`) and audio (`.m4a` `.aac` `.wav`
  `.ogg` `.caf`) are now emitted; `@font-face` icon fonts no longer 404.
- **Relative asset URLs**: `<image src="resources/a.png">` and `url(./bg.png)` in WXSS resolve
  against the page / component directory instead of the document URL.
- **Theme variables**: `themeLocation` is read at build time and `@token` values in `app.json`
  (window, tabBar) and page JSON are expanded from the `light` section.
- **`usingComponents` relative shorthand**: `"my-card": "components/my-card/index"` resolves
  relative to the declaring JSON first (as the devtools do) before falling back to `miniprogram_npm`.
  A missing component is reported as a warning and rendered as an unknown tag, so one typo (the demo
  has `nagivation-bar`) cannot fail the whole build.
- **Expression keywords**: statement keywords such as `class` (`tdesign` uses `class="{{class}}"`)
  are compiled as data fields; only real expression keywords (`typeof`, `new`, `in`, …) pass through.
- **Logic-layer globals**: `global` and a minimal `process.env` are provided before the app boots,
  matching the engine globals that UMD bundles in the wild expect.
- **Module semantics**: circular `require` exposes the exports object captured when loading started
  (so a later `module.exports = {...}` is invisible to the peer), and `require('./dir')` no longer
  silently resolves `dir/index`.
- **List snapshots**: view data now updates copy-on-write, so an existing `wx:for` scope keeps the
  item object it was rendered with; a nested `setData('rows[1].x')` re-binds only that item and
  replaces a child component when its `wx:key` changes. Reordering walks the list forward, so only
  nodes that are actually dislocated move and `moved` fires once.

Known gaps against real projects: plugins only from a local path (an official plugin package cannot be fetched
offline). The Sass/SCSS pipeline and the `dark` section of `theme.json` reaching the native chrome were closed
on 2026-12-02 (see below); `miniprogram_npm`, `tsconfig` `paths` and TypeScript since 2026-12-01.

## Project sources: npm packages, tsconfig paths, theme tokens (2026-12-01)

**`fmp npm`.** `buildNpmPackages` (`packages/engine/src/compiler/npm.ts`) resolves every `dependencies` and
`optionalDependencies` entry from `node_modules`, walking up until it finds one, and flattens it into
`<miniprogramRoot>/miniprogram_npm/<name>` the way the devtools do: the package's `miniprogram` directory
when that field exists, otherwise the package itself filtered to the file types the runtime can serve, plus
an `index.js` re-export when `main` is not `index.js`. Nested `dependencies` are queued as well, so a
package that depends on another ends up resolvable at the top level. The command writes into the source
tree, exactly like 构建 npm, and `fmp build` then picks the files up as ordinary modules.

**`tsconfig` `paths`.** `tsconfigAliases` (`compiler/tsconfig.ts`) reads `tsconfig.json` (JSONC, so comments
and trailing commas are accepted), resolves `compilerOptions.paths` against `baseUrl`, and emits them as
`resolveAlias` entries keyed with the original wildcard pattern. Targets outside the mini program directory
are dropped. `app.json`'s own `resolveAlias` wins over the same key.

**Theme tokens and `dark`.** `@token` inside app / page / component WXSS is emitted as
`var(--fmp-theme-token)`, and `app.css` starts with `:root { --fmp-theme-… }` built from `theme.json`'s
`light` block plus a `@media (prefers-color-scheme: dark)` block from `dark`. CSS at-rules are skipped, so
`@import` / `@media` / `@keyframes` are untouched. JSON configs (navigation bar, tabBar, page background)
still take the light value: they are native chrome that the shell would have to re-apply on `themeChange`,
and `wx.onThemeChange` already fires from the same media query.

Verification: `pnpm build && pnpm typecheck && pnpm test` — 47 files / 502 tests; the new
`tests/integration/engineProjectSources.test.ts` builds a project with `tsconfig` paths, a `theme.json` with
a `dark` block and a dependency in `node_modules`, then loads the output in Chromium and reads the rendered
text (`hello/dist-ok`). Conformance is unchanged at Layer 1 **740 / 746**.

## Sass, dark chrome, proxy hardening, real-keyboard tests and visual colour fixes (2026-12-02)

Five follow-ups to the real-project audit, implemented and verified together on the final tree.

**Sass/SCSS pipeline.** `.scss` / `.sass` now compile alongside `.less` / `.wxss` (`compiler/build.ts`,
`sass` `compileStringAsync`, dependency `^1.108.2`). The indented `.sass` syntax is selected by extension;
theme `@token` is rewritten to CSS variables before compilation because Sass does not understand that syntax,
and Sass at-rules (`@use`, `@mixin`, …) are skipped by the token expander. Unlike Less, Sass has no
`reference` import, so `app.scss` is not auto-injected — global variables are shared through `@use "vars" as *`
partials, otherwise the app's rules would be duplicated into every page.

**Dark theme reaches native chrome.** `theme.json`'s `dark` block previously only fed WXSS variables. The
compiler now emits `windowDark` / `pageConfigDark` / `tabBarDark` variants (`darkVariant`, only when the dark
result differs from light), and the runtime selects them when `darkMode` is set (`runtime/index.ts`).
`darkMode` follows `matchMedia('(prefers-color-scheme: dark)')` at boot and the `themeChange` event, so the
navigation bar, tab bar and page background re-apply on a live theme switch, not just the stylesheet.

**Dev proxy hardening.** The three limits recorded on 2026-12-01 are closed (`packages/cli/src/proxy.ts`):
- WebSocket is proxied through `WS_PROXY_PATH`. The browser WS handshake cannot carry custom headers, so
  target / namespace / appid travel in the query string; `handleUpgrade` bridges the two sockets.
- The cookie jar persists to `persistFile` (mode `0600`) and restores on boot, instead of living only in memory.
- DNS rebinding is mitigated: the Host header is checked against loopback, and the upstream connection is
  pinned to a single resolved IP through a custom `lookup`, closing the "validate one IP, connect to another"
  window. The Host header and TLS servername still use the original domain.

The domain allow-list is still out of scope.

**Real-keyboard input tests.** `tests/unit/engineInputKeyboard.test.ts` (8 scenarios) drives real
`page.keyboard` events instead of injecting values, covering the paths the conformance driver cannot reach:
mid-text caret insertion, Shift-selection replacement, `cursor` / `selection-start` / `selection-end` at focus,
Enter→`confirm` with `confirm-hold`, `maxlength` 0 / 3 / -1 / default-140, controlled echo with `bindinput`
return-value replacement, the focus/blur chain with `wx.hideKeyboard`, and textarea Enter newline. Two genuine
runtime bugs were found and fixed in `runtime/native.ts`:
- A controlled `value` echo re-applied the stale `cursor` / `selection` attributes, pulling the caret back to
  the old selection. Selection now only re-applies on focus / selection-attribute changes, not on value writes.
- `WxTextarea` focused/blurred on every attribute change, interrupting a focused controlled textarea. Focus now
  only follows `focus` / `auto-focus` changes.

**Visual colour fixes.** Three real style diffs were corrected against the references (grayscale evidence,
P3-immune), leaving references, comparator and tolerances untouched:
- checkbox / radio border `#d1d1d1` → `#e0e0e0` (checkbox 30.3% → **1.1%, now PASS**; checkbox-group 29.2% → 3.4%;
  radio 17.0% → 5.3%; radio-group 7.9% → 5.7%).
- disabled choice border `#d1d1d1` → `#dedede` (disabled checkbox 8.9% → 3.6%).
- audio card border `#e0e0e0` → `#ececec` (3.9% → **0.7%**).

Default-profile visual went from 28/61 to **29/61**. The plain button border was **not** changed: an experiment
with `#888` (and a hairline `::after`) improved the pixels but broke `render.state.button.plain=true`, whose
3.7.12 baseline asserts the computed `border-color: rgb(53, 53, 53)`. The reference's lighter rendered edge is
the hairline plus the simulator's resampling, not a different CSS colour, so the border stays `#353535`. The
remaining visual failures were re-checked pixel by pixel and are capture artefacts only: ~20 cells are the
Display-P3 `#0ec262` round-trip, and the rest are resampled 1px edges (plain button, checkbox, slider, switch,
scroll-view all match in geometry and colour).

**`loadFontFace` fix.** The suite added `font.load-face-success` (a self-contained Data-URL font), which exposed
a pre-existing bug: `source` is already a `url("…")` expression per the official contract, but the runtime
wrapped it again (`url("url(\"data:…\")")`) and returned no `status`. It now passes an already-wrapped
`url(…)` / `local(…)` source through unchanged (wrapping only a bare URL) and returns `{ status: face.status }`,
so the success path resolves `success` + `complete` with `status: "loaded"`.

**Final verification** on the combined tree:
- `pnpm build && pnpm typecheck && pnpm test`: **48 files / 516 tests**.
- Conformance `--driver --interactive --visual`: Layer 1 **741 / 747** (the same 6 known failures), Layer 3
  **38 / 38**, visual **29 / 61**.

## Prioritized Backlog

### Phase 0 — Conformance Baseline (Done)
- [x] Added standalone black-box conformance & visual runner (`scripts/run-conformance.mjs`) orchestrating `http-fixture.mjs`, `socket/echo.cjs`, the internal project builder (`tools/build`), Playwright Chromium, and `tools/visual/capture-browser.cjs` + `compare.cjs` without mutating the conformance suite repository.

### Phase 1 (P0) — Core Framework Gaps (Done)
- [x] **Two-way binding `model:`**: all 7 `model.*` cases passing (parent-to-child sync, child `setData` write-back, `<input model:value>`, observers, shared peer fields, falsy values).
- [x] **WXS `change:prop`, `ownerInstance` & event responders**: `ComponentDescriptor` methods, `change:prop` sequential `setData` delivery (`groupSetData`), and WXS view-layer event responders passing.
- [x] **Subpackage async loading & modern config**: `require.async`, callback `require(path, cb, errCb)`, `componentPlaceholder`, `resolveAlias`, `lazyCodeLoading: "requiredComponents"`, global `usingComponents`, and independent subpackage `app.wxss` isolation (`subpackage.independent-page-in-stack`) passing.
- [x] **Component router, `routeDone` & style edges**: `this.router` / `this.pageRouter`, `pageLifetimes.routeDone`, `pageLifetimes.resize` / `wx.setPageOrientation`, `styleIsolation` (`shared` / `page-shared` / `page-apply-shared` zero-specificity `:where()` scoping), two-level `externalClasses` forwarding, and `~` / `^` class prefixes passing.
- [x] **Events & SelectorQuery**: component-scoped `mark:*` on custom components and elements, `SelectorQuery.fields({ mark, computedStyle })` camelCase-to-kebab conversion, `Canvas` `createImageData` / `createPath2D`, and geometric `IntersectionObserver.relativeTo` for non-ancestor siblings passing.

### Phase 2 (P1) — Runtime APIs, Built-in Components & Compiled Idioms (In Progress)
- [x] **Scroll-driven keyframes**: `this.animate(selector, keyframes, duration, scrollSource)` with per-property Web Animations and `disposeAnimations` cleanup in `src/runtime/animate.ts`.
- [x] **Cache manager**: `wx.createCacheManager` rule matching, `dataSchema`, `maxAge`, `mode: 'always' | 'weakNetwork' | 'none'`, `fromCache` responses, and `wx.request` interception in `src/runtime/api/cache-manager.ts`.
- [x] **Storage / FS / Network / Audio / PageMeta**: AES-GCM IndexedDB `encrypt: true` storage (`storage-crypto.ts`), JSON-detached storage serialization (Date, undefined, sparse arrays, ArrayBuffer, strict boolean `encrypt`, `batchGetStorage` `dataList`), synchronous temp-file byte caching for `downloadFile` + `readFileSync` / `saveFileSync`, `truncateSync` options overload, `InnerAudioContext` `wxfile://` resolution, `SocketTask.send` after close, `uploadFile` progress file-size accounting, `page-meta` `root-font-size` & `scroll-top`.
- [x] **34 built-in components (properties, defaults & controls)**: all 50 `component.defaults.*` / `component.bound.*` and `native.swiper-duration` passing; 33/34 default `render.*` host box checks passing; `WxButton` disabled/loading capture guard, `WxProgress` Web Animation + `activeend`, `WxInput`/`WxTextarea` selection/focus, `WxSlider` numeric `changing` with custom track/thumb rendering, `WxSwiper` controlled `current` + `animationfinish`, and `.fmp-pages` `position: fixed` viewport containment.
- [x] **Compiled-framework idioms**: all `idiom.*` cases passing.
- [x] **Built-in style pass**: audited all 34 catalog components and the additional registered hosts; custom switch/slider/choice controls, image aspect sizing (including transformed parents), input resets, picker/swiper internal layout, progress information, rich-text spacing, media controls, overlay presentation, and extra host defaults. Full pixel parity remains open below.
- [x] **Keyed list reuse semantics**: view data is copy-on-write, so an existing `wx:for` scope keeps its snapshot; nested field updates re-bind only the touched item (`reuse.keyed-label-path`), a changed `wx:key` replaces the component instance (`reuse.key-change-replaces-instance`), and forward-order reordering fires `moved` only for dislocated nodes (`component.moved-on-list-reorder`).
- [x] **Module system baseline**: ES Module source compiles to CommonJS, circular `require` exposes the load-time exports object, and relative directory requires no longer resolve `index`.
- [ ] **Remaining `behavior` & visual polish**:
  - `wxs.object-argument-path-update` (reference keeps WXS text stale) and `channel.off-listener` (reference cannot remove a listener by reference) are deliberate deviations: the reference behavior is a bug and is not reproduced.
  - Choice-control, disabled and audio-card border colours now match the references (2026-12-02); checkbox passes. Remaining visual failures are capture artefacts only: the Display-P3 `#0ec262` round-trip and the simulator's resampled 1px edges (plain button, checked switch, slider, image edges, scroll indicators). The plain button border stays `#353535` because `render.state.button.plain=true` asserts that computed colour; its lighter rendered edge is hairline resampling, not a style diff. Progress, textarea, rich-text spacing, and swiper dots pass; colour profiles are measured separately from style changes.
  - Known Web-platform boundaries: `upload.header-formdata-server` (`Referer` forbidden header), `http.method-full-set` (CORS preflight `Access-Control-Allow-Methods`), `network.udp-loopback-roundtrip` / `network.tcp-fixture-http-read` (no raw UDP/TCP sockets in browser)
