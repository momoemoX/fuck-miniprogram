/**
 * 极简模块系统
 *
 * 构建期把每个 .js 包成 `__FMP__.module(id, fn)`，逻辑层原来的 `require('../../utils/x.js')`
 * 不用改，运行期按相对路径解析。页面/组件的定义通过把 `Page` / `Component` 的调用
 * 归属到「当前正在执行的模块」来收集。
 */

interface ModuleRecord {
  fn: (require: ModuleRequire, module: { exports: any }, exports: any) => void;
  module?: { exports: any };
  /** 加载中：对外暴露首次 require 时的 exports 对象，见 loadModule */
  inflight?: any;
  loading?: boolean;
  loaded?: boolean;
}

/** `require(path)` / `require(path, cb, errCb)` / `require.async(path)` */
export interface ModuleRequire {
  (request: string): any;
  (request: string, callback?: (module: any) => void, errback?: (error: any) => void): any;
  async(request: string): Promise<any>;
}
export type ModuleCache = Map<string, { exports: any }>;

const registry = new Map<string, ModuleRecord>();
const stack: string[] = [];

export function registerModule(id: string, fn: ModuleRecord['fn']) {
  registry.set(normalize(id), { fn });
}

export function resetModules() {
  for (const record of registry.values()) {
    record.loaded = false;
    record.loading = false;
    record.module = undefined;
    record.inflight = undefined;
  }
}

export function normalize(path: string): string {
  const parts: string[] = [];
  for (const segment of path.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') parts.pop();
    else parts.push(segment);
  }
  // TypeScript 源码编译后与 .js 共用同一个模块 id
  return parts.join('/').replace(/\.(?:js|ts)$/, '');
}

function resolvePath(from: string, request: string): string {
  if (!request.startsWith('.')) return normalize(request);
  const base = from.includes('/') ? from.slice(0, from.lastIndexOf('/')) : '';
  return normalize(base ? `${base}/${request}` : request);
}

export function currentModule(): string | undefined {
  return stack[stack.length - 1];
}

export function hasModule(id: string): boolean {
  return registry.has(normalize(id));
}

/** app.json 的 resolveAlias：只作用于 require 的路径映射 */
let aliases: Array<[string, string]> = [];

export function setResolveAlias(map?: Record<string, string>) {
  aliases = Object.entries(map ?? {});
}

function applyAlias(request: string): string {
  for (const [from, to] of aliases) {
    const star = from.indexOf('*');
    if (star < 0) {
      if (request === from) return to;
      continue;
    }
    const prefix = from.slice(0, star);
    const suffix = from.slice(star + 1);
    if (!request.startsWith(prefix) || !request.endsWith(suffix)) continue;
    return to.replace('*', request.slice(prefix.length, request.length - suffix.length));
  }
  return request;
}

/**
 * 分包按需加载：模块还没注册时，由运行时判断它属于哪个分包并加载分包脚本。
 * 返回 undefined 表示没有可加载的分包（模块确实不存在，或者所属分包已就绪）。
 */
type PackageLoader = (id: string) => Promise<void> | undefined;
let packageLoader: PackageLoader | null = null;

export function setPackageLoader(loader: PackageLoader | null) {
  packageLoader = loader;
}

/** 异步 require 之前先把目标所在分包加载进来；同步可解析时返回 null，保持原有时序 */
function pendingPackage(request: string, from: string): Promise<void> | null {
  try {
    moduleId(request, from);
    return null;
  } catch {
    const target = applyAlias(request);
    const candidate = target.startsWith('.') ? resolvePath(from, target) : normalize(target);
    return packageLoader?.(candidate) ?? null;
  }
}

function moduleId(id: string, from?: string) {
  id = applyAlias(id);
  // 只有裸写法的包名才按 npm 包处理；相对路径和绝对路径都必须是精确文件
  const bare = !id.startsWith('.') && !id.startsWith('/');
  const candidates = [from ? resolvePath(from, id) : normalize(id)];
  if (bare) {
    let dir = from?.slice(0, from.lastIndexOf('/')) ?? '';
    while (dir) {
      candidates.push(normalize(`${dir}/miniprogram_npm/${id}`));
      const slash = dir.lastIndexOf('/');
      dir = slash < 0 ? '' : dir.slice(0, slash);
    }
    candidates.push(normalize(`miniprogram_npm/${id}`));
  }
  for (const candidate of candidates) {
    if (registry.has(candidate)) return candidate;
    // 官方只对 npm 包做目录入口的隐式解析；`require('./folder')` 必须写明 ./folder/index
    if (bare && registry.has(`${candidate}/index`)) return `${candidate}/index`;
  }
  throw new Error(`[fmp-engine] 找不到模块：${id}${from ? ` (from ${from})` : ''}`);
}

export function loadModule(id: string, from?: string, cache?: ModuleCache): any {
  const key = moduleId(id, from);
  const record = registry.get(key)!;
  if (cache?.has(key)) return cache.get(key)!.exports;
  if (cache) {
    const module = { exports: {} as any };
    cache.set(key, module);
    stack.push(key);
    try {
      record.fn(createRequire(key, cache), module, module.exports);
    } catch (error) {
      cache.delete(key);
      throw error;
    } finally {
      stack.pop();
    }
    return module.exports;
  }

  if (record.loaded) return record.module!.exports;
  // 循环引用：官方在模块执行完之前，把首次 require 看到的 exports 对象交给对方，
  // 之后 `module.exports = {...}` 的重新赋值对方看不到（3.7.12 的实测行为）。
  if (record.loading) return record.inflight;

  const module = { exports: {} as any };
  record.loading = true;
  record.inflight = module.exports;
  stack.push(key);
  try {
    record.fn(createRequire(key, cache), module, module.exports);
  } catch (error) {
    record.loaded = false;
    record.loading = false;
    record.inflight = undefined;
    record.module = undefined;
    throw error;
  } finally {
    stack.pop();
    if (record.loading) {
      record.loading = false;
      record.loaded = true;
      record.module = module;
    }
  }
  return module.exports;
}

/**
 * 模块内的 require：同步形态照旧立即返回；带回调或 `.async` 的形态
 * 在下一个任务里交付，模块缺失时走 errCb / reject。
 */
export function createRequire(from: string, cache?: ModuleCache): ModuleRequire {
  const require: any = (request: string, callback?: (module: any) => void, errback?: (error: any) => void) => {
    if (typeof callback !== 'function') return loadModule(request, from, cache);
    const deliver = () => {
      try {
        callback(loadModule(request, from, cache));
      } catch (error) {
        if (typeof errback === 'function') errback(error);
        else throw error;
      }
    };
    const loading = pendingPackage(request, from);
    if (!loading) queueMicrotask(deliver);
    else
      loading.then(
        () => queueMicrotask(deliver),
        error => {
          if (typeof errback === 'function') errback(error);
          else queueMicrotask(() => {
            throw error;
          });
        }
      );
    return undefined;
  };
  require.async = (request: string): Promise<any> =>
    new Promise((resolve, reject) => {
      const run = () => {
        try {
          resolve(loadModule(request, from, cache));
        } catch (error) {
          reject(error);
        }
      };
      const loading = pendingPackage(request, from);
      if (!loading) queueMicrotask(run);
      else loading.then(run, reject);
    });
  return require;
}
