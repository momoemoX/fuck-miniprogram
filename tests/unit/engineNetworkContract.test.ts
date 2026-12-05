import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NetworkApi } from '../../packages/engine/src/runtime/api/network';

/**
 * 两个在官方宿主上取过基线的网络用例的引擎侧契约：
 *
 * - `http.method-full-set`（cases/http-extended.js）：PUT / DELETE / OPTIONS / HEAD 打到
 *   `/echo`，服务端回显收到的方法，OPTIONS 直接 204，HEAD 没有正文。
 * - `upload.header-formdata-server`（cases/upload-advanced.js）：`/upload-meta` 回显收到的
 *   请求头、content-type 与 multipart 字段名，Referer 由宿主固定为 servicewechat.com。
 *
 * 这里锁定的是「引擎交给线上的是什么」，不是浏览器允许什么：跨源预检与 Referer 属于
 * 宿主能力（浏览器禁止脚本伪造），由同源中继（__wxConfig.devProxy）承担。
 */

const endpoint = 'http://127.0.0.1:8123';

/** 与 tools/http-fixture.mjs 的 /echo 一致 */
function echo(method: string) {
  if (method === 'OPTIONS') return { status: 204, body: '' };
  return { status: 200, body: method === 'HEAD' ? '' : JSON.stringify({ method, query: null, body: '' }) };
}

function directEcho(calls: Array<{ url: string; init: RequestInit }>) {
  return (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    const upstream = echo(String(init.method ?? 'GET').toUpperCase());
    return Promise.resolve(
      new Response(upstream.body || null, {
        status: upstream.status,
        headers: { 'content-type': 'application/json' }
      })
    );
  };
}

/** 与 packages/cli/src/proxy.ts 的中继协议一致：恒 200，上游状态放 x-fmp-* */
function relayedEcho(calls: Array<{ url: string; init: RequestInit }>) {
  return (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    const header = (init.headers ?? {}) as Record<string, string>;
    const upstream = echo(decodeURIComponent(header['x-fmp-method']));
    return Promise.resolve(
      new Response(upstream.body || null, {
        status: 200,
        headers: {
          'x-fmp-status': String(upstream.status),
          'x-fmp-header': encodeURIComponent(JSON.stringify({ 'content-type': 'application/json' })),
          'x-fmp-cookies': encodeURIComponent('[]')
        }
      })
    );
  };
}

const request = (api: any, options: Record<string, any>) =>
  new Promise<any>((resolve, reject) =>
    api.request({ ...options, success: resolve, fail: (error: any) => reject(new Error(error.errMsg)) })
  );

/** 官方期望：[{"method":"PUT",200},{"method":"DELETE",200},{"method":"",204},{"method":"",200}] */
async function methodFullSet(api: any) {
  const rows: Array<{ method: any; statusCode: number }> = [];
  for (const method of ['PUT', 'DELETE', 'OPTIONS', 'HEAD']) {
    const response = await request(api, { url: endpoint + '/echo', method });
    rows.push({ method: response.data && response.data.method, statusCode: response.statusCode });
  }
  return rows;
}

const OFFICIAL = [
  { method: 'PUT', statusCode: 200 },
  { method: 'DELETE', statusCode: 200 },
  { method: '', statusCode: 204 },
  { method: '', statusCode: 200 }
];

function uploadXhr(response: Record<string, any> = {}) {
  const state: {
    opened: Array<[string, string]>;
    headers: Record<string, string>;
    sent: any;
    responseHeader: Record<string, string>;
  } = { opened: [], headers: {}, sent: undefined, responseHeader: {} };
  const payload = {
    uploadHeader: 'olive',
    contentType: 'multipart/form-data; boundary=----WebKitFormBoundary',
    referer: 'https://servicewechat.com/wx0123456789abcdef/devtools/page-frame.html',
    fieldNames: ['suiteBatch', 'asset'],
    ...response
  };
  class FakeXhr {
    upload: { onprogress: ((event: any) => void) | null } = { onprogress: null };
    timeout = 0;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    ontimeout: (() => void) | null = null;
    onabort: (() => void) | null = null;
    status = 200;
    responseText = JSON.stringify(payload);
    open(method: string, url: string) {
      state.opened.push([method, url]);
    }
    setRequestHeader(key: string, value: string) {
      state.headers[key.toLowerCase()] = value;
    }
    getAllResponseHeaders() {
      return '';
    }
    getResponseHeader(name: string) {
      return state.responseHeader[name.toLowerCase()] ?? null;
    }
    send(body: any) {
      state.sent = body;
      this.onload?.();
    }
    abort() {
      this.onabort?.();
    }
  }
  return { state, FakeXhr };
}

let network: NetworkApi;
let api: any;

beforeEach(() => {
  network = new NetworkApi({ emit() {} } as any, {} as any);
  api = network.api();
});

afterEach(() => {
  (network as any).dispose?.();
  vi.unstubAllGlobals();
});

