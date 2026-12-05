import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import type { Browser, Page } from 'playwright';
import { launchBrowser } from '../browser';
import { createProject } from '../helpers';

const cli = path.resolve('packages/cli/dist/index.js');
const compiler = path.resolve('tools/build/dist/build.js');

/** 与 cli/index.ts 相同的落盘位置推导：测试前后清掉，避免跨次运行互相污染 */
const persistFileFor = (dir: string) =>
  path.join(os.tmpdir(), 'fmp-dev-cookies', `${crypto.createHash('sha1').update(path.resolve(dir)).digest('hex').slice(0, 12)}.json`);

function app(appid: string) {
  return {
    'project.config.json': { appid },
    'app.json': { pages: ['pages/home/index'] },
    'app.js': 'App({})',
    'pages/home/index.js': 'Page({})',
    'pages/home/index.wxml': '<view id="home">home</view>'
  };
}

/** 模拟一个没改造过的现成后端：不发 CORS 头，靠 cookie 识别会话，并核对 Referer */
function createUpstream(): http.Server {
  return http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://upstream.test');
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const json = (value: unknown, headers: http.OutgoingHttpHeaders = {}) => {
        res.writeHead(200, { 'content-type': 'application/json', ...headers });
        res.end(req.method === 'HEAD' ? undefined : JSON.stringify(value));
      };
      const seen = {
        method: req.method,
        cookie: req.headers.cookie ?? '',
        referer: req.headers.referer ?? '',
        userAgent: req.headers['user-agent'] ?? '',
        origin: req.headers.origin ?? '',
        token: req.headers['x-token'] ?? ''
      };
      switch (url.pathname) {
        case '/login':
          return json({ ok: true }, {
            'set-cookie': [`sid=${url.searchParams.get('user')}; Path=/; HttpOnly`, 'theme=dark; Path=/api; Max-Age=3600']
          });
        case '/whoami':
        case '/api/whoami':
          return json(seen);
        case '/hop':
          res.writeHead(302, { location: '/whoami', 'set-cookie': 'hop=1; Path=/' });
          return res.end();
        case '/echo':
          return json({ ...seen, body, contentType: req.headers['content-type'] ?? '' });
        case '/ws-info':
          return json({ handshake: wsHandshake, clientClose: wsClientClose });
        case '/teapot':
          res.writeHead(418, { 'content-type': 'text/plain', 'x-reason': 'short and stout' });
          return res.end('teapot');
        case '/file': {
          const bytes = Buffer.from('fmp-download-payload');
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length, 'set-cookie': 'dl=1; Path=/' });
          return res.end(bytes);
        }
        case '/upload':
          return json({
            ...seen,
            contentType: req.headers['content-type'] ?? '',
            hasFile: body.includes('name="asset"') && body.includes('upload-payload'),
            hasField: body.includes('name="batch"')
          });
        default:
          res.writeHead(404).end();
      }
    });
  });
}

function freePort(): Promise<number> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function startDev(projectDir: string, outDir: string, port: number): Promise<{ child: ChildProcess; origin: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'dev', projectDir, '--port', String(port), '--out', outDir], { stdio: 'pipe' });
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

let browser: Browser;
let upstream: http.Server;
let upstreamOrigin: string;
let dev: ChildProcess;
let devOrigin: string;
let projectA: string;
let outDir: string;
let wsHandshake: Record<string, string> | null = null;
let wsClientClose: { code: number; reason: string } | null = null;
const temp: string[] = [];

beforeAll(async () => {
  upstream = createUpstream();
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', () => resolve()));
  upstreamOrigin = `http://127.0.0.1:${(upstream.address() as net.AddressInfo).port}`;

  const wss = new WebSocketServer({ server: upstream, path: '/ws-echo' });
  wss.on('connection', (socket, req) => {
    wsHandshake = {
      cookie: String(req.headers.cookie ?? ''),
      referer: String(req.headers.referer ?? ''),
      userAgent: String(req.headers['user-agent'] ?? '')
    };
    socket.on('message', (data, isBinary) => {
      if (!isBinary && data.toString() === 'please-close') socket.close(4002, 'server-bye');
      else socket.send(data, { binary: isBinary });
    });
    socket.on('close', (code, reason) => {
      wsClientClose = { code, reason: reason.toString() };
    });
  });

  projectA = createProject(app('wxaaaaaaaaaaaaaaaa'));
  const projectB = createProject(app('wxbbbbbbbbbbbbbbbb'));
  temp.push(projectA, projectB);
  fs.rmSync(persistFileFor(projectA), { force: true });
  outDir = path.join(projectA, '..', `${path.basename(projectA)}-web`);
  temp.push(outDir);
  const started = await startDev(projectA, outDir, await freePort());
  dev = started.child;
  devOrigin = started.origin;
  // 同一个 dev server 的子目录里放另一个小程序：同源、同一个代理，但命名空间不同
  execFileSync(process.execPath, [compiler, projectB, path.join(outDir, 'b')], { stdio: 'pipe' });
  browser = await launchBrowser();
}, 90000);

