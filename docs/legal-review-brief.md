# 法务审查简报：native/host 样式层来源问题

> 提交日期：**2026-12-05**。本简报只陈述技术事实与待决问题，供外部律师审查使用。
>
> **本文不是法律意见。** 其中没有任何侵权与否的结论；技术团队的判断（如“数值属于功能目标”）
> 只是待审查的立场，不能替代律师意见。事实以 2026-12-05 的仓库状态为准，后续变化需重新取证。

## 1. 项目与时间线

- 项目 `fuck-miniprogram`（引擎，MIT）是在纯 Web 浏览器里运行小程序（WXML/WXSS/WXS/JS）的独立实现，
  配合独立的一致性测试套件 `fuck-miniprogram-conformance-tests`（对官方基础库 3.7.12 做黑盒录制）。
- 引擎前身（同一作者）为 `open-wxa/wxa-runner`（旧公开仓，MIT）。该仓公开宣传“用微信官方基础库运行小程序”，
  并打包/调用官方基础库与编译器。据 2026-12-05 记录：公开仓已被清空为“已应腾讯公司要求下线”的说明页，
  仍保留约 1254 stars / 184 forks；npm 包 `wxa-runner@0.14.0`（共 31 个可安装版本）已 deprecated，
  其依赖包含官方基础库包 `@open-wxa/wxa-baselib`（3.7.0）。
- 2026-12-05 的内部来源审计发现：新引擎的 JS 运行时 / 编译器**未**发现官方代码；但 native/host 样式层
  （DOM 层级、类名、CSS 规则文本与取值）**结构性派生自官方基础库**，来源证据见第 2 节。
  审计还发现新仓 git 初始提交 `fbbf583` 就带着旧档案的对齐注释与 `wx-video-*` / `wx-audio-*` 类。

## 2. 已发现的派生内容（技术事实，改写前快照）

> 本节记录的是改写前（HEAD `479c45a`）的审计事实，用于说明问题来源；改写后的复核结果见第 3 节。

1. **档案注释自证**（旧档案 `../open-wxa/wxa-runner-archive`）：
   `packages/engine/src/runtime/native.ts:642` 写明音频外观“对齐官方 `.wx-audio-default`”；
   `:790` 写明视频“结构与控制条对齐官方基础库（`.wx-video-*` 类来自它）”。
   新仓初始提交 `fbbf583` 同文件同位置带入这两条注释；`487db68` / `1a8e856` 之后删除了注释并改了类名前缀。
2. **宿主规则逐字对照**（引擎 HEAD `479c45a` ↔ 本地官方 3.7.0 包 `WAWebview.js`）：
   - `builtin-hosts.css:1-9` 与官方 `wx-live-player` 规则 7 条声明逐字一致（顺序不同）；
   - `builtin-hosts.css:11-17` 与官方 `wx-live-pusher` 5 条声明逐字一致；`24-28` 行 3 条导航规则一致；
   - `builtin-hosts.css:30-35` 的 4 条广告规则与官方 `wx-ad-aiad-banner` 声明逐字一致（选择器改写为 `wx-ad`）。
3. **video / audio 结构 1:1**：引擎 `native.ts:1910-1937` 的 `.fmp-video-*` / `.fmp-audio-*` 规则与档案
   `1544-1565` 行一一对应；DOM 骨架同官方 `.wx-video-bar > .wx-video-controls > ...`；代表性取值一致
   （视频 300×225、控制条 48px、进度条 4px/20px 圆角、时间 14px/24px、中心播放键 48px；音频 2.5px 圆角、
   封面 65×65、内边距 `11px 16.5px 13.5px 15px`）。
4. **控件取值与类名**：`native.ts:1996-2014` 按钮 `184px / 8px 24px / 17px / 700`；
   `native.ts:1971-1974` 开关 52×32、滑块 28×28、阴影 `0 2px 3px rgba(0,0,0,.06)`；
   `controls.ts:1138-1151` 仍使用 `.wx-checkbox-box`、`.wx-radio-box`、`.wx-progress-*` 官方类名与同值；
   `native.ts:1939-1944` 仍使用 `.wx-map-*`、`.wx-camera-placeholder` 类名。
