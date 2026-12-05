import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';
import { startDriver } from './driver/protocol.mjs';
import { COLD_START_IDS, runColdStartChecks } from './driver/cold-start.mjs';
import { PROFILE_CASES, materializeProfile } from './driver/profiles.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function option(name, fallback = null) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx === -1) return fallback;
  return process.argv[idx + 1] ?? fallback;
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

const suiteDir = path.resolve(
  repoRoot,
  option('suite', '../fuck-miniprogram-conformance-tests')
);
const outReport = path.resolve(
  repoRoot,
  option('out', '.tmp/conformance-report.json')
);
const visualReport = path.resolve(
  repoRoot,
  option('visual-out', '.tmp/visual-report.json')
);
const selectedIdsRaw = option('ids', null);
const selectedIds = selectedIdsRaw
  ? selectedIdsRaw.split(',').map(s => s.trim()).filter(Boolean)
  : null;
const runVisual = hasFlag('visual');
const visualOnly = hasFlag('visual-only');
const runInteractive = hasFlag('interactive') || hasFlag('interactive-only');
const interactiveOnly = hasFlag('interactive-only');
const interactiveReport = path.resolve(repoRoot, option('interactive-out', '.tmp/interactive-report.json'));
const interactiveShots = path.resolve(repoRoot, option('interactive-screenshots', '.tmp/interactive-screenshots'));
const interactiveIds = option('interactive-ids', null);
const interactiveControls = path.resolve(repoRoot, option('interactive-controls', 'scripts/interactive-controls.json'));
const visualFilter = option('visual-only-keys', null);
const channel = option('channel', 'chrome');
// --driver enables the suite's driver profile: touch/input cases queued through
// cases/driver.js, the cold-start checks and the native-tabbar profile case.
const runDriver = hasFlag('driver');
const driverLog = path.resolve(repoRoot, option('driver-log', path.join(option('work-dir', '.tmp'), 'driver.log')));
const timeoutMs = Number(option('timeout', '240000'));

const tmpRoot = path.join(repoRoot, '.tmp');
const workRoot = path.resolve(repoRoot, option('work-dir', '.tmp'));
const workSrc = path.join(workRoot, 'conformance-src');
const workDist = path.join(workRoot, 'conformance-dist');
const visualShots = path.join(workRoot, 'visual-shots');
const visualDiff = path.join(workRoot, 'visual-diff');

// 候选宿主必须给引擎与官方宿主相同的网络能力：浏览器不允许跨源 PUT/DELETE/OPTIONS，
// 也伪造不了 Referer，所以这里复用 packages/cli 的同源中继（x-fmp-* 协议）。
let devProxy = null;
let proxyPrelude = '';
async function loadDevProxy() {
  const entry = path.join(repoRoot, 'packages/cli/src/proxy.ts');
  if (!fs.existsSync(entry)) return;
  // 打成 CJS：proxy 依赖 ws 等 CJS 包，ESM 产物会踩 Dynamic require of "events"
  const outfile = path.join(workRoot, 'dev-proxy.cjs');
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  buildSync({ entryPoints: [entry], bundle: true, format: 'cjs', platform: 'node', outfile, logLevel: 'silent' });
  const mod = createRequire(import.meta.url)(outfile);
  devProxy = mod.createDevProxy({});
  proxyPrelude = mod.PROXY_BOOT_PRELUDE;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

function findFreePort(start) {
  return new Promise(resolve => {
    const srv = net.createServer();
    srv.once('error', () => resolve(findFreePort(start + 1)));
    srv.once('listening', () => srv.close(() => resolve(start)));
    srv.listen(start, '127.0.0.1');
  });
}

function waitForPort(port, host = '127.0.0.1', timeout = 5000) {
  const deadline = Date.now() + timeout;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const sock = net.createConnection({ port, host });
      sock.once('connect', () => {
        sock.destroy();
        resolve();
      });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() > deadline) {
          reject(new Error(`Timed out waiting for ${host}:${port}`));
        } else {
          setTimeout(attempt, 50);
        }
      });
    };
    attempt();
  });
}