afterAll(async () => {
  await browser?.close();
  if (dev && dev.exitCode === null) {
    const exited = new Promise(resolve => dev.once('exit', resolve));
    dev.kill('SIGTERM');
    await exited;
  }
  await new Promise(resolve => upstream?.close(resolve));
  for (const dir of temp) fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(persistFileFor(projectA), { force: true });
});

async function open(pathname: string): Promise<Page> {
  const page = await browser.newPage();
  await page.goto(devOrigin + pathname);
  await page.waitForFunction(() => (window as any).__FMP__?.currentPage?.());
  return page;
}

function call(page: Page, api: string, options: Record<string, unknown>) {
  return page.evaluate(
    ([api, options]) =>
      new Promise(resolve => {
        const wx = (window as any).wx;
        const extra: any = {};
        const task = wx[api]({
          ...options,
          success: (result: any) => {
            if (result.data instanceof ArrayBuffer) result.data = { bytes: result.data.byteLength };
            resolve({ ...result, ...extra });
          },
          fail: (result: any) => resolve(result)
        });
        task?.onHeadersReceived?.((event: any) => (extra.headersEvent = event));
        task?.onProgressUpdate?.((event: any) => (extra.lastProgress = event.progress));
      }),
    [api, options] as const
  ) as Promise<any>;
}

