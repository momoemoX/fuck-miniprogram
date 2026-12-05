/**
 * wx API 组装
 *
 * 每个能力一个模块；不存在的属性保持 undefined，供业务代码检测能力。
 */

import { CanvasApi } from './canvas';
import { RequestCaches } from './cache-manager';
import { DeviceApi } from './device';
import { FsApi } from './fs';
import { LocationApi } from './location';
import { MapApi } from './map';
import { MediaApi } from './media';
import { MiscApi } from './misc';
import { NetworkApi } from './network';
import { OpenApi } from './open';
import { Query } from './query';
import { RouteApi } from './route';
import { setStorageNamespace } from './namespace';
import { Storage } from './storage';
import { SystemApi } from './system';
import { TcpSocketApi } from './tcp-socket';
import { UdpSocketApi } from './udp-socket';
import type { WxHost } from './types';
import { UiApi } from './ui';
import { clearTempFiles } from './temp-files';
import { CONTEXT_METHODS } from '../contexts';

export type { DeviceInfo, LaunchOptions, WxHost } from './types';
export type { PlatformBridge, PlatformBridgeHandler } from './platform-bridge';

export interface ApiBundle {
  ready: Promise<void>;
  wx: any;
  dispose(): void;
}

export function createApi(
  host: WxHost,
  options: {
    networkTimeout?: Record<string, number>;
    requiredPrivateInfos?: string[];
    storageNamespace?: string;
    /** app.json 的 debug：getAppBaseInfo().enableDebug 的初始值 */
    debug?: boolean;
  } = {}
): ApiBundle {
  // 必须先于 Storage / FsApi / OpenApi 构造：它们在构造时确定持久化键
  setStorageNamespace(options.storageNamespace);
  const storage = new Storage(host);
  const system = new SystemApi(host);
  system.attach();
  const fs = new FsApi(host);
  const media = new MediaApi(host);
  const caches = new RequestCaches();
  const network = new NetworkApi(host, fs, options.networkTimeout ?? {}, caches);
  const ui = new UiApi(host);
  const route = new RouteApi(host);
  const open = new OpenApi(host);
  const device = new DeviceApi(host);
  const canvas = new CanvasApi(host, fs);
  const query = new Query(host, holder => canvas.nodeContext(holder), holder => media.videoContextForNode(holder));
  const misc = new MiscApi(host, options.debug === true);
  const map = new MapApi(host);
  const location = new LocationApi(host, options.requiredPrivateInfos ?? []);
  const udpSockets = new UdpSocketApi();
  const tcpSockets = new TcpSocketApi();

  const deviceApi = device.api();
  const queryApi = query.api();

  const api: Record<string, any> = {
    env: { USER_DATA_PATH: 'wxfile://usr' },
    ...storage.api(),
    ...system.api(),
    ...ui.api(),
    ...route.api(),
    ...network.api(),
    ...fs.api(),
    ...media.api(),
    ...canvas.api(),
    ...open.api(),
    ...deviceApi,
    ...map.api(),
    ...location.api(),
    ...misc.api(),
    ...queryApi,
    ...udpSockets.api(),
    ...tcpSockets.api()
  };

  // 值为 undefined 的键不覆盖已有实现（例如 misc 里占位的 getNFCAdapter）
  for (const [key, value] of Object.entries(api)) {
    if (value === undefined) delete api[key];
  }

  api.createSelectorQuery = queryApi.createSelectorQuery;
  api.createIntersectionObserver = queryApi.createIntersectionObserver;
  api.createMediaQueryObserver = queryApi.createMediaQueryObserver;
  api.createCacheManager = (opts?: any) => caches.create(opts);

  // 让 setEnableDebug 的真实状态同步反映到 getAppBaseInfo / getSystemInfo*
  const rawGetAppBaseInfo = api.getAppBaseInfo;
  api.getAppBaseInfo = () => ({ ...rawGetAppBaseInfo(), enableDebug: misc.isDebugEnabled() });
  const rawGetSystemInfoSync = api.getSystemInfoSync;
  api.getSystemInfoSync = (opts?: any) => {
    const info = rawGetSystemInfoSync(opts);
    return info && typeof info === 'object' && 'enableDebug' in info ? { ...info, enableDebug: misc.isDebugEnabled() } : info;
  };
  const wrapAsyncSystemInfo = (raw: (opts?: any) => any) => (opts?: any) => {
    const patch = (res: any) =>
      res && typeof res === 'object' && 'enableDebug' in res ? { ...res, enableDebug: misc.isDebugEnabled() } : res;
    if (opts && (typeof opts.success === 'function' || typeof opts.fail === 'function' || typeof opts.complete === 'function')) {
      return raw({
        ...opts,
        success: typeof opts.success === 'function' ? (res: any) => opts.success(patch(res)) : undefined,
        complete: typeof opts.complete === 'function' ? (res: any) => opts.complete(patch(res)) : undefined
      });
    }
    const result = raw(opts);
    return result && typeof result.then === 'function' ? result.then(patch) : patch(result);
  };
  api.getSystemInfo = wrapAsyncSystemInfo(api.getSystemInfo);
  api.getSystemInfoAsync = wrapAsyncSystemInfo(api.getSystemInfoAsync);

  const plainComponents = new Set(['view', 'text', 'block', 'slot', 'movable-area', 'swiper-item', 'picker-view-column']);
  const commonAttributes = new Set(['id', 'class', 'style', 'hidden', 'hover-class', 'hover-start-time', 'hover-stay-time']);
  const buttonOpenTypes = new Set([
    'share',
    'launchApp',
    'getUserInfo',
    'getPhoneNumber',
    'getRealtimePhoneNumber',
    'contact',
    'openSetting',
    'chooseAvatar',
    'feedback',
    'agreePrivacyAuthorization'
  ]);
  api.canIUse = (schema: string) => {
    if (typeof schema !== 'string' || !schema) return false;
    const [name, attribute, value] = schema.split('.');
    const contextMethods: readonly string[] | undefined = Object.prototype.hasOwnProperty.call(CONTEXT_METHODS, name)
      ? CONTEXT_METHODS[name as keyof typeof CONTEXT_METHODS] : undefined;
    if (contextMethods) return !attribute || (!value && contextMethods.includes(attribute));
    if (Object.prototype.hasOwnProperty.call(api, name)) return !attribute;
    const component = typeof customElements === 'undefined' ? undefined : customElements.get(`fmp-${name}`);
    if (!component && !plainComponents.has(name)) return false;
    if (!attribute) return true;
    if (name === 'button' && attribute === 'open-type') return value ? buttonOpenTypes.has(value) : true;
    if (value) return false;
    return commonAttributes.has(attribute) || ((component as any)?.observedAttributes ?? []).includes(attribute);
  };

  // 自定义事件总线（业务侧 wx.on / wx.triggerEvent）
  api.on = (name: string, callback: (...args: any[]) => void) => host.on(name, callback);
  api.off = (name: string, callback?: (...args: any[]) => void) => host.off(name, callback);
  api.triggerEvent = (name: string, ...args: any[]) => host.emit(name, ...args);

  const wx = new Proxy(api, {
    get(target, key: string) {
      if (key in target) return target[key];
      if (key === '__unimplemented') return [];
      if (key === '__dispose') return () => media.dispose();
      return undefined;
    }
  });

  return {
    wx,
    ready: fs.ready,
    dispose: () => {
      caches.dispose();
      network.dispose();
      media.dispose();
      canvas.dispose();
      system.dispose();
      device.dispose();
      location.dispose();
      misc.dispose();
      udpSockets.dispose();
      tcpSockets.dispose();
      fs.dispose();
      clearTempFiles();
    }
  };
}
