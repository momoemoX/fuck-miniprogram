/**
 * 基准入口：node scripts/bench/run.mjs [--label baseline] [--only runtime,compiler,build]
 *
 * 结果写到 .scratch/bench/<label>.json；compare.mjs 用来对比两次结果。
 */
import { writeReport } from './harness.mjs';

const args = process.argv.slice(2);
const label = args.includes('--label') ? args[args.indexOf('--label') + 1] : 'baseline';
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : ['runtime', 'compiler', 'build'];

const report = { label, date: new Date().toISOString(), runtime: {}, compiler: {}, build: {} };

if (only.includes('runtime')) {
  const { runRuntimeBench } = await import('./runtime.mjs');
  report.runtime = await runRuntimeBench();
  console.log('runtime done');
}
if (only.includes('compiler')) {
  const { runCompilerBench } = await import('./compiler.mjs');
  report.compiler = await runCompilerBench();
  console.log('compiler done');
}
if (only.includes('build')) {
  const { runBuildBench } = await import('./build.mjs');
  report.build = await runBuildBench();
  console.log('build done');
}

console.log(writeReport(label, report));
