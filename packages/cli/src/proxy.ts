/**
 * 开发代理：让浏览器里的 wx.request / downloadFile / uploadFile 像客户端一样访问后端
 *
 * 客户端发请求不受同源策略约束（后台只配置域名白名单），而浏览器 fetch 需要后端
 * 开 CORS、读不到 Set-Cookie、也不能设置 Cookie / Referer / User-Agent。dev server
 * 在同源端点 PROXY_PATH 上由服务端转发请求，绕开这三处差异。
 *
 * 协议（运行时 runtime/api/network.ts 是唯一的调用方）：
 * - 请求：一律 `POST PROXY_PATH`，正文原样作为上游正文；
 *   `x-fmp-target` 上游 URL、`x-fmp-method` 上游方法、`x-fmp-header` 应用设置的请求头
 *   （JSON）、`x-fmp-namespace` cookie jar 命名空间、`x-fmp-appid` appid、
 *   `x-fmp-redirect` 为 `manual` 时不跟随重定向。所有值都经 encodeURIComponent，
 *   便于携带非 ASCII 字符。
 * - 响应：HTTP 状态恒为 200（避免浏览器自己处理 3xx / 401），上游状态在 `x-fmp-status`，
 *   上游响应头（小写键）在 `x-fmp-header`，原始 Set-Cookie 数组在 `x-fmp-cookies`，
 *   正文原样流式返回；转发失败时状态 502 并带 `x-fmp-error`。上游的 Set-Cookie 不会
 *   出现在真实响应头里，浏览器不会替 dev server 的源存下 cookie。
 *
 * WebSocket 走 WS_PROXY_PATH（浏览器 WS 握手带不了自定义头，target / namespace / appid
 * 放 query）。cookie jar 可落盘持久化；上游连接钉住一次解析出的 IP 防 DNS rebinding，
 * Host 不是本机的代理请求直接拒绝。
 */

import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket as WsWebSocket } from 'ws';

export const PROXY_PATH = '/__fmp_proxy';
export const WS_PROXY_PATH = '/__fmp_ws';

const MAX_REDIRECTS = 10;

/** 浏览器不允许脚本设置、或只对单跳连接有意义的请求头 */
const DROPPED_REQUEST_HEADERS = new Set([
  'host',
  'referer',
  'origin',
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'content-length'
]);

/** 需要真实出现在代理响应上的头：浏览器据此解码正文、计算下载进度 */
const PASSTHROUGH_RESPONSE_HEADERS = ['content-type', 'content-length', 'content-encoding'];

interface Cookie {
  name: string;
  value: string;
  domain: string;
  hostOnly: boolean;
  path: string;
  secure: boolean;
  expires: number;
}

function defaultPath(url: URL): string {
  const pathname = url.pathname;
  if (!pathname.startsWith('/') || pathname === '/') return '/';
  const index = pathname.lastIndexOf('/');
  return index <= 0 ? '/' : pathname.slice(0, index);
}

function domainMatches(host: string, domain: string): boolean {
  return host === domain || (host.endsWith(`.${domain}`) && !/^\d+(\.\d+){3}$/.test(host));
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith('/') || requestPath[cookiePath.length] === '/';
}

/**
 * 按 RFC 6265 的存取规则保存 cookie（域、路径、过期、Secure）；SameSite / HttpOnly
 * 只约束浏览器上下文，客户端发请求时不适用。
 */
export class CookieJar {
  private cookies = new Map<string, Cookie>();

  constructor(private readonly onChange?: () => void) {}

  /** 落盘用的快照（跳过已过期条目） */
  export(now = Date.now()): Cookie[] {
    return [...this.cookies.values()].filter(cookie => cookie.expires > now);
  }

  restore(entries: Cookie[], now = Date.now()) {
    for (const entry of entries) {
      if (!entry || typeof entry.name !== 'string' || typeof entry.domain !== 'string') continue;
      // 会话 cookie 的 expires 是 Infinity，JSON 落盘后变成 null
      const cookie = { ...entry, expires: entry.expires == null ? Infinity : entry.expires };
      if (cookie.expires <= now) continue;
      this.cookies.set(`${cookie.domain};${cookie.path};${cookie.name}`, cookie);
    }
  }

