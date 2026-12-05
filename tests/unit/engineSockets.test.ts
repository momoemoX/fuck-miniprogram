import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TcpSocketApi } from '../../packages/engine/src/runtime/api/tcp-socket';
import { UdpSocketApi } from '../../packages/engine/src/runtime/api/udp-socket';

const tick = () => new Promise(resolve => setTimeout(resolve, 5));

async function waitFor(predicate: () => boolean, timeout = 1000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await tick();
  }
}

function textOf(message: ArrayBuffer | Uint8Array): string {
  const bytes = new Uint8Array(message as ArrayBuffer);
  let text = '';
  for (let i = 0; i < bytes.length; i += 1) text += String.fromCharCode(bytes[i]);
  return text;
}

let udpApi: UdpSocketApi;
let tcpApi: TcpSocketApi;

afterEach(() => {
  udpApi?.dispose();
  tcpApi?.dispose();
  vi.unstubAllGlobals();
  delete (globalThis as any).__FMP_PLATFORM__;
});

describe('wx.createUDPSocket：本机回环数据报', () => {
  it('bind 返回可用端口，发到自身端口后 onMessage 收到原始字节', async () => {
    udpApi = new UdpSocketApi();
    const udp = udpApi.api().createUDPSocket();
    const port = udp.bind();
    let received: any = null;
    udp.onMessage((res: any) => {
      received = res;
    });
    udp.send({ address: '127.0.0.1', port, message: 'suite-udp-ping' });

    expect(typeof port).toBe('number');
    expect(port).toBeGreaterThan(0);
    await waitFor(() => received !== null);
    expect(received.message).toBeInstanceOf(ArrayBuffer);
    expect(textOf(received.message)).toBe('suite-udp-ping');
    expect(received.remoteInfo).toEqual({ address: '127.0.0.1', family: 'IPv4', port, size: 14 });
    expect(received.localInfo).toEqual({ address: '127.0.0.1', family: 'IPv4', port });
    udp.close();
  });

  it('两个 socket 之间按端口互相投递，ArrayBuffer 载荷与 offset / length 生效', async () => {
    udpApi = new UdpSocketApi();
    const { createUDPSocket } = udpApi.api();
    const sender = createUDPSocket();
    const receiver = createUDPSocket();
    const senderPort = sender.bind();
    const receiverPort = receiver.bind();
    expect(senderPort).not.toBe(receiverPort);

    const payload = new Uint8Array([1, 2, 3, 4, 5]);
    let received: any = null;
    receiver.onMessage((res: any) => {
      received = res;
    });
    sender.send({ address: '127.0.0.1', port: receiverPort, message: payload.buffer, offset: 1, length: 3 });

    await waitFor(() => received !== null);
    expect(Array.from(new Uint8Array(received.message))).toEqual([2, 3, 4]);
    expect(received.remoteInfo.port).toBe(senderPort);
    sender.close();
    receiver.close();
  });

  it('close 之后不再投递已排队的数据报，且 send 触发错误事件', async () => {
    udpApi = new UdpSocketApi();
    const udp = udpApi.api().createUDPSocket();
    const port = udp.bind();
    const messages: any[] = [];
    const errors: any[] = [];
    let closed = 0;
    udp.onMessage((res: any) => messages.push(res));
    udp.onError((res: any) => errors.push(res));
    udp.onClose(() => {
      closed += 1;
    });

    udp.send({ address: '127.0.0.1', port, message: 'dropped' });
    udp.close();
    await tick();
    expect(messages).toEqual([]);
    expect(closed).toBe(1);

    udp.send({ address: '127.0.0.1', port, message: 'after-close' });
    await waitFor(() => errors.length > 0);
    expect(errors[0].errMsg).toBe('send:fail socket is closed');
    expect(errors[0].errCode).toBe(-1);
  });

  it('offMessage 移除监听后不再收到数据报', async () => {
    udpApi = new UdpSocketApi();
    const udp = udpApi.api().createUDPSocket();
    const port = udp.bind();
    const messages: any[] = [];
    const listener = (res: any) => messages.push(res);
    udp.onMessage(listener);
    udp.offMessage(listener);
    udp.send({ address: '127.0.0.1', port, message: 'ignored' });
    await tick();
    expect(messages).toEqual([]);
    udp.close();
  });

  it('非回环地址、缺参数、未 bind、超长数据报都以错误事件上报', async () => {
    udpApi = new UdpSocketApi();
    const udp = udpApi.api().createUDPSocket();
    const errors: any[] = [];
    udp.onError((res: any) => errors.push(res));

    udp.send({ address: '127.0.0.1', port: 9999, message: 'unbound' });
    await waitFor(() => errors.length === 1);
    expect(errors[0].errMsg).toBe('send:fail socket is not bound');

    const port = udp.bind();
    udp.send({ address: '192.168.1.10', port, message: 'remote' });
    await waitFor(() => errors.length === 2);
    expect(errors[1].errCode).toBe(-3);
    expect(errors[1].errMsg).toContain('loopback');

    udp.send({ address: '127.0.0.1', port, message: 'x'.repeat(4096) });
    await waitFor(() => errors.length === 3);
    expect(errors[2].errMsg).toContain('4096');

    udp.send({ address: '127.0.0.1', port: 0, message: 'bad-port' });
    await waitFor(() => errors.length === 4);
    expect(errors[3].errCode).toBe(2);
    udp.close();
  });

  it('宿主提供 createUDPSocket 时直接使用宿主 socket', () => {
    const hostSocket = { bind: () => 4242, send: vi.fn(), close: vi.fn() };
    (globalThis as any).__FMP_PLATFORM__ = { createUDPSocket: () => hostSocket };
    udpApi = new UdpSocketApi();
    expect(udpApi.api().createUDPSocket()).toBe(hostSocket);
    expect(hostSocket.bind()).toBe(4242);
  });
});

