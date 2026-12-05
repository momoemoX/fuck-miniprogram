#!/usr/bin/env node
// Style baseline ledger for the native/host style rewrite.
//
// Reads the sibling conformance suite's pinned 3.7.12 fixtures (offline files only):
//   - fixtures/reference.js          -> render.style-matrix variants and full computed
//                                       style references recorded from the official simulator
//   - fixtures/visual/manifest.json  -> visual reference keys (video/audio/controls)
//
// Emits a JSON ledger of target computed values that the rewritten DOM/class/CSS
// expression must keep reproducing. It never uses the network, DevTools, a browser,
// or any extracted host runtime.
//
// Usage:
//   node scripts/style-baseline.mjs [--suite <dir>] [--out <file>]
//
//   --suite  Conformance suite root (default: ../fuck-miniprogram-conformance-tests)
//   --out    Ledger path (default: <engine>/.tmp/style-baseline.json, gitignored)

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const engineRoot = path.resolve(scriptDir, '..');

function usageError(message) {
  console.error(`style-baseline: ${message}`);
  console.error('usage: node scripts/style-baseline.mjs [--suite <dir>] [--out <file>]');
  process.exit(2);
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log('usage: node scripts/style-baseline.mjs [--suite <dir>] [--out <file>]');
      process.exit(0);
    }
    if (arg === '--suite' || arg === '--out') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) usageError(`${arg} needs a value`);
      options[arg.slice(2)] = value;
      i += 1;
      continue;
    }
    usageError(`unknown argument: ${arg}`);
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));

const suiteDir = options.suite
  ? path.resolve(process.cwd(), options.suite)
  : path.resolve(engineRoot, '..', 'fuck-miniprogram-conformance-tests');
const referenceFile = path.join(suiteDir, 'fixtures', 'reference.js');
const visualManifestFile = path.join(suiteDir, 'fixtures', 'visual', 'manifest.json');
const observationsFile = path.join(suiteDir, 'fixtures', 'devtools-3.7.12-observations.json');
const outFile = options.out
  ? path.resolve(process.cwd(), options.out)
  : path.join(engineRoot, '.tmp', 'style-baseline.json');

for (const [label, file] of [
  ['reference.js', referenceFile],
  ['visual manifest', visualManifestFile],
]) {
  if (!fs.existsSync(file)) {
    usageError(`${label} not found at ${file} (pass --suite <conformance-suite-root>)`);
  }
}

const suiteRequire = createRequire(referenceFile);
const reference = suiteRequire(referenceFile);
const visualManifest = JSON.parse(fs.readFileSync(visualManifestFile, 'utf8'));

let sdk = '3.7.12';
let toolVersion = null;
if (fs.existsSync(observationsFile)) {
  const observations = JSON.parse(fs.readFileSync(observationsFile, 'utf8'));
  sdk = observations.sdkVersion ?? sdk;
  toolVersion = observations.toolVersion ?? null;
}

function suitePath(file) {
  return path.relative(suiteDir, file).split(path.sep).join('/');
}

function displayPath(file) {
  const relative = path.relative(engineRoot, file);
  return relative.startsWith('..') || path.isAbsolute(relative) ? file : relative.split(path.sep).join('/');
}

// Style-matrix variants are pinned as normalized SelectorQuery `fields()` output
// (size + computedStyle), not as CSS rule text. Group them by the control they cover.
function styleMatrixComponent(variant) {
  return variant.split('-')[0];
}

const styleMatrix = reference['render.style-matrix'];
if (!styleMatrix || typeof styleMatrix !== 'object') {
  usageError(`reference.js has no "render.style-matrix" record at ${referenceFile}`);
}

// Full computed-style references for components the style matrix does not carry.
const COMPONENT_STYLE_REFERENCES = [
  { key: 'render.progress', component: 'progress' },
  { key: 'render.video', component: 'video' },
  { key: 'render.audio', component: 'audio' },
  { key: 'render.state.audio.controls=true', component: 'audio' },
];

// Visual keys look like `button`, `state.button.type=primary`, `state.audio.controls=true`.
// Strip the leading `state.` and the variant suffix to get the component bucket.
function visualComponent(key) {
  const base = key.startsWith('state.') ? key.slice('state.'.length) : key;
  return base.split(/[.=]/)[0];
}

const records = [];
const components = new Set();

for (const [variant, values] of Object.entries(styleMatrix)) {
  const component = styleMatrixComponent(variant);
  components.add(component);
  records.push({
    id: `computed:render.style-matrix#${variant}`,
    kind: 'computed-style',
    component,
    sourceKey: 'render.style-matrix',
    variant,
    sourcePath: suitePath(referenceFile),
    values,
  });
}

for (const { key, component } of COMPONENT_STYLE_REFERENCES) {
  const values = reference[key];
  if (!values || typeof values !== 'object') continue;
  components.add(component);
  records.push({
    id: `computed:${key}`,
    kind: 'computed-style',
    component,
    sourceKey: key,
    variant: null,
    sourcePath: suitePath(referenceFile),
    values,
  });
}

const visualReferences = visualManifest.references ?? {};
for (const key of Object.keys(visualReferences).sort()) {
  const component = visualComponent(key);
  components.add(component);
  const entry = visualReferences[key];
  records.push({
    id: `visual:${key}`,
    kind: 'visual-reference',
    component,
    sourceKey: key,
    variant: null,
    sourcePath: suitePath(visualManifestFile),
    reference: {
      cell: entry.cell,
      height: entry.height,
      tolerance: entry.tolerance,
      glyphs: entry.glyphs,
      blocks: entry.blocks,
      palette: entry.palette,
      noise: entry.noise,
      fontNoise: entry.fontNoise,
    },
  });
}

const computedCount = records.filter((record) => record.kind === 'computed-style').length;
const visualCount = records.filter((record) => record.kind === 'visual-reference').length;

const ledger = {
  generatedAt: new Date().toISOString(),
  generatedOn: new Date().toISOString().slice(0, 10),
  sdk,
  toolVersion,
  purpose:
    'Computed targets the rewritten native/host DOM, class taxonomy, rule grouping and CSS ' +
    'variables must keep reproducing. Values come from the official 3.7.12 simulator records ' +
    'in the conformance suite; they are behavioral output, not CSS rule text.',
  suite: {
    root: displayPath(suiteDir),
    reference: suitePath(referenceFile),
    visualManifest: suitePath(visualManifestFile),
    observations: fs.existsSync(observationsFile) ? suitePath(observationsFile) : null,
  },
  counts: {
    records: records.length,
    computedStyle: computedCount,
    visualReferences: visualCount,
    components: components.size,
  },
  components: [...components].sort(),
  records,
};

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, `${JSON.stringify(ledger, null, 2)}\n`);

const computedBreakdown = records
  .filter((record) => record.kind === 'computed-style')
  .reduce((acc, record) => {
    acc[record.component] = (acc[record.component] ?? 0) + 1;
    return acc;
  }, {});

console.log(
  `style-baseline: ${ledger.counts.records} records (${computedCount} computed-style, ` +
    `${visualCount} visual references) for SDK ${sdk}`,
);
console.log(
  `computed-style targets: ${Object.entries(computedBreakdown)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([component, count]) => `${component}×${count}`)
    .join(', ')}`,
);
console.log(`visual components: ${visualCount} keys across ${[...new Set(records.filter((r) => r.kind === 'visual-reference').map((r) => r.component))].length} components`);
console.log(`wrote ${displayPath(outFile)}`);
