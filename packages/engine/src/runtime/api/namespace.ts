/**
 * 本地持久化的应用命名空间
 *
 * 浏览器按源隔离 localStorage / IndexedDB，而同一个源下可以部署多个小程序
 * （同一个 dev server、同一个静态站点的不同目录）。微信里每个小程序的缓存、文件、
 * 授权记录互不可见，这里用构建期给出的命名空间（appid，游客 appid 则用项目派生值）
 * 给所有持久化键加前缀。
 *
 * 没有命名空间（直接 boot、单测）时沿用不带前缀的旧键，已有数据不受影响。
 */

let current = '';

export function setStorageNamespace(namespace?: string) {
  current = typeof namespace === 'string' ? namespace.trim() : '';
}

export function storageNamespace(): string {
  return current;
}

/** localStorage 键：`fmp:storage:` → `fmp:app:<ns>:storage:` */
export function scopedKey(key: string): string {
  if (!current) return key;
  return `fmp:app:${encodeURIComponent(current)}:${key.replace(/^fmp:/, '')}`;
}

/** IndexedDB 库名：`fmp-engine-fs` → `fmp-engine-fs@<ns>` */
export function scopedDatabase(name: string): string {
  return current ? `${name}@${encodeURIComponent(current)}` : name;
}
