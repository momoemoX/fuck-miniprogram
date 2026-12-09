# Native / Host 样式层来源审计与改写记录

> 记录日期：**2026-12-05**（本文件创建日）。文中“发现 / 状态 / 数字”都以该日可复现的提交与文件为准；
> 之后的变化请按文末命令重新取证，不要沿用本文日期，也不要倒填更早日期。
> 本文是技术记录，不是法律意见。在样式改写完成且法务审查结束之前，**不得对外声称 clean-room 或无侵权代码**。

## 0. 摘要

引擎的 JS 运行时与编译器（`packages/engine/src`）未发现官方基础库代码；风险集中在 **native/host 样式层**：
DOM 层级、类名体系、规则文本与取值。证据有三类：

1. 旧档案 `open-wxa/wxa-runner` 的源码注释直接承认与官方基础库对齐；
2. 官方 3.7.0 基础库包中可逐项对照的规则（仅本地取证，不随仓库分发）；
3. 新仓初始提交把上述注释与 `wx-video-*` / `wx-audio-*` 类原样带入了 git 历史。

## 1. 发现了什么

### 1.1 档案注释（直接证据）

旧档案本地路径：`../open-wxa/wxa-runner-archive`（公开仓已应腾讯公司要求清空为下线说明，
npm `wxa-runner@0.14.0` 已 deprecated）。

- `packages/engine/src/runtime/native.ts:642`：音频组件“默认播放器外观……**对齐官方 `.wx-audio-default`**”。
- `packages/engine/src/runtime/native.ts:790`：视频播放器“**结构与控制条对齐官方基础库（`.wx-video-*` 类来自它）**”。
- 同文件 `1544–1551` 行是 `.wx-audio-*` 规则本体，`1554–1565` 行是 `.wx-video-*` 规则本体。

这两条注释随新仓初始提交 `fbbf583` 进入 `packages/engine/src/runtime/native.ts`（同样在 642 / 790 行）；
后来 `487db68` 删除了视频注释并把视频类改为 `.fmp-video-*`，`1a8e856` 删除了音频注释。
删注释、换类名不等于来源消失——git 历史本身就是证据。

可复现：

```sh
# 在引擎仓根目录执行
git log --oneline -S "对齐官方" -- packages/engine/src/runtime/native.ts
git show fbbf583:packages/engine/src/runtime/native.ts | sed -n '640,644p;788,792p'
```

### 1.2 宿主规则逐条对照（官方包 ↔ 引擎 HEAD）

官方包（仅本地取证）：`../open-wxa/wxa-runner-archive/node_modules/.pnpm/@open-wxa+wxa-baselib@0.1.0/node_modules/@open-wxa/wxa-baselib/3.7.0/WAWebview.js`
（单行 bundle，以下用 `grep -o` 摘取）。**以下表格是改写前（HEAD `479c45a`）的审计快照，用于记录发现；
改写后的复核见 §2。**

