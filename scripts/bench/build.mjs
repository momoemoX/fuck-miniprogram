/**
 * 构建基准：tools/build 把示例工程与合成大工程编译成静态站点。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { measure, root, scratch } from './harness.mjs';

const compiler = path.join(root, 'tools/build/dist/build.js');

function syntheticProject(pages) {
  const dir = path.join(scratch, `project-${pages}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({ pages: Array.from({ length: pages }, (_, i) => `pages/p${i}/index`) }));
  fs.writeFileSync(path.join(dir, 'app.js'), 'App({ globalData: { ready: true } })');
  fs.writeFileSync(path.join(dir, 'app.wxss'), '.page { padding: 24rpx; }');
  for (let i = 0; i < pages; i++) {
    const page = path.join(dir, `pages/p${i}`);
    fs.mkdirSync(page, { recursive: true });
    const rows = Array.from(
      { length: 50 },
      (_, r) =>
        `<view class="row r-${r}" data-id="${r}"><text class="t">{{items[${r}].name}}</text><text class="v">{{items[${r}].value}}</text></view>`
    ).join('');
    fs.writeFileSync(path.join(page, 'index.wxml'), `<view class="page"><text class="title">{{title}}</text>${rows}</view>`);
    fs.writeFileSync(
      path.join(page, 'index.js'),
      `Page({ data: { title: 'page ${i}', items: Array.from({ length: 50 }, (_, k) => ({ name: 'n' + k, value: k })) }, onTap() {} })`
    );
    fs.writeFileSync(path.join(page, 'index.wxss'), Array.from({ length: 60 }, (_, r) => `.r-${r} { height: ${r + 40}rpx; margin: 8rpx; }`).join('\n'));
    fs.writeFileSync(path.join(page, 'index.json'), '{}');
  }
  return dir;
}

function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const target = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(target) : fs.statSync(target).size;
  }
  return total;
}

export async function runBuildBench() {
  const report = {};
  const projects = {
    starter: path.join(root, 'examples/starter'),
    showcase: path.join(root, 'examples/showcase'),
    'synthetic-60-pages': syntheticProject(60)
  };
  for (const [name, project] of Object.entries(projects)) {
    const out = path.join(scratch, `out-${name}`);
    const run = () => {
      fs.rmSync(out, { recursive: true, force: true });
      execFileSync(process.execPath, [compiler, project, out], { stdio: 'ignore' });
    };
    report[`${name}.build`] = await measure(run, { rounds: 5, warmup: 1 });
    report[`${name}.outputKB`] = { min: Math.round(dirSize(out) / 1024), median: Math.round(dirSize(out) / 1024), n: 1 };
  }
  return report;
}
