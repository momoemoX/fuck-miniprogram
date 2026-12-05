/**
 * 本地样式来源复核：读取本地官方 CSS bundle 与引擎样式，报告逐字规则/官方类名残留。
 *
 * 官方包只在本机读取，不随仓库或发布分发。用法：
 *   node scripts/style-similarity.mjs --official <official-bundle.js>
 *   FMP_OFFICIAL_BASELIB=<official-bundle.js> node scripts/style-similarity.mjs
 *
 * 退出码：0 表示未发现逐字规则或官方类名；1 表示发现残留（便于人工复核）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtime = path.join(root, 'packages/engine/src/runtime');
const official = (() => {
  const idx = process.argv.indexOf('--official');
  if (idx !== -1) return path.resolve(process.argv[idx + 1]);
  return process.env.FMP_OFFICIAL_BASELIB ? path.resolve(process.env.FMP_OFFICIAL_BASELIB) : '';
})();

function parseCss(source) {
  const rules = [];
  const re = /([^{}]{1,400})\{([^{}]{1,4000})\}/g;
  let match;
  while ((match = re.exec(source))) {
    const selector = match[1].trim();
    const body = match[2].trim();
    if (!selector || /=>|function|return|`/.test(selector)) continue;
    if (!/^(?:[.#]?[a-zA-Z][\w-]*|\[[^\]]+\])(?:[\s>+~,.#:[\]="'()\w*-]|::?[\w-]+\([^)]*\))*$/.test(selector)) continue;
    const declarations = body.split(';').map(part => part.trim()).filter(Boolean);
    if (!declarations.length || declarations.some(d => !/^-?[a-zA-Z-]+\s*:\s*[^{};]+$/.test(d))) continue;
    rules.push({
      selector,
      declarations: declarations.map(d => d.replace(/\s*:\s*/g, ':').replace(/\s+/g, ' ').replace(/-webkit-|-moz-|-ms-/g, '').toLowerCase())
    });
  }
  return rules;
}

function similarity(a, b) {
  const left = new Set(a);
  const right = new Set(b);
  let shared = 0;
  for (const item of left) if (right.has(item)) shared += 1;
  return shared / (left.size + right.size - shared || 1);
}

if (!official || !fs.existsSync(official)) {
  console.error('缺少官方 CSS bundle。用 --official <official-bundle.js> 或 FMP_OFFICIAL_BASELIB 指定本地路径。');
  process.exit(2);
}

const officialRules = parseCss(fs.readFileSync(official, 'utf8'));
const ourRules = [];
for (const name of ['native.ts', 'controls.ts', 'builtin-hosts.css', 'map-view.ts']) {
  const file = path.join(runtime, name);
  if (fs.existsSync(file)) for (const rule of parseCss(fs.readFileSync(file, 'utf8'))) ourRules.push({ ...rule, file: name });
}

const exact = [];
let near = 0;
for (const rule of ourRules) {
  let best = 0;
  for (const candidate of officialRules) {
    const score = similarity(rule.declarations, candidate.declarations);
    if (score > best) best = score;
  }
  if (best >= 0.999 && rule.declarations.length >= 2) exact.push({ file: rule.file, selector: rule.selector, declarations: rule.declarations.length });
  else if (best >= 0.75) near += 1;
}

const officialClassNames = new Set();
for (const rule of ourRules) for (const match of rule.selector.matchAll(/\.(wx-[a-z0-9-]+)/g)) officialClassNames.add(match[1]);

console.log(JSON.stringify({
  official: path.relative(root, official),
  officialRules: officialRules.length,
  engineRules: ourRules.length,
  exactRuleMatches: exact.length,
  rulesOver75Percent: near,
  officialClassNamesRemaining: [...officialClassNames],
  exactExamples: exact.slice(0, 10)
}, null, 2));

process.exit(exact.length || officialClassNames.size ? 1 : 0);