  store(url: URL, setCookie: string, now = Date.now()) {
    const [pair, ...attributes] = setCookie.split(';');
    const separator = pair.indexOf('=');
    if (separator <= 0) return;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    if (!name) return;
    const host = url.hostname.toLowerCase();
    const cookie: Cookie = { name, value, domain: host, hostOnly: true, path: defaultPath(url), secure: false, expires: Infinity };
    let maxAge: number | undefined;
    for (const attribute of attributes) {
      const index = attribute.indexOf('=');
      const key = (index === -1 ? attribute : attribute.slice(0, index)).trim().toLowerCase();
      const raw = index === -1 ? '' : attribute.slice(index + 1).trim();
      if (key === 'domain' && raw) {
        const domain = raw.replace(/^\./, '').toLowerCase();
        // 只能为自己或上级域设置 cookie
        if (!domainMatches(host, domain)) return;
        cookie.domain = domain;
        cookie.hostOnly = false;
      } else if (key === 'path' && raw.startsWith('/')) {
        cookie.path = raw;
      } else if (key === 'secure') {
        cookie.secure = true;
      } else if (key === 'max-age' && /^-?\d+$/.test(raw)) {
        maxAge = Number(raw);
      } else if (key === 'expires') {
        const time = Date.parse(raw);
        if (!Number.isNaN(time)) cookie.expires = time;
      }
    }
    // Max-Age 优先于 Expires
    if (maxAge !== undefined) cookie.expires = maxAge <= 0 ? 0 : now + maxAge * 1000;
    const key = `${cookie.domain};${cookie.path};${cookie.name}`;
    if (cookie.expires <= now) this.cookies.delete(key);
    else this.cookies.set(key, cookie);
    this.onChange?.();
  }

  /** 发往 url 时应携带的 cookie，路径更长的排在前面 */
  header(url: URL, now = Date.now()): string {
    const host = url.hostname.toLowerCase();
    const matched: Cookie[] = [];
    for (const [key, cookie] of this.cookies) {
      if (cookie.expires <= now) {
        this.cookies.delete(key);
        continue;
      }
      if (cookie.hostOnly ? host !== cookie.domain : !domainMatches(host, cookie.domain)) continue;
      if (!pathMatches(url.pathname || '/', cookie.path)) continue;
      if (cookie.secure && url.protocol !== 'https:') continue;
      matched.push(cookie);
    }
    matched.sort((a, b) => b.path.length - a.path.length);
    return matched.map(cookie => `${cookie.name}=${cookie.value}`).join('; ');
  }
}

/** 官方文档：Referer 不可设置，格式固定为 https://servicewechat.com/{appid}/{version}/page-frame.html，开发者工具里 version 为 devtools */
export function miniProgramReferer(appId: string): string {
  return `https://servicewechat.com/${encodeURIComponent(appId || 'touristappid')}/devtools/page-frame.html`;
}

/** 应用自己设置的 Cookie 与 jar 合并，同名时以应用设置的为准 */
function mergeCookies(jar: string, own: string | undefined): string {
  if (!own) return jar;
  const names = new Set(
    own
      .split(';')
      .map(part => part.split('=')[0].trim())
      .filter(Boolean)
  );
  const kept = jar
    .split(';')
    .map(part => part.trim())
    .filter(part => part && !names.has(part.split('=')[0].trim()));
  return [own.trim(), ...kept].filter(Boolean).join('; ');
}

