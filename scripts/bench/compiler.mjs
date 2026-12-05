/**
 * 编译器基准：Node 里测 parse / generate / compileWxss / compileWxs / compileModule。
 */
import { loadCompiler, measure } from './harness.mjs';

const { parse, generate, compileWxss, compileWxs, compileModule } = await loadCompiler();

function nodes(count) {
  return Array.from(
    { length: count },
    (_, i) =>
      `<view class="card card-${i}" data-index="${i}"><text class="title">{{title${i}}}</text>` +
      `<text class="desc">{{items[${i}].name}} - {{items[${i}].value}}</text>` +
      `<image class="icon" src="/assets/${i}.png" mode="aspectFit"></image></view>`
  ).join('');
}

const realistic = `
<view class="page">
  <view class="header"><text class="title">{{title}}</text><text class="sub">{{subtitle}}</text></view>
  <view wx:if="{{loading}}" class="loading"><text>加载中</text></view>
  <view wx:elif="{{empty}}" class="empty"><text>暂无数据</text></view>
  <view wx:else class="list">
    <view wx:for="{{items}}" wx:key="id" class="row {{item.cls}}" data-id="{{item.id}}" bindtap="onTap" catchtouchmove="onMove">
      <image class="avatar" src="{{item.avatar}}" mode="aspectFill"></image>
      <view class="meta">
        <text class="name">{{item.name}}</text>
        <text class="desc">{{item.desc}}</text>
        <text class="price">¥{{item.price}}</text>
      </view>
      <view wx:if="{{item.badge}}" class="badge">{{item.badge}}</view>
    </view>
  </view>
  <view class="footer"><button bindtap="onMore" disabled="{{noMore}}">加载更多</button></view>
</view>
`;

const wxss = Array.from(
  { length: 500 },
  (_, i) =>
    `.card-${i} { width: ${i + 100}rpx; height: ${i + 40}rpx; margin: 12rpx 24rpx; padding: 8rpx; background: #fff; border-radius: 8rpx; }\n` +
    `.card-${i} .title { font-size: 28rpx; color: #333; line-height: 44rpx; }\n` +
    `.card-${i} .desc { font-size: 24rpx; color: #999; }\n`
).join('\n');

const wxs = `
var utils = require('./utils.wxs');
var cache = {};
function format(value, digits) {
  if (value == null) return '';
  var rounded = Math.round(value * 100) / 100;
  return rounded.toFixed(digits || 2);
}
function sum(list) {
  var total = 0;
  for (var i = 0; i < list.length; i++) total += list[i].value || 0;
  return total;
}
function pick(item, key) { return item && item[key] != null ? item[key] : ''; }
module.exports = { format: format, sum: sum, pick: pick, utils: utils, cache: cache };
`;

const moduleSource = `
import { format } from './utils';
import config from './config.json';
export const VERSION = '1.0.0';
export function load(id) { return format(config.base + id); }
export default { load, VERSION };
`;

export async function runCompilerBench() {
  const report = {};
  for (const [name, source] of Object.entries({ 'wxml-200': nodes(200), 'wxml-2000': nodes(2000), 'wxml-realistic': realistic })) {
    report[`${name}.parse`] = await measure(() => parse(source), { rounds: 9, warmup: 3 });
    const ast = parse(source);
    report[`${name}.generate`] = await measure(() => generate('pages/bench/index', ast), { rounds: 9, warmup: 3 });
    report[`${name}.parse+generate`] = await measure(() => generate('pages/bench/index', parse(source)), { rounds: 9, warmup: 3 });
  }
  report['wxss-1500-rules'] = await measure(() => compileWxss(wxss), { rounds: 9, warmup: 3 });
  report['wxs-module'] = await measure(() => compileWxs(wxs), { rounds: 9, warmup: 3 });
  report['module-esm'] = await measure(() => compileModule(moduleSource, 'module.js'), { rounds: 9, warmup: 3 });
  report['module-cjs'] = await measure(() => compileModule('module.exports = { a: 1 };', 'module.js'), { rounds: 9, warmup: 3 });
  return report;
}
