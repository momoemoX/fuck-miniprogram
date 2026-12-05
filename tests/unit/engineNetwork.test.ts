import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NetworkApi } from '../../packages/engine/src/runtime/api/network';

let network: NetworkApi;
let api: any;
let signals: AbortSignal[];

beforeEach(() => {
  vi.useFakeTimers();
  signals = [];
  network = new NetworkApi({ emit() {} } as any, {} as any);
  api = network.api();
  vi.stubGlobal('fetch', (_url: string, options: RequestInit) => {
    const signal = options.signal!;
    signals.push(signal);
    const stream = new ReadableStream({
      start(controller) {
        signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
      }
    });
    return Promise.resolve(new Response(stream));
  });
});

afterEach(() => {
  (network as any).dispose?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('网络任务的完整传输周期', () => {
  for (const name of ['request', 'downloadFile']) {
    it(`${name} 在响应头已到达但正文未完成时仍执行超时`, async () => {
      const results: unknown[] = [];
      api[name]({ url: 'https://network.test/stream', timeout: 20, fail: (result: any) => results.push(result) });
      await vi.advanceTimersByTimeAsync(20);
      expect(results).toEqual([{ errMsg: `${name}:fail timeout` }]);
      expect(signals[0].aborted).toBe(true);
    });

    it(`${name} 取消正文读取后只发送一次失败和完成回调`, async () => {
      const results: unknown[] = [];
      const task = api[name]({
        url: 'https://network.test/stream',
        success: () => results.push('success'),
        fail: (result: any) => results.push(['fail', result.errMsg]),
        complete: (result: any) => results.push(['complete', result.errMsg])
      });
      await vi.advanceTimersByTimeAsync(0);
      task.abort();
      task.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(results).toEqual([
        ['fail', `${name}:fail abort`],
        ['complete', `${name}:fail abort`]
      ]);
    });
  }

  it('应用销毁中断所有传输并停止旧应用的网络回调', async () => {
    const results: unknown[] = [];
    for (const name of ['request', 'downloadFile']) {
      api[name]({
        url: 'https://network.test/stream',
        fail: (result: any) => results.push(result),
        complete: () => results.push('complete')
      });
    }
    await vi.advanceTimersByTimeAsync(0);
    (network as any).dispose();
    await vi.advanceTimersByTimeAsync(60000);
    expect(signals.map(signal => signal.aborted)).toEqual([true, true]);
    expect(results).toEqual([]);
  });

  it('已完成的请求在应用销毁时不再收到取消信号', async () => {
    let signal: AbortSignal;
    vi.stubGlobal('fetch', (_url: string, options: RequestInit) => {
      signal = options.signal!;
      return Promise.resolve(Response.json({ value: 1 }));
    });
    const results: unknown[] = [];
    api.request({ url: 'https://network.test/done', success: (result: any) => results.push(result.data) });
    await vi.advanceTimersByTimeAsync(0);
    expect(results).toEqual([{ value: 1 }]);
    (network as any).dispose();
    expect(signal!.aborted).toBe(false);
  });

  it('应用销毁关闭全部套接字并停止任务和全局事件', () => {
    const sockets: any[] = [];
    vi.stubGlobal(
      'WebSocket',
      class {
        readyState = 0;
        onopen: any;
        onclose: any;
        onmessage: any;
        onerror: any;
        constructor() {
          sockets.push(this);
        }
        close() {
          this.readyState = 3;
          this.onclose?.({ code: 1000, reason: '', wasClean: true });
        }
      }
    );
    const events: unknown[] = [];
    for (let index = 0; index < 2; index++) {
      api.connectSocket({ url: 'wss://network.test/socket' }).onClose((event: any) => events.push(event));
    }
    (network as any).dispose();
    expect(sockets.map(socket => socket.readyState)).toEqual([3, 3]);
    expect(events).toEqual([]);
  });

  for (const action of ['abort', 'dispose']) {
    it(`上传任务在文件尚未读完时 ${action} 后不再发送文件`, async () => {
      let release: (blob: Blob) => void;
      vi.stubGlobal('fetch', () => Promise.resolve({ blob: () => new Promise<Blob>(resolve => (release = resolve)) }));
      const sent: unknown[] = [];
      vi.stubGlobal(
        'XMLHttpRequest',
        class {
          upload = {};
          open() {}
          send(value: any) {
            sent.push(value);
          }
          abort() {}
        }
      );
      const results: unknown[] = [];
      const task = api.uploadFile({
        url: 'https://network.test/upload',
        filePath: 'data:text/plain,file',
        fail: (result: any) => results.push(result)
      });
      await vi.advanceTimersByTimeAsync(0);
      if (action === 'abort') task.abort();
      else (network as any).dispose();
      release!(new Blob(['file']));
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual([]);
      expect(results).toEqual(action === 'abort' ? [{ errMsg: 'uploadFile:fail abort' }] : []);
    });
  }
});

describe('dev server 注入开发代理时的传输', () => {
  const proxied = (status: number, header: object, cookies: string[], body = '') =>
    new Response(body, {
      headers: {
        'x-fmp-status': String(status),
        'x-fmp-header': encodeURIComponent(JSON.stringify(header)),
        'x-fmp-cookies': encodeURIComponent(JSON.stringify(cookies))
      }
    });

  beforeEach(() => {
    vi.stubGlobal('__wxConfig', { appId: 'wx0123456789abcdef', storageNamespace: 'wx0123456789abcdef', devProxy: { endpoint: '/__fmp_proxy' } });
  });

  it('request 把目标、方法和应用请求头交给同源端点，并交回上游状态与 cookies', async () => {
    const calls: Array<[string, RequestInit]> = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return Promise.resolve(proxied(201, { 'set-cookie': 'sid=1; Path=/', 'x-a': 'b' }, ['sid=1; Path=/'], '{"ok":true}'));
    });
    const results: any[] = [];
    const task = api.request({
      url: 'https://api.test/login?x=1',
      method: 'put',
      header: { Cookie: 'a=1', 'X-Name': '小程序' },
      data: { n: 1 },
      success: (result: any) => results.push(result)
    });
    task.onHeadersReceived((event: any) => results.push(event));
    await vi.advanceTimersByTimeAsync(0);

    const [url, init] = calls[0];
    const sent = init.headers as Record<string, string>;
    expect(url).toBe('/__fmp_proxy');
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{"n":1}');
    expect(decodeURIComponent(sent['x-fmp-target'])).toBe('https://api.test/login?x=1');
    expect(decodeURIComponent(sent['x-fmp-method'])).toBe('PUT');
    expect(JSON.parse(decodeURIComponent(sent['x-fmp-header']))).toEqual({ cookie: 'a=1', 'x-name': '小程序', 'content-type': 'application/json' });
    expect(decodeURIComponent(sent['x-fmp-namespace'])).toBe('wx0123456789abcdef');
    expect(results).toEqual([
      { header: { 'set-cookie': 'sid=1; Path=/', 'x-a': 'b' }, statusCode: 201, cookies: ['sid=1; Path=/'] },
      {
        errMsg: 'request:ok',
        data: { ok: true },
        statusCode: 201,
        header: { 'set-cookie': 'sid=1; Path=/', 'x-a': 'b' },
        cookies: ['sid=1; Path=/']
      }
    ]);
  });

  it('代理转发失败时 request 以上游错误失败', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(new Response('ECONNREFUSED', { status: 502, headers: { 'x-fmp-error': 'ECONNREFUSED' } }))
    );
    const results: unknown[] = [];
    api.request({ url: 'https://api.test/', fail: (result: any) => results.push(result) });
    await vi.advanceTimersByTimeAsync(0);
    expect(results).toEqual([{ errMsg: 'request:fail ECONNREFUSED' }]);
  });

  it('downloadFile 经代理时按上游状态、长度和 cookies 报告', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(proxied(206, { 'content-length': '3', 'content-type': 'text/plain' }, ['dl=1'], 'abc')));
    const events: unknown[] = [];
    const task = api.downloadFile({ url: 'https://api.test/file.txt', success: (result: any) => events.push(result.statusCode) });
    task.onHeadersReceived((event: any) => events.push(event.cookies));
    task.onProgressUpdate((event: any) => events.push([event.progress, event.totalBytesExpectedToWrite]));
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual([['dl=1'], [100, 3], 206]);
  });

  it('没有代理时仍由浏览器直连', async () => {
    vi.stubGlobal('__wxConfig', { appId: 'wx0123456789abcdef' });
    const urls: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      urls.push(url);
      return Promise.resolve(Response.json({}));
    });
    api.request({ url: 'https://api.test/direct' });
    await vi.advanceTimersByTimeAsync(0);
    expect(urls).toEqual(['https://api.test/direct']);
  });
});

describe('开发代理的 cookie jar', () => {
  it('按域、路径、Secure 与过期时间取用 cookie', async () => {
    const { CookieJar } = await import('../../packages/cli/src/proxy');
    const jar = new CookieJar();
    const site = new URL('http://api.example.com/v1/login');
    jar.store(site, 'a=1');
    jar.store(site, 'b=2; Path=/; Domain=example.com');
    jar.store(site, 'c=3; Path=/; Secure');
    jar.store(site, 'd=4; Domain=other.com');
    jar.store(site, 'e=5; Path=/; Max-Age=1', 0);
    expect(jar.header(new URL('http://api.example.com/v1/me'), 0)).toBe('a=1; b=2; e=5');
    expect(jar.header(new URL('http://www.example.com/'), 0)).toBe('b=2');
    expect(jar.header(new URL('https://api.example.com/'), 0)).toBe('b=2; c=3; e=5');
    expect(jar.header(new URL('http://api.example.com/'), 2000)).toBe('b=2');
    jar.store(site, 'b=; Path=/; Domain=example.com; Max-Age=0');
    expect(jar.header(new URL('http://api.example.com/'))).toBe('');
  });
});
