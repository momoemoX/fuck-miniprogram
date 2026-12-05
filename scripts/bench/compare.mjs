/**
 * 对比两次基准结果：node scripts/bench/compare.mjs baseline opt
 *
 * 逐指标给出「优化前 → 优化后 / 加速比」，运行时指标同时核对绑定执行次数是否一致。
 */
import fs from 'node:fs';
import path from 'node:path';
import { scratch } from './harness.mjs';

const [before = 'baseline', after = 'opt'] = process.argv.slice(2);
const read = label => {
  const file = path.join(scratch, `${label}.json`);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
};

const a = read(before);
const b = read(after);
if (!a || !b) {
  console.error(`缺少报告：${!a ? before : after}`);
  process.exit(1);
}

const fmt = value => (typeof value === 'number' ? value.toFixed(3) : String(value));

function section(title, left, right) {
  console.log(`\n== ${title}`);
  let totalBefore = 0;
  let totalAfter = 0;
  // compiler / build 是扁平指标表，runtime 是「场景 → 操作」两层
  const flat = Object.values(left).every(value => typeof value?.median === 'number');
  const scenarios = flat ? { [title]: left } : left;
  const next = flat ? { [title]: right } : right;
  for (const [scenario, ops] of Object.entries(scenarios)) {
    const rows = [];
    for (const [op, value] of Object.entries(ops)) {
      if (typeof value?.median !== 'number') continue;
      const after = next?.[scenario]?.[op];
      if (typeof after?.median !== 'number') continue;
      totalBefore += value.median;
      totalAfter += after.median;
      const speedup = value.median / after.median;
      const runs = value.runs === after.runs ? `runs ${value.runs}` : `runs ${value.runs} → ${after.runs} ⚠`;
      rows.push(
        `  ${`${flat ? op : `${scenario}.${op}`}`.padEnd(34)} ${fmt(value.median).padStart(9)} → ${fmt(after.median).padStart(9)}  ×${speedup.toFixed(1).padStart(6)}  ${flat ? '' : runs}`
      );
    }
    if (rows.length) console.log(rows.join('\n'));
  }
  console.log(`  ${'合计'.padEnd(34)} ${fmt(totalBefore).padStart(9)} → ${fmt(totalAfter).padStart(9)}  ×${(totalBefore / totalAfter).toFixed(1)}`);
}

for (const key of ['runtime', 'compiler', 'build']) {
  if (a[key] && b[key]) section(key, a[key], b[key]);
}
