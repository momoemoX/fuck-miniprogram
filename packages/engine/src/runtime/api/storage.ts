/**
 * 数据缓存
 *
 * 与微信一致：单个 key 1MB、总量 10MB，值按 JSON 序列化存到 localStorage，
 * 因此字符串、数字、对象、数组都能原样取回；不存在的 key 同步接口返回 ''。
 */

import { scopedKey } from './namespace';
import { decryptValue, encryptValue, type EncryptedValue } from './storage-crypto';
import type { WxHost } from './types';
import { invoke, syncResult } from './util';

const MAX_KEY = 1024; // 字节
const MAX_ITEM = 1024 * 1024;
const MAX_TOTAL = 10 * 1024 * 1024;

interface Record {
  raw: string;
  kind: 'json' | 'date';
  size: number;
  encrypted?: EncryptedValue;
}

export class Storage {
  private cache = new Map<string, Record>();
  private loaded = false;
  /** 按应用命名空间隔离：同源的其他小程序看不到这些键 */
  private readonly prefix = scopedKey('fmp:storage:');

  constructor(_host: WxHost) {}

  private load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key?.startsWith(this.prefix)) continue;
        const raw = localStorage.getItem(key)!;
        const name = key.slice(this.prefix.length);
        try {
          const parsed = JSON.parse(raw);
          if (parsed?.__fmpEncrypted === 1) {
            this.cache.set(name, { raw, kind: 'json', size: byteLength(raw), encrypted: parsed });
            continue;
          }
          if (parsed && typeof parsed === 'object' && typeof parsed.__fmpDate === 'string' && Object.keys(parsed).length === 1) {
            this.cache.set(name, { raw: parsed.__fmpDate, kind: 'date', size: byteLength(parsed.__fmpDate) });
            continue;
          }
        } catch {
          /* raw string */
        }
        this.cache.set(name, { raw, kind: 'json', size: byteLength(raw) });
      }
    } catch {
      /* 隐私模式下不可用 */
    }
  }

  private total(): number {
    let size = 0;
    for (const record of this.cache.values()) size += record.size;
    return size;
  }

  private decode(record: Record): any {
    if (record.kind === 'date') return new Date(record.raw);
    try {
      return JSON.parse(record.raw);
    } catch {
      return record.raw;
    }
  }

  private read(key: string): any {
    this.load();
    const record = this.cache.get(key);
    if (!record || record.encrypted) return '';
    return this.decode(record);
  }

  private has(key: string): boolean {
    this.load();
    return this.cache.has(key);
  }

  private write(key: any, value: any, options: { encrypted?: EncryptedValue; strictKey?: boolean } = {}) {
    if (typeof key !== 'string') {
      if (options.strictKey) throw new Error('parameter error: "key" should be a non-empty string');
      return;
    }
    if (!key) throw new Error('parameter error: "key" should be a non-empty string');
    if (byteLength(key) > MAX_KEY) throw new Error(`key "${key}" is too long`);

    let kind: 'json' | 'date' = 'json';
    let raw: string | undefined;
    if (options.encrypted) {
      raw = JSON.stringify(options.encrypted);
    } else if (value instanceof Date) {
      kind = 'date';
      raw = value.toISOString();
    } else if (value === undefined || value instanceof ArrayBuffer) {
      raw = JSON.stringify('');
    } else {
      raw = JSON.stringify(value);
    }
    if (raw === undefined) throw new Error('value is not serializable');
    const size = byteLength(raw);
    if (size > MAX_ITEM) throw new Error(`data size exceeds the limit of ${MAX_ITEM} bytes`);

    this.load();
    const previous = this.cache.get(key)?.size ?? 0;
    if (this.total() - previous + size > MAX_TOTAL) throw new Error('exceed storage max size 10MB');

    this.cache.set(key, { raw, kind, size, encrypted: options.encrypted });
    try {
      const persisted = kind === 'date' ? JSON.stringify({ __fmpDate: raw }) : raw;
      localStorage.setItem(this.prefix + key, persisted);
    } catch {
      /* 配额满了也不影响内存缓存 */
    }
  }

  private remove(key: string) {
    this.load();
    this.cache.delete(key);
    try {
      localStorage.removeItem(this.prefix + key);
    } catch {
      /* 忽略 */
    }
  }

  private clear() {
    this.load();
    const keys = Array.from(this.cache.keys());
    this.cache.clear();
    try {
      for (const key of keys) localStorage.removeItem(this.prefix + key);
    } catch {
      /* 忽略 */
    }
  }

  private info() {
    this.load();
    return {
      keys: Array.from(this.cache.keys()),
      currentSize: Math.ceil(this.total() / 1024),
      limitSize: MAX_TOTAL / 1024
    };
  }

  api() {
    return {
      setStorage: (options: any) =>
        invoke('setStorage', options, async opts => {
          if (opts.encrypt !== undefined && typeof opts.encrypt !== 'boolean') {
            throw new TypeError('encrypt must be boolean');
          }
          if (typeof opts.key !== 'string') return {};
          const encrypted = opts.encrypt ? await encryptValue(opts.data) : undefined;
          this.write(opts.key, opts.data, { encrypted });
          return {};
        }),
      setStorageSync: (key: string, data: any) => {
        this.write(key, data);
      },
      getStorage: (options: any) =>
        invoke('getStorage', options, async opts => {
          if (opts.encrypt !== undefined && typeof opts.encrypt !== 'boolean') {
            throw new TypeError('encrypt must be boolean');
          }
          const k = String(opts.key ?? '');
          // 官方在 key 不存在时失败，不是返回空字符串
          if (!this.has(k)) throw new Error('data not found');
          const record = this.cache.get(k)!;
          if (record.encrypted) return opts.encrypt ? { data: await decryptValue(record.encrypted) } : {};
          return { data: this.decode(record) };
        }),
      getStorageSync: (key: string) => {
        const value = this.read(String(key ?? ''));
        return value === undefined ? '' : value;
      },
      removeStorage: (options: any) =>
        invoke('removeStorage', options, opts => {
          this.remove(opts.key);
          return {};
        }),
      removeStorageSync: (key: string) => {
        this.remove(String(key ?? ''));
      },
      clearStorage: (options: any) =>
        invoke('clearStorage', options, () => {
          this.clear();
          return {};
        }),
      clearStorageSync: () => {
        this.clear();
      },
      getStorageInfo: (options: any) => invoke('getStorageInfo', options, () => this.info()),
      getStorageInfoSync: () => syncResult('getStorageInfoSync', this.info()),
      batchSetStorage: (options: any) =>
        invoke('batchSetStorage', options, opts => {
          const list = Array.isArray(opts.kvList) ? opts.kvList : [];
          for (const item of list) this.write(item.key, item.value);
          return {};
        }),
      batchSetStorageSync: (kvList: Array<{ key: string; value: any }>) => {
        for (const item of kvList ?? []) this.write(item.key, item.value);
      },
      batchGetStorage: (options: any) =>
        invoke('batchGetStorage', options, opts => {
          const keys = Array.isArray(opts.keyList) ? opts.keyList : [];
          return { dataList: keys.map((key: string) => this.read(key)) };
        }),
      batchGetStorageSync: (keyList: string[]) => (keyList ?? []).map(key => this.read(key))
    };
  }
}

function byteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
  return unescape(encodeURIComponent(text)).length;
}
