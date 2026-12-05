/**
 * 宿主平台桥接（globalThis.__FMP_PLATFORM__）与诚实失败工具
 *
 * 嵌入方可在 boot 前设置 `globalThis.__FMP_PLATFORM__ = { login(opts), requestPayment(opts), ... }`，
 * 或直接传 `boot({ platform })`；对应 wx API 会优先调用宿主实现（支持返回普通结果对象或 Promise），
 * 回调 / Promise / errMsg 形态仍由 `invoke` 统一交付。
 *
 * 失败必须 throw / reject：成功与失败只由 resolve 与 throw 区分，返回值里的 errMsg 不参与路由。
 * 要保留 errCode 等字段，请抛出带自有可枚举属性的普通对象。
 */

import { failMessage } from './util';

export type PlatformBridgeHandler = (options?: Record<string, any>) => any | Promise<any>;

export interface PlatformBridge {
  // 登录与账号
  login?: PlatformBridgeHandler;
  checkSession?: PlatformBridgeHandler;
  getPhoneNumber?: PlatformBridgeHandler;
  getRealtimePhoneNumber?: PlatformBridgeHandler;
  getUserInfo?: PlatformBridgeHandler;
  getUserProfile?: PlatformBridgeHandler;

  // 支付
  requestPayment?: PlatformBridgeHandler;
  requestOrderPayment?: PlatformBridgeHandler;
  requestVirtualPayment?: PlatformBridgeHandler;

  // 客服 / 隐私 / 卡券 / 群聊 / 运动 / 视频号 / 跳转
  openCustomerServiceConversation?: PlatformBridgeHandler;
  openCustomerServiceChat?: PlatformBridgeHandler;
  openPrivacyContract?: PlatformBridgeHandler;
  requirePrivacyAuthorize?: PlatformBridgeHandler;
  getPrivacySetting?: PlatformBridgeHandler;
  openCard?: PlatformBridgeHandler;
  addCard?: PlatformBridgeHandler;
  chooseCard?: PlatformBridgeHandler;
  openBusinessView?: PlatformBridgeHandler;
  getGroupEnterInfo?: PlatformBridgeHandler;
  getWeRunData?: PlatformBridgeHandler;
  getChannelsShareKey?: PlatformBridgeHandler;
  navigateBackMiniProgram?: PlatformBridgeHandler;
  openEmbeddedMiniProgram?: PlatformBridgeHandler;
  openOfficialAccountArticle?: PlatformBridgeHandler;
  getShareInfo?: PlatformBridgeHandler;

  // 界面与调试
  setTopBarText?: PlatformBridgeHandler;
  setEnableDebug?: PlatformBridgeHandler;

  // 硬件（蓝牙配对 / Wi-Fi / HCE / Beacon）
  makeBluetoothPair?: PlatformBridgeHandler;
  stopWifi?: PlatformBridgeHandler;
  setWifiList?: PlatformBridgeHandler;
  stopHCE?: PlatformBridgeHandler;
  openBeacon?: PlatformBridgeHandler;
  stopBeaconDiscovery?: PlatformBridgeHandler;

  [apiName: string]: PlatformBridgeHandler | undefined;
}

const CALLBACK_KEYS = new Set(['success', 'fail', 'complete']);
const warnedFailErrMsg = new Set<string>();

export function getPlatformBridge(): PlatformBridge | undefined {
  const bridge = (globalThis as any).__FMP_PLATFORM__;
  return bridge && typeof bridge === 'object' ? (bridge as PlatformBridge) : undefined;
}

export function getPlatformBridgeMethod(name: string): PlatformBridgeHandler | undefined {
  const bridge = getPlatformBridge();
  if (!bridge) return undefined;
  const handler = bridge[name];
  return typeof handler === 'function' ? handler.bind(bridge) : undefined;
}

export function stripCallbacks(options: any): Record<string, any> {
  if (!options || typeof options !== 'object') return {};
  const clean: Record<string, any> = {};
  for (const [key, value] of Object.entries(options)) {
    if (!CALLBACK_KEYS.has(key)) clean[key] = value;
  }
  return clean;
}

export function apiFail(name: string, message: string, extra?: Record<string, any>): Record<string, any> {
  return {
    ...extra,
    errMsg: failMessage(name, message)
  };
}

export function unsupportedFail(name: string, reason: string, extra?: Record<string, any>): never {
  throw apiFail(name, `${reason} (inject globalThis.__FMP_PLATFORM__.${name})`, extra);
}

export function requireNonEmptyString(options: any, key: string, extra?: Record<string, any>, apiName?: string): string {
  const value = options?.[key];
  if (value === undefined || value === null || value === '') {
    const msg = `parameter error: "${key}" is required`;
    if (extra && apiName) throw apiFail(apiName, msg, extra);
    throw new Error(msg);
  }
  if (typeof value !== 'string') {
    const msg = `parameter error: "${key}" should be a string`;
    if (extra && apiName) throw apiFail(apiName, msg, extra);
    throw new Error(msg);
  }
  return value;
}

export function requireString(options: any, key: string): string {
  const value = options?.[key];
  if (typeof value !== 'string') {
    throw new Error(`parameter error: "${key}" should be a string`);
  }
  return value;
}

export async function invokePlatformBridge(
  name: string,
  handler: PlatformBridgeHandler,
  options: any
): Promise<Record<string, any>> {
  const cleanOpts = stripCallbacks(options);
  try {
    const value = await handler(cleanOpts);
    if (value == null || typeof value !== 'object') return {};
    // 成功 / 失败只由 resolve 与 throw 决定，errMsg 不参与路由：带着失败 errMsg 返回会让
    // 调用方收到 success 回调和已 resolve 的 Promise，看起来像成功。
    const errMsg = (value as any).errMsg;
    if (typeof errMsg === 'string' && errMsg && !errMsg.endsWith(':ok') && !warnedFailErrMsg.has(name)) {
      warnedFailErrMsg.add(name);
      console.warn(
        `[fmp-engine] __FMP_PLATFORM__.${name} 返回了 errMsg "${errMsg}" 却走成功分支（success / resolve）；` +
          `要失败请 throw / reject，成功结果的 errMsg 应以 ":ok" 结尾`
      );
    }
    return value;
  } catch (error) {
    if (error && typeof error === 'object') {
      const extra: Record<string, any> = {};
      for (const [key, val] of Object.entries(error)) {
        if (key !== 'errMsg') extra[key] = val;
      }
      if (Object.keys(extra).length > 0 || 'errMsg' in error) {
        throw { ...extra, errMsg: failMessage(name, error) };
      }
    }
    throw error;
  }
}

export function tryPlatformBridge(name: string, options: any): Promise<Record<string, any>> | undefined {
  const handler = getPlatformBridgeMethod(name);
  if (!handler) return undefined;
  return invokePlatformBridge(name, handler, options);
}
