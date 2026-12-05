/**
 * A/B 对比：基线源码（git HEAD）与当前源码各打一份包，在同一个浏览器里**交替**测量，
 * 消除机器漂移。node scripts/bench/ab.mjs [baseRef]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { launchBrowser, summarize, root } from './harness.mjs';
import { openPage, scenarios, CONFIG } from './runtime.mjs';

const baseRef = process.argv[2] ?? 'HEAD';
const baseDir = process.env.AB_BASE ?? '/tmp/fmp-ab-base';
if (!process.env.AB_BASE) {
  fs.rmSync(baseDir, { recursive: true, force: true });
  fs.mkdirSync(baseDir, { recursive: true });
  fs.writeFileSync(path.join(baseDir, 'src.tar'), execFileSync('git', ['archive', baseRef], { cwd: root, maxBuffer: 128 * 1024 * 1024 }));
  execFileSync('tar', ['-xf', 'src.tar'], { cwd: baseDir });
}

const bundleFrom = entry =>
  buildSync({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: '__FMP__',
    platform: 'browser',
    loader: { '.css': 'text' },
    // 基线源码解在 /tmp 下，依赖仍从仓库解析
    nodePaths: [path.join(root, 'node_modules'), path.join(root, 'packages/engine/node_modules')]
  }).outputFiles[0].text;

const baseBundle = bundleFrom(path.join(baseDir, 'packages/engine/src/runtime/index.ts'));
const currentBundle = bundleFrom(path.join(root, 'packages/engine/src/runtime/index.ts'));
console.log(`基线 ${baseRef}：${(baseBundle.length / 1024).toFixed(0)} KB / 当前：${(currentBundle.length / 1024).toFixed(0)} KB`);

/** 每个场景只测最关键的操作，交替取样 */
const OPS = {
  'list-1000-light': {
    append100: `b.set({ items: [...b.page().data.items, ...Array.from({ length: 100 }, (_, k) => ({ id: 100000 + k, name: 'x', value: k }))] });`,
    reverse: `b.set({ items: [...b.page().data.items].reverse() });`,
    itemField: `b.set({ 'items[500].value': 4242 });`
  },
  'list-500-heavy': {
    append50: `b.set({ items: [...b.page().data.items, ...Array.from({ length: 50 }, (_, k) => ({ id: 90000 + k, name: 'n', value: k, cls: 'c', w: 100, hidden: false }))] });`,
    reverse: `b.set({ items: [...b.page().data.items].reverse() });`
  },
  'grid-50x40': {
    appendRow: `b.set({ rows: [...b.page().data.rows, { id: 99, cells: b.page().data.rows[0].cells.map(c => ({ ...c })) }] });`
  },
  'components-200': {
    replaceAll: `b.set({ items: b.page().data.items.map(i => ({ ...i, v: i.v + 1 })) });`
  }
};

const browser = await launchBrowser();
const report = {};
try {
  for (const [name, scenario] of Object.entries(scenarios)) {
    const ops = OPS[name];
    const samples = { base: { mount: [] }, current: { mount: [] } };
    for (const variant of ['base', 'current']) for (const op of Object.keys(ops ?? {})) samples[variant][op] = [];
    const rounds = 7;
    for (let round = 0; round < rounds; round++) {
      for (const variant of ['base', 'current']) {
        const bundle = variant === 'base' ? baseBundle : currentBundle;
        const { page, bootMs } = await openPage(browser, scenario, bundle);
        samples[variant].mount.push(bootMs);
        if (ops) {
          // 先复位再测单次操作
          await page.evaluate(
            async ([ops2, scenarioName]) => {
              const b = window.__b;
              const canonical = {
                'list-1000-light': () => b.set({ items: Array.from({ length: 1000 }, (_, i) => ({ id: i, name: `row-${i}`, value: i * 2 })) }),
                'list-500-heavy': () => b.set({ items: Array.from({ length: 500 }, (_, i) => ({ id: i, name: `row-${i}`, value: i * 2, cls: 'c', w: 100, hidden: false })) }),
                'grid-50x40': () => b.set({ rows: Array.from({ length: 50 }, (_, r) => ({ id: r, cells: Array.from({ length: 40 }, (_, c) => ({ id: c, v: r * 100 + c })) })) }),
                'components-200': () => b.set({ items: Array.from({ length: 200 }, (_, i) => ({ id: i, t: `row-${i}`, v: i * 2 })) })
              }[scenarioName];
              window.__samples = {};
              for (const [op, body] of Object.entries(ops2)) {
                canonical();
                // eslint-disable-next-line no-new-func
                const run = new Function('b', body);
                const start = performance.now();
                run(b);
                window.__samples[op] = performance.now() - start;
              }
            },
            [ops, name]
          );
          const measured = await page.evaluate(() => window.__samples);
          for (const [op, ms] of Object.entries(measured)) samples[variant][op].push(ms);
        }
        await page.close();
      }
    }
    report[name] = {};
    for (const key of Object.keys(samples.base)) {
      const before = summarize(samples.base[key]);
      const after = summarize(samples.current[key]);
      report[name][key] = { base: before, current: after, speedup: before.median / after.median };
    }
  }
} finally {
  await browser.close();
}

console.log('\n场景.指标                        基线中位数 → 当前中位数   加速');
for (const [name, metrics] of Object.entries(report)) {
  for (const [key, value] of Object.entries(metrics)) {
    console.log(
      `${`${name}.${key}`.padEnd(32)} ${value.base.median.toFixed(3).padStart(9)} → ${value.current.median.toFixed(3).padStart(9)}   ×${value.speedup.toFixed(2)}`
    );
  }
}
fs.writeFileSync(path.join(root, '.scratch/bench/ab.json'), `${JSON.stringify(report, null, 2)}\n`);
