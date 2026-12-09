# Tiny 借鉴清单落地报告

> 2026-12-05 · 对应 [`docs/tiny-learnings.md`](./tiny-learnings.md) §2–§10 的可执行项。
> 两个仓库：`fuck-miniprogram`（引擎）与 `fuck-miniprogram-conformance-tests`（套件）。

## 0. 结果摘要

| 项目 | 结果 |
| --- | --- |
| 引擎 rpx tokenizer | 已修复；`tests/unit/engineRpx.test.ts` 9 条通过 |
| 引擎长按/tap 仲裁 | 已修复；`tests/unit/engineGestureLongpress.test.ts` 3 条通过 |
| 引擎 `wx:for-items` 旧别名 | 已修复（全量 conformance 暴露）；`tests/unit/engineWxmlForItems.test.ts` 1 条通过 |
| 引擎全量测试 | **63 文件 / 642 测试全部通过**（typecheck 绿） |
| 套件新增 case | **7 条**，3.7.12 录制全部 PASS |
| 引擎跑新增 case | **7 / 7 PASS** |
| 引擎全量 Layer 1 conformance | **787 / 787 PASS**（含新增 7 条） |
| 引擎完整 conformance | Layer 1 **787/787**；视觉 **60/60**；交互 **48/48** |
| 套件观测/参考 | observations **780 → 787**；`reference.js` 重建 |
| 套件 spec matrix | **787 / 787 cases mapped**，114 个条款（107 covered / 7 partial / 0 missing） |
| 套件 mutation ledger | **743 mutation + 44 unmutable = 787，0 unaccounted** |
| 套件 gate（7 条新增） | **7 / 7 ids pass**；每个 mutation 均 caught，sentinel 保持 PASS |
| 套件离线检查 | `npm run check` **全绿** |

## 1. 引擎改动

### 1.1 rpx tokenizer（P0）

- 新增 [`packages/engine/src/rpx.ts`](../packages/engine/src/rpx.ts)：单次遍历的词法转换。
  - 原样保留单/双引号字符串（含反斜杠转义）、`/* ... */` 注释、`url(...)` 载荷
    （大小写不敏感，引号内括号不打断，未加引号时按括号配对）。
  - 只有真正的数值 + `rpx` token 变为 `calc(N * var(--fmp-rpx))`。
  - 前导边界防止选择器/标识符被改写：`.w-10rpx`、`#a-10rpx`、`abc10rpx`、`--token-10rpx` 不变。
  - 尾随边界防止 `10rpxfoo` 被改写。
- 替换四个调用点：
  - [`compiler/wxss.ts:71`](../packages/engine/src/compiler/wxss.ts)（`rpxToCalc` 重导出）与 `compileWxss`
  - [`runtime/builder.ts:340`](../packages/engine/src/runtime/builder.ts)（动态 `style`）
  - [`runtime/wxs-descriptor.ts:54`](../packages/engine/src/runtime/wxs-descriptor.ts)（WXS `setStyle` 字符串与逐属性值）
- `geometry.ts` / `native.ts` 的单值尺寸解析保持不变（它们不是 CSS 文本）。

### 1.2 长按与 tap 仲裁（P0）

- [`runtime/gesture.ts`](../packages/engine/src/runtime/gesture.ts)：
  - 新增 `LONGPRESS_BINDINGS`（`WeakSet`）、`markLongPress(el)`、`hasLongPressBinding(target)`；
    后者沿 [`runtime/hosts.ts`](../packages/engine/src/runtime/hosts.ts) 的 `logicalParent` 走祖先链，
    正确处理 `virtualHost`。
  - 350ms 计时器不再无条件设置 `suppressClickUntil`；松手时只有
    `longFired && hasLongPressBinding(target)` 才吞 tap，`moved` / `didScroll` 仍无条件吞。
- [`runtime/builder.ts`](../packages/engine/src/runtime/builder.ts) 的 `Builder.on`：绑定
  `longpress` / `longtap`（bind / catch / capture / mut / WXS responder 共用入口）时标记元素。
- 行为结果：只绑 tap 的 view 按住 450ms 仍触发 tap；绑定 longpress 的 view（或祖先绑定）
  触发 longpress 并吞掉随后的 tap。

### 1.3 `wx:for-items` 旧别名

- 全量 conformance 的唯一失败 `alias.for-items-matches-for` 暴露：引擎只识别 `wx:for`，
  `wx:for-items` 被当作普通属性，渲染出 `undefined:undefined`。
- [`compiler/codegen.ts`](../packages/engine/src/compiler/codegen.ts)：`forSource()` 同时接受
  `wx:for` / `wx:for-items`，列表节点过滤掉别名属性；生成代码与 `wx:for` 完全一致。

### 1.4 引擎验证

```sh
cd /Users/mac/Documents/workspace/DBAA/fuck-miniprogram
pnpm build
pnpm typecheck
pnpm test                       # 63 files / 642 tests passed
node scripts/run-conformance.mjs --ids css.rpx-tokenizer,event.longpress-tap-arbitration,component.ready-first-render-geometry,setdata.callback-sees-rendered-geometry,page.instance-data-isolation,query.fields-contract,render.style-matrix --driver
# 7/7 passed
node scripts/run-conformance.mjs --driver   # 787/787 passed
pnpm conformance                            # Layer 1 787/787, visual 60/60, interactive 48/48
```