function decodeHeader(value: string | string[] | undefined): string {
  const text = Array.isArray(value) ? value[0] : value;
  if (!text) return '';
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function fail(res: http.ServerResponse, status: number, message: string) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'x-fmp-error': encodeURIComponent(message) });
  res.end(message);
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** DNS rebinding 的第一道闸：Host 不是本机时，说明请求来自被重绑定到 127.0.0.1 的外部域名 */
function isLocalHost(req: http.IncomingMessage): boolean {
  const host = (req.headers.host ?? '').replace(/:\d+$/, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

/**
 * 解析一次并把连接钉在解析出的 IP 上（custom lookup），消除「校验时一个 IP、
 * 连接时另一个 IP」的 rebinding 窗口。Host 头与 TLS servername 仍用原域名。
 */
async function pinnedLookup(hostname: string): Promise<net.LookupFunction | undefined> {
  if (net.isIP(hostname)) return undefined;
  const addresses = await dns.promises.lookup(hostname, { all: true });
  return ((_hostname, options, callback) => {
    if (options.all) callback(null, addresses.map(item => ({ address: item.address, family: item.family })));
    else callback(null, addresses[0].address, addresses[0].family);
  }) as net.LookupFunction;
}

export interface DevProxy {
  /** 处理 PROXY_PATH 上的请求；不是代理请求时返回 false */
  handle(req: http.IncomingMessage, res: http.ServerResponse): boolean;
  /** 处理 WS_PROXY_PATH 上的 WebSocket upgrade；不是代理请求时返回 false */
  handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean;
  /** 命名空间对应的 cookie jar（按小程序隔离，与本地存储的命名空间一致） */
  jar(namespace: string): CookieJar;
  /** 立即把 cookie jar 写盘（dev server 退出前调用） */
  flush(): void;
}

export function createDevProxy(options: { persistFile?: string } = {}): DevProxy {
  const { persistFile } = options;
  const jars = new Map<string, CookieJar>();
  let loaded = false;
  let saveTimer: NodeJS.Timeout | null = null;

  const flush = () => {
    if (!persistFile) return;
    const data = Object.fromEntries([...jars].map(([namespace, jar]) => [namespace, jar.export()]));
    try {
      fs.mkdirSync(path.dirname(persistFile), { recursive: true });
      fs.writeFileSync(persistFile, JSON.stringify(data), { mode: 0o600 });
    } catch (error) {
      console.warn(`[fmp] cookie jar 写盘失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const scheduleSave = () => {
    if (!persistFile || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      flush();
    }, 250);
  };
  const ensure = (namespace: string) => {
    let value = jars.get(namespace);
    if (!value) {
      value = new CookieJar(scheduleSave);
      jars.set(namespace, value);
    }
    return value;
  };
  const jar = (namespace: string) => {
    if (!loaded) {
      loaded = true;
      if (persistFile && fs.existsSync(persistFile)) {
        try {
          const data = JSON.parse(fs.readFileSync(persistFile, 'utf8'));
          for (const [key, entries] of Object.entries<any>(data)) {
            if (Array.isArray(entries)) ensure(key).restore(entries);
          }
        } catch {
          console.warn('[fmp] cookie jar 持久化文件损坏，按空 jar 启动');
        }
      }
    }
    return ensure(namespace);
  };

  async function forward(req: http.IncomingMessage, res: http.ServerResponse) {
    let target: URL;
    try {
      target = new URL(decodeHeader(req.headers['x-fmp-target']));
    } catch {
      fail(res, 400, 'invalid url');
      return;
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      fail(res, 400, `invalid url "${target.href}"`);
      return;
    }
    let method = (decodeHeader(req.headers['x-fmp-method']) || 'GET').toUpperCase();
    let own: Record<string, string> = {};
    try {
      const parsed = JSON.parse(decodeHeader(req.headers['x-fmp-header']) || '{}');
      for (const [key, value] of Object.entries<any>(parsed ?? {})) own[key.toLowerCase()] = String(value);
    } catch {
      own = {};
    }
    const namespace = decodeHeader(req.headers['x-fmp-namespace']) || 'default';
    const appId = decodeHeader(req.headers['x-fmp-appid']);
    const followRedirects = decodeHeader(req.headers['x-fmp-redirect']) !== 'manual';
    const cookies = jar(namespace);
    let body = await readBody(req);
    // 上传时浏览器生成 multipart 边界，应用头里不会有 content-type
    if (!own['content-type'] && req.headers['content-type'] && body.length) own['content-type'] = req.headers['content-type'];
    const userAgent = own['user-agent'] ?? `${req.headers['user-agent'] ?? 'Mozilla/5.0'} MicroMessenger/8.0.0 miniProgram/${appId}`;
    const received: string[] = [];

    let closed = false;
    let current: http.ClientRequest | undefined;
    res.on('close', () => {
      closed = true;
      current?.destroy();
    });

    for (let hop = 0; ; hop++) {
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(own)) if (!DROPPED_REQUEST_HEADERS.has(key)) headers[key] = value;
      headers['user-agent'] = userAgent;
      headers.referer = miniProgramReferer(appId);
      const cookie = mergeCookies(cookies.header(target), own.cookie);
      if (cookie) headers.cookie = cookie;
      else delete headers.cookie;
      if (body.length || !['GET', 'HEAD', 'OPTIONS'].includes(method)) headers['content-length'] = String(body.length);

      const upstream = await new Promise<http.IncomingMessage>((resolve, reject) => {
        const transport = target.protocol === 'https:' ? https : http;
        pinnedLookup(target.hostname).then(lookup => {
          current = transport.request(target, { method, headers, lookup }, resolve);
          current.on('error', reject);
          current.end(body.length ? body : undefined);
        }, reject);
      });
      if (closed) {
        upstream.destroy();
        return;
      }

      const setCookie = upstream.headers['set-cookie'] ?? [];
      for (const value of setCookie) cookies.store(target, value);
      received.push(...setCookie);

      const status = upstream.statusCode ?? 0;
      const location = upstream.headers.location;
      if (followRedirects && location && [301, 302, 303, 307, 308].includes(status) && hop < MAX_REDIRECTS) {
        upstream.resume();
        target = new URL(location, target);
        if (status === 303 || ((status === 301 || status === 302) && method === 'POST')) {
          method = method === 'HEAD' ? 'HEAD' : 'GET';
          body = Buffer.alloc(0);
          delete own['content-type'];
        }
        continue;
      }

      const responseHeader: Record<string, string> = {};
      for (const [key, value] of Object.entries(upstream.headers)) {
        if (value === undefined) continue;
        responseHeader[key] = Array.isArray(value) ? value.join(', ') : value;
      }
      const head: Record<string, string> = {
        'cache-control': 'no-store',
        'x-fmp-status': String(status),
        'x-fmp-header': encodeURIComponent(JSON.stringify(responseHeader)),
        'x-fmp-cookies': encodeURIComponent(JSON.stringify(received))
      };
      for (const key of PASSTHROUGH_RESPONSE_HEADERS) if (responseHeader[key]) head[key] = responseHeader[key];
      res.writeHead(200, head);
      upstream.pipe(res);
      upstream.on('error', () => res.destroy());
      return;
    }
  }

  const wss = new WebSocketServer({ noServer: true });

  /** 关闭对端时转发 code/reason；1005/1006 等保留码不能上线，退回默认关闭 */
  const closePeer = (peer: WsWebSocket, code: number, reason: Buffer) => {
    try {
      peer.close(code, reason);
    } catch {
      try {
        peer.close();
      } catch {
        peer.terminate();
      }
    }
  };

  function handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const parsed = new URL(req.url ?? '', 'http://localhost');
    if (parsed.pathname !== WS_PROXY_PATH) return false;
    if (!isLocalHost(req)) {
      socket.destroy();
      return true;
    }
    let target: URL;
    try {
      target = new URL(parsed.searchParams.get('target') ?? '');
    } catch {
      socket.destroy();
      return true;
    }
    if (target.protocol !== 'ws:' && target.protocol !== 'wss:') {
      socket.destroy();
      return true;
    }
    const namespace = parsed.searchParams.get('namespace') || 'default';
    const appId = parsed.searchParams.get('appid') ?? '';
    const cookies = jar(namespace);
    const protocols = String(req.headers['sec-websocket-protocol'] ?? '')
      .split(',')
      .map(item => item.trim())
      .filter(Boolean);

    pinnedLookup(target.hostname).then(lookup => {
      const headers: Record<string, string> = {
        referer: miniProgramReferer(appId),
        'user-agent': `${req.headers['user-agent'] ?? 'Mozilla/5.0'} MicroMessenger/8.0.0 miniProgram/${appId}`
      };
      const cookie = cookies.header(target);
      if (cookie) headers.cookie = cookie;
      const upstream = new WsWebSocket(target, protocols.length ? protocols : undefined, { headers, lookup, handshakeTimeout: 10_000 });
      let settled = false;
      const abort = () => {
        if (!settled) {
          settled = true;
          socket.destroy();
        }
      };
      socket.on('close', () => {
        if (!settled) upstream.terminate();
      });
      upstream.on('upgrade', response => {
        for (const value of response.headers['set-cookie'] ?? []) cookies.store(target, value);
      });
      upstream.on('unexpected-response', abort);
      upstream.on('error', abort);
      // 上游握手成功后才接受浏览器侧：失败时浏览器看到的是连接失败，与直连语义一致
      upstream.on('open', () => {
        if (settled) {
          upstream.terminate();
          return;
        }
        settled = true;
        wss.handleUpgrade(req, socket, head, client => {
          client.on('message', (data, isBinary) => {
            if (upstream.readyState === WsWebSocket.OPEN) upstream.send(data, { binary: isBinary });
          });
          upstream.on('message', (data, isBinary) => {
            if (client.readyState === WsWebSocket.OPEN) client.send(data, { binary: isBinary });
          });
          client.on('close', (code, reason) => closePeer(upstream, code, reason));
          upstream.on('close', (code, reason) => closePeer(client, code, reason));
          client.on('error', () => upstream.terminate());
          upstream.on('error', () => client.terminate());
        });
      });
    }, () => socket.destroy());
    return true;
  }

  return {
    jar,
    flush,
    handleUpgrade,
    handle(req, res) {
      const pathname = (req.url ?? '').split('?')[0];
      if (pathname !== PROXY_PATH) return false;
      if (!isLocalHost(req)) {
        fail(res, 403, 'forbidden host');
        return true;
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST', 'content-type': 'text/plain; charset=utf-8' }).end('Method Not Allowed');
        return true;
      }
      forward(req, res).catch(error => fail(res, 502, error?.code || error?.message || 'network error'));
      return true;
    }
  };
}

/** 注入到 dev server 返回的每个 boot.js 前面：运行时据此改走代理 */
export const PROXY_BOOT_PRELUDE = `globalThis.__wxConfig = Object.assign(globalThis.__wxConfig || {}, { devProxy: { endpoint: ${JSON.stringify(PROXY_PATH)}, wsEndpoint: ${JSON.stringify(WS_PROXY_PATH)} } });\n`;
