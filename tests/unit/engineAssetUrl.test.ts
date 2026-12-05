import { describe, expect, it } from 'vitest';
import { isRelativeAssetUrl, relativeAssetUrl, resolveAssetUrl, resolveDocumentAssetUrl } from '../../packages/engine/src/runtime/asset-url';
import { rebaseAssetUrls } from '../../packages/engine/src/compiler/wxss';

describe('本地资源路径解析', () => {
  it('相对路径按页面 / 组件目录补全', () => {
    expect(resolveAssetUrl('resources/a.png', 'page/component/index')).toBe('/page/component/resources/a.png');
    expect(resolveAssetUrl('./bg.png', 'components/card/index')).toBe('/components/card/bg.png');
    expect(resolveAssetUrl('../icon.svg', 'components/card/index')).toBe('/components/icon.svg');
    expect(resolveAssetUrl('a.png?v=2', 'pages/home/index')).toBe('/pages/home/a.png?v=2');
  });

  it('绝对地址、协议地址与 data url 原样保留', () => {
    for (const url of ['/image/a.png', 'https://cdn.example.com/a.png', '//cdn.example.com/a.png', 'data:image/png;base64,AAA', 'wxfile://tmp/a.png', '#anchor']) {
      expect(resolveAssetUrl(url, 'pages/home/index')).toBe(url);
      expect(isRelativeAssetUrl(url)).toBe(false);
    }
  });

  it('没有基准路径时按站点根目录解析', () => {
    expect(resolveAssetUrl('image/a.png')).toBe('/image/a.png');
  });

  it('按输出目录转成相对路径，兼容子路径部署与 file://', () => {
    expect(relativeAssetUrl('/pages/home/a.png', '')).toBe('pages/home/a.png');
    expect(relativeAssetUrl('/shop/list/bg.png', 'shop')).toBe('list/bg.png');
    expect(relativeAssetUrl('/images/logo.png', 'shop')).toBe('../images/logo.png');
    expect(relativeAssetUrl('/images/logo.png', 'pkg/sub')).toBe('../../images/logo.png');
    expect(relativeAssetUrl('https://cdn.example.com/a.png', 'shop')).toBe('https://cdn.example.com/a.png');
    expect(resolveDocumentAssetUrl('./bg.png', 'shop/list/index')).toBe('shop/list/bg.png');
    expect(resolveDocumentAssetUrl('/images/logo.png', 'shop/list/index')).toBe('images/logo.png');
  });

  it('WXSS 按主包/分包 CSS 输出目录重写相对与根相对 url()', () => {
    expect(rebaseAssetUrls('background: url(./bg.png); mask: url(/images/m.png);', 'shop/list/index', 'shop')).toBe(
      'background: url(list/bg.png); mask: url(../images/m.png);'
    );
    expect(rebaseAssetUrls('background: url(./bg.png); mask: url(/images/m.png);', 'pages/home/index', '')).toBe(
      'background: url(pages/home/bg.png); mask: url(images/m.png);'
    );
  });
});
