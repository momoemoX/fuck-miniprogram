/**
 * 运行时基准：真实 Chromium 里测挂载 / setData / 列表对账 / 导航 / 组件。
 *
 * 每个操作都先 `prepare()` 把状态复位（不计时），再对单次 `apply()` 计时；
 * 页面开跨源隔离（COOP/COEP），performance.now() 精度从 100µs 提到 5µs。
 * 同时报告「每次操作执行的绑定数」，用来证明优化没有多跑绑定。
 */
import { bundleEngine, launchBrowser, loadCompiler, summarize } from './harness.mjs';

const engine = bundleEngine();
const { generate, parse } = await loadCompiler();

export const IN_PAGE = `
window.__b = (() => {
  const F = window.__FMP__;
  const raf = () => new Promise(resolve => requestAnimationFrame(() => resolve()));
  // 只等页面实例出现：微任务轮询 + 偶尔让出宏任务，不等一帧（否则测的是帧间隔）
  const untilPage = async () => {
    for (let i = 0; !F.currentPage(); i++) {
      if (i % 20 === 19) await new Promise(resolve => setTimeout(resolve, 0));
      else await Promise.resolve();
    }
  };
  const boot = async config => { F.boot({ config }); await untilPage(); };
  const page = () => F.currentPage();
  const set = patch => { page().setData(patch); F.flushSync(); };
  const sample = async (prepare, apply, rounds = 7, warmup = 2) => {
    for (let i = 0; i < warmup; i++) { await prepare(); apply(); }
    const samples = [];
    for (let i = 0; i < rounds; i++) {
      await prepare();
      const start = performance.now();
      apply();
      samples.push(performance.now() - start);
    }
    return samples;
  };
  const sampleAsync = async (fn, rounds = 7, warmup = 2) => {
    for (let i = 0; i < warmup; i++) await fn();
    const samples = [];
    for (let i = 0; i < rounds; i++) {
      const start = performance.now();
      await fn();
      samples.push(performance.now() - start);
    }
    return samples;
  };
  const runsOf = async (prepare, apply) => {
    await prepare();
    const before = F.stats().runs;
    apply();
    return F.stats().runs - before;
  };
  return { boot, page, set, sample, sampleAsync, runsOf, stats: () => F.stats(), isolated: self.crossOriginIsolated };
})();
`;

export async function openPage(browser, { modules = {}, templates = {}, config = {} }, bundle = engine) {
  const page = await browser.newPage();
  await page.route('**/*', route =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><body></body>',
      headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }
    })
  );
  await page.goto('http://localhost:9876');
  await page.addScriptTag({ content: bundle });
  await page.addScriptTag({ content: IN_PAGE });
  for (const [id, source] of Object.entries(modules)) {
    await page.addScriptTag({ content: `__FMP__.module(${JSON.stringify(id)}, function(require,module,exports){${source}\n});` });
  }
  for (const [id, entry] of Object.entries(templates)) {
    const { wxml, options = {} } = typeof entry === 'string' ? { wxml: entry } : entry;
    await page.addScriptTag({ content: generate(id, parse(wxml), options) });
  }
  // 冷挂载：全新页面里的第一次 boot，没有上一个运行时要销毁
  const bootMs = await page.evaluate(async config2 => {
    const start = performance.now();
    await window.__b.boot(config2);
    return performance.now() - start;
  }, { pages: ['pages/bench/index'], ...config });
  return { page, bootMs };
}

const template = (id, wxml, options = {}) => ({ [id]: { wxml, options } });

const items = (n, offset = 0) =>
  Array.from({ length: n }, (_, index) => ({ id: offset + index, name: `row-${offset + index}`, value: (offset + index) * 2 }));

function listScenario(n, wxml) {
  return {
    modules: { 'pages/bench/index': `Page({ data: { items: ${JSON.stringify(items(n))} } })` },
    templates: template('pages/bench/index', `<view class="wrap">${wxml}</view>`),
    config: { pages: ['pages/bench/index'], entry: 'pages/bench/index' }
  };
}

