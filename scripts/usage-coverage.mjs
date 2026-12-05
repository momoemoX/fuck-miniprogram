/**
 * 把本仓库的 conformance 候选报告喂给套件的 tools/usage-coverage.cjs，得到 runtime 自己的
 * 使用频率加权覆盖率。套件基线只含 Layer 1，visual / interactive 缺报告时记 0%。
 *
 * 不传 --write：候选结果不覆盖套件基线的 research/usage/REPORT.md。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  return process.argv[index + 1] ?? fallback;
}

const suiteDir = path.resolve(repoRoot, option('suite', '../fuck-miniprogram-conformance-tests'));
const tool = path.join(suiteDir, 'tools/usage-coverage.cjs');
if (!fs.existsSync(tool)) {
  console.error(`找不到 ${tool}；用 --suite 指向 conformance 套件目录`);
  process.exit(1);
}

const reports = {
  'semantic-report': path.resolve(repoRoot, option('semantic-report', '.tmp/conformance-report.json')),
  'visual-report': path.resolve(repoRoot, option('visual-report', '.tmp/visual-report.json')),
  'interactive-report': path.resolve(repoRoot, option('interactive-report', '.tmp/interactive-report.json'))
};

const args = [tool];
for (const [flag, file] of Object.entries(reports)) {
  if (fs.existsSync(file)) {
    args.push(`--${flag}`, file);
  } else {
    console.warn(`[coverage] 缺少 ${file}，该层按未覆盖计（先跑 pnpm conformance）`);
  }
}

const out = path.resolve(repoRoot, option('json', '.tmp/usage-coverage.json'));
args.push('--json', out);

const status = spawnSync(process.execPath, args, { cwd: repoRoot, stdio: 'inherit' }).status;
if (status !== 0) process.exit(status ?? 1);
console.log(`[coverage] 写入 ${out}`);
