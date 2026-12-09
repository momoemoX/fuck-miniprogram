# 标准加固交付报告

> 2026-12-05 · 第二阶段：把 conformance 套件补成可独立认证的 3.7.12 标准，并同步补齐引擎实现。
> 两个仓库：`fuck-miniprogram`（引擎）与 `fuck-miniprogram-conformance-tests`（套件）。
> 第一阶段的 Tiny 借鉴清单见 [`tiny-remediation-report.md`](./tiny-remediation-report.md)。

## 0. 结果摘要

| 项目 | 结果 |
| --- | --- |
| 套件规模 | **798** cases，**115** 个在范围内条款（108 covered / 7 partial / 0 missing），798/798 mapped |
| 新增 3.7.12 实测 case | **11 条**，全部先录制官方 3.7.12 行为，再入基线 |
| 观测 / 参考 | observations **787 → 798**；`reference.js` 重建 |
| 变异台账 | **746** mutation + **52** reviewed unmutable = 798，0 unaccounted；3 条 strict `web.*` 契约单独审查 |
| 新增 case 门禁 | 3 条可变异 case 全部 **mutation caught**（sentinel 保持 PASS）；8 条不可变异 case **8/8** 通过 2 次稳定性 + 乱序门禁 |
| 标准文档 | 新增 [`STANDARD.md`](https://github.com/momoemoX/fuck-miniprogram-conformance-tests/blob/main/STANDARD.md)：范围、层判定、claim 定义、host 契约、runner 协议、profile 集、处置台账、第三方复现清单 |
| 引擎补齐 | 12 组 API/行为修复（见 §3）；新增单测覆盖；`pnpm typecheck` 绿 |
| 引擎全量测试 | **63 文件 / 654 测试全部通过**（exit 0） |
| 引擎三层 conformance | Layer 1 **798/798**（behavior 772 / shape 21 / quirk 5）；视觉 **60/60**；交互 **48/48** |
| 使用加权覆盖 | 整体 **95.6%**；语义 95.4%、视觉 100%、交互 100%；API 96.8%（85/149）、组件 100%（32/32）、框架 89.9%（98/1990） |
| 套件离线检查 | `npm run check` 全绿（syntax / generated / reference / matrix / visual / input / mutations / interactive） |

## 1. 让套件可以作为“行业标准”的判定规则

[`STANDARD.md`](https://github.com/momoemoX/fuck-miniprogram-conformance-tests/blob/main/STANDARD.md) 把“跑过套件”定义成一个可审计的 claim：

1. **目标固定**：3.7.12、WebView 渲染器、默认 Exparser 组件框架、`style: v2`；Skyline/glass-easel 专属能力由 `RENDER-06`/`COMP-10` 明确排除。
2. **三层判定**：Layer 1 语义（官方 3.7.12 观测基线）、Layer 2 静态视觉（60 个参考）、Layer 3 真实宿主交互（48 个场景，`suiteDigest` 校验）。三层任意一层缺失或报告过期都不能 claim。
3. **Profile 必须声明**：`core` 是地板；`http`/`socket`/`driver`/`native-tabbar`/`strictWebContracts` 只有实际启用才算。核心 profile 单独跑不能 claim HTTP、socket、驱动或原生 tabBar 覆盖。
4. **Host 能力契约**：宿主必须实现文档化 API 的正常行为；需要注入的能力走 [`docs/mocking.md`](./mocking.md) 的 `__FMP_PLATFORM__` / `boot({ platform })` 契约（成功返回值，失败 throw/reject 带 `errMsg`），网络数据只走 `CacheManager`，禁止第二套 `wx.request` 拦截；禁止伪造成功、合成 UI 或注入事件来通过 case。
5. **处置必须有台账**：省略任何能力都必须落在 `fixtures/spec-matrix.json`、`research/usage/coverage-policy.json` 或新增的 `research/usage/dispositions.json`，并带 reason code；失败 case 不能事后改判为 out-of-scope。
6. **负向证据**：Layer 2 的空白舞台必须 FAIL，每个状态参考必须区别于默认态；Layer 1 的 mutation 必须能让 case 变红而 sentinel 保持绿。

## 2. 新增的 11 条 case（全部 3.7.12 实测）

| Case | 条款 | 契约 | 3.7.12 期望值 |
| --- | --- | --- | --- |
| `settings.auth-shape` | API-05 | `getSetting` 的 `authSetting` 为对象且值全为 boolean | `{errMsg:"getSetting:ok", authSettingIsObject:true, valuesAllBoolean:true}` |
| `settings.subscriptions-gated` | API-05 | `subscriptionsSetting` 只在 `withSubscriptions === true` 时出现；空账号不返回 `itemSettings` | `{plainHasSubscriptions:false, withHasSubscriptions:true, mainSwitchIsBoolean:true, itemSettingsIsObject:false}` |
| `keyboard.hide-no-focus` | API-05 | 无焦点时 `hideKeyboard` 仍走 success+complete，promise 返回 `:ok` | `{callErrMsg:"hideKeyboard:ok", order:["success","complete"], promiseReturned:true, promiseErrMsg:"hideKeyboard:ok"}` |
| `audio.context-surface` | NET-03 | `createInnerAudioContext` 的 play/pause/seek/setSrc 同步表面 | `{play:true, pause:true, seek:true, setSrc:true, pauseOk:true, setSrcOk:true}` |
| `audio.stop-voice-idle` | NET-03 | 无语音播放时 `stopVoice` 仍 success+complete | `{errMsg:"stopVoice:ok", order:["success","complete"]}` |
| `audio.background-family-idle` | NET-03 | 后台音频 play/pause/seek/stop 均 `:ok`；空闲时 `getBackgroundAudioPlayerState` 为 `fail not playing`，status 为 null | `{play:"playBackgroundAudio:ok", …, playerState:"getBackgroundAudioPlayerState: fail not playing", playerStatus:null}` |
| `map.context-attributes` | NET-12 | MapContext 方法面、中心点/缩放读取 | `{methods:{…8 个方法:true}, centerOk:true, latitude:23.1291, longitude:113.2644, scaleOk:true, scale:14}` |
| `share.show-menu-ok` | API-05 | `showShareMenu`/`hideShareMenu` 成功契约 | `{show:"showShareMenu:ok", hide:"hideShareMenu:ok"}` |
| `device.accelerometer-surface` | API-05 | 加速度计 start/off/stop 表面；无真实设备时不伪造事件 | `{start:"startAccelerometer:ok", fired:false, offOk:true, stop:"stopAccelerometer:ok"}` |
| `canvas.image-data-missing-canvas` | RENDER-05 | 缺 canvas 时 `canvasGetImageData` 走 fail+complete，errMsg 前缀正确 | `{settled:true, prefix:"canvasGetImageData:fail", order:["fail","complete"]}` |
| `event.catchtouchstart-stops-start-bubbling` | EVT-01 | `catchtouchstart` 阻断 start 冒泡；`bindtouchstart` 不阻断 | `[["start-inner"],["start-ctl-inner","start-ctl-outer"]]` |

门禁证据：

- 可变异：`event.catchtouchstart-stops-start-bubbling`、`map.context-attributes` 在
  `.scratch/verify-2026-12-04T18-21-11-402Z.json` 中 mutation target=FAIL、sentinel=PASS；
  `audio.context-surface` 初版 case 未检查 fixture 是否挂载，变异未被捕获；补上挂载断言后
  重录，`.scratch/verify-2026-12-04T18-25-08-856Z.json` 中 caught。
- 不可变异：8 条（settings ×2、keyboard、stopVoice、background 家族、share menu、accelerometer、
  canvas missing）在 `.scratch/verify-2026-12-04T18-27-32-568Z.json` 中 8/8 通过
  2 次稳定性 + 乱序运行，登记入 `research/quality/unmutable.json`。

## 3. 引擎实现补齐

| 修复 | 位置 | 行为 |
| --- | --- | --- |
| `getSetting` 形状 | `runtime/api/open.ts` | `authSetting` 只返回请求过的 scope；`subscriptionsSetting` 仅在 `withSubscriptions === true` 时出现，空账号形状为 `{ mainSwitch: true }`，不虚构 `itemSettings` |
| `hideKeyboard` 无焦点 | `runtime/api/`（键盘族） | 无焦点仍走 success+complete，promise 解析为 `:ok` |
| 旧版音频上下文 | `runtime/api/media.ts` | play/pause/seek/setSrc 的同步返回表面与 3.7.12 一致 |
| `stopVoice` 空闲 | `runtime/api/media.ts` | 空闲调用仍 success+complete |
| 后台音频家族 | `runtime/api/media.ts` | play/pause/seek/stop `:ok`；空闲 `getBackgroundAudioPlayerState` 抛 `fail not playing`，status 为 null；`seekBackgroundAudio` 增加 position 数值校验 |
| MapContext | `runtime/api/map.ts` | 元素缺失时回调 fail 而不是静默；方法与中心点/缩放读取对齐 |
| 分享菜单 | `runtime/api/ui.ts` | `showShareMenu`/`hideShareMenu` 成功契约 |
| 加速度计 | `runtime/api/`（设备族） | start/off/stop 表面；无设备不伪造事件 |
| `canvasGetImageData` | `runtime/api/`（canvas 族） | 缺 canvas 时 fail+complete，前缀 `canvasGetImageData:fail` |
| `app.json` debug | `runtime/index.ts`、`runtime/api/misc.ts`、`runtime/api/index.ts`、`tools/build/src/build.ts` | `debug` 进入 AppConfig，并使 `getAppBaseInfo().enableDebug`/`getSystemInfo*` 反映真实调试状态；`setEnableDebug` 同步 |
| textarea 回车 | `runtime/native.ts` | 默认 `confirm-type="return"` 回车插入换行；非 `return` 触发 `confirm` 且不插入换行 |
| 桥接能力 | `runtime/api/platform-bridge.ts`、`route.ts`、`open.ts` | 增加 `openEmbeddedMiniProgram`、`openOfficialAccountArticle` 的桥接/unsupported-fail 路径；`launchApp` 进入 button open-type |

其中前 9 项由新增的 3.7.12 case 直接验证；`app.json` debug、textarea 回车、桥接路径由单测验证
（`engineInputKeyboard`、`enginePlatformBridge`、`engineHostBlindspots` 等）。

## 4. 覆盖模型与处置台账

新增 `research/usage/dispositions.json`，把“语料里出现过、但不是 3.7.12 基础库可测行为”的特性
显式分流，覆盖模型据此把它们移出或标记出在范围分母：

- `host-injected`（7 个 API）：`openSetting`、`navigateToMiniProgram`、`requirePrivacyAuthorize`、
  `onNeedPrivacyAuthorization`、`openCustomerServiceChat`、`openEmbeddedMiniProgram`、
  `openOfficialAccountArticle` —— 能力整体由微信宿主拥有，Web 基础库无原生界面可复现。
- `non-standard`（9 个框架键）：`Page.mixins`、`App.getUserInfo`、`bindlintap`、`bindvalueChange`、
  `Page.bindViewTap`、`bindenter`、`bindvisible-change`、`Page.refreshI18n`、`bindclosed` ——
  语料/库/应用自己的别名或包装，不是平台钩子。
- `out-of-scope`：`worklet`（RENDER-06）、`onAccelerometerChange`/`startRecord`（NET-05）、
  `pageJson` 四个原生导航栏/背景键与 `appJson.sitemapLocation`（WXSS-08）。

新分母下最新全量候选（三份报告）为：整体 **95.6%**，API **96.8%（85/149）**，组件
**100%（32/32）**，框架 **89.9%（98/1990）**；语义 95.4%、视觉 100%、交互 100%。
唯一“单案阻塞”是 `previewMedia`（权重 4）：其参数契约要求可选的严格
`web.preview-media.current-out-of-range`，而 3.7.12 本身对越界 `current` 返回成功；引擎保持
与官方一致，因此该特性不计入 covered，也不把 strict 契约混入 798 基线。

## 5. 验证证据

```sh
# 引擎
cd /Users/mac/Documents/workspace/DBAA/fuck-miniprogram
pnpm typecheck                  # exit 0
pnpm test                       # 63 files / 654 tests, exit 0
pnpm conformance                # Layer 1 798/798; visual 60/60; interactive 48/48
pnpm conformance:coverage       # overall 95.6%

# 套件
cd /Users/mac/Documents/workspace/DBAA/fuck-miniprogram-conformance-tests
npm run check                   # 115 clauses, 798/798 mapped, 746 mutations + 52 unmutable, 0 unaccounted
```

报告位置：`.tmp/conformance-report.json`、`.tmp/visual-report.json`、
`.tmp/interactive-report.json`、`.tmp/usage-coverage.json`、`.tmp/driver.log`。

## 6. 边界（如实保留，不算“已完成”）

- **7 个 partial 条款**：`COMP-09`（groupSetData 的中间帧在 3.7.12 不可观测）、`RENDER-07`
  （真实滚动手势/惯性属交互层，3 个 group-D 场景官方宿主无法确认）、`API-07`（font face 的
  global/desc.scopes 无 Layer 1 观测面）、`NET-04`（键盘 caret/native 对话框是 3.7.12 自动化
  平台边界）、`NET-11`（媒体/文件宿主 UI 与授权弹窗）、`NET-12`（地图瓦片与真实地理权限、
  位置/POI 宿主 UI）、`NET-13`（真实点击/输入与 3 个 group-C 场景）。具体 gap 保留在
  `SPEC_MATRIX.md` 与 `fixtures/spec-matrix.json`。
- **严格 `web.*` 契约**：当前 1/3 通过（`web.save-image.empty-path`）；另外两条要求 3.7.12
  本身不具备的失败契约（越界 `current`、缺失文件回调），引擎按官方行为实现，故不计入 claim。
- **第三方宿主适配器**：`STANDARD.md` 已定义 Layer 1 宿主适配协议与报告格式，但本仓库只提供
  引擎自身的 runner；其他宿主的适配器仍需各自实现。
- **`appJson.debug` 的专用 profile case**：引擎侧已打通并由单测覆盖，套件侧 profile case 尚未添加。
- **7 条 partial 与若干 `host-injected` 能力**：只有拿到真实宿主/设备/官方模拟器能力后才能继续
  收口，不能用合成事件或假 UI 补齐。

## 7. 复现新增 case 的最小流程

```sh
cd /Users/mac/Documents/workspace/DBAA/fuck-miniprogram-conformance-tests
node tools/devtools/run.cjs --appid "$(cat .scratch/appid)" --fixtures \
  --ids settings.auth-shape,settings.subscriptions-gated,keyboard.hide-no-focus,\
audio.context-surface,audio.stop-voice-idle,audio.background-family-idle,\
map.context-attributes,share.show-menu-ok,device.accelerometer-surface,\
canvas.image-data-missing-canvas,event.catchtouchstart-stops-start-bubbling \
  --out /tmp/new11.json
node tools/gates/verify.cjs --ids audio.context-surface,map.context-attributes,event.catchtouchstart-stops-start-bubbling
node tools/gates/verify.cjs --skip-mutation --ids settings.auth-shape,settings.subscriptions-gated,keyboard.hide-no-focus,audio.stop-voice-idle,audio.background-family-idle,share.show-menu-ok,device.accelerometer-surface,canvas.image-data-missing-canvas
```
