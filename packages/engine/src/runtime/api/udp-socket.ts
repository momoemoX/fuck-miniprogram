/**
 * wx.createUDPSocket：进程内数据报回环
 *
 * 浏览器无法打开真实 UDP 套接字，这里只实现本机回环：同一运行时内 bind 到端口的
 * socket 之间可以互相收发数据报（127.0.0.1 / ::1 / localhost / 0.0.0.0）。
 * 发往其它地址的数据报无法投递，统一以 error 事件上报，不做静默丢弃；
 * 目标端口无人监听时按真实 UDP 的语义丢弃（不算错误）。
 * 宿主若提供真实 UDP 能力（globalThis.__FMP_PLATFORM__.createUDPSocket），优先用宿主的。
 */

import { bridgedSocket } from './socket-bridge';
import { Channel } from './util';

const MAX_DATAGRAM_BYTES = 4096;
const EPHEMERAL_FIRST = 49152;
const EPHEMERAL_LAST = 65535;

type Listener = (...args: any[]) => void;
type Family = 'IPv4' | 'IPv6';

/** 本机回环目标：只有这些地址能在运行时内真正投递 */
function isLoopback(address: string): boolean {
  const text = address.trim().toLowerCase();
  return text === 'localhost' || text === '::1' || text === '0.0.0.0' || text === '::' || text.startsWith('127.');
}

function familyOf(address: string): Family {
  return address.includes(':') ? 'IPv6' : 'IPv4';
}

function isPort(value: any): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535;
}

const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;

function latin1Bytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i) & 0xff;
  return bytes;
}

function detached(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** string / ArrayBuffer / TypedArray → 接收方独占的 ArrayBuffer；offset / length 只对二进制生效 */
function datagramBytes(message: any, offset: any, length: any): ArrayBuffer | undefined {
  if (typeof message === 'string') return detached(encoder ? encoder.encode(message) : latin1Bytes(message));
  const source =
    message instanceof ArrayBuffer
      ? new Uint8Array(message)
      : ArrayBuffer.isView(message)
        ? new Uint8Array(message.buffer, message.byteOffset, message.byteLength)
        : null;
  if (!source) return undefined;
  const rawStart = offset === undefined || offset === null ? 0 : Number(offset);
  const start = Number.isFinite(rawStart) ? Math.max(0, Math.trunc(rawStart)) : 0;
  const rawSize = length === undefined || length === null ? source.byteLength - start : Number(length);
  const size = Number.isFinite(rawSize) ? Math.max(0, Math.trunc(rawSize)) : source.byteLength - start;
  return detached(source.slice(start, start + size));
}

/** 已绑定端口 → socket：回环投递表，同一宿主内的所有 socket 共享 */
const bound = new Map<number, LoopbackSocket>();

function allocatePort(): number {
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const port = EPHEMERAL_FIRST + Math.floor(Math.random() * (EPHEMERAL_LAST - EPHEMERAL_FIRST + 1));
    if (!bound.has(port)) return port;
  }
  for (let port = EPHEMERAL_FIRST; port <= EPHEMERAL_LAST; port += 1) {
    if (!bound.has(port)) return port;
  }
  return 0;
}

class LoopbackSocket {
  private readonly channel = new Channel();
  private readonly pending = new Set<ReturnType<typeof setTimeout>>();
  private localPort = 0;
  private closed = false;
  private disposed = false;

  on(event: string, listener: Listener) {
    this.channel.on(event, listener);
  }

  off(event: string, listener?: Listener) {
    this.channel.off(event, listener);
  }

  bind(port?: number): number {
    if (this.closed || this.disposed) {
      this.fail('bind', 'socket is closed', -1);
      return 0;
    }
    if (this.localPort) return this.localPort;
    if (port !== undefined && port !== null && port !== 0) {
      if (!isPort(port)) {
        this.fail('bind', 'parameter error: "port" should be an integer between 1 and 65535', 2);
        return 0;
      }
      if (bound.has(port)) {
        this.fail('bind', `port ${port} is already in use`, -2);
        return 0;
      }
      this.localPort = port;
    } else {
      const allocated = allocatePort();
      if (!allocated) {
        this.fail('bind', 'no available port', -2);
        return 0;
      }
      this.localPort = allocated;
    }
    bound.set(this.localPort, this);
    this.later(() => this.channel.emit('listening'));
    return this.localPort;
  }