function copySuiteProject(src, dst) {
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  const skipTop = new Set([
    '.git',
    '.github',
    '.scratch',
    '.workbuddy',
    'node_modules',
    'tools',
    'research'
  ]);
  for (const entry of fs.readdirSync(src)) {
    if (skipTop.has(entry)) continue;
    fs.cpSync(path.join(src, entry), path.join(dst, entry), { recursive: true });
  }
}

function startStaticServer(rootDir, port) {
  const server = http.createServer((req, res) => {
    if (devProxy && devProxy.handle(req, res)) return;
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    if (urlPath === '/favicon.ico') {
      res.writeHead(204).end();
      return;
    }
    const file = path.join(rootDir, urlPath === '/' ? 'index.html' : urlPath);
    if (!file.startsWith(rootDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not Found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  server.on('upgrade', (req, socket, head) => {
    if (!devProxy || !devProxy.handleUpgrade(req, socket, head)) socket.destroy();
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

function summarizeReport(report) {
  const results = Array.isArray(report.results) ? report.results : [];
  const byCategory = {};
  let passed = 0;
  let failed = 0;
  for (const r of results) {
    const cat = r.category || 'behavior';
    if (!byCategory[cat]) byCategory[cat] = { passed: 0, failed: 0, total: 0 };
    byCategory[cat].total += 1;
    if (r.status === 'PASS') {
      passed += 1;
      byCategory[cat].passed += 1;
    } else {
      failed += 1;
      byCategory[cat].failed += 1;
    }
  }
  const failures = results
    .filter(r => r.status !== 'PASS')
    .map(r => ({
      id: r.id,
      category: r.category || 'behavior',
      status: r.status,
      evidence: r.evidence,
      expected: r.expected,
      actual: r.actual
    }));
  return {
    passed,
    failed,
    total: results.length,
    interrupted: report.interrupted || null,
    reportedSDK: report.reportedSDK || null,
    profiles: report.profiles || null,
    byCategory,
    failures
  };
}

function runAsync(cmd, args, opts) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, opts);
    child.once('error', reject);
    child.once('exit', code => resolve(code ?? 1));
  });
}

async function main() {
  if (!fs.existsSync(suiteDir)) {
    throw new Error(`Conformance suite directory not found: ${suiteDir}`);
  }
  fs.mkdirSync(tmpRoot, { recursive: true });

  const httpPort = await findFreePort(8123);
  const wsPort = await findFreePort(Math.max(8124, httpPort + 1));
  const appPort = await findFreePort(3100);

  copySuiteProject(suiteDir, workSrc);

  // Inject suite-config.js only into the temporary copy
  const writeSuiteConfig = (dir, profile) => {
    const suiteConfigContent = `module.exports = { fixtureUrl: "http://127.0.0.1:${httpPort}", socketUrl: "ws://127.0.0.1:${wsPort}", testAppId: "", driver: ${runDriver}, profile: ${JSON.stringify(profile)} };\n`;
    fs.writeFileSync(path.join(dir, 'suite-config.js'), suiteConfigContent, 'utf8');
  };
  writeSuiteConfig(workSrc, '');

  // Compile with the internal builder (tools/build), not a published CLI
  const buildBin = path.join(repoRoot, 'tools/build/dist/build.js');
  const buildProject = (src, dist) => {
    const buildRes = spawnSync(process.execPath, [buildBin, src, dist], {
      cwd: repoRoot,
      encoding: 'utf8'
    });
    if (buildRes.status !== 0) {
      console.error('[conformance] Build failed:');
      console.error(buildRes.stdout);
      console.error(buildRes.stderr);
      process.exit(1);
    }
    console.log(`[conformance] ${buildRes.stdout.trim()}`);
  };
  buildProject(workSrc, workDist);

  // Profile-only cases need their own project copy (tools/profiles/build.cjs).
  const profileIds = Object.values(PROFILE_CASES).flat();
  const profileRuns = runDriver
    ? Object.entries(PROFILE_CASES)
        .map(([name, ids]) => ({ name, ids: selectedIds ? ids.filter(id => selectedIds.includes(id)) : ids }))
        .filter(run => run.ids.length)
    : [];
  for (const run of profileRuns) {
    run.src = path.join(workRoot, `conformance-src-${run.name}`);
    run.dist = path.join(workRoot, `conformance-dist-${run.name}`);
    materializeProfile(suiteDir, run.name, workSrc, run.src);
    writeSuiteConfig(run.src, run.name);
    buildProject(run.src, run.dist);
  }

  const children = [];
  let staticServer = null;
  const profileServers = [];
  let browser = null;
  const driverLines = [];
  const logDriver = line => driverLines.push(`${new Date().toISOString()} ${line}`);

  try {
    const httpFixture = spawn(
      process.execPath,
      [path.join(suiteDir, 'tools/http-fixture.mjs')],
      { env: { ...process.env, PORT: String(httpPort), HOST: '127.0.0.1' }, stdio: 'pipe' }
    );
    children.push(httpFixture);

    const wsEcho = spawn(
      process.execPath,
      [path.join(suiteDir, 'tools/socket/echo.cjs')],
      { env: { ...process.env, PORT: String(wsPort), HOST: '127.0.0.1' }, stdio: 'pipe' }
    );
    children.push(wsEcho);

    await Promise.all([waitForPort(httpPort), waitForPort(wsPort)]);
    await loadDevProxy();
    staticServer = await startStaticServer(workDist, appPort);
    const appUrl = `http://127.0.0.1:${appPort}/`;
    console.log(`[conformance] Serving at ${appUrl} (http:${httpPort}, ws:${wsPort})`);

    if (!visualOnly && !interactiveOnly) {
      browser = await chromium.launch({ channel });
      const context = await browser.newContext({
        viewport: { width: 375, height: 812 },
        deviceScaleFactor: 2,
        permissions: ['clipboard-read', 'clipboard-write']
      });
      const consoleErrors = [];
      const runSuitePage = async (url, ids) => {
        const page = await context.newPage();
        page.on('pageerror', err => consoleErrors.push(`pageerror: ${err.message}`));
        page.on('console', msg => {
          if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`);
        });

        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(
          () =>
            typeof globalThis.getCurrentPages === 'function' &&
            globalThis.getCurrentPages().some(p => p && p.route === 'pages/suite/index'),
          null,
          { timeout: 15000 }
        );

        if (proxyPrelude) {
          // runtime.js 加载时会整体重写 __wxConfig，所以必须在页面就绪后、跑用例前再注入
          await page.evaluate(prelude => {
            (0, eval)(prelude);
          }, proxyPrelude);
        }

        const stopDriver = runDriver ? startDriver(page, await context.newCDPSession(page), { log: logDriver }) : null;
        let report;
        try {
          // Trigger suite run
          await page.evaluate(ids => {
            const suite = globalThis.getCurrentPages().find(p => p && p.route === 'pages/suite/index');
            if (!suite) throw new Error('Suite page not found');
            if (ids && ids.length) {
              suite.runSelected(ids);
            } else {
              suite.run();
            }
          }, ids);

          // Wait for report to be attached to the suite page
          await page.waitForFunction(
            () => {
              const pages = typeof globalThis.getCurrentPages === 'function' ? globalThis.getCurrentPages() : [];
              const suite = pages.find(p => p && p.route === 'pages/suite/index');
              return !!(suite && suite.report);
            },
            null,
            { timeout: timeoutMs, polling: 500 }
          );

          report = await page.evaluate(() => {
            const suite = globalThis.getCurrentPages().find(p => p && p.route === 'pages/suite/index');
            return suite.report;
          });
        } finally {
          if (stopDriver) await stopDriver();
        }
        return { page, report };
      };

      const suiteIds = runDriver && selectedIds
        ? selectedIds.filter(id => !COLD_START_IDS.includes(id) && !profileIds.includes(id))
        : selectedIds;
      const coldIds = runDriver ? (selectedIds ? COLD_START_IDS.filter(id => selectedIds.includes(id)) : COLD_START_IDS) : [];
      let report;
      let page;
      if (!runDriver || !selectedIds || suiteIds.length) {
        ({ page, report } = await runSuitePage(appUrl, suiteIds));
      } else {
        // Only cold-start/profile ids were selected: open the app without running the suite.
        ({ page, report } = await runSuitePage(appUrl, ['__driver-none__']));
        report.results = [];
      }

      if (runDriver) {
        if (!report.interrupted && coldIds.length) {
          report.results.push(...(await runColdStartChecks(page, coldIds, { log: logDriver })));
        }
        for (const run of profileRuns) {
          logDriver(`[driver] profile ${run.name}: ${run.ids.join(', ')}`);
          const server = await startStaticServer(run.dist, await findFreePort(appPort + 1));
          profileServers.push(server);
          const { page: profilePage, report: profileReport } = await runSuitePage(
            `http://127.0.0.1:${server.address().port}/`,
            run.ids
          );
          await profilePage.close();
          report.results.push(...profileReport.results.filter(entry => run.ids.includes(entry.id)));
        }
        report.profiles = { ...report.profiles, driver: true };
      }

      const summary = summarizeReport(report);
      const output = {
        timestamp: new Date().toISOString(),
        summary,
        consoleErrors,
        report
      };
      fs.mkdirSync(path.dirname(outReport), { recursive: true });
      fs.writeFileSync(outReport, JSON.stringify(output, null, 2), 'utf8');

      console.log(
        `\n[conformance] Total: ${summary.passed}/${summary.total} passed (${summary.failed} failed)${summary.interrupted ? ` [INTERRUPTED: ${summary.interrupted}]` : ''}`
      );
      for (const [cat, stats] of Object.entries(summary.byCategory)) {
        console.log(`  - ${cat}: ${stats.passed}/${stats.total} passed (${stats.failed} failed)`);
      }
      if (consoleErrors.length) {
        console.log(`  - browser console/page errors: ${consoleErrors.length}`);
      }
      console.log(`[conformance] Full report written to ${outReport}`);
      if (runDriver) {
        fs.mkdirSync(path.dirname(driverLog), { recursive: true });
        fs.writeFileSync(driverLog, driverLines.join('\n') + '\n', 'utf8');
        console.log(`[conformance] Driver log (${driverLines.length} lines) written to ${driverLog}`);
      }

      await browser.close();
      browser = null;
    }

    if (runInteractive) {
      const args = [path.join(suiteDir, 'tools/interactive/run.mjs'), '--url', appUrl,
        '--out', interactiveReport, '--screenshots', interactiveShots, '--channel', channel];
      if (interactiveIds) args.push('--ids', interactiveIds);
      args.push('--controls', interactiveControls);
      const status = await runAsync(process.execPath, args, { cwd: repoRoot, stdio: 'inherit' });
      if (status !== 0) process.exitCode = 1;
      console.log(`[interactive] Report written to ${interactiveReport} (exit ${status})`);
    }

    if (runVisual || visualOnly) {
      fs.rmSync(visualShots, { recursive: true, force: true });
      fs.rmSync(visualDiff, { recursive: true, force: true });
      const captureArgs = [
        path.join(suiteDir, 'tools/visual/capture-browser.cjs'),
        '--url',
        appUrl,
        '--out',
        visualShots,
        '--channel',
        channel
      ];
      const manifestPath = path.join(suiteDir, 'fixtures/visual/manifest.json');
      const defaultKeys = fs.existsSync(manifestPath)
        ? Object.keys(JSON.parse(fs.readFileSync(manifestPath, 'utf8')).references || {}).join(',')
        : null;
      const keysToCapture = visualFilter || defaultKeys;
      if (keysToCapture) captureArgs.push('--only', keysToCapture);
      console.log('\n[visual] Capturing screenshots...');
      const capStatus = await runAsync(process.execPath, captureArgs, {
        cwd: repoRoot,
        stdio: 'inherit'
      });
      if (capStatus !== 0) {
        console.error('[visual] capture-browser.cjs failed');
      } else {
        console.log('[visual] Comparing against references...');
        const cmpStatus = await runAsync(
          process.execPath,
          [
            path.join(suiteDir, 'tools/visual/compare.cjs'),
            '--candidate',
            visualShots,
            '--out',
            visualDiff,
            '--json',
            visualReport
          ],
          { cwd: repoRoot, stdio: 'inherit' }
        );
        console.log(`[visual] Report written to ${visualReport} (exit ${cmpStatus})`);
      }
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (staticServer) staticServer.close();
    for (const server of profileServers) server.close();
    for (const child of children) {
      try {
        child.kill('SIGTERM');
      } catch {}
    }
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
