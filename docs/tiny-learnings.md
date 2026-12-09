# Tiny 引擎借鉴笔记

> 调研对象：[YufJi/tiny](https://github.com/YufJi/tiny)，阅读提交 `528c676`（2026-12-04，`next` 分支）。
> 适用仓库：`fuck-miniprogram`（引擎）与 `fuck-miniprogram-conformance-tests`（套件）。
> 本文只记录**可以借鉴的部分**和**实测结论**；Tiny 的架构、实现和数值不是我们的目标。

## 0. 一句话结论

Tiny 值得借的是 **32 篇 ADR 里的行为契约、组件基线的验证方法、宿主桥接的职责划分**；
不值得借的是它的双侧树/glass-ease 架构、3.17.5 的皮肤数值，以及它作为"参考实现"的地位——
实测它连我们的套件都不能原样跑起来，事件、WXS、复用、Observer、平台 API 大量未实现。

## 1. 这个项目是什么

- 基于 `glass-easel` 的小程序引擎：service 逻辑树 + render 树、版本化 bridge、独立编译器、
  浏览器调试器、Rust/wasm host core、iOS 宿主。
- MIT，目标微信 **3.17.5** WebView + glass-easel；自评对齐度约 61%。
- 结构与我们同构：`packages/{runtime,api,bridge,template-compiler,stylesheet-compiler,wxs-runtime}`、
  `hosts/web`、`tools/cli`、`tests/host`；阅读成本低。
- 它的文档比实现完整：ADR、验收门禁、组件基线、对拍脚本都可以当"问题清单"用。

## 2. 引擎可立即行动的缺陷线索（P0）

### 2.1 rpx 转换会误伤 `url()` 和字符串

我们的实现是裸正则：

- `packages/engine/src/compiler/wxss.ts:71` `rpxToCalc()`
- `packages/engine/src/compiler/wxss.ts:106` `compileWxss()`
- `packages/engine/src/runtime/builder.ts:343`（动态 `style` 属性）
- `packages/engine/src/runtime/wxs-descriptor.ts:54`（WXS `setStyle`）

在 dist 上直接复现：

```text
rpxToCalc('background:url("/a-10rpx.png");width:100rpx;content:"20rpx"')
→ background:url("/acalc(-10 * var(--fmp-rpx)).png");width:calc(100 * var(--fmp-rpx));content:"calc(20 * var(--fmp-rpx))"
```

Tiny 的 [ADR-0022](https://github.com/YufJi/tiny/blob/next/docs/adr/0022-inline-rpx-at-template-boundary.md)
记录的是同一类坑（P0-6）：裸正则会把 `url(...)` 和引号里的 `10rpx` 一起改写。
它的修复是一个小 tokenizer：遍历文本，原样复制引号、注释和 `url(...)` 载荷，只转换真正的数字 + `rpx`。

**建议**：抽一个共享 tokenizer，替换上述四个调用点；WXSS、静态内联 style、动态 style、WXS `setStyle`
四条路径共用；再补一个 `css.rpx-tokenizer` case（见 §8）。

### 2.2 长按无条件吞掉 tap

`packages/engine/src/runtime/gesture.ts:243` 在 350ms 计时器触发时无条件设置
`suppressClickUntil`；`gesture.ts:346` 随后的 click 被吞掉。也就是说：

> 一个只绑 `bindtap` 的普通 `view`，按住超过 350ms 再松手，**不会触发 tap**。

Tiny 的 [ADR-0023](https://github.com/YufJi/tiny/blob/next/docs/adr/0023-event-mark-and-longpress.md)
（P0-8）给出的官方语义是：**只有按压目标或祖先真的监听了 longpress 才吞 tap**；否则慢点击仍然
应该触发 tap。它的修法是编译时给有 longpress 绑定的元素打标记，手势层沿祖先链查标记。

**先验证再修**：在 3.7.12 模拟器上录一条"450ms 按住、只绑 tap 的 view"轨迹，确认官方行为；
然后用同样的标记方案修 gesture，并补 `event.tap-after-longpress-without-listener` case。

当前套件的盲区：`pages/suite/index.wxml:286` 的 `#touch-box` 本身绑了 `bindlongpress`，
`cases/event-object.js:108` 只覆盖了"有 longpress 监听"的分支。

## 3. 可逐条对照的行为契约

这些 ADR 是可测量的契约，适合拿来审计我们的实现；表中"我们现状"是 2026-12-05 的核对结果。

| Tiny ADR | 契约 | 我们现状 | 动作 |
| --- | --- | --- | --- |
| 0017 | `setData(patch, callback)` 回调在视图提交后执行 | 已用 `afterRender` 排队：`packages/engine/src/runtime/store.ts:226`；套件 `page.callback-after-render` / `contract.setdata-render-callback` 覆盖 | 保持；可补"回调里量几何"的版本 |
| 0021 | 组件 `ready` 在 `onLoad` 之后、首次渲染之后，能 measure 到非零几何；嵌套 ready 顺序为 shadow 后代 → host → light/slot 后代 | 顺序正确：`packages/engine/src/runtime/index.ts:1107` 之后才 `flushComponentLifecycles()`（`:1114`），`onReady` 在 rAF（`:1125`） | 补几何断言与嵌套顺序 case |
| 0024 | `dataDeepCopy: simple`：setData 后修改源对象不影响视图；`Date`/函数引用保留；`groupSetData` 回调的 `this` 正确 | 页面数据每实例 `clone`（`packages/engine/src/runtime/index.ts:1055`）；组件 `cloneData`；`groupSetData` 直接调用（`component.ts:363`），但 setData 本身按微任务合并 | 核对 `Date`/函数语义；`groupSetData` 的中间态在 3.7.12 上已被套件记录为不可观测（`component.group-set-data-applies-each-update`），无需复刻分组帧 |
| 0026 | resolved 的 `{ errMsg: '<api>:fail ...' }` 必须走 fail；未实现的宿主 API 返回 `:fail not implemented` | 与 "No more silent `:ok`" 原则一致；套件已记录 errMsg 形状 | 保持；新增 API 时沿用 |
| 0027 | 未知 `wx.*` 为 `undefined`；`canIUse` 不撒谎；`SDKVersion` 真实 | 套件有 `system.can-i-use-forms`；桥接文档要求诚实失败 | 保持 |
| 0011–0016 | 宿主权威状态、宿主拥有连接、bridge 只做协议、一个注入的通信句柄；`*Sync` 走同步通道而不是缓存快照 | 与 `docs/mocking.md` 的"宿主能力走桥接、网络走 CacheManager"一致；socket/network 也按宿主连接归属 | 用它的 ADR 作为设计交叉检查，不引入 Rust/split |
| 0020 | 元素身份 render-local；keyed 重排后同一元素身份稳定 | 我们的 DOM 直出以元素引用为身份，套件 `reuse.keyed-reorder-identity` 通过 | 保持 |
| 0022 / 0023 | 内联 rpx 的 tokenizer；mark 继承 / longpress 吞 tap 的条件 | 见 §2 | 修 |

## 4. 组件皮肤：只借方法，不借数值

Tiny 的 ADR-0029–0034 给出了 3.17.5 模拟器实测的组件基线，但这些数值**不能直接搬**：

- 我们的 `packages/engine/src/runtime/native.ts:2221` 仍是旧 WeUI token（184px 宽、17px、4px 圆角、
  24px 行高），而套件的 `state.button.type=default/primary/warn` 视觉参考在 3.7.12 上都能通过。
- 同一天，Tiny 在 3.17.5 上的 button 是 375×46、18px、5px 圆角、黑色默认文字（`hosts/web-components/src/components/button/index.css`）。
- 两边各自通过自己的基线，说明 **3.7.12 与 3.17.5 的皮肤真的不同**；照抄 Tiny 的数值会破坏我们的参考。

可以借的：

1. **computed-style 矩阵方法**。Tiny 用 DevTools 自动化读 44 组 button 的 32 个 computed 属性
   （`scripts/wechat-parity-button-compare.mjs`），逐项对比。我们的 `render.*` case 已经在读
   `computedStyle`，但只覆盖默认状态；把"组件 × 状态"矩阵补上，可以把像素级 visual 失败转成
   token 级可诊断断言（button plain、slider 就是现成的例子）。
2. **具体审计点**：picker-view 的 200px/34px 行/indicator 83；cover-image 的 100% 尺寸；
   match-media 的 `display:block`；root-portal 的平台字体栈。逐条在我们的实现和套件里核对。
3. **plain button 的结论**：Tiny 的 plain 也是真实 1px `#353535` 边框 + `::after` 关掉；
   这支持我们 ROADMAP 里的判断——参考图里更浅的边缘是模拟器重采样，不是另一个 CSS 颜色。

## 5. 宿主 API 与桥接

Tiny 的 ADR-0011/0012/0013/0016 把我们最近在做的桥接方向写得更正式：

- 内核不保存 system/storage 快照，`*Sync` 走宿主提供的同步通道；
- 宿主拥有连接，runtime 只拿到注入的 `connection` / transport；
- bridge 包只做协议、帧校验、请求关联、超时，不含 MessagePort 实现；
- 未实现的 API 必须 fail，不能 resolved `:ok`；未知 `wx.*` 返回 `undefined`，`canIUse` 诚实。

这与 `docs/mocking.md` 的职责划分和 socket 桥接的归属判断一致。可借的是**语义**：
单一事实来源、宿主拥有状态/连接、同步通道与异步桥分开；不借 Rust host core、双侧树和 pageframe。

## 6. 测试与工程方法

| 方法 | Tiny 的做法 | 我们可以怎么用 |
| --- | --- | --- |
| 组件样式矩阵 | 44 组 button + form-controls / picker-view / inputs / visual-batch / cover-batch fixtures，DevTools 读取 computedStyle | 扩展现有 `render.*`，录 3.7.12 的 per-variant 矩阵；把 visual 像素失败降级为 token 失败 |
| 轨迹对拍 | 同一 fixture 在微信与 Tiny 各跑一遍，normalize 后逐 checkpoint diff（16 个检查点） | 对顺序契约（ready 顺序、setData callback、事件序列）可做同样的 trace 对比；套件目前是逐 case 终态 |
| payload 预算 | 2000 行页面，单行更新 / 建一个组件的 payload 占首屏 <0.1% | 我们可改成 DOM/effect 层面的基准，防止路径 trie 和 keyed 列表优化回退 |
| 分层检查 | `check:runtime-purity` / `check:runtime-layers` 从入口遍历依赖图，禁止 `window`/`document`/`@tiny/host-*` 或跨层导入 | 守住 `packages/engine`（runtime/compiler）与私有 `tools/build` / `packages/cli` 的边界 |
| 真实工程 fixture | Taro 3 预编译产物、官方 demo 子集、weapp-vite 产物 | 补一个 Taro 3 固定产物做端到端回归（递归模板、外部 WXS、webpackJsonp） |
| ADR 文档 | 一决定一篇，Accepted 后不改写；过期内容删除 | 把 ROADMAP 里的大段叙事拆成可引用的 ADR，避免"计划当事实" |

## 7. 实测：Tiny 跑我们的套件

### 7.1 方法

1. 用 Tiny 源码构建它的编译器（仓库未提交 `dist`）。
2. 编译 conformance suite：19 个页面、73 个组件，约 2 秒，只有一条 `this attribute is deprecated` 警告。
3. 用 Tiny 部署版 devtool（同 commit 的 wasm host）加载产物：拦截 `runtime/apps.json` 与
   `runtime/apps/suite/generated/**`，把编译产物喂进去。
4. 从 service iframe 执行 `getCurrentPages().find(p => p.route === 'pages/suite/index').runSelected(ids)`，
   等待 `suite.report`。

### 7.2 Tiny 连套件都不能原样跑

| 缺口 | 现象 | 临时处理（只改临时副本） |
| --- | --- | --- |
| `app.json` `resolveAlias` 不支持 | 服务 bundling 报 `Could not resolve "@fixtures/module-state.js"`，回退成未打包的 CommonJS，页面脚本 `require is not defined`，整页不激活 | 把一处 `require("@fixtures/...")` 改成相对路径 |
| `componentGenerics.default` 不支持 | 渲染线程抛 `Cannot find default component for generic "formatter"`，页面永远不 ready | 去掉默认泛型，给两个实例都传显式 `generic:formatter` |

这两条是 Tiny 的实现缺口，不是套件问题；也说明"照着它抄"不可行。

### 7.3 结果

同一批 **475 个非导航/非网络/非 driver 的 case**，两边共同执行 **464 个**：

| | Tiny | 我们的引擎 |
| --- | --- | --- |
| 通过 | **211 / 464（45.5%）** | **464 / 464（100%）** |
| 全量套件参考 | 未跑（子集已排除网络/路由/canvas/fs 等重灾区，全量只会更低） | 744 / 751（`ROADMAP.md`） |

Tiny 的类别通过率（两批合并）：

| 类别 | 通过率 | 备注 |
| --- | ---: | --- |
| template / wxml / css / slot / style / export / base64 | 100% | 核心编译与基础 API 扎实 |
| property | 12/13 (92%) | 属性类型转换 |
| contract | 23/26 (88%) | setData/observer/behavior 契约大部可用 |
| model | 5/7 (71%) | 数字回写变字符串 |
| idiom | 10/16 (63%) | 编译框架产物部分不兼容 |
| storage | 15/29 (52%) | 批量/加密/特殊值/容量边界缺失 |
| event | 9/23 (39%) | 自定义事件 bubbling/capture 不工作；mark/mut-bind 部分可用 |
| reuse | 6/26 (23%) | keyed 重排身份全 false |
| wxs | 5/24 (21%) | state 隔离/共享、owner.*、change:prop 几乎全挂 |
| observer | 2/10 (20%) | IntersectionObserver 基本没接 |
| component / render | 11/75 / 9/51 | 大部分被 SelectorQuery 挡住；可见 button 375×46 vs 3.7.12 的 184×40 |
| audio / fd / generic / buffer-url / random / clipboard | 0–13% | 多个 API 直接不存在 |

### 7.4 失败分类（重要）

- **101 / 253（40%）是"观测不到"**：Tiny 的 `SelectorQuery.fields({ properties, computedStyle })`
  直接丢弃字段，只支持 `node`/rect（`packages/api/src/selector-query.ts:61`）；套件的
  `component.defaults.*` / `render.*` 大量读不到值。把这部分剔除后，可观测通过率约 **58%**。
- **版本漂移**：Tiny 目标 3.17.5，套件参考 3.7.12；button 尺寸/token、SDKVersion（Tiny host 报 3.0.0）
  等差异不是"没实现"，但也不是我们的目标。
- **真实语义缺口**：事件 bubbling/capture、WXS owner/change:prop、keyed 复用身份、IntersectionObserver、
  dataset 类型（`[4,7]` 变 `["4","7"]`）、`this.selectComponent`（组件实例）、默认泛型、
  `wx.env.USER_DATA_PATH`、`wx.createBufferURL`、`wx.batchSetStorageSync`、`wx.createWebAudioContext` 等。
- **结论**：Tiny 不能当 oracle，也不能当"补齐清单"；它的 ADR 只能当**假设来源**，最终必须在
  3.7.12 上重新录制。

## 8. 套件可补的 case 候选

以下都按套件流程走：先补 docs 来源，再在 3.7.12 上录制，最后过 stability/order/mutation gates。

| 建议 case | 契约 | 当前覆盖 |
| --- | --- | --- |
| `css.rpx-tokenizer` | rpx 只转换真实数值 token；`url("...10rpx...")`、`content:"20rpx"` 原样保留；WXSS / 内联静态 / 动态 style / WXS setStyle 四路径一致 | 只有 `fixtures/controls.wxml:14` 的静态内联 rpx（`cases/controls.js:34`） |
| `event.tap-after-longpress-without-listener` | 只绑 tap 的元素按住 450ms 后仍收到 tap | 只测了绑了 longpress 的 `#touch-box` |
| `component.ready-first-render-geometry` | `onLoad` 内 ready 未运行；ready 时几何非零；嵌套 ready 顺序 | 只测了 `created → attached → ready` 顺序 |
| `setdata.callback-sees-rendered-geometry` | setData 回调里 selector query 看到新尺寸 | 已有文字提交证据（`#stamp`），缺几何版本 |
| `page.instance-data-isolation` | 同一路由两个页面实例的嵌套 data 不共享 | 无 |
| `query.fields-contract` | `fields({ properties, computedStyle, dataset, size })` 的返回形状与类型（dataset 保留 number/boolean） | 被 `component.defaults.*` / `render.*` 隐式依赖；建议单独钉一个 case，观测层坏了能直接定位 |

`module.resolve-alias-require` 和 `generic.default` 已经存在；这次只是发现 Tiny 在编译/启动阶段就失败，
不需要新增 case，但可以把"编译期失败"与"运行期失败"分开记录。

## 9. 不要借鉴的部分

- **架构**：glass-easel、双侧树、pageframe、Rust host core。我们的差异点就是纯 Web 单线程、无 bridge。
- **数值**：3.17.5 的组件 token、皮肤尺寸、SDKVersion。用 3.7.12 自己的录制。
- **实现**：Tiny 的事件/WXS/复用/Observer 本身就不完整，不能作为行为参考。
- **自评分数**：61% 是它自己的口径，不能拿来推断我们的覆盖率。

## 10. 建议执行顺序

1. 修 rpx tokenizer，补 `css.rpx-tokenizer` case。
2. 在 3.7.12 上复验"无 longpress 监听的慢点击仍触发 tap"，确认后修 gesture + 补 case。
3. 补 ready 几何 / setData 回调几何 / 页面实例数据隔离三个 case（引擎大概率已通过，先把契约锁住）。
4. 补 `query.fields-contract`，再按 Tiny 的矩阵模式录 button / 表单控件 computed-style 矩阵。
5. 可选：2000 行 setData 基准、runtime 分层检查、Taro 3 fixture。

## 参考

- Tiny 仓库：<https://github.com/YufJi/tiny>（本次阅读 `528c676`）
- 关键 ADR：0011–0017、0020–0027、0029–0034（`docs/adr/`）
- Tiny 的对拍脚本：`scripts/wechat-parity-button-compare.mjs`、`scripts/wechat-parity-trace.mjs`、
  `scripts/wechat-parity-oracle.mjs`
- 我们的桥接契约：`docs/mocking.md`
- 套件工作流：`fuck-miniprogram-conformance-tests/AGENTS.md`、`SPEC_MATRIX.md`
- 本次实测报告（临时，不入库）：`/tmp/tiny-suite-batch.json`、`/tmp/tiny-suite-batch2.json`、
  `/tmp/engine-subset.json`
