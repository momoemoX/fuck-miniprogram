/**
 * 基准测试公共设施：打包引擎 / 编译器、拉起 Chromium、统计工具。
 *
 * 运行时指标必须在真实浏览器里测（引擎依赖 DOM / 自定义元素），
 * 编译器与构建指标在 Node 里测。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.resolve(here, '../..');
export const scratch = path.join(root, '.scratch/bench');
fs.mkdirSync(scratch, { recursive: true });

export function bundleEngine() {
  return buildSync({
    entryPoints: [path.join(root, 'packages/engine/src/runtime/index.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: '__FMP__',
    platform: 'browser',
    loader: { '.css': 'text' }
  }).outputFiles[0].text;
}

/** 编译器打成 ESM 落到 .scratch/bench/compiler.mjs，Node 直接 import */
export async function loadCompiler() {
  const out = path.join(scratch, 'compiler.mjs');
  buildSync({
    entryPoints: [path.join(root, 'packages/engine/src/compiler/index.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    // typescript 内部用动态 require，打进 ESM 会炸；让它从仓库 node_modules 解析
    external: ['typescript'],
    outfile: out,
    logLevel: 'silent'
  });
  return import(`${out}?t=${Date.now()}`);
}

export async function launchBrowser() {
  return chromium.launch({ channel: process.env.FMP_BROWSER_CHANNEL ?? 'chrome', headless: true });
}

/** 样本统计：min / 中位数 / p95 / mean，单位与样本一致 */
export function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = q => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  const mean = sorted.reduce((sum, value) => sum + value, 0) / sorted.length;
  return {
    n: sorted.length,
    min: round(sorted[0]),
    median: round(at(0.5)),
    p95: round(at(0.95)),
    mean: round(mean)
  };
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}

/** 跑 rounds 轮，每轮返回一次总耗时（毫秒），先跑 warmup 轮丢弃 */
export async function measure(fn, { rounds = 7, warmup = 2 } = {}) {
  for (let i = 0; i < warmup; i++) await fn();
  const samples = [];
  for (let i = 0; i < rounds; i++) {
    const start = performance.now();
    await fn();
    samples.push(performance.now() - start);
  }
  return summarize(samples);
}

export function writeReport(label, report) {
  const file = path.join(scratch, `${label}.json`);
  fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  return file;
}
