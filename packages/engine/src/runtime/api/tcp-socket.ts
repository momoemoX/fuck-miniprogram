/**
 * wx.createTCPSocket：宿主桥接优先，否则用 fetch 模拟「会讲 HTTP 的目标」
 *
 * 浏览器无法打开原始 TCP 连接。宿主提供真实能力（globalThis.__FMP_PLATFORM__.createTCPSocket）
 * 时直接用宿主的；没有宿主能力时，把 write() 累积的字节按 HTTP 请求解析，用 fetch 发到
 * `http://address:port`，再把真实响应字节（状态行 + 可见响应头 + 正文）通过 onMessage 交付。
 *
 * 这是模拟，不是原始字节流，以下差异是已知的：
 * - 只支持能解析成 HTTP 请求的写入，其它协议一律以 error 事件上报（不假装成功）；
 * - 响应头只包含浏览器允许跨域读取的部分，Date / Connection 等默认不可见；
 * - 浏览器可能先发一次 CORS 预检（OPTIONS），原始 TCP 不会；
 * - 3xx 无法在不跟随重定向的前提下读到原始字节，会以 error 事件上报；
 * - localInfo（本地端口）在模拟下不可知，因此不下发。
 */

import { bridgedSocket } from './socket-bridge';
import { Channel, errText } from './util';

const DEFAULT_CONNECT_TIMEOUT_MS = 2000;
const MAX_REQUEST_BYTES = 8 * 1024 * 1024;

type Listener = (...args: any[]) => void;
type Family = 'IPv4' | 'IPv6';

const REASON_PHRASES: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  204: 'No Content',
  206: 'Partial Content',
  301: 'Moved Permanently',
  302: 'Found',
  304: 'Not Modified',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  413: 'Payload Too Large',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  501: 'Not Implemented',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout'
};

const REQUEST_LINE = /^([A-Za-z]+)[ \t]+(\S+)[ \t]+HTTP\/(\d(?:\.\d)?)$/;

interface ParsedRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: Uint8Array;
}

interface ParseResult {
  request?: ParsedRequest;
  /** 还没写完，等后续 write 补齐 */
  waiting?: boolean;
  /** 不是可模拟的 HTTP 请求 */
  invalid?: string;
}

function isPort(value: any): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535;
}

function familyOf(address: string): Family {
  return address.includes(':') ? 'IPv6' : 'IPv4';
}

function latin1(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 1) text += String.fromCharCode(bytes[i]);
  return text;
}

function latin1Bytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i) & 0xff;
  return bytes;
}