const ROW_LIGHT =
  '<view wx:for="{{items}}" wx:key="id" class="row" data-id="{{item.id}}"><text class="name">{{item.name}}</text><text class="value">{{item.value}}</text></view>';
const ROW_HEAVY =
  '<view wx:for="{{items}}" wx:key="id" class="row {{item.cls}}" data-id="{{item.id}}" style="width:{{item.w}}rpx" hidden="{{item.hidden}}">' +
  '<text class="name">{{item.name}}</text><text class="value">{{item.value}}</text><text class="extra">{{item.name}}-{{item.value}}</text>' +
  '<view wx:if="{{item.value > 100}}" class="flag">{{item.name}}</view>' +
  '<view wx:else class="noflag">{{item.value}}</view>' +
  '<image class="icon" src="/a/{{item.id}}.png" mode="aspectFit"></image></view>';

const rows = (count, cells) =>
  Array.from({ length: count }, (_, r) => ({ id: r, cells: Array.from({ length: cells }, (_, c) => ({ id: c, v: r * 100 + c })) }));

export const scenarios = {
  'list-1000-light': listScenario(1000, ROW_LIGHT),
  'list-500-heavy': listScenario(500, ROW_HEAVY),
  'grid-50x40': {
    modules: { 'pages/bench/index': `Page({ data: { rows: ${JSON.stringify(rows(50, 40))} } })` },
    templates: template(
      'pages/bench/index',
      '<view wx:for="{{rows}}" wx:key="id" class="row"><view wx:for="{{item.cells}}" wx:key="id" class="cell">{{item.v}}</view></view>'
    ),
    config: { pages: ['pages/bench/index'], entry: 'pages/bench/index' }
  },
  'flat-2000': {
    modules: {
      'pages/bench/index': `Page({ data: { ${Array.from({ length: 2000 }, (_, i) => `f${i}: ${i}`).join(', ')} } })`
    },
    templates: template('pages/bench/index', Array.from({ length: 2000 }, (_, i) => `<view class="c${i}"><text>{{f${i}}}</text></view>`).join('')),
    config: { pages: ['pages/bench/index'], entry: 'pages/bench/index' }
  },
  'deep-object': {
    modules: { 'pages/bench/index': 'Page({ data: { big: { a: 1 } } })' },
    templates: template('pages/bench/index', '<text class="t">{{big.a}}</text>'),
    config: { pages: ['pages/bench/index'], entry: 'pages/bench/index' }
  },
  'components-200': {
    modules: {
      'pages/bench/index': `Page({ data: { items: ${JSON.stringify(items(200).map(item => ({ id: item.id, t: item.name, v: item.value })))} } })`,
      'components/card/index': 'Component({ properties: { title: String, value: String } })'
    },
    templates: {
      ...template('pages/bench/index', '<view class="wrap"><card wx:for="{{items}}" wx:key="id" title="{{item.t}}" value="{{item.v}}"></card></view>', {
        components: { card: 'components/card/index' }
      }),
      ...template('components/card/index', '<view class="card"><text class="t">{{title}}</text><text class="v">{{value}}</text></view>')
    },
    config: { pages: ['pages/bench/index'], entry: 'pages/bench/index' }
  },
  'nav-50': {
    modules: {
      'pages/bench/index': 'Page({ data: { n: 0 } })',
      'pages/bench/second': 'Page({ data: { n: 0 } })'
    },
    templates: {
      ...template('pages/bench/index', '<view class="a"><text>{{n}}</text></view>'),
      ...template('pages/bench/second', '<view class="b"><text>{{n}}</text></view>')
    },
    config: { pages: ['pages/bench/index', 'pages/bench/second'], entry: 'pages/bench/index' }
  }
};

export const CONFIG = { pages: ['pages/bench/index'], entry: 'pages/bench/index' };
export const NAV_CONFIG = { pages: ['pages/bench/index', 'pages/bench/second'], entry: 'pages/bench/index' };