  send(options: any): void {
    const address = options?.address;
    const port = options?.port;
    if (this.closed || this.disposed) {
      this.fail('send', 'socket is closed', -1);
      return;
    }
    if (!this.localPort) {
      this.fail('send', 'socket is not bound', -2);
      return;
    }
    if (typeof address !== 'string' || !address) {
      this.fail('send', 'parameter error: "address" is invalid', 1);
      return;
    }
    if (!isPort(port)) {
      this.fail('send', 'parameter error: "port" is invalid', 2);
      return;
    }
    const bytes = datagramBytes(options?.message, options?.offset, options?.length);
    if (!bytes) {
      this.fail('send', 'parameter error: "message" should be a string or ArrayBuffer', 1);
      return;
    }
    if (bytes.byteLength >= MAX_DATAGRAM_BYTES) {
      this.fail('send', `message length should be less than ${MAX_DATAGRAM_BYTES}`, -1);
      return;
    }
    if (!isLoopback(address)) {
      this.fail('send', `browser runtime can only deliver loopback datagrams (target ${address}:${port})`, -3);
      return;
    }
    const receiver = bound.get(port);
    // 目标端口无人监听：真实 UDP 同样丢弃数据报，不算错误
    if (!receiver) return;
    receiver.deliver(bytes, address, { address, family: familyOf(address), port: this.localPort });
  }

  /** 与 send 同义：官方要求即使先 connect 也必须带地址与端口 */
  write(options: any): void {
    this.send(options);
  }

  /** 预先连接目标地址；本身不发送任何数据。运行时没有真实连接，write 仍按官方要求带全参数 */
  connect(options: any): void {
    const address = options?.address;
    const port = options?.port;
    if (this.closed || this.disposed) {
      this.fail('connect', 'socket is closed', -1);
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
  }

  /** 运行时没有真实 IP_TTL 套接字选项：只校验参数 */
  setTTL(ttl: any): void {
    const value = Number(ttl);
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      this.fail('setTTL', 'parameter error: "ttl" should be an integer between 0 and 255', -1);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.release();
    this.schedule(() => this.channel.emit('close'));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.closed = true;
    this.release();
    for (const event of ['message', 'error', 'close', 'listening']) this.channel.off(event);
  }

  /** 接收端投递：close 之后已排队的数据报不再送达 */
  deliver(bytes: ArrayBuffer, localAddress: string, from: { address: string; family: Family; port: number }): void {
    if (this.closed || this.disposed) return;
    const res = {
      message: bytes,
      remoteInfo: { address: from.address, family: from.family, port: from.port, size: bytes.byteLength },
      localInfo: { address: localAddress, family: familyOf(localAddress), port: this.localPort }
    };
    this.later(() => this.channel.emit('message', res));
  }

  private release(): void {
    if (this.localPort && bound.get(this.localPort) === this) bound.delete(this.localPort);
    for (const timer of this.pending) clearTimeout(timer);
    this.pending.clear();
  }

  private later(run: () => void): void {
    this.schedule(() => {
      if (!this.closed && !this.disposed) run();
    });
  }

  /** close / error 事件必须能穿过 closed：调用方在关闭后仍要收到失败与关闭通知 */
  private schedule(run: () => void): void {
    if (this.disposed) return;
    const timer = setTimeout(() => {
      this.pending.delete(timer);
      if (!this.disposed) run();
    }, 0);
    this.pending.add(timer);
  }

  private fail(name: string, reason: string, errCode: number): void {
    const res = { errMsg: `${name}:fail ${reason}`, errCode };
    this.schedule(() => this.channel.emit('error', res));
  }
}

function socketApi(socket: LoopbackSocket) {
  return {
    bind: (port?: number) => socket.bind(port),
    send: (options: any) => socket.send(options),
    write: (options: any) => socket.write(options),
    connect: (options: any) => socket.connect(options),
    setTTL: (ttl: number) => socket.setTTL(ttl),
    close: () => socket.close(),
    onMessage: (listener: Listener) => socket.on('message', listener),
    offMessage: (listener?: Listener) => socket.off('message', listener),
    onError: (listener: Listener) => socket.on('error', listener),
    offError: (listener?: Listener) => socket.off('error', listener),
    onClose: (listener: Listener) => socket.on('close', listener),
    offClose: (listener?: Listener) => socket.off('close', listener),
    onListening: (listener: Listener) => socket.on('listening', listener),
    offListening: (listener?: Listener) => socket.off('listening', listener)
  };
}

export class UdpSocketApi {
  private readonly local = new Set<LoopbackSocket>();
  private readonly bridged = new Set<any>();
  private disposed = false;

  create(): any {
    const host = bridgedSocket('createUDPSocket', undefined, ['bind', 'send', 'close']);
    if (host) {
      if (this.disposed) host.close?.();
      else this.bridged.add(host);
      return host;
    }
    const socket = new LoopbackSocket();
    const api = socketApi(socket);
    if (this.disposed) socket.dispose();
    else this.local.add(socket);
    return api;
  }

  api() {
    return { createUDPSocket: () => this.create() };
  }

  dispose(): void {
    this.disposed = true;
    for (const socket of this.local) socket.dispose();
    for (const socket of this.bridged) socket.close?.();
    this.local.clear();
    this.bridged.clear();
  }
}