describe('fmp dev 的 wx.request 开发代理', () => {
  it('后端不开 CORS 也能访问，cookies 字段与 cookie jar 按客户端语义工作', async () => {
    const page = await open('/index.html');
    const blocked = await page.evaluate(url => fetch(url).then(() => 'ok', () => 'blocked'), `${upstreamOrigin}/whoami`);
    expect(blocked).toBe('blocked');

    const login = await call(page, 'request', { url: `${upstreamOrigin}/login?user=alice` });
    expect(login.errMsg).toBe('request:ok');
    expect(login.statusCode).toBe(200);
    expect(login.data).toEqual({ ok: true });
    expect(login.cookies).toEqual(['sid=alice; Path=/; HttpOnly', 'theme=dark; Path=/api; Max-Age=3600']);
    expect(login.headersEvent.cookies).toEqual(login.cookies);
    expect(login.header['set-cookie']).toContain('sid=alice');
    // 浏览器没有替 dev server 的源存下上游 cookie
    expect(await page.evaluate(() => document.cookie)).toBe('');
    expect(await page.context().cookies()).toEqual([]);

    const me = await call(page, 'request', { url: `${upstreamOrigin}/whoami` });
    expect(me.data.cookie).toBe('sid=alice');
    expect(me.data.referer).toBe('https://servicewechat.com/wxaaaaaaaaaaaaaaaa/devtools/page-frame.html');
    expect(me.data.userAgent).toContain('MicroMessenger');
    expect(me.data.origin).toBe('');

    // 路径匹配：/api 下同时带上 theme
    const scoped = await call(page, 'request', { url: `${upstreamOrigin}/api/whoami` });
    expect(scoped.data.cookie).toBe('theme=dark; sid=alice');

    // 应用自己设置的 Cookie 优先于 jar，Referer 不可由应用覆盖
    const own = await call(page, 'request', {
      url: `${upstreamOrigin}/whoami`,
      header: { Cookie: 'sid=manual', Referer: 'https://evil.test/', 'User-Agent': 'custom-agent', 'X-Token': 'abc' }
    });
    expect(own.data).toMatchObject({
      cookie: 'sid=manual',
      referer: 'https://servicewechat.com/wxaaaaaaaaaaaaaaaa/devtools/page-frame.html',
      userAgent: 'custom-agent',
      token: 'abc'
    });

    // 重定向中途下发的 cookie 进入 jar，并在下一跳带上
    const hop = await call(page, 'request', { url: `${upstreamOrigin}/hop` });
    expect(hop.statusCode).toBe(200);
    expect(hop.data.cookie).toBe('sid=alice; hop=1');
    expect(hop.cookies).toEqual(['hop=1; Path=/']);
    await page.close();
  });

  it('不同命名空间的小程序 cookie 互不可见', async () => {
    const b = await open('/b/index.html');
    const before = await call(b, 'request', { url: `${upstreamOrigin}/whoami` });
    expect(before.data.cookie).not.toContain('sid=alice');
    expect(before.data.referer).toBe('https://servicewechat.com/wxbbbbbbbbbbbbbbbb/devtools/page-frame.html');
    await call(b, 'request', { url: `${upstreamOrigin}/login?user=bob` });
    expect((await call(b, 'request', { url: `${upstreamOrigin}/whoami` })).data.cookie).toBe('sid=bob');
    await b.close();

    const a = await open('/index.html');
    expect((await call(a, 'request', { url: `${upstreamOrigin}/whoami` })).data.cookie).toMatch(/^sid=alice(; |$)/);
    await a.close();
  });

  it('任意方法、请求体、非 2xx 状态与响应头原样透传', async () => {
    const page = await open('/index.html');
    const results = [];
    for (const method of ['PUT', 'DELETE', 'OPTIONS', 'HEAD', 'PATCH']) {
      const response = await call(page, 'request', { url: `${upstreamOrigin}/echo`, method, data: method === 'HEAD' ? undefined : { n: 1 } });
      results.push([method, response.statusCode, response.data?.method ?? null]);
    }
    expect(results).toEqual([
      ['PUT', 200, 'PUT'],
      ['DELETE', 200, 'DELETE'],
      ['OPTIONS', 200, 'OPTIONS'],
      ['HEAD', 200, null],
      ['PATCH', 200, 'PATCH']
    ]);
    const posted = await call(page, 'request', { url: `${upstreamOrigin}/echo`, method: 'POST', data: { name: '小程序' } });
    expect(posted.data).toMatchObject({ body: JSON.stringify({ name: '小程序' }), contentType: 'application/json' });
    const form = await call(page, 'request', {
      url: `${upstreamOrigin}/echo`,
      method: 'POST',
      header: { 'content-type': 'application/x-www-form-urlencoded' },
      data: { a: '1', b: '2' }
    });
    expect(form.data.body).toBe('a=1&b=2');
    const binary = await page.evaluate(
      url =>
        new Promise<any>(resolve =>
          (window as any).wx.request({
            url,
            method: 'POST',
            header: { 'content-type': 'application/octet-stream' },
            data: new Uint8Array([104, 105]).buffer,
            responseType: 'arraybuffer',
            success: (result: any) => resolve(new TextDecoder().decode(result.data))
          })
        ),
      `${upstreamOrigin}/echo`
    );
    expect(JSON.parse(binary).body).toBe('hi');

    const teapot = await call(page, 'request', { url: `${upstreamOrigin}/teapot` });
    expect(teapot).toMatchObject({ errMsg: 'request:ok', statusCode: 418, data: 'teapot' });
    expect(teapot.header['x-reason']).toBe('short and stout');

    const refused = await call(page, 'request', { url: 'http://127.0.0.1:1/unreachable' });
    expect(refused.errMsg).toMatch(/^request:fail /);
    await page.close();
  });

  it('downloadFile 与 uploadFile 经代理带上 cookie 和 Referer', async () => {
    const page = await open('/index.html');
    await call(page, 'request', { url: `${upstreamOrigin}/login?user=carol` });
    const download = await call(page, 'downloadFile', { url: `${upstreamOrigin}/file` });
    expect(download).toMatchObject({ errMsg: 'downloadFile:ok', statusCode: 200, lastProgress: 100 });
    expect(download.headersEvent.cookies).toEqual(['dl=1; Path=/']);
    const text = await page.evaluate(
      file => (window as any).wx.getFileSystemManager().readFileSync(file, 'utf8'),
      download.tempFilePath
    );
    expect(text).toBe('fmp-download-payload');

    const upload = await page.evaluate(url => {
      const wx = (window as any).wx;
      const file = `${wx.env.USER_DATA_PATH}/proxy-upload.txt`;
      wx.getFileSystemManager().writeFileSync(file, 'upload-payload', 'utf8');
      return new Promise<any>(resolve =>
        wx.uploadFile({
          url,
          filePath: file,
          name: 'asset',
          header: { 'X-Token': 'up', Referer: 'https://evil.test/' },
          formData: { batch: '7' },
          success: resolve,
          fail: resolve
        })
      );
    }, `${upstreamOrigin}/upload`);
    expect(upload.errMsg).toBe('uploadFile:ok');
    expect(upload.statusCode).toBe(200);
    const info = JSON.parse(upload.data);
    expect(info).toMatchObject({
      method: 'POST',
      token: 'up',
      hasFile: true,
      hasField: true,
      cookie: 'sid=carol; hop=1; dl=1',
      referer: 'https://servicewechat.com/wxaaaaaaaaaaaaaaaa/devtools/page-frame.html'
    });
    expect(info.contentType).toMatch(/^multipart\/form-data; boundary=/);
    await page.close();
  });

  it('abort 与超时中断经代理的上游请求', async () => {
    const page = await open('/index.html');
    const result = await page.evaluate(url => {
      const wx = (window as any).wx;
      return Promise.all([
        new Promise(resolve => wx.request({ url, timeout: 50, fail: (r: any) => resolve(r.errMsg) })),
        new Promise(resolve => {
          const task = wx.request({ url, fail: (r: any) => resolve(r.errMsg) });
          setTimeout(() => task.abort(), 20);
        })
      ]);
    }, 'http://10.255.255.1/never');
    expect(result).toEqual(['request:fail timeout', 'request:fail abort']);
    await page.close();
  });

  it('WebSocket 经代理：文本/二进制回声、握手带 cookie 与 Referer、close code/reason 双向透传', async () => {
    const page = await open('/index.html');
    await call(page, 'request', { url: `${upstreamOrigin}/login?user=wser` });
    const wsUrl = `ws://127.0.0.1:${(upstream.address() as net.AddressInfo).port}/ws-echo`;
    const echoed = await page.evaluate(
      url =>
        new Promise<any>(resolve => {
          const task = (window as any).wx.connectSocket({ url, fail: (r: any) => resolve({ error: r.errMsg }) });
          const messages: any[] = [];
          task.onOpen(() => {
            task.send({ data: 'hello-ws' });
            task.send({ data: new Uint8Array([1, 2, 3]).buffer });
            task.send({ data: 'please-close' });
          });
          task.onMessage((m: any) => messages.push(typeof m.data === 'string' ? m.data : Array.from(new Uint8Array(m.data))));
          task.onClose((c: any) => resolve({ messages, code: c.code, reason: c.reason }));
          task.onError((e: any) => resolve({ error: e.errMsg }));
        }),
      wsUrl
    );
    expect(echoed).toEqual({ messages: ['hello-ws', [1, 2, 3]], code: 4002, reason: 'server-bye' });
    const info = await call(page, 'request', { url: `${upstreamOrigin}/ws-info` });
    expect(info.data.handshake.cookie).toContain('sid=wser');
    expect(info.data.handshake.referer).toBe('https://servicewechat.com/wxaaaaaaaaaaaaaaaa/devtools/page-frame.html');
    expect(info.data.handshake.userAgent).toContain('MicroMessenger');

    const closed = await page.evaluate(
      url =>
        new Promise<any>(resolve => {
          const task = (window as any).wx.connectSocket({ url });
          task.onOpen(() => task.close({ code: 4001, reason: 'client-bye' }));
          task.onClose(() => resolve(true));
        }),
      wsUrl
    );
    expect(closed).toBe(true);
    const after = await call(page, 'request', { url: `${upstreamOrigin}/ws-info` });
    expect(after.data.clientClose).toEqual({ code: 4001, reason: 'client-bye' });
    await page.close();
  });

  it('cookie jar 跨 dev server 重启持久化', async () => {
    const page = await open('/index.html');
    await call(page, 'request', { url: `${upstreamOrigin}/login?user=persist` });
    await page.close();

    const exited = new Promise(resolve => dev.once('exit', resolve));
    dev.kill('SIGTERM');
    await exited;
    const started = await startDev(projectA, outDir, await freePort());
    dev = started.child;
    devOrigin = started.origin;

    const next = await open('/index.html');
    const me = await call(next, 'request', { url: `${upstreamOrigin}/whoami` });
    expect(me.data.cookie).toContain('sid=persist');
    await next.close();
  });

  it('Host 非本机时拒绝代理请求；localhost 上游经钉住的解析访问', async () => {
    const port = Number(new URL(devOrigin).port);
    const status = await new Promise<number>(resolve => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: '/__fmp_proxy',
          method: 'POST',
          headers: { host: 'evil.test', 'x-fmp-target': encodeURIComponent(`${upstreamOrigin}/whoami`) }
        },
        res => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      req.end();
    });
    expect(status).toBe(403);

    const page = await open('/index.html');
    const viaName = await call(page, 'request', { url: `http://localhost:${(upstream.address() as net.AddressInfo).port}/whoami` });
    expect(viaName.errMsg).toBe('request:ok');
    await page.close();
  });
});
