// 组件功能排查：把官方文档的属性/事件契约抽出来，和我们的实现逐项比对。
// 用法：node scripts/component-audit.mjs [--refresh]
// 契约来自官方文档的 .md 端点（属性表是内嵌 JSON），实现来自 native-properties.ts、
// 各组件类的 observedAttributes 与 fire()/CustomEvent 派发的事件名。
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, '.tmp/component-audit');
const docsDir = path.join(outDir, 'docs');
fs.mkdirSync(docsDir, { recursive: true });

const TAGS = [
  'view', 'scroll-view', 'swiper', 'swiper-item', 'movable-area', 'movable-view', 'cover-view', 'cover-image',
  'page-container', 'root-portal', 'match-media', 'icon', 'progress', 'rich-text', 'selection', 'text',
  'button', 'checkbox', 'checkbox-group', 'editor', 'form', 'input', 'label', 'picker', 'picker-view',
  'picker-view-column', 'radio', 'radio-group', 'slider', 'switch', 'textarea',
  'functional-page-navigator', 'navigator', 'audio', 'camera', 'image', 'live-player', 'live-pusher', 'video',
  'ad', 'official-account', 'open-data', 'web-view', 'navigation-bar', 'page-meta',
  'channel-live', 'voip-room', 'keyboard-accessory', 'aria-component'
];

const refresh = process.argv.includes('--refresh');
async function doc(name) {
  const file = path.join(docsDir, name + '.md');
  if (!refresh && fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  const res = await fetch(`https://developers.weixin.qq.com/miniprogram/dev/component/${name}.md`);
  if (!res.ok) return null;
  const text = await res.text();
  fs.writeFileSync(file, text);
  return text;
}

function parseContract(text) {
  const sections = [];
  const lines = text.split('\n');
  let heading = '';
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('## ')) heading = lines[i].slice(3).trim();
    if (lines[i].trim() === '```json') {
      const buf = [];
      for (let j = i + 1; j < lines.length && lines[j].trim() !== '```'; j++) buf.push(lines[j]);
      try {
        sections.push({ heading, rows: JSON.parse(buf.join('\n')) });
      } catch {
        /* 非契约块 */
      }
    }
  }
  const attrs = new Map();
  const events = new Map();
  for (const { heading, rows } of sections) {
    if (/Skyline/.test(heading)) continue;
    for (const row of rows) {
      const name = row['属性'];
      if (!name) continue;
      const entry = {
        type: row['类型'] ?? '',
        default: row['默认值'] ?? '',
        required: row['必填'] ?? '',
        description: (row['说明'] ?? '').replace(/\u0000INLINECODE_\d+\u0000/g, '`').slice(0, 160),
        minVersion: (row['最低版本'] ?? '').replace(/\[|\]\(.*?\)/g, ''),
        section: heading
      };
      if (/^(bind|catch|mut-bind|capture-bind|capture-catch):/.test(name)) events.set(name, entry);
      else attrs.set(name, entry);
    }
  }
  return { attrs, events };
}