| 组件 | 官方 3.7.0 包 | 引擎 HEAD `479c45a` | 状态 |
| --- | --- | --- | --- |
| live-player | `wx-live-player{...}` 7 条声明 | `builtin-hosts.css:1-9` 同 7 条（仅顺序不同） | 声明逐字 |
| live-pusher | 5 条声明 | `builtin-hosts.css:11-17` 同 5 条；占位层 `19-22` 同构 | 声明逐字 |
| functional-page-navigator | 3 条声明 | `builtin-hosts.css:24-28` 同 3 条 | 声明逐字 |
| ad | `wx-ad-aiad-banner{...}` 4 条声明 | `builtin-hosts.css:30-35` 同名 4 条 | 声明逐字、选择器改写 |
| video | 根 300×225；控制条 48px；进度 4px/圆角 20px/`hsla(0,0%,85%,.1)`；时间 14px/24px；中心播放键 48px | `native.ts:1919-1937` 同结构、同值（`rgba(217,217,217,.1)` ≡ `hsla(0,0%,85%,.1)`） | 结构 1:1、取值一致 |
| audio | 2.5px 圆角、`#fcfcfc`、封面 65×65 `#e6e6e6`、内边距 `11px 16.5px 13.5px 15px` | `native.ts:1910-1918` 同结构（卡片宽度/边色有调整，内边距逐字） | 结构 1:1、多数取值一致 |
| button | `padding:8px 24px;font-size:17px;font-weight:700;border-radius:4px`、宽 184px | `native.ts:1996-2014` 同值 | 取值一致 |
| switch | 轨道 `rgba(0,0,0,.1)`、2px 边框、滑块 28×28、阴影 `0 2px 3px rgba(0,0,0,.06)` | `native.ts:1971-1974` 同值 | 取值一致 |
| checkbox / radio | 官方 22px 输入、`#d1d1d1` 边框、`#09bb07`/`#07c160` | `controls.ts:1138-1147` 保留官方类名 `.wx-checkbox-box` / `.wx-radio-box` | 类名 + 取值 |
| progress | `wx-progress-info{font-size:16px;margin-left:15px;min-width:2em}` | `controls.ts:1148-1151` 保留 `.wx-progress-*` 类名与同值 | 类名 + 取值 |
| map / camera | — | `native.ts:1939-1944` 保留 `.wx-map-*`、`.wx-camera-placeholder` 官方风格类名 | 类名沿用 |

两点校准，避免夸大：

- 审计口述的“`wx-ad` 逐字官方规则”准确说法是**声明逐字、选择器从 `wx-ad-aiad-banner` 改写为 `wx-ad`**；
  官方 3.7.0 包中不存在 `.wx-ad{...}` 这一整条规则。
- 部分控件取值（如 184px 按钮、`#07c160`）也出现在 WeUI（MIT）中，WeUI 可以是这些**数值**的替代解释；
  但 video/audio/live-player/live-pusher 的取值组合不在 WeUI 里，WeUI 解释不了整个样式层。

### 1.3 为什么改名不够（改写前状态）

- 改写前结构：`.fmp-video-bar > .fmp-video-controls > .fmp-video-progress-wrapper > .fmp-video-progress-container`
  与官方 `.wx-video-bar > .wx-video-controls > ...` 一一对应，DOM 骨架即表达。
- 改写前规则文本：多条规则除前缀外与档案/官方同文（如内置宿主 4 组规则）。
- 改写前类名残留：HEAD 仍在用 `.wx-progress-bar`、`.wx-checkbox-box`、`.wx-radio-box`、`.wx-map-*`、
  `.wx-live-pusher-placeholder`、`.wx-ad-placeholder`、`.wx-official-account` 等官方命名。

## 2. 修复做什么

原则：**DOM 层级、类名体系、选择器与规则分组、CSS 变量组织全部重写；只保留行为/视觉所需的计算值。**
数值（尺寸、颜色、间距、动效时长）按“功能目标”处理，从黑盒观测（官方 DevTools 计算样式、截图）重新推导，
不参考官方 CSS 文本；改写结果以套件 3.7.12 台账验证。

范围内组件：

- video、audio：控制条、进度、弹幕层、封面卡（`native.ts`）
- live-player、live-pusher、ad、functional-page-navigator：宿主规则与占位层（`builtin-hosts.css` + `controls.ts`）
- camera / web-view 宿主包装、map 覆盖类（`native.ts`）
- switch、slider、button、checkbox/radio（含 group）、progress（`native.ts` 控件 CSS + `controls.ts`）
- 宿主外壳 chrome：状态栏 / 导航栏 / 胶囊 / tabBar / 机身框（`shell.ts:86-216`）
- 连带改名：所有 `wx-*` 自定义元素标签与 `.wx-*` 类 → `fmp-*`

**改写状态（2026-12-05 工作树，未提交）**：已完成。video/audio、button/switch/slider/checkbox/radio/progress、
picker-view、camera、live-player/live-pusher/ad/map 的 DOM 层级、内部类名、规则分组与 CSS 变量均已重写；
`wx-*` 标签/类已全部改为 `fmp-*`。旧的对齐注释已删除。

