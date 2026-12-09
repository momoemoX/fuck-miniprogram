/**
 * 网络 mock helper：把 fixture 路由封在 CacheManager 的 `request` 事件上。
 *
 * 宿主能力（login / 支付 / 手机号…）不走这里，见 docs/mocking.md 的平台桥接。
 */

export interface MockRequestEvent {
  url: string;
  method?: string;
  data?: any;
  [key: string]: any;
}

export type MockRouteMatch =
  | string
  | RegExp
  | ((evt: MockRequestEvent) => boolean);

export interface MockRoute {
  /** `'GET https://host/path'`、`'/path'`、RegExp 或判定函数 */
  match: MockRouteMatch;
  /** wx.request 的成功结果，缺省字段补 `statusCode: 200` / `header: {}` */
  response?: any;
  /** 给了就 reject，走 wx.request 的 fail */
  error?: any;
  /** 命中后延迟多少毫秒再返回，模拟真实网络时序 */
  delay?: number;
}

export interface MockPlatformOptions {
  routes?: MockRoute[];
  /** 未命中时透传真实网络，默认 true；false 时未命中直接 reject */
  passthrough?: boolean;
  /** 默认读 globalThis.wx */
  wx?: any;
}

export interface MockPlatform {
  /** 当前挂载的 CacheManager；未安装时为 undefined */
  readonly manager: any;
  /** 按到达顺序记录的全部请求，含未命中的 */
  readonly calls: MockRequestEvent[];
  add(route: MockRoute): void;
  reset(routes?: MockRoute[]): void;
  /** restartMiniProgram 会销毁 CacheManager，需要重新调用 */
  install(): void;
  teardown(): void;
}

function matches(route: MockRoute, evt: MockRequestEvent): boolean {
  const match = route.match;
  if (typeof match === 'function') return !!match(evt);
  if (match instanceof RegExp) {
    match.lastIndex = 0;
    return match.test(evt.url);
  }
  const spec = /^([A-Za-z]+)\s+(\S+)$/.exec(match);
  if (spec && spec[1].toUpperCase() !== String(evt.method ?? 'GET').toUpperCase()) return false;
  const target = spec ? spec[2] : match;
  if (target === evt.url) return true;
  if (/^https?:\/\//i.test(target)) return false;
  try {
    const url = new URL(evt.url);
    return `${url.pathname}${url.search}` === target || url.pathname === target;
  } catch {
    return false;
  }
}

export function createMockPlatform(options: MockPlatformOptions = {}): MockPlatform {
  let routes = [...(options.routes ?? [])];
  let manager: any;
  const calls: MockRequestEvent[] = [];

  const handler = async (evt: any) => {
    const record: MockRequestEvent = {
      ...evt,
      method: String(evt?.method ?? 'GET').toUpperCase()
    };
    calls.push(record);
    const route = routes.find(candidate => matches(candidate, record));
    if (!route) {
      if (options.passthrough === false) {
        return Promise.reject(new Error(`mock: no route for ${record.method} ${record.url}`));
      }
      return evt.request();
    }
    if (route.delay && route.delay > 0) await new Promise(resolve => setTimeout(resolve, route.delay));
    if (route.error !== undefined) return Promise.reject(route.error);
    return { statusCode: 200, header: {}, ...route.response };
  };

  return {
    get manager() {
      return manager;
    },
    calls,
    add(route: MockRoute) {
      routes.push(route);
    },
    reset(next: MockRoute[] = []) {
      routes = [...next];
      calls.length = 0;
    },
    install() {
      const wx = options.wx ?? (globalThis as any).wx;
      if (typeof wx?.createCacheManager !== 'function') {
        throw new Error('mock: wx.createCacheManager 不可用，运行时未启动或已销毁');
      }
      manager = wx.createCacheManager({ mode: 'always' });
      manager.on('request', handler);
    },
    teardown() {
      manager?.off('request', handler);
      manager = undefined;
    }
  };
}
