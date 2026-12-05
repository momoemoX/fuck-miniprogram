import { createRequire } from 'node:module';

type TypeScript = typeof import('typescript');

let cached: TypeScript | undefined;

/**
 * typescript 接近 10MB，只在真的要建语法树 / 转译时才加载：
 * 纯 CommonJS 的小程序脚本、只用 wxss 的工程都不会走到这里。
 */
export function typescript(): TypeScript {
  return (cached ??= createRequire(import.meta.url)('typescript') as TypeScript);
}
