import { defineConfig } from 'tsup';

/**
 * 产物里不内联重依赖：runtime 入口把 heavy-source 解析成空桩，
 * 真正的 pdfjs / lamejs 在 heavy.js 里，引擎首次用到时注入。
 * （esbuild 不会因为常量折叠而丢掉死分支里的动态 import，所以用插件显式替换。）
 */
const stubHeavySource = {
  name: 'stub-heavy-source',
  setup(build: any) {
    build.onResolve({ filter: /heavy-source$/ }, (args: any) => ({ path: args.path, namespace: 'fmp-heavy-stub' }));
    build.onLoad({ filter: /.*/, namespace: 'fmp-heavy-stub' }, () => ({
      contents: 'export const heavy = undefined;',
      loader: 'js' as const
    }));
  }
};

export default defineConfig([
  // 浏览器端运行时：iife + 全局 __FMP__，生成的页面模板用普通 script 注册，不依赖 ESM 加载
  {
    entry: { runtime: 'src/runtime/index.ts' },
    format: ['iife'],
    platform: 'browser',
    target: 'es2020',
    globalName: '__FMP__',
    loader: { '.css': 'text' },
    define: { __FMP_DIST__: 'true' },
    esbuildPlugins: [stubHeavySource],
    minify: true,
    sourcemap: true,
    outExtension: () => ({ js: '.js' })
  },
  // 重依赖（pdfjs / lamejs）：独立脚本，引擎首次用到时注入，挂在 globalThis.__FMP_HEAVY__
  {
    entry: { heavy: 'src/runtime/heavy-entry.ts' },
    format: ['iife'],
    platform: 'browser',
    target: 'es2020',
    loader: { '.css': 'text' },
    minify: true,
    sourcemap: true,
    outExtension: () => ({ js: '.js' })
  },
  // Node 端：模板编译原语，供宿主打包器把 WXML / WXSS / WXS / 业务模块翻译成运行时输入
  {
    entry: { compiler: 'src/compiler/index.ts' },
    external: ['typescript'],
    format: ['esm'],
    platform: 'node',
    target: 'node18',
    minify: true,
    sourcemap: true,
    outExtension: () => ({ js: '.js' })
  }
]);