5. **限定说明**：部分控件数值（如 184px 按钮、`#07c160`）也存在于 WeUI（MIT），WeUI 可作为这些数值的
   替代解释；但 video/audio/live-player/live-pusher 的取值组合不在 WeUI 中，WeUI 不能解释整个样式层。

## 3. 已改写的内容与复核

- 技术方案：**重写 DOM 层级、类名体系、选择器与规则分组、CSS 变量组织；只保留行为/视觉所需的计算值。**
  数值从官方 3.7.12 的黑盒观测（DevTools 计算样式、截图）重新推导，不参考官方 CSS 文本。
- 范围内：video、audio、live-player、live-pusher、ad、functional-page-navigator、camera/web-view 包装、
  map 覆盖类、switch、slider、button、checkbox/radio、progress，以及宿主外壳 chrome（状态栏/导航栏/胶囊/tabBar）。
- 当前进度（2026-12-05 工作树，未提交）：**改写已完成**。video/audio、button/switch/slider/checkbox/radio/
  progress、picker-view、camera、live-player/live-pusher/ad/map 的 DOM 层级、内部类名、规则分组与 CSS 变量
  均已重写；旧对齐注释已删除。
- 复核结果（2026-12-05 13:45 本地）：官方 3.7.0 包 3895 条规则 vs 引擎 212 条，**整条规则声明集完全相同 0 条、
  官方类名残留 0 个**；27 条与官方单条规则声明重合 ≥75%，均为尺寸/颜色/布局等功能值或通用声明。全量测试
  654/654；Layer 1 798/798、视觉 60/60、交互 48/48（首次默认 240s 等待超时，加长 `--timeout 900000` 后通过）。
- **clean-room 主张仍不成立**：结构表达已重写，但历史、平台条款、商标与“数值是否可保留”仍需律师判断。

## 4. 仍然存在的问题（供审查定性）

1. **功能性取值**：尺寸、颜色、间距、动效时长等仍与官方渲染目标一致（这是兼容性的必要条件）。
   团队立场：这些是功能目标、可独立推导的观测值；但该立场未经法律确认。
2. **平台名称与商标**：组件名（video、audio、live-player 等）、`wx.` API 命名空间、文档中的
   “微信 / WeChat / 小程序 / Mini Program” 等平台术语；以及“非官方、与腾讯无关”的免责声明是否足够。
3. **平台条款 / EULA**：在微信之外运行小程序、以官方渲染为兼容目标做黑盒录制，是否触及平台服务条款；
   官方基础库的许可是否允许“仅复现行为、不分发代码”。
4. **历史与分发面**：旧仓历史、forks、npm 已发布版本、GitHub 缓存无法通过新分支或删注释撤回；
   旧仓 takedown 记录对重新发布的影响未评估。
5. **套件中的官方渲染截图**：`fixtures/visual/` 的 60 张参考图来自官方渲染，作为测试基准使用/公开是否可接受。
6. **无关但需一并审查的事项**：引擎运行时包含 LGPL-3.0 的 `@breezystack/lamejs`（见
   `packages/engine/THIRD_PARTY_NOTICES.md`），与样式层无关，但同属再发布审查范围。

## 5. 给律师的具体问题

1. 被复现的**数值/尺寸/颜色**在著作权（及不正当竞争）下如何定性？功能性、合并原则（merger）、
   场景必要（scènes à faire）在什么条件下适用？团队“数值是功能目标”的立场是否成立？
2. **类名、自定义元素名、DOM 层级、选择器与规则分组**是否构成受保护的表达？改成 `fmp-*` 前缀并重组
   层级后，风险是否实质降低？仅“前缀替换 + 保留结构”是否足够？
3. 兼容性所需的**组件名/API 命名空间/平台术语**的使用，是否构成商标侵权、描述性合理使用或指示性使用？
   需要何种免责声明与命名隔离？
