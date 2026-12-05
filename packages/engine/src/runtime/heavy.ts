/**
 * 按需加载的重依赖（pdfjs / lamejs，加起来 1.6MB）。
 *
 * 发布产物把 heavy-source 拆成同目录的 heavy.js：首次用到时才注入 <script>，
 * 引擎本体仍是普通脚本，file:// 直接打开照样能用。
 * 从源码打包时没有 __FMP_DIST__，走动态 import，由打包器内联。
 */
import type { Heavy } from './heavy-source';

declare const __FMP_DIST__: boolean | undefined;

const runtimeUrl =
  typeof document === 'undefined' ? undefined : (document.currentScript as HTMLScriptElement | null)?.src || undefined;

let pending: Promise<Heavy> | null = null;

function injectScript(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`[fmp-engine] 无法加载 ${url}`));
    document.head.appendChild(script);
  });
}

export function loadHeavy(): Promise<Heavy> {
  const injected = (globalThis as any).__FMP_HEAVY__;
  if (injected) return Promise.resolve(injected);
  pending ??= (async () => {
    if (typeof __FMP_DIST__ !== 'undefined' && __FMP_DIST__) {
      const base = (globalThis as any).__FMP_RUNTIME_URL__ ?? runtimeUrl;
      if (!base) throw new Error('[fmp-engine] 找不到引擎脚本地址，无法加载 heavy.js（可先设置 globalThis.__FMP_RUNTIME_URL__）');
      await injectScript(new URL('heavy.js', base).href);
      const loaded = (globalThis as any).__FMP_HEAVY__;
      if (!loaded) throw new Error('[fmp-engine] heavy.js 没有导出 __FMP_HEAVY__');
      return loaded;
    }
    return (await import('./heavy-source')).heavy;
  })();
  return pending;
}