describe('wx.createTCPSocket：对会讲 HTTP 的目标用 fetch 模拟', () => {
  const plainResponse = () =>
    new Response('raw text', { status: 200, statusText: 'OK', headers: { 'content-type': 'text/plain' } });

  it('connect → onConnect → write 原始请求 → onMessage 收到真实响应字节并关闭', async () => {
    const fetchMock = vi.fn(async () => plainResponse());
    vi.stubGlobal('fetch', fetchMock);
    tcpApi = new TcpSocketApi();
    const tcp = tcpApi.api().createTCPSocket();

    let responseText = '';
    let closed = false;
    const errors: any[] = [];
    tcp.onConnect(() => {
      tcp.write('GET /plain HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
    });
    tcp.onMessage((res: any) => {
      responseText += textOf(res.message);
    });
    tcp.onError((res: any) => errors.push(res));
    tcp.onClose(() => {
      closed = true;
    });
    tcp.connect({ address: '127.0.0.1', port: 8123 });

    await waitFor(() => closed);
    expect(errors).toEqual([]);
    expect(responseText.indexOf('HTTP/1.1 200')).toBe(0);
    expect(responseText).toContain('content-type: text/plain');
    expect(responseText).toContain('raw text');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:8123/plain');
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('omit');
    expect(init.redirect).toBe('manual');
    tcp.close();
  });

  it('onMessage 的载荷是 ArrayBuffer，并带 remoteInfo', async () => {
    vi.stubGlobal('fetch', async () => plainResponse());
    tcpApi = new TcpSocketApi();
    const tcp = tcpApi.api().createTCPSocket();
    const chunks: any[] = [];
    tcp.onConnect(() => tcp.write('GET /plain HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n'));
    tcp.onMessage((res: any) => chunks.push(res));
    tcp.connect({ address: '127.0.0.1', port: 8123 });

    await waitFor(() => chunks.length >= 2);
    expect(chunks[0].message).toBeInstanceOf(ArrayBuffer);
    expect(chunks[0].remoteInfo).toEqual({ address: '127.0.0.1', family: 'IPv4', port: 8123 });
    expect(textOf(chunks[1].message)).toBe('raw text');
    tcp.close();
  });

  it('请求头分多次 write 时补齐后才发出', async () => {
    const fetchMock = vi.fn(async () => plainResponse());
    vi.stubGlobal('fetch', fetchMock);
    tcpApi = new TcpSocketApi();
    const tcp = tcpApi.api().createTCPSocket();
    let connected = false;
    tcp.onConnect(() => {
      connected = true;
      tcp.write('GET /plain HTTP/1.1\r\n');
      tcp.write('Host: 127.0.0.1\r\n\r\n');
    });
    tcp.connect({ address: '127.0.0.1', port: 8123 });

    await waitFor(() => connected);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    tcp.close();
  });

  it('非 HTTP 写入以错误事件上报且不发请求', async () => {
    const fetchMock = vi.fn(async () => plainResponse());
    vi.stubGlobal('fetch', fetchMock);
    tcpApi = new TcpSocketApi();
    const tcp = tcpApi.api().createTCPSocket();
    const errors: any[] = [];
    tcp.onConnect(() => tcp.write('PING\r\n'));
    tcp.onError((res: any) => errors.push(res));
    tcp.connect({ address: '127.0.0.1', port: 8123 });

    await waitFor(() => errors.length > 0);
    expect(errors[0].errMsg).toContain('unsupported request line');
    expect(errors[0].errCode).toBe(-3);
    expect(fetchMock).not.toHaveBeenCalled();
    tcp.close();
  });

  it('connect 参数非法触发错误事件，不触发 onConnect', async () => {
    vi.stubGlobal('fetch', async () => plainResponse());
    tcpApi = new TcpSocketApi();
    const tcp = tcpApi.api().createTCPSocket();
    const errors: any[] = [];
    let connected = false;
    tcp.onConnect(() => {
      connected = true;
    });
    tcp.onError((res: any) => errors.push(res));
    tcp.connect({ address: '127.0.0.1', port: 0 });

    await waitFor(() => errors.length > 0);
    expect(errors[0].errCode).toBe(2);
    await tick();
    expect(connected).toBe(false);
  });

  it('close 中止在途请求后不再投递消息', async () => {
    let release: (value: Response) => void = () => undefined;
    vi.stubGlobal(
      'fetch',
      () =>
        new Promise<Response>(resolve => {
          release = resolve;
        })
    );
    tcpApi = new TcpSocketApi();
    const tcp = tcpApi.api().createTCPSocket();
    const messages: any[] = [];
    let closed = 0;
    tcp.onConnect(() => tcp.write('GET /plain HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n'));
    tcp.onMessage((res: any) => messages.push(res));
    tcp.onClose(() => {
      closed += 1;
    });
    tcp.connect({ address: '127.0.0.1', port: 8123 });

    await waitFor(() => typeof release === 'function');
    tcp.close();
    release(plainResponse());
    await tick();
    expect(messages).toEqual([]);
    expect(closed).toBe(1);
  });

  it('对真实 HTTP 服务：交付的是真实响应字节（状态行 + 响应头 + 正文）', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/plain' });
      response.end('raw text');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      tcpApi = new TcpSocketApi();
      const tcp = tcpApi.api().createTCPSocket();
      let responseText = '';
      let closed = false;
      const errors: any[] = [];
      tcp.onConnect(() => {
        tcp.write('GET /plain HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
      });
      tcp.onMessage((res: any) => {
        responseText += textOf(res.message);
      });
      tcp.onError((res: any) => errors.push(res));
      tcp.onClose(() => {
        closed = true;
      });
      tcp.connect({ address: '127.0.0.1', port });

      await waitFor(() => closed);
      expect(errors).toEqual([]);
      expect(responseText.indexOf('HTTP/1.1 200')).toBe(0);
      expect(responseText).toContain('raw text');
      expect(responseText.indexOf('\r\n\r\n')).toBeGreaterThan(0);
      tcp.close();
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  it('宿主提供 createTCPSocket 时直接使用宿主 socket（同步与 Promise 两种工厂）', async () => {
    const hostSocket = { connect: vi.fn(), write: vi.fn(), close: vi.fn() };
    (globalThis as any).__FMP_PLATFORM__ = { createTCPSocket: () => hostSocket };
    tcpApi = new TcpSocketApi();
    expect(tcpApi.api().createTCPSocket()).toBe(hostSocket);

    (globalThis as any).__FMP_PLATFORM__ = { createTCPSocket: () => Promise.resolve(hostSocket) };
    const deferred = tcpApi.api().createTCPSocket();
    deferred.onConnect(() => undefined);
    deferred.connect({ address: '10.0.0.1', port: 80 });
    await tick();
    expect(hostSocket.connect).toHaveBeenCalledWith({ address: '10.0.0.1', port: 80 });
  });

  it('宿主工厂 reject 时把失败交给已注册的 onError', async () => {
    (globalThis as any).__FMP_PLATFORM__ = {
      createTCPSocket: () => Promise.reject(new Error('host unavailable'))
    };
    tcpApi = new TcpSocketApi();
    const tcp = tcpApi.api().createTCPSocket();
    const errors: any[] = [];
    tcp.onError((res: any) => errors.push(res));
    await waitFor(() => errors.length > 0);
    expect(errors[0].errMsg).toBe('createTCPSocket:fail host unavailable');
  });
});