describe('http.method-full-set 的引擎侧契约', () => {
  it('直连时按原样发出四种方法并交回服务端状态', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal('fetch', directEcho(calls));

    await expect(methodFullSet(api)).resolves.toEqual(OFFICIAL);

    expect(calls.map(call => call.url)).toEqual(Array(4).fill(endpoint + '/echo'));
    expect(calls.map(call => call.init.method)).toEqual(['PUT', 'DELETE', 'OPTIONS', 'HEAD']);
    // 没有 data 时不得塞正文，否则服务端读到的就不是这些方法本身
    expect(calls.map(call => call.init.body)).toEqual([undefined, undefined, undefined, undefined]);
    // content-type 只在官方默认加的方法上出现（http.header-merge-and-case 的同一契约）
    expect(
      calls.map(call => (call.init.headers as Record<string, string>)['content-type'] ?? null)
    ).toEqual(['application/json', 'application/json', null, null]);
  });

  it('小写方法同样原样大写后发出', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal('fetch', directEcho(calls));
    await request(api, { url: endpoint + '/echo', method: 'delete' });
    expect(calls[0].init.method).toBe('DELETE');
  });

  it('有同源中继时把方法交给 x-fmp-method，结果与直连一致', async () => {
    vi.stubGlobal('__wxConfig', { appId: 'wx0123456789abcdef', devProxy: { endpoint: '/__fmp_proxy' } });
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal('fetch', relayedEcho(calls));

    await expect(methodFullSet(api)).resolves.toEqual(OFFICIAL);

    expect(calls.map(call => call.url)).toEqual(Array(4).fill('/__fmp_proxy'));
    expect(calls.map(call => call.init.method)).toEqual(Array(4).fill('POST'));
    expect(
      calls.map(call => decodeURIComponent((call.init.headers as Record<string, string>)['x-fmp-method']))
    ).toEqual(['PUT', 'DELETE', 'OPTIONS', 'HEAD']);
    expect(
      calls.map(call => decodeURIComponent((call.init.headers as Record<string, string>)['x-fmp-target']))
    ).toEqual(Array(4).fill(endpoint + '/echo'));
  });
});

describe('upload.header-formdata-server 的引擎侧契约', () => {
  const upload = (options: Record<string, any> = {}) =>
    new Promise<any>((resolve, reject) =>
      api.uploadFile({
        url: endpoint + '/upload-meta',
        filePath: 'data:text/plain,suite-upload-payload',
        name: 'asset',
        header: { 'x-suite-upload': 'olive' },
        formData: { suiteBatch: 'citrus' },
        success: resolve,
        fail: (error: any) => reject(new Error(error.errMsg)),
        ...options
      })
    );

  it('发出 formData 字段、文件部件与自定义头，content-type 交给宿主生成', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve({ blob: () => Promise.resolve(new Blob(['suite-upload-payload'])) }));
    const { state, FakeXhr } = uploadXhr();
    vi.stubGlobal('XMLHttpRequest', FakeXhr);

    await upload();

    expect(state.opened).toEqual([['POST', endpoint + '/upload-meta']]);
    expect(state.headers['x-suite-upload']).toBe('olive');
    // 边界由宿主生成，引擎不得自带 content-type；Referer 是宿主固定头，脚本设置会被浏览器丢弃
    expect(state.headers['content-type']).toBeUndefined();
    expect(state.headers.referer).toBeUndefined();
    const form = state.sent as FormData;
    expect(form.get('suiteBatch')).toBe('citrus');
    expect((form.get('asset') as File).name).toBe('data:text/plain,suite-upload-payload'.split('/').pop());
  });

  it('有同源中继时把目标与请求头交给中继，由中继负责 Referer 与边界', async () => {
    vi.stubGlobal('__wxConfig', { appId: 'wx0123456789abcdef', devProxy: { endpoint: '/__fmp_proxy' } });
    vi.stubGlobal('fetch', () => Promise.resolve({ blob: () => Promise.resolve(new Blob(['suite-upload-payload'])) }));
    const { state, FakeXhr } = uploadXhr();
    state.responseHeader = {
      'x-fmp-status': '200',
      'x-fmp-header': encodeURIComponent(JSON.stringify({ 'content-type': 'application/json' })),
      'x-fmp-cookies': encodeURIComponent('[]')
    };
    vi.stubGlobal('XMLHttpRequest', FakeXhr);

    const result = await upload();

    expect(state.opened).toEqual([['POST', '/__fmp_proxy']]);
    expect(decodeURIComponent(state.headers['x-fmp-target'])).toBe(endpoint + '/upload-meta');
    expect(decodeURIComponent(state.headers['x-fmp-method'])).toBe('POST');
    expect(JSON.parse(decodeURIComponent(state.headers['x-fmp-header']))).toEqual({ 'x-suite-upload': 'olive' });
    expect(state.headers.referer).toBeUndefined();
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.data).referer.startsWith('https://servicewechat.com')).toBe(true);
  });
});