function detached(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** write 的数据：string / ArrayBuffer / TypedArray → 字节 */
function payloadBytes(data: any): Uint8Array | undefined {
  if (typeof data === 'string') return latin1Bytes(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  return undefined;
}

function concat(left: Uint8Array, right: Uint8Array): Uint8Array {
  if (!left.length) return right;
  const merged = new Uint8Array(left.length + right.length);
  merged.set(left, 0);
  merged.set(right, left.length);
  return merged;
}

function parseRequest(bytes: Uint8Array): ParseResult {
  const text = latin1(bytes);
  const lineEnd = text.indexOf('\n');
  if (lineEnd < 0) return { waiting: true };
  const requestLine = text.slice(0, lineEnd).trim();
  const match = REQUEST_LINE.exec(requestLine);
  if (!match) return { invalid: `unsupported request line "${requestLine.slice(0, 64)}"` };

  const crlf = text.indexOf('\r\n\r\n');
  const lf = text.indexOf('\n\n');
  let headEnd = -1;
  let separator = 0;
  if (crlf >= 0 && (lf < 0 || crlf < lf)) {
    headEnd = crlf;
    separator = 4;
  } else if (lf >= 0) {
    headEnd = lf;
    separator = 2;
  }
  if (headEnd < 0) return { waiting: true };

  const headers: Record<string, string> = {};
  for (const line of text.slice(0, headEnd).split(/\r?\n/).slice(1)) {
    const colon = line.indexOf(':');
    if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  if (headers['transfer-encoding']) return { invalid: 'chunked transfer encoding is not supported by the fetch emulation' };

  const bodyStart = headEnd + separator;
  const declared = Number(headers['content-length'] ?? 0);
  const available = bytes.length - bodyStart;
  if (Number.isFinite(declared) && declared > 0 && available < declared) return { waiting: true };

  let target = match[2];
  if (/^https?:\/\//i.test(target)) {
    try {
      const url = new URL(target);
      target = url.pathname + url.search;
    } catch {
      return { invalid: `invalid request target "${match[2].slice(0, 64)}"` };
    }
  }
  const size = Number.isFinite(declared) && declared > 0 ? declared : Math.max(0, available);
  return {
    request: {
      method: match[1].toUpperCase(),
      path: target.startsWith('/') ? target : `/${target}`,
      headers,
      body: bytes.slice(bodyStart, bodyStart + size)
    }
  };
}

/** 真实响应 → 原始响应头字节（状态行 + 浏览器可见的响应头 + 空行） */
function encodeHead(response: Response, bodyLength: number): Uint8Array {
  const reason = response.statusText || REASON_PHRASES[response.status] || '';
  let head = `HTTP/1.1 ${response.status} ${reason}\r\n`;
  let hasLength = false;
  response.headers.forEach((value, name) => {
    if (name.toLowerCase() === 'content-length') hasLength = true;
    head += `${name}: ${value}\r\n`;
  });
  if (!hasLength) head += `content-length: ${bodyLength}\r\n`;
  return latin1Bytes(`${head}\r\n`);
}

class HttpEmulatedTcpSocket {
  private readonly channel = new Channel();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private remote: { address: string; family: Family; port: number } | null = null;
  private timeoutMs = DEFAULT_CONNECT_TIMEOUT_MS;
  private written: Uint8Array = new Uint8Array(0);
  private controller: AbortController | null = null;
  private connecting = false;
  private connected = false;
  private dispatched = false;
  private unusable = false;
  private closed = false;
  private closeEmitted = false;
  private disposed = false;

  on(event: string, listener: Listener) {
    this.channel.on(event, listener);
  }

  off(event: string, listener?: Listener) {
    this.channel.off(event, listener);
  }

  connect(options: any): void {
    const address = options?.address;
    const port = options?.port;
    if (this.closed || this.disposed) {
      this.fail('connect', 'socket is closed', -1);
      return;
    }
    if (this.connecting || this.connected) {
      this.fail('connect', 'socket is already connecting', -1);
      return;
    }
    if (typeof address !== 'string' || !address) {
      this.fail('connect', 'parameter error: "address" is invalid', 1);
      return;
    }
    if (!isPort(port)) {
      this.fail('connect', 'parameter error: "port" is invalid', 2);
      return;
    }
    const timeout = Number(options?.timeout);
    this.timeoutMs = Number.isFinite(timeout) && timeout > 0 ? timeout * 1000 : DEFAULT_CONNECT_TIMEOUT_MS;
    const remote = { address, family: familyOf(address), port };
    this.remote = remote;
    this.connecting = true;
    // 模拟连接不探测可达性：真正的失败在 write 之后的 fetch 上报
    this.schedule(() => {
      this.connecting = false;
      this.connected = true;
      this.emit('connect', { useHttpDNS: false, remoteInfo: { ...remote } });
    });
  }

  write(data: any): void {
    if (this.closed || this.disposed) {
      this.fail('write', 'socket is closed', -1);
      return;
    }
    if (!this.connected) {
      this.fail('write', 'socket is not connected', -1);
      return;
    }
    if (this.unusable) {
      this.fail('write', 'socket is no longer usable after a previous failure', -1);
      return;
    }
    const bytes = payloadBytes(data);
    if (!bytes) {
      this.fail('write', 'parameter error: "data" should be a string or ArrayBuffer', 1);
      return;
    }
    if (this.dispatched) {
      this.fail('write', 'a request has already been sent on this socket', -1);
      return;
    }
    this.written = concat(this.written, bytes);
    if (this.written.length > MAX_REQUEST_BYTES) {
      this.unusable = true;
      this.fail('write', `request exceeds ${MAX_REQUEST_BYTES} bytes`, -1);
      return;
    }
    const parsed = parseRequest(this.written);
    if (parsed.invalid) {
      this.unusable = true;
      this.fail(
        'write',
        `${parsed.invalid}; raw TCP needs a host bridge (inject globalThis.__FMP_PLATFORM__.createTCPSocket)`,
        -3
      );
      return;
    }
    if (!parsed.request) return;
    this.dispatched = true;
    void this.exchange(parsed.request);
  }

  /** 仅安卓支持；浏览器里没有对应能力，按官方错误码 5 上报 */
  bindWifi(_options?: any): void {
    this.fail('bindWifi', '该接口仅在安卓平台支持', 5);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.controller?.abort();
    this.controller = null;
    this.written = new Uint8Array(0);
    this.emitClose();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.closed = true;
    this.controller?.abort();
    this.controller = null;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    for (const event of ['connect', 'message', 'error', 'close', 'bindWifi']) this.channel.off(event);
  }

  private async exchange(request: ParsedRequest): Promise<void> {
    const remote = this.remote!;
    const host = remote.address.includes(':') && !remote.address.startsWith('[') ? `[${remote.address}]` : remote.address;
    const controller = new AbortController();
    this.controller = controller;
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(`http://${host}:${remote.port}${request.path}`, {
        method: request.method,
        headers: request.headers,
        body: request.body.byteLength && !/^(GET|HEAD)$/.test(request.method) ? detached(request.body) : undefined,
        signal: controller.signal,
        credentials: 'omit',
        redirect: 'manual',
        cache: 'no-store'
      });
      if (response.type === 'opaqueredirect') {
        throw new Error('redirect responses cannot be read without following them; raw 3xx bytes need a host TCP bridge');
      }
      const body = new Uint8Array(await response.arrayBuffer());
      this.emitMessage(encodeHead(response, body.byteLength));
      if (body.byteLength) this.emitMessage(body);
      this.closed = true;
      this.emitClose();
    } catch (error) {
      if (this.closed || this.disposed) return;
      const reason = controller.signal.aborted ? 'timeout' : errText(error);
      this.unusable = true;
      this.fail('read', reason || 'network error', -4);
    } finally {
      clearTimeout(timer);
      if (this.controller === controller) this.controller = null;
    }
  }

  private emitMessage(bytes: Uint8Array): void {
    if (this.closed || this.disposed) return;
    const remote = this.remote!;
    this.emit('message', {
      message: detached(bytes),
      remoteInfo: { address: remote.address, family: remote.family, port: remote.port }
    });
  }

  private emitClose(): void {
    if (this.closeEmitted) return;
    this.closeEmitted = true;
    this.schedule(() => this.emit('close'));
  }

  private emit(event: string, payload?: any): void {
    if (this.disposed) return;
    this.channel.emit(event, payload);
  }

  private schedule(run: () => void): void {
    if (this.disposed) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.disposed) run();
    }, 0);
    this.timers.add(timer);
  }

  private fail(name: string, reason: string, errCode: number): void {
    const res = { errMsg: `${name}:fail ${reason}`, errCode };
    this.schedule(() => this.emit('error', res));
  }
}