4. **平台 EULA/ToS**：独立 Web 运行时以官方渲染为兼容目标、用官方开发者工具做黑盒录制，是否被允许？
   是否需要与平台方沟通或取得许可？
5. 旧仓 takedown、forks、npm 历史版本与缓存对**重新发布**的影响；`--orphan` 新历史是否会被认定为
   规避投诉或隐瞒来源？公开说明与历史保留应如何取舍？
6. 套件中以官方渲染**截图**作为测试参考、并公开发布，是否可接受？是否需要改为“仅本地、不分发”？
7. 若律师认为部分取值仍不可保留，**兼容性底线**（哪些值可以改、改了是否仍能通过套件）应如何与
   技术验收标准协调？

## 6. 证据索引与复现命令

引擎仓（`<engine>`，审计基线 HEAD `479c45a`；改写后的工作树改动未提交）：

```sh
# 档案注释进入新仓的历史
git -C <engine> log --oneline -S "对齐官方" -- packages/engine/src/runtime/native.ts
git -C <engine> show fbbf583:packages/engine/src/runtime/native.ts | sed -n '640,644p;788,792p'

# 宿主规则（审计基线）
git -C <engine> show 479c45a:packages/engine/src/runtime/builtin-hosts.css | cat -n
# video/audio/switch/button 规则
git -C <engine> show 479c45a:packages/engine/src/runtime/native.ts | sed -n '1906,1945p;1971,1974p;1996,2014p'
# 控件与宿主占位规则
git -C <engine> show 479c45a:packages/engine/src/runtime/controls.ts | sed -n '1132,1185p'
```

官方包对照（仅本地取证，**不随仓库、不随发布分发**）：

```sh
BASELIB=../open-wxa/wxa-runner-archive/node_modules/.pnpm/@open-wxa+wxa-baselib@0.1.0/node_modules/@open-wxa/wxa-baselib/3.7.0
grep -o "wx-live-player{[^}]*}"  "$BASELIB/WAWebview.js"
grep -o "wx-live-pusher{[^}]*}"  "$BASELIB/WAWebview.js"
grep -o "wx-ad-aiad-banner{[^}]*}" "$BASELIB/WAWebview.js"
grep -o "wx-button{[^}]*}" "$BASELIB/WAWebview.js"
```

套件仓（`<suite>`）证据：

- `fixtures/devtools-3.7.12-observations.json`：官方 3.7.12 模拟器 798 条观测（`sdkVersion`、`toolVersion`）。
- `fixtures/reference.js`：798 条期望；`render.style-matrix`（13 变体）、`render.video`、`render.audio`、
  `render.progress`、`render.state.audio.controls=true`；来源登记 `fixtures/reference-sources.json`。
- `fixtures/visual/manifest.json`：60 个视觉参考键；PNG 在 `fixtures/visual/`。
- 基线台账：`node <engine>/scripts/style-baseline.mjs` → `<engine>/.tmp/style-baseline.json`
  （2026-12-05 生成：77 条记录 = 17 条计算样式 + 60 条视觉参考；只读套件 fixture，离线、无 DevTools、
  不使用 wxa-runner）。
- 规则相似度复核：`node <engine>/scripts/style-similarity.mjs [--official <WAWebview.js>]`
  （2026-12-05：官方 3895 条 / 引擎 212 条，逐字规则 0、官方类名 0；≥75% 声明重合 27 条，均为功能值/通用声明）。

引擎验证报告（2026-12-05 13:45 本地由改写后的 conformance 生成；命令带 `--timeout 900000`）：

```sh
node -e "const j=require('<engine>/.tmp/conformance-report.json');console.log(j.summary)"
node -e "const j=require('<engine>/.tmp/visual-report.json');console.log(j.passed,j.total)"
node -e "const j=require('<engine>/.tmp/interactive-report.json');console.log(j.report.summary)"
```

技术背景文档：[`style-provenance.md`](./style-provenance.md)、[`style-rewrite-checklist.md`](./style-rewrite-checklist.md)。
