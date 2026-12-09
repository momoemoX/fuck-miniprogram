# 组件功能排查台账

对照官方文档的属性/事件契约，逐个组件核对我们运行时的实现。复跑：

```sh
node scripts/component-audit.mjs            # 用 .tmp/component-audit/docs 里的缓存
node scripts/component-audit.mjs --refresh  # 重新拉官方文档
```

- **契约来源**：官方文档的 `.md` 端点（`https://developers.weixin.qq.com/miniprogram/dev/component/<name>.md`），
  属性表是内嵌 JSON；只取「通用属性」与「WebView 特有属性」，Skyline 专属属性不计入。
- **实现来源**：`native-properties.ts` 声明的属性、各组件类的 `observedAttributes`、以及 `fire()` /
  `new CustomEvent()` 派发的事件名。
- **结果**：`docs/component-audit.json`（每个组件的契约数、缺口、是否实现）。当前 48 个组件里只剩
  `aria-component`（官方页面没有标签，只有 aria 属性说明）、`picker-view-column`（无类，plain 标签）
  与 `live-player` 的 `bind*` 条目（文档把它们列在属性表里，实际是事件）三类"缺口"。

## 本轮补齐（2026-12-04）

| 组件 | 补齐内容 |
| --- | --- |
| scroll-view | 下拉刷新全套：`refresher-enabled/threshold/default-style/background/triggered` + `refresherpulling/refresh/abort/restore`（detail `{dy}`）、`slot="refresher"` 自定义刷新控件、`ScrollViewContext.triggerRefresh/closeRefresh` 与六个布尔属性、`enhanced` 下的 `dragstart/dragging/dragend`、`enable-flex` / `paging-enabled` / `using-sticky` |
| input | `change` 事件（失焦且内容变化）、`cursor-color`、`placeholder-class`（映射到 `::placeholder`）、`confirm-type` 等属性面补齐 |
| textarea | `placeholder-class`、`fixed`、`show-confirm-bar` 属性 |
| navigator | `open-type="navigateToMiniProgram"` 的 `success` / `fail` / `complete`；`wx.navigateToMiniProgram` 没有宿主桥接时改为诚实失败 |
| swiper | `current-item-id`（与 `current` 互斥）、`direction`（3.8.10）、`clip`、`transition` 事件（detail `{dx, dy}`，按滚动位置变化触发） |
| picker-view | `pickstart` / `pickend` |
| image | `forceHttps` |
| cover-image | `load` / `error` |
| button | `open-type="launchApp"` 的 `launchapp` / `error`，`bindcreateliveactivity` |
| open-data | `open-gid` / `lang` / `default-text` / `default-avatar` + `error` |
| page-meta | `background-text-style` / `background-color-top` / `background-color-bottom` / `root-background-color` / `page-font-size` / `scroll-duration` + `resize` / `scroll` / `scrolldone` |
| functional-page-navigator | `version` / `name` / `args` + `success` / `fail` / `cancel` |
| camera | 真实取景（`getUserMedia`）：`mode` / `resolution` / `device-position` / `flash` / `frame-size` + `initdone` / `stop` / `scancode` |
| live-player | 基于 `<video>` 的属性面与 `statechange` / `netstatus` / `audiovolumenotify` / `enterpictureinpicture` / `leavepictureinpicture` / `error` |
| live-pusher | 本地预览 + `statechange` / `error`；推流本身走宿主桥接 |
| video | `enable-system-pip`、`seekcomplete`、`controlstoggle`、`audiovolumenotify` |
| voip-room / keyboard-accessory / channel-live | 注册元素；voip-room 按契约声明属性并诚实失败 |

新增单测：`tests/unit/engineScrollRefresher.test.ts`（7 个，CDP 真实触摸）、`tests/unit/engineComponentAudit.test.ts`（9 个）。

## 以 3.7.12 实测属性面为准

`tests/fixtures/component-contract-3.7.12.json` 记录了 3.7.12 的公开属性面与默认值，它比文档更严格：
`input` 的 `cursor-spacing` / `confirm-type` / `always-embed` / `cursor-color` / `adjust-position` /
`hold-keyboard` / `safe-password-*` 在 `fields({ properties })` 查询中**恒为 null**（绑定属性后也是）。
这些属性用 `voidProp()` 声明——属性照常绑定、行为照常生效，但查询结果与 3.7.12 一致。
`placeholder-class`、`fixed`、`show-confirm-bar` 不在 3.7.12 的属性面里，因此只作为属性实现，不进属性面。

## 宿主能力边界（不实现，按契约诚实失败）

- `live-pusher` 的推流本身、`live-player` / `video` 的 `casting*` 事件、`voip-room` 的通话、
  `button open-type="launchApp"`、`functional-page-navigator` 的功能页——都需要宿主，
  没有 `globalThis.__FMP_PLATFORM__` 时派发带注入点的 `error` / `fail`。
- `camera mode="scanCode"` 依赖宿主 `BarcodeDetector`，没有就不派发 `scancode`。
- `input` / `textarea` 的 `keyboardheightchange`、`input` 的 `nicknamereview`、安全键盘属性：
  浏览器宿主没有软键盘层，属性可绑定但不产生事件。
- `live-player` 的 `fullscreenchange` 需要自带全屏控件，当前不实现。

## 行为基准：官方基础库

事件词表与顺序用 `npx wxa-runner dev`（官方基础库 3.7.0 跑在浏览器里）实测确认：
`refresherpulling` 每个 move 派发、过阈值 `refresherrefresh`、不过阈值 `refresherabort`、
`refresher-triggered` 置 false 派发 `refresherrestore`；refresher 不需要 `enhanced`，
`ScrollViewContext` 需要。浏览器宿主里触发边界不跟随 `refresher-threshold`、
`triggerRefresh` / `closeRefresh` 也不派发 bind 事件——这两点宿主实现不完整，
所以**事件词表和顺序按实测，阈值与方法语义按官方文档**。

## conformance 候补（等 3.7.12 基线）

下面这些是套件目前完全没有覆盖、而本轮补齐的行为。行为已在运行时单测里锁住，
但按套件规则进 `cases/` 需要 3.7.12 实测基线（`tools/devtools/run.cjs` 需要真 AppID，
自动化拒绝 `touristappid`），所以先列为候补：

- scroll-view 下拉刷新：`refresherpulling` / `refresherrefresh` / `refresherabort` / `refresherrestore`
  的触发时机与 detail、`refresher-triggered` 置 false 的复原、`refresher-threshold` 边界、
  `ScrollViewContext.triggerRefresh` / `closeRefresh`
- scroll-view `enhanced` 下的 `dragstart` / `dragging` / `dragend`（含 `velocity`）
- input `change`（失焦且内容变化）、`cursor-color`、`placeholder-class`；textarea `placeholder-class`
- navigator `open-type="navigateToMiniProgram"` 的 `success` / `fail` / `complete`
- swiper `current-item-id`、`direction`、`clip`、`transition`
- picker-view `pickstart` / `pickend`
- camera `initdone` / `stop` / `scancode`
- open-data 空数据 `error` 与 `default-text` / `default-avatar`
- page-meta `resize` / `scroll` / `scrolldone`
- image `forceHttps`、cover-image `load` / `error`
- scroll-view 默认显示滚动条（`show-scrollbar`）与滑块几何
