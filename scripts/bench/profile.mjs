/**
 * CPU 采样：node scripts/bench/profile.mjs <scenario> <op> [iterations]
 *
 * 用 CDP Profiler 抓自耗时，按函数名聚合出 Top N，定位优化目标。
 */
import { launchBrowser } from './harness.mjs';
import { openPage, scenarios, CONFIG } from './runtime.mjs';

const [scenario = 'list-1000-light', op = 'itemField', iterations = '300'] = process.argv.slice(2);
const count = Number(iterations);

const OPS = {
  boot: `await b.boot({ pages: ['pages/bench/index'], entry: 'pages/bench/index' });`,
  itemField: `b.set({ 'items[500].value': i });`,
  append100: `b.set({ items: [...b.page().data.items, ...Array.from({ length: 100 }, (_, k) => ({ id: 100000 + i * 100 + k, name: 'x', value: k }))] });`,
  reverse: `b.set({ items: [...b.page().data.items].reverse() });`,
  field: `b.set({ f5: i });`,
  cellField: `b.set({ 'rows[3].cells[7].v': i });`
};

const browser = await launchBrowser();
try {
  const page = await openPage(browser, { ...scenarios[scenario], config: CONFIG });
  const session = await page.context().newCDPSession(page);
  await session.send('Profiler.enable');
  await session.send('Profiler.setSamplingInterval', { interval: 100 });
  await page.evaluate(async () => window.__b.boot({ pages: ['pages/bench/index'], entry: 'pages/bench/index' }));
  await session.send('Profiler.start');
  await page.evaluate(
    async ([body, n]) => {
      const b = window.__b;
      // eslint-disable-next-line no-new-func
      const run = new (Object.getPrototypeOf(async () => {}).constructor)('b', 'i', body);
      for (let i = 0; i < n; i++) await run(b, i);
    },
    [OPS[op], count]
  );
  const { profile } = await session.send('Profiler.stop');

  const self = new Map();
  const byId = new Map(profile.nodes.map(node => [node.id, node]));
  const total = profile.samples.length;
  for (const id of profile.samples) {
    const node = byId.get(id);
    const name = `${node.callFrame.functionName || '(anonymous)'} ${node.callFrame.url.split('/').pop()}:${node.callFrame.lineNumber + 1}`;
    self.set(name, (self.get(name) ?? 0) + 1);
  }
  const rows = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25);
  console.log(`${scenario} / ${op} × ${count} — ${total} samples`);
  for (const [name, samples] of rows) {
    console.log(`${((samples / total) * 100).toFixed(1).padStart(5)}%  ${name}`);
  }
} finally {
  await browser.close();
}
