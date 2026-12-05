import { afterEach, describe, expect, it, vi } from 'vitest';
import { walkRules } from '../../packages/engine/src/css';
import { requiredJsonFiles } from '../../packages/engine/src/compiler/js';
import { compileWxss, inlineImports, scopeWxss } from '../../packages/engine/src/compiler/wxss';
import { Storage } from '../../packages/engine/src/runtime/api/storage';

describe('CSS 与 WXSS 边界修复', () => {
  it('保留字符串内的注释标记和花括号', () => {
    const css = `.a { content: "/* keep */ {}"; width: 10rpx; }`;
    const compiled = compileWxss(css);
    expect(compiled).toContain('"/* keep */ {}"');
    expect(compiled).toContain('calc(10 * var(--fmp-rpx))');

    const scoped = scopeWxss(compiled, 'fmp-style~', 'p0');
    expect(scoped).toContain('.a--fmp-p0[fmp-style~="p0"]');
    expect(scoped).toContain('"/* keep */ {}"');
  });

  it('walkRules 跳过分号结尾的 at-rule 而不污染后续选择器', () => {
    const out = walkRules('@charset "UTF-8"; .box { color: red; }', (head, body) => `[s] ${head.trim()} {${body}}`);
    expect(out).toBe('@charset "UTF-8";[s] .box { color: red; }');
  });

  it('inlineImports 支持 url(...) 并拦截循环引用', () => {
    const files: Record<string, string> = {
      'a.wxss': '@import url("./b.wxss"); .a { color: red; }',
      './b.wxss': '@import "a.wxss"; .b { color: blue; }'
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = inlineImports(files['a.wxss'], spec => {
      if (!(spec in files)) throw new Error('missing');
      return files[spec];
    });
    warn.mockRestore();
    expect(result).toContain('.a { color: red; }');
    expect(result).toContain('.b { color: blue; }');
  });
});

describe('JS JSON 依赖提取', () => {
  it('忽略注释里的 require 并提取真实 JSON 调用', () => {
    const code = `
      // require('./ignored.json')
      /* require("./also-ignored.json") */
      const real = require('./real.json');
    `;
    expect(requiredJsonFiles(code)).toEqual(['./real.json']);
  });
});

describe('Storage 持久化修复', () => {
  const storeMap = new Map<string, string>();
  const mockLocalStorage = {
    get length() {
      return storeMap.size;
    },
    key(index: number) {
      return Array.from(storeMap.keys())[index] ?? null;
    },
    getItem(key: string) {
      return storeMap.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      storeMap.set(key, value);
    },
    removeItem(key: string) {
      storeMap.delete(key);
    }
  };

  afterEach(() => {
    storeMap.clear();
    vi.unstubAllGlobals();
  });

  it('Date 值在重新加载 Storage 后仍还原为 Date 实例', () => {
    vi.stubGlobal('localStorage', mockLocalStorage);
    const host = {} as any;
    const first = new Storage(host).api();
    const when = new Date('2026-12-01T08:00:00.000Z');
    first.setStorageSync('d', when);

    const second = new Storage(host).api();
    const restored = second.getStorageSync('d');
    expect(restored).toBeInstanceOf(Date);
    expect((restored as Date).toISOString()).toBe('2026-12-01T08:00:00.000Z');
  });
});
