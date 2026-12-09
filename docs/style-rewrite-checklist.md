# 样式改写收尾清单（代码改写之后）

> 2026-12-05 创建。配合 [`style-provenance.md`](./style-provenance.md) 使用。
> 前提规则：**数值可以按功能目标保留（尺寸、颜色、间距、动效时长）；结构 / 类名 / 规则文本 / DOM 表达才是暴露面。**
> 不得据此主张“样式整体不可版权”或“已无任何风险”——clean-room 结论只能由法务给出。

## 1. 删干净对官方的对齐注释

```sh
grep -rn "对齐官方\|结构与控制条\|官方基础库\|wx-audio-default\|wx-video-" packages/engine/src
```

要求 0 命中（行为语义注释如“官方 change 触发时机”不属于样式对齐，可保留，但不要出现“对齐外观/结构”措辞）。

## 2. 确认改写文件无逐字官方规则文本 / 官方类名

- [x] 类名 / 标签清单不再出现 `.wx-video-*`、`wx-audio-default`、`wx-live-player`、`wx-live-pusher`、
      `.wx-progress-bar`、`.wx-checkbox-box`、`.wx-radio-box`、`.wx-map-*`、`.wx-ad-placeholder`、
      `.wx-live-pusher-placeholder`、`.wx-official-account` 等官方名。
- [x] 对本地官方 3.7.0 包做**声明级抽查**：不得存在“整条规则与官方同文、仅换选择器前缀”的情况；
      取值可以相同，但选择器、规则分组、声明顺序、变量化方式必须不同。
- [x] DOM 层级不再与官方 `.wx-video-bar > .wx-video-controls > .wx-video-progress-wrapper > ...` 一一对应。
- [x] 抽查命令（仅本地取证，官方包不随仓库分发）：

```sh
# 结构化复核：逐字规则数、官方类名残留、≥75% 声明重合数
node scripts/style-similarity.mjs            # 默认读取 ~/.wxa-runner/baselib/3.7.0/WAWebview.js
# 或显式指定本地官方包
node scripts/style-similarity.mjs --official <WAWebview.js>
```

## 3. 更新测试中的类名 / 选择器

- [x] `tests/unit/engineBuiltinAppearance.test.ts`（video/audio 计算样式断言）
- [x] `tests/unit/engineStyleRouting.test.ts`、`tests/unit/engineHostBlindspots.test.ts`
- [x] 全仓搜一遍旧类名：

```sh
grep -rn "fmp-video-\|fmp-audio-\|fmp-progress-\|fmp-checkbox-box\|fmp-radio-box\|wx-progress-bar\|wx-checkbox-box" tests/
```

断言应继续按**计算值**（尺寸、颜色、显隐、可点区域）验证契约；类名只作为定位手段，不要断言“类名等于官方结构”。

## 4. 重跑全部验证（顺序固定，报告留在 `.tmp/`）

```sh
pnpm typecheck                     # tsc --noEmit
pnpm test                          # 全量 vitest
npm run conformance                # 798 + visual 60 + interactive 48（--driver）
node scripts/style-baseline.mjs    # 重新生成 .tmp/style-baseline.json，日期必须换新
```

- [x] `.tmp/conformance-report.json`：798/798，failed 0
- [x] `.tmp/visual-report.json`：60/60
- [x] `.tmp/interactive-report.json`：48/48
- [x] 旧报告不得冒充新结果：改写后的报告时间戳必须晚于最后一次代码提交。

## 5. 更新文档与对外表述

- [x] `docs/style-provenance.md` 改为“已改写”状态并附新报告日期；未完成的部分如实标注。
- [x] README / COVERAGE / STATUS 中任何“独立实现 / clean-room / 无官方代码”措辞与当前状态对齐。
- [x] 在法务审查结论出来前，不出现“无侵权代码”“完全净室”等结论性表述。

## 6. 提交前最后核对

- [x] 仓库与 npm 包不包含官方基础库（`wxa-baselib` / `WAWebview.js` / `WAService.js`）或 `wxa-runner` 内容。
- [x] `fixtures/visual/` 参考图仍只来自官方 3.7.12 渲染录制，套件中未混入官方 CSS 文本。
- [x] 记录本次改写的日期与验证报告路径（不得倒填历史日期）。

## 7. 本次执行结果（2026-12-05）

- 旧类名/对齐注释：0 命中；官方类名残留：0；整条规则声明集与官方完全相同：0（引擎 212 条规则 vs 本地 3.7.0 包 3895 条）。
- 全量测试：63 文件 / 654 测试通过；`pnpm typecheck` 通过。
- 三层 conformance：Layer 1 **798/798**、视觉 **60/60**、交互 **48/48**；首次默认 240s 等待超时，加长 `--timeout 900000` 后通过。
- 使用加权覆盖：**95.6%**（与改写前一致）。
- clean-history/`--orphan` 未执行；旧仓历史、forks、npm 版本仍在，需维护者确认后再操作（见 provenance §4）。