**同日复核**：

- 规则相似度：`node scripts/style-similarity.mjs`（默认读取本机 3.7.0 官方包，可用 `--official` 指定）
  解析出官方 3895 条、引擎 212 条；**整条规则声明集完全相同的 0 条、官方类名残留 0 个**；27 条规则与官方
  单条规则声明重合 ≥75%（均为尺寸/颜色/布局等功能值或通用声明，选择器、分组、变量化方式不同）。
- 验证：`pnpm typecheck` 通过；全量测试 **63 文件 / 654 测试**；`node scripts/run-conformance.mjs --visual
  --interactive --driver --timeout 900000` → Layer 1 **798/798**、视觉 **60/60**、交互 **48/48**；
  使用加权覆盖 **95.6%**。首次全量 conformance 在默认 240s 等待上限下超时（加载/耗时），加长等待后通过；
  这不是用例失败。
- **仍不对外宣称 clean-room**：结构表达已重写，但历史、平台条款与商标问题仍需法务审查；复核脚本只在本机
  对官方包取证，官方包不随仓库分发。

## 3. 目标证据源（官方 3.7.12，均在套件仓）

- `fixtures/devtools-3.7.12-observations.json`：`sdkVersion: 3.7.12`、工具 `2.02.2611062 Nightly`、798 条结果。
- `fixtures/reference.js`：798 条期望；其中
  - `render.style-matrix`：13 个变体（button 6、switch 2、checkbox 2、radio 2、slider 1），
    记录 SelectorQuery `fields()` 归一化后的尺寸与计算样式；
  - `render.video`、`render.audio`、`render.progress`、`render.state.audio.controls=true`：完整计算样式；
  - 来源登记见 `fixtures/reference-sources.json`（上述键均为 `devtools-3.7.12`）。
- `fixtures/visual/manifest.json`：60 个视觉参考键（含 `video`、`state.audio.controls=true` 与全部控件）。
- 引擎验证报告（`npm run conformance` 产出，默认在 `.tmp/`）：
  - `conformance-report.json`：798/798（behavior 772 / quirk 5 / shape 21）
  - `visual-report.json`：60/60
  - `interactive-report.json`：48/48
  - **2026-12-05 13:45（本地）改写后重跑**；报告时间戳晚于最后一次代码改动。首次 240s 等待上限超时，
    加长 `--timeout 900000` 后通过。
- 基线台账：`node scripts/style-baseline.mjs` → `.tmp/style-baseline.json`
  （2026-12-05 记录：77 条 = 17 条计算样式 + 60 条视觉参考，覆盖 29 个组件；gitignored）。

注意：套件基线是 3.7.12 模拟器，1.2 节逐条对照用的是本地 3.7.0 官方包；两者规则高度一致，
但引用时以包内文本为准，不要据 3.7.12 的观测反推 3.7.0 的规则原文。

## 4. 历史与清理边界

旧档案仓库、git 历史、forks、npm 已发布版本与 GitHub 缓存都仍然存在。删除注释、改类名、开新分支都不会
撤回它们；`--orphan` 也不删除旧对象（reflog / 远程 SHA 仍可访问），不影响 forks 与镜像。

以下命令**未执行**，只供维护者在改写完成、法务确认后显式决定：

```sh
# NOT EXECUTED —— 破坏性历史操作，需维护者确认后自行执行
git -C <engine> switch --orphan clean-room-history
git -C <engine> add -A
git -C <engine> commit -m "import rewritten native/host style layer"
git -C <engine> log --oneline    # 确认只剩 1 条提交

# 若要把它发布为默认分支，还须显式远程重写（本例不执行）：
# git -C <engine> push --force origin clean-room-history:main
```

发布前另需：不复用 npm 包名 `wxa-runner`；不把官方基础库包与本仓一起分发；与平台方是否沟通另行决定。
