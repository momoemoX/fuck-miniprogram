import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { launchBrowser } from '../browser';
import { createProject } from '../helpers';

const cli = path.resolve('packages/cli/dist/index.js');

function freePort(): Promise<number> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function startDev(
  projectDir: string,
  outDir: string,
  port: number,
  platformFile: string
): Promise<{ child: ChildProcess; origin: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [cli, 'dev', projectDir, '--port', String(port), '--out', outDir, '--platform', platformFile],
      { stdio: 'pipe' }
    );
    let output = '';
    const timer = setTimeout(() => reject(new Error(`dev server did not start:\n${output}`)), 30000);
    child.stdout!.on('data', chunk => {
      output += chunk;
      const match = /URL\s+http:\/\/localhost:(\d+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        resolve({ child, origin: `http://127.0.0.1:${match[1]}` });
      }
    });
    child.stderr!.on('data', chunk => (output += chunk));
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`dev server exited with ${code}:\n${output}`));
    });
  });
}

function getText(origin: string, pathname: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    http
      .get(new URL(pathname, origin), res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      })
      .on('error', reject);
  });
}

/** 打开 /__fmp_reload SSE，写入新内容后等待一次 reload 通知 */
function waitForReload(origin: string, mutate: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = http.get(new URL('/__fmp_reload', origin), res => {
      const timer = setTimeout(() => {
        request.destroy();
        reject(new Error('no reload event within 15s'));
      }, 15000);
      res.on('data', chunk => {
        if (!chunk.toString().includes('data: reload')) return;
        clearTimeout(timer);
        res.destroy();
        resolve();
      });
      mutate();
    });
    request.on('error', reject);
  });
}

const loginApp = `App({
  onLaunch() {
    wx.login({
      success: res => { globalThis.__loginResult = res; },
      fail: err => { globalThis.__loginResult = { failed: true, err }; }
    });
    wx.request({
      url: 'https://api.example.com/ping',
      success: res => { globalThis.__pingResult = res; },
      fail: err => { globalThis.__pingResult = { failed: true, err }; }
    });
  }
});`;

let browser: Browser;
let dev: ChildProcess;
let origin: string;
let project: string;
let platformFile: string;
let outDir: string;
const temp: string[] = [];

beforeAll(async () => {
  project = createProject({
    'project.config.json': { appid: 'wxplatforminject00' },
    'app.json': { pages: ['pages/home/index'] },
    'app.js': loginApp,
    'pages/home/index.js': 'Page({})',
    'pages/home/index.wxml': '<view id="home">home</view>'
  });
  outDir = path.join(project, '..', `${path.basename(project)}-web`);
  platformFile = path.join(project, '..', `${path.basename(project)}-platform.js`);
  temp.push(project, outDir, platformFile);
  fs.writeFileSync(
    platformFile,
    `globalThis.__FMP_PLATFORM__ = { login: () => ({ code: 'mock-code-from-platform' }) };

__FMP__.createMockPlatform({
  routes: [{ match: 'GET https://api.example.com/ping', response: { data: { pong: true } } }]
}).install();
`
  );
  const started = await startDev(project, outDir, await freePort(), platformFile);
  dev = started.child;
  origin = started.origin;
  browser = await launchBrowser();
}, 90000);

afterAll(async () => {
  await browser?.close();
  if (dev && dev.exitCode === null) {
    const exited = new Promise(resolve => dev.once('exit', resolve));
    dev.kill('SIGTERM');
    await exited;
  }
  for (const target of temp) fs.rmSync(target, { recursive: true, force: true });
});

describe('dev server --platform injection', () => {
  it('appends the platform script to boot.js after __FMP__.boot', async () => {
    const boot = await getText(origin, '/boot.js');
    expect(boot.status).toBe(200);
    const injected = boot.body.indexOf('mock-code-from-platform');
    expect(injected).toBeGreaterThan(boot.body.indexOf('__FMP__.boot('));
  });

  it('mocks wx.login without touching project code', async () => {
    const page: Page = await browser.newPage();
    try {
      await page.goto(origin);
      await page.waitForFunction(() => (window as any).__FMP__?.currentPage?.());
      await page.waitForFunction(() => (window as any).__loginResult);
      const result = await page.evaluate(() => (window as any).__loginResult);
      expect(result.code).toBe('mock-code-from-platform');
      expect(result.errMsg).toBe('login:ok');
    } finally {
      await page.close();
    }
  });

  it('installs network mocks from the platform script before the app launches', async () => {
    const page: Page = await browser.newPage();
    try {
      await page.goto(origin);
      await page.waitForFunction(() => (window as any).__pingResult);
      const result = await page.evaluate(() => (window as any).__pingResult);
      expect(result.data).toEqual({ pong: true });
      expect(result.errMsg).toBe('request:ok');
    } finally {
      await page.close();
    }
  });

  it('re-reads the platform file on every boot.js request', async () => {
    fs.writeFileSync(platformFile, `globalThis.__FMP_PLATFORM__ = { login: () => ({ code: 'reloaded-code' }) };\n`);
    const boot = await getText(origin, '/boot.js');
    expect(boot.body).toContain('reloaded-code');
  });

  it('reloads connected pages when the platform file changes', async () => {
    await waitForReload(origin, () => {
      fs.writeFileSync(platformFile, `globalThis.__FMP_PLATFORM__ = { login: () => ({ code: 'reload-signal-code' }) };\n`);
    });
  });

  it('exits with an error when the platform file is missing', () => {
    const result = spawnSync(
      process.execPath,
      [cli, 'dev', project, '--platform', path.join(path.dirname(platformFile), 'missing-platform.js')],
      { encoding: 'utf8', timeout: 20000 }
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('--platform');
  });
});