// 我们的实现：native-properties.ts 里声明的属性 + 类里的 observedAttributes + fire() 事件名
function ourImplementation() {
  const aliasText = fs.readFileSync(path.join(root, 'packages/engine/src/runtime/events.ts'), 'utf8');
  const aliases = new Map();
  for (const m of aliasText.matchAll(/(\w+): '([\w-]+)'/g)) aliases.set(m[2], m[1]);
  const props = new Map();
  const propText = fs.readFileSync(path.join(root, 'packages/engine/src/runtime/native-properties.ts'), 'utf8');
  for (const m of propText.matchAll(/'(FMP-[A-Z-]+)':\s*\{([\s\S]*?)\n  \}/g)) {
    const names = [...m[2].matchAll(/^\s{4}([A-Za-z][A-Za-z0-9]*)\s*:/gm)].map(x => x[1]);
    props.set(m[1].toLowerCase(), new Set(names));
  }
  const runtimeDir = path.join(root, 'packages/engine/src/runtime');
  const sources = fs.readdirSync(runtimeDir).filter(f => f.endsWith('.ts')).map(f => fs.readFileSync(path.join(runtimeDir, f), 'utf8'));
  const classes = new Map();
  for (const text of sources) {
    // 按行切分：类体一直到下一个顶层 `}` 或下一个 class 声明，避免非贪婪正则吞掉后面的类
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const head = /^(?:export )?class ([A-Za-z][A-Za-z0-9]*) extends [A-Za-z]+ \{/.exec(lines[i]);
      if (!head) continue;
      const body = [];
      for (let j = i + 1; j < lines.length; j++) {
        if (/^class [A-Za-z]/.test(lines[j])) break;
        if (lines[j] === '}') break;
        body.push(lines[j]);
      }
      const source = body.join('\n');
      const observed = new Set();
      const obs =
        /static get observedAttributes\(\)\s*\{\s*return\s*\[([\s\S]*?)\]/.exec(source) ||
        /static observedAttributes\s*=\s*\[([\s\S]*?)\]/.exec(source);
      if (obs) for (const q of obs[1].matchAll(/'([^']+)'/g)) observed.add(q[1]);
      const fired = new Set();
      for (const f of source.matchAll(/fire\((?:this|el|node|target), '([^']+)'/g)) fired.add(f[1]);
      for (const f of source.matchAll(/emit\('([^']+)'/g)) fired.add(f[1]);
      for (const f of source.matchAll(/new CustomEvent\('([^']+)'/g)) fired.add(f[1]);
      for (const f of source.matchAll(/dispatchEvent\([^)]*'([^']+)'/g)) fired.add(f[1]);
      const dynamic = /new CustomEvent\((?!')/.test(source) || /done\('(success|fail|complete|cancel)'/.test(source);
      for (const name of [...fired]) if (aliases.has(name)) fired.add(aliases.get(name));
      classes.set(head[1], { observed, fired, dynamic });
    }
  }
  const registries = sources.join('\n');
  const tagToClass = new Map();
  for (const m of registries.matchAll(/'(fmp-[a-z-]+)':\s*([A-Za-z][A-Za-z0-9]*)/g)) tagToClass.set(m[1], m[2]);
  return { props, classes, tagToClass };
}

const ours = ourImplementation();
const contracts = {};
const gaps = {};
let missingDocs = [];

for (const name of TAGS) {
  const text = await doc(name);
  if (!text) { missingDocs.push(name); continue; }
  const { attrs, events } = parseContract(text);
  contracts[name] = {
    attrs: Object.fromEntries(attrs),
    events: Object.fromEntries(events)
  };
  const tag = 'fmp-' + name;
  const cls = ours.tagToClass.get(tag);
  const impl = cls ? ours.classes.get(cls) : undefined;
  const dynamicEvents = !!impl?.dynamic;
  const declared = ours.props.get(tag) ?? new Set();
  const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  const ourAttrNames = new Set([
    ...declared,
    ...(impl ? [...impl.observed].map(camel) : [])
  ]);
  const runtimeDir = path.join(root, 'packages/engine/src/runtime');
  const corpus = fs.readdirSync(runtimeDir).filter(f => f.endsWith('.ts')).map(f => fs.readFileSync(path.join(runtimeDir, f), 'utf8')).join('\n');
  const seen = (name) => corpus.includes(name) || corpus.includes(camel(name));
  const missingAttrs = [...attrs.keys()].filter(a => !ourAttrNames.has(camel(a)) && !ourAttrNames.has(a)).map(a => ({ name: a, absent: !seen(a) }));
  const missingEvents = [...events.keys()]
    .map(e => e.replace(/^(bind|catch):/, ''))
    .filter((e, i, all) => all.indexOf(e) === i)
    .filter(e => !(impl && impl.fired.has(e)) && !dynamicEvents && !['tap', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'longpress'].includes(e))
    .map(e => ({ name: e, absent: !seen(e) }));
  gaps[name] = {
    implemented: !!impl || declared.size > 0,
    class: cls ?? null,
    missingAttrs,
    missingEvents,
    attrCount: attrs.size,
    eventCount: events.size
  };
}

fs.writeFileSync(path.join(outDir, 'contracts.json'), JSON.stringify(contracts, null, 2));
fs.writeFileSync(path.join(outDir, 'gaps.json'), JSON.stringify(gaps, null, 2));
fs.writeFileSync(path.join(root, 'docs/component-audit.json'), JSON.stringify(gaps, null, 2) + '\n');

console.log('组件数', Object.keys(gaps).length, ' 文档缺失', missingDocs.join(',') || '无');
console.log('');
for (const [name, g] of Object.entries(gaps)) {
  if (!g.implemented) { console.log(`${name.padEnd(28)} 未实现（官方 ${g.attrCount} 属性 / ${g.eventCount} 事件）`); continue; }
  if (!g.missingAttrs.length && !g.missingEvents.length) { console.log(`${name.padEnd(28)} 完整`); continue; }
  const fmt = (list) => list.map(x => x.absent ? x.name : x.name + '*').join(',') || '-';
  console.log(`${name.padEnd(28)} 缺属性 ${g.missingAttrs.length}/${g.attrCount}：${fmt(g.missingAttrs)}`);
  if (g.missingEvents.length) console.log(`${''.padEnd(28)} 缺事件 ${g.missingEvents.length}/${g.eventCount}：${fmt(g.missingEvents)}`);
}