function socketApi(socket: HttpEmulatedTcpSocket) {
  return {
    connect: (options: any) => socket.connect(options),
    write: (data: any) => socket.write(data),
    close: () => socket.close(),
    bindWifi: (options?: any) => socket.bindWifi(options),
    onConnect: (listener: Listener) => socket.on('connect', listener),
    offConnect: (listener?: Listener) => socket.off('connect', listener),
    onMessage: (listener: Listener) => socket.on('message', listener),
    offMessage: (listener?: Listener) => socket.off('message', listener),
    onError: (listener: Listener) => socket.on('error', listener),
    offError: (listener?: Listener) => socket.off('error', listener),
    onClose: (listener: Listener) => socket.on('close', listener),
    offClose: (listener?: Listener) => socket.off('close', listener),
    onBindWifi: (listener: Listener) => socket.on('bindWifi', listener),
    offBindWifi: (listener?: Listener) => socket.off('bindWifi', listener)
  };
}

export class TcpSocketApi {
  private readonly local = new Set<HttpEmulatedTcpSocket>();
  private readonly bridged = new Set<any>();
  private disposed = false;

  create(options?: any): any {
    const host = bridgedSocket('createTCPSocket', options, ['connect', 'write', 'close']);
    if (host) {
      if (this.disposed) host.close?.();
      else this.bridged.add(host);
      return host;
    }
    const socket = new HttpEmulatedTcpSocket();
    const api = socketApi(socket);
    if (this.disposed) socket.dispose();
    else this.local.add(socket);
    return api;
  }

  api() {
    return { createTCPSocket: (options?: any) => this.create(options) };
  }

  dispose(): void {
    this.disposed = true;
    for (const socket of this.local) socket.dispose();
    for (const socket of this.bridged) socket.close?.();
    this.local.clear();
    this.bridged.clear();
  }
}