## 2. 套件新增 case

| Case id | 契约 | 夹具/页面 | 3.7.12 实际值 |
| --- | --- | --- | --- |
| `css.rpx-tokenizer` | WXSS / 静态内联 / 动态 style / WXS setStyle 四条路径都只转换真实长度 token，`url()` 与引号字符串原样保留 | `fixtures/rpx-tokenizer.{wxml,wxss}`、`components/rpx-token-probe/` | `{"wxss":[true,60],"static":[true,50],"dynamic":[true,65],"wxs":[true,70]}` |
| `event.longpress-tap-arbitration` | 无 longpress 监听时慢点击仍为 tap；有监听时 longpress 吞 tap | `fixtures/longpress-tap.wxml` | `{"tapOnly":["tap"],"bound":["longpress"]}` |
| `component.ready-first-render-geometry` | ready 在 onLoad 之后、首次渲染之后，可量到非零几何 | `components/timing-probe/` | `[true,true]` |
| `setdata.callback-sees-rendered-geometry` | setData 回调里 query 看到新几何 | `#callback-geometry` | `[120,true]` |
| `page.instance-data-isolation` | 同一路由两个页面实例的嵌套 data 互不共享 | `pages/instance/` | `["mutated","seed","mutated","second"]` |
| `query.fields-contract` | fields 返回 id/dataset/rect/size/properties/computedStyle；dataset 保留 number/boolean | `#measure`、`#native-switch` | `{"id":"measure","amount":"number","enabled":"boolean","code":"02","width":64,"display":"block","checked":false,"switchDisplay":"inline-block"}` |
| `render.style-matrix` | button 六态 + switch/checkbox/radio/slider 的 host 盒、display、颜色、边框、字号 token | `fixtures/style-matrix.wxml` | 13 个变体的录制对象，引擎实际值与 3.7.12 **完全一致** |

### 2.1 套件工作流落地

- 观测：`fixtures/devtools-3.7.12-observations.json` 780 → 787。
- 参考：`node tools/gates/record.cjs --report .scratch/run-new7e.json --ids ...` 追加 7 条并重建 `fixtures/reference.js`。
- 条款：新增 `RENDER-08`（button/form-control computed-style 矩阵）；其余映射到
  `WXSS-01`、`EVT-04`、`COMP-01`、`WXML-07`、`RENDER-02`；`node tools/spec-matrix.cjs`
  生成 `SPEC_MATRIX.md`，787/787 mapped。
- 变异：新增 7 个 `tools/gates/mutations/<id>.json`，全部通过
  `node tools/gates/verify.cjs`：2 次稳定性 + 乱序 + mutation；每个 id
  `stable=true`、`orderSafe=true`、`baselinePass=true`、mutation `target=FAIL`、`sentinel=PASS`。
- 离线：`npm run check` 全绿（含 `check:mutations` 743 mutation + 44 unmutable，0 unaccounted）。

## 3. 过程中发现并处理的坑

1. **DevTools 打包器会合并 `cases/*.js` 顶层作用域**：普通 `const` 必须模块唯一。新增模块的
   `ROUTE` / `VARIANTS` / `FIELDS` / `PLACEHOLDER` / 通用函数名已全部加模块前缀；套件
   `AGENTS.md` 已记录该规则。
2. **批量改名误伤字符串**：`style` 函数改名时把 `"render.style-matrix"` 也改掉，导致 case
   被 `runSelected` 过滤。已修正 case id，并重录确认。
3. **3.7.12 的 SelectorQuery 不返回自定义组件 properties**：`#bound`（state-probe）的
   `flavor` 查询为空；case 改用内置 `#native-switch` 的 `checked`，仍覆盖 properties 契约。
4. **DevTools 自动化会话会互相抢占**：默认 auto-port 9420 上有并行会话时，录制会连到别的
   项目并返回错误的 case 集合。本次用独立 auto-port 完成录制与 gate；正常单人环境下无需此操作。

## 4. 未纳入本次（文档 §10 标记为可选）

- 2000 行 setData 性能基准测试；
- runtime 分层检查脚本；
- Taro 3 / weapp-vite 真实工程 fixture。

三项都是工程护栏/额外 fixture，不是本次缺陷清单中的 bug；已有全量单测和 787 条 conformance
覆盖，若需要可作为下一步独立任务。

## 5. 复现与证据

- 引擎报告：`/tmp/engine-full-driver2.json`、`/tmp/engine-new-cases2.json`、`/tmp/engine-test.log`
- 套件录制：`.scratch/run-new7e.json`（7/7 PASS，3.7.12）
- 套件 gate：`.scratch/verify-2026-12-04T17-27-39-633Z.json`（7/7 ids pass）
- 套件检查：`npm run check` 日志
- 说明：套件 repo 同时有并行会话的 `lifecycle-option` / `alias` / `event` 补充；本报告只声明
  上述 7 条新增 case 与引擎修复的验证结果，最终 `npm run check` 已在该合并工作树上跑绿。