/** 每个场景返回 { 操作名: { ms: 样本数组, runs: 每次操作执行的绑定数 } } */
const OPERATIONS = {
  async 'list-1000-light'(page) {
    return page.evaluate(async config => {
      const b = window.__b;
      const canonical = () => Array.from({ length: 1000 }, (_, i) => ({ id: i, name: `row-${i}`, value: i * 2 }));
      const prepare = async () => b.set({ items: canonical() });
      const extra = (offset, count) => Array.from({ length: count }, (_, i) => ({ id: offset + i, name: `x${offset + i}`, value: i }));
      const ops = {
        append100: () => b.set({ items: [...b.page().data.items, ...extra(100000, 100)] }),
        prepend100: () => b.set({ items: [...extra(200000, 100), ...b.page().data.items] }),
        removeHalf: () => b.set({ items: b.page().data.items.filter((_, i) => i % 2 === 0) }),
        reverse: () => b.set({ items: [...b.page().data.items].reverse() }),
        shuffle: () => {
          const next = [...b.page().data.items];
          let seed = 12345;
          for (let i = next.length - 1; i > 0; i--) {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            const j = seed % (i + 1);
            [next[i], next[j]] = [next[j], next[i]];
          }
          b.set({ items: next });
        },
        replaceSameIds: () => b.set({ items: b.page().data.items.map(item => ({ ...item, value: item.value + 1 })) }),
        replaceNewIds: () => b.set({ items: b.page().data.items.map(item => ({ id: item.id + 100000, name: item.name, value: item.value })) }),
        itemField: () => b.set({ 'items[500].value': 4242 })
      };
      const out = { boot: { ms: await b.sampleAsync(() => b.boot(config), 7, 2), runs: 0 } };
      for (const [name, apply] of Object.entries(ops)) {
        out[name] = { ms: await b.sample(prepare, apply), runs: await b.runsOf(prepare, apply) };
      }
      return out;
    }, CONFIG);
  },
  async 'list-500-heavy'(page) {
    return page.evaluate(async config => {
      const b = window.__b;
      const canonical = () =>
        Array.from({ length: 500 }, (_, i) => ({ id: i, name: `row-${i}`, value: i * 2, cls: 'c', w: 100, hidden: false }));
      const prepare = async () => b.set({ items: canonical() });
      const ops = {
        append50: () =>
          b.set({
            items: [
              ...b.page().data.items,
              ...Array.from({ length: 50 }, (_, i) => ({ id: 90000 + i, name: `n${i}`, value: i, cls: 'c', w: 100, hidden: false }))
            ]
          }),
        reverse: () => b.set({ items: [...b.page().data.items].reverse() }),
        itemField: () => b.set({ 'items[10].value': 4242 })
      };
      const out = { boot: { ms: await b.sampleAsync(() => b.boot(config), 7, 2), runs: 0 } };
      for (const [name, apply] of Object.entries(ops)) {
        out[name] = { ms: await b.sample(prepare, apply), runs: await b.runsOf(prepare, apply) };
      }
      return out;
    }, CONFIG);
  },
  async 'grid-50x40'(page) {
    return page.evaluate(async config => {
      const b = window.__b;
      const canonical = () =>
        Array.from({ length: 50 }, (_, r) => ({ id: r, cells: Array.from({ length: 40 }, (_, c) => ({ id: c, v: r * 100 + c })) }));
      const prepare = async () => b.set({ rows: canonical() });
      const ops = {
        cellField: () => b.set({ 'rows[3].cells[7].v': 4242 }),
        replaceRow: () => b.set({ 'rows[3]': { id: 3, cells: b.page().data.rows[3].cells.map(cell => ({ ...cell, v: cell.v + 1 })) } }),
        appendRow: () => b.set({ rows: [...b.page().data.rows, { id: 99, cells: b.page().data.rows[0].cells.map(cell => ({ ...cell })) }] }),
        reverse: () => b.set({ rows: [...b.page().data.rows].reverse() })
      };
      const out = { boot: { ms: await b.sampleAsync(() => b.boot(config), 7, 2), runs: 0 } };
      for (const [name, apply] of Object.entries(ops)) {
        out[name] = { ms: await b.sample(prepare, apply), runs: await b.runsOf(prepare, apply) };
      }
      return out;
    }, CONFIG);
  },
  async 'flat-2000'(page) {
    return page.evaluate(async config => {
      const b = window.__b;
      const out = { boot: { ms: await b.sampleAsync(() => b.boot(config), 7, 2), runs: 0 } };
      const apply = () => b.set({ f5: 4242 });
      out.field = { ms: await b.sample(async () => {}, apply), runs: await b.runsOf(async () => {}, apply) };
      return out;
    }, CONFIG);
  },
  async 'deep-object'(page) {
    return page.evaluate(async config => {
      const b = window.__b;
      const big = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`k${i}`, { id: i, name: `n${i}`, tags: ['a', 'b', 'c'] }]));
      const out = { boot: { ms: await b.sampleAsync(() => b.boot(config), 7, 2), runs: 0 } };
      const setBig = () => b.set({ big });
      out.bigObject1000 = { ms: await b.sample(async () => {}, setBig), runs: await b.runsOf(async () => {}, setBig) };
      const leaf = () => b.set({ 'big.k5': 1 });
      out.leaf = { ms: await b.sample(async () => {}, leaf), runs: await b.runsOf(async () => {}, leaf) };
      return out;
    }, CONFIG);
  },
  async 'components-200'(page) {
    return page.evaluate(async config => {
      const b = window.__b;
      const canonical = () => Array.from({ length: 200 }, (_, i) => ({ id: i, t: `row-${i}`, v: i * 2 }));
      const prepare = async () => b.set({ items: canonical() });
      const ops = {
        propField: () => b.set({ 'items[5].t': 'changed' }),
        replaceAll: () => b.set({ items: b.page().data.items.map(item => ({ ...item, v: item.v + 1 })) })
      };
      const out = { boot: { ms: await b.sampleAsync(() => b.boot(config), 7, 2), runs: 0 } };
      for (const [name, apply] of Object.entries(ops)) {
        out[name] = { ms: await b.sample(prepare, apply), runs: await b.runsOf(prepare, apply) };
      }
      return out;
    }, CONFIG);
  },
  async 'nav-50'(page) {
    return page.evaluate(async config => {
      const b = window.__b;
      const out = { boot: { ms: await b.sampleAsync(() => b.boot(config), 7, 2), runs: 0 } };
      const push = () => {
        for (let i = 0; i < 50; i++) wx.navigateTo({ url: '/pages/bench/second' });
      };
      out.push50 = { ms: await b.sample(() => b.boot(config), push), runs: 0 };
      const back = () => {
        for (let i = 0; i < 49; i++) wx.navigateBack();
      };
      out.back49 = { ms: await b.sample(() => b.boot(config), back), runs: 0 };
      return out;
    }, NAV_CONFIG);
  }
};

export async function runRuntimeBench({ only } = {}) {
  const browser = await launchBrowser();
  const report = {};
  try {
    for (const [name, scenario] of Object.entries(scenarios)) {
      if (only && !only.includes(name)) continue;
      // 冷挂载：每次都开全新页面测第一次 boot
      const mountSamples = [];
      for (let i = 0; i < 9; i++) {
        const { page: fresh, bootMs } = await openPage(browser, scenario);
        mountSamples.push(bootMs);
        await fresh.close();
      }
      const { page } = await openPage(browser, scenario);
      const session = await page.context().newCDPSession(page);
      const isolated = await page.evaluate(() => window.__b.isolated);
      const raw = await OPERATIONS[name](page);
      const heap = await session.send('Runtime.getHeapUsage');
      report[name] = { crossOriginIsolated: isolated };
      for (const [op, value] of Object.entries(raw)) {
        report[name][op] = { ...summarize(value.ms), runs: value.runs };
      }
      report[name].mount = { ...summarize(mountSamples), runs: 0 };
      report[name].heapMB = Math.round(heap.usedSize / 1048576);
      await page.close();
    }
  } finally {
    await browser.close();
  }
  return report;
}
