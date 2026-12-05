/**
 * 宿主 socket 能力桥接（globalThis.__FMP_PLATFORM__.createUDPSocket / createTCPSocket）
 *
 * 浏览器里没有真实套接字：宿主提供能力就用宿主的，否则由 udp-socket.ts / tcp-socket.ts
 * 里的浏览器实现兜底。宿主工厂可能返回 Promise，而 wx.createXxxSocket 必须同步返回
 * 实例，所以解析前的调用按顺序排队，解析后按原顺序回放。
 *
 * 宿主工厂同步抛错、或返回的对象不是 socket，都直接报错：桥接配错必须可见，不能
 * 悄悄回落到内置实现。
 */

import { getPlatformBridgeMethod } from './platform-bridge';
import { deliver, errText } from './util';

/** 宿主 socket 必须具备的方法：缺一个就说明桥接返回的不是 socket */
export type SocketMethod = string;

function assertSocket(name: string, target: any, required: readonly SocketMethod[]): any {
  if (!target || typeof target !== 'object') {
    throw new Error(`${name}:fail 宿主桥接未返回 socket 对象`);
  }
  for (const method of required) {
    if (typeof target[method] !== 'function') {
      throw new Error(`${name}:fail 宿主桥接返回的对象缺少 ${method} 方法`);
    }
  }
  return target;
}

/**
 * 宿主工厂返回 Promise 时的同步外壳：调用先排队，目标就绪后按原顺序回放。
 * 工厂 reject 时，已注册的 onError 监听收到失败事件；之后再注册 onError 立即收到。
 * 注意：解析前调用 bind() 拿不到端口号，需要同步工厂才能满足官方返回值约定。
 */
function deferredSocket(name: string, pending: Promise<any>, required: readonly SocketMethod[]): any {
  let target: any = null;
  let failure: { errMsg: string; errCode: number } | null = null;
  const queued: Array<(resolved: any) => void> = [];
  const earlyErrors = new Set<(res: any) => void>();

  pending.then(
    value => {
      target = assertSocket(name, value, required);
      earlyErrors.clear();
      for (const op of queued.splice(0, queued.length)) op(target);
    },
    error => {
      failure = { errMsg: `${name}:fail ${errText(error) || 'host bridge failed'}`, errCode: -1 };
      queued.length = 0;
      for (const listener of Array.from(earlyErrors)) deliver(listener, failure);
      earlyErrors.clear();
    }
  );

  const call = (key: string, args: any[]) => {
    if (target) {
      if (typeof target[key] === 'function') return target[key](...args);
      return undefined;
    }
    if (failure) {
      if (key === 'onError' && typeof args[0] === 'function') deliver(args[0], failure);
      return undefined;
    }
    if (key === 'onError' && typeof args[0] === 'function') earlyErrors.add(args[0]);
    else if (key === 'offError') {
      if (typeof args[0] === 'function') earlyErrors.delete(args[0]);
      else earlyErrors.clear();
    }
    queued.push(resolved => {
      if (typeof resolved[key] === 'function') resolved[key](...args);
    });
    return undefined;
  };

  return new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key !== 'string' || key === 'then') return undefined;
        if (target && key in target && typeof target[key] !== 'function') return target[key];
        return (...args: any[]) => call(key, args);
      }
    }
  );
}

/**
 * 宿主提供了对应工厂就返回宿主 socket，否则返回 undefined（由调用方走内置实现）。
 * 工厂同步抛错原样抛出。
 */
export function bridgedSocket(name: string, options: any, required: readonly SocketMethod[]): any | undefined {
  const handler = getPlatformBridgeMethod(name);
  if (!handler) return undefined;
  const produced = handler(options ?? {});
  if (produced && typeof produced === 'object' && typeof (produced as any).then === 'function') {
    return deferredSocket(name, produced as Promise<any>, required);
  }
  return assertSocket(name, produced, required);
}
