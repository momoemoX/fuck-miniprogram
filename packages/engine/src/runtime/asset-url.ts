/**
 * 资源地址解析
 *
 * 小程序里 `<image src="resources/a.png">` 是相对于所在页面 / 组件目录的，
 * 浏览器会相对当前文档解析，直接下发就会 404。这里按逻辑路径补成站点根路径。
 */

/** 带协议的、协议相对的、根路径的、纯锚点的地址都原样保留 */
const ABSOLUTE = /^(?:[a-z][a-z0-9+.-]*:|[/\\]{2}|\/|#)/i;

export function isRelativeAssetUrl(source: string): boolean {
  return !!source && !ABSOLUTE.test(source);
}

/** `resolveAssetUrl('resources/a.png', 'page/component/index')` → `/page/component/resources/a.png` */
export function resolveAssetUrl(source: string, base?: string): string {
  if (!isRelativeAssetUrl(source)) return source;
  const prefix = base?.includes('/') ? base.slice(0, base.lastIndexOf('/')) : '';
  const segments: string[] = [];
  for (const segment of `${prefix}/${source}`.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return `/${segments.join('/')}`;
}

/**
 * 把站点根路径（`/a/b.png`）转成相对某个输出目录（如 `app.css` 的 `''` 或分包
 * `shop/__fmp_package__.css` 的 `'shop'`）的相对路径，使静态产物在子路径部署
 * （`/app-a/`）或 `file://` 下也能正常加载资源。
 */
export function relativeAssetUrl(url: string, fromDir = ''): string {
  if (!url.startsWith('/') || url.startsWith('//')) return url;
  const from = fromDir.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  const to = url.slice(1).split('/');
  let shared = 0;
  while (shared < from.length && shared < to.length - 1 && from[shared] === to[shared]) shared++;
  const up = from.length - shared;
  return [...Array<string>(up).fill('..'), ...to.slice(shared)].join('/');
}

/** 运行时文档相对资源地址：先按页面/组件目录补全，再相对 index.html 输出 */
export function resolveDocumentAssetUrl(source: string, base?: string): string {
  return relativeAssetUrl(resolveAssetUrl(source, base));
}
