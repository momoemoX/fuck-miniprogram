import { afterEach, describe, expect, it, vi } from 'vitest';
import { scopedDatabase, scopedKey, setStorageNamespace } from '../../packages/engine/src/runtime/api/namespace';
import { Storage } from '../../packages/engine/src/runtime/api/storage';

const store = new Map<string, string>();
const localStorageMock = {
  get length() {
    return store.size;
  },
  key: (index: number) => Array.from(store.keys())[index] ?? null,
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
  removeItem: (key: string) => void store.delete(key)
};

afterEach(() => {
  store.clear();
  setStorageNamespace(undefined);
  vi.unstubAllGlobals();
});

describe('存储命名空间', () => {
  it('没有命名空间时沿用旧键，已有数据不受影响', () => {
    expect(scopedKey('fmp:storage:')).toBe('fmp:storage:');
    expect(scopedDatabase('fmp-engine-fs')).toBe('fmp-engine-fs');
  });

  it('命名空间里的特殊字符不会和别的应用前缀重叠', () => {
    setStorageNamespace('a');
    const a = scopedKey('fmp:storage:');
    setStorageNamespace('a:storage');
    const b = scopedKey('fmp:storage:');
    expect(b.startsWith(a)).toBe(false);
    expect(a.startsWith('fmp:storage:')).toBe(false);
  });

  it('不同应用的 Storage 只读写、清理自己的键', () => {
    vi.stubGlobal('localStorage', localStorageMock);
    store.set('fmp:storage:legacy', JSON.stringify('old'));

    setStorageNamespace('wxa');
    const a = new Storage({} as any).api();
    a.setStorageSync('token', 'a');

    setStorageNamespace('wxb');
    const b = new Storage({} as any).api();
    expect(b.getStorageSync('token')).toBe('');
    expect(b.getStorageSync('legacy')).toBe('');
    b.setStorageSync('token', 'b');
    b.clearStorageSync();

    setStorageNamespace('wxa');
    expect(new Storage({} as any).api().getStorageSync('token')).toBe('a');
    setStorageNamespace(undefined);
    expect(new Storage({} as any).api().getStorageSync('legacy')).toBe('old');
  });
});
