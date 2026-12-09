import { describe, expect, it } from 'vitest';
import { convertRpx, lengthToCalc, rpxToCalc } from '../../packages/engine/src/rpx';
import { compileWxss } from '../../packages/engine/src/compiler/wxss';

const calc = (size: string) => `calc(${size} * var(--fmp-rpx))`;

describe('rpx 词法换算', () => {
  it('url() 载荷原样保留，引号内外的括号都不打断', () => {
    for (const source of [
      'background:url("/a-10rpx.png")',
      'background:url(./b-20rpx.png)',
      'background:URL( "c-30rpx.png" )',
      'background:url(d-40rpx.png)',
      'background:url(e-50rpx.png?v=2)',
      'background:url(foo(60rpx).png)'
    ]) {
      expect(rpxToCalc(source)).toBe(source);
    }
    expect(rpxToCalc('background:url(a.png);width:100rpx')).toBe(`background:url(a.png);width:${calc('100')}`);
  });

  it('引号字符串与反斜杠转义原样保留', () => {
    expect(rpxToCalc('content:"20rpx"')).toBe('content:"20rpx"');
    expect(rpxToCalc("content:'30rpx'")).toBe("content:'30rpx'");
    expect(rpxToCalc('content:"a \\"40rpx\\" b"')).toBe('content:"a \\"40rpx\\" b"');
    expect(rpxToCalc("content:'a \\'50rpx\\' b'")).toBe("content:'a \\'50rpx\\' b'");
    expect(rpxToCalc('content:"20rpx";width:100rpx')).toBe(`content:"20rpx";width:${calc('100')}`);
  });

  it('注释原样保留，注释外的长度照样换算', () => {
    expect(rpxToCalc('/* width:10rpx */width:20rpx')).toBe(`/* width:10rpx */width:${calc('20')}`);
    expect(rpxToCalc('/* "20rpx */ width:30rpx')).toBe(`/* "20rpx */ width:${calc('30')}`);
    expect(rpxToCalc('a/* 未闭合 10rpx')).toBe('a/* 未闭合 10rpx');
  });

  it('数值 token 换算成 calc 并保留正负号与小数', () => {
    expect(rpxToCalc('width:100rpx')).toBe(`width:${calc('100')}`);
    expect(rpxToCalc('margin-left:-10rpx')).toBe(`margin-left:${calc('-10')}`);
    expect(rpxToCalc('padding:0.5rpx')).toBe(`padding:${calc('0.5')}`);
    expect(rpxToCalc('padding:.5rpx')).toBe(`padding:${calc('.5')}`);
    expect(rpxToCalc('padding:10rpx 20rpx')).toBe(`padding:${calc('10')} ${calc('20')}`);
    expect(rpxToCalc('border:2rpx solid #fff')).toBe(`border:${calc('2')} solid #fff`);
    expect(rpxToCalc('width:calc(100% - 10rpx)')).toBe(`width:calc(100% - ${calc('10')})`);
  });

  it('后面紧跟标识符字符时不是长度 token', () => {
    expect(rpxToCalc('animation:10rpxfoo')).toBe('animation:10rpxfoo');
    expect(rpxToCalc('width:10rpx-auto')).toBe('width:10rpx-auto');
    expect(rpxToCalc('width:10rp')).toBe('width:10rp');
    expect(rpxToCalc('width:10rpx;')).toBe(`width:${calc('10')};`);
    expect(rpxToCalc('width:10rpx)')).toBe(`width:${calc('10')})`);
  });

  it('选择器/标识符里的数字不换算', () => {
    expect(rpxToCalc('.w-10rpx { width: 20rpx }')).toBe(`.w-10rpx { width: ${calc('20')} }`);
    expect(rpxToCalc('#a-10rpx{width:20rpx}')).toBe(`#a-10rpx{width:${calc('20')}}`);
    expect(rpxToCalc('animation:abc10rpx')).toBe('animation:abc10rpx');
    expect(rpxToCalc('--token-10rpx: 20rpx')).toBe(`--token-10rpx: ${calc('20')}`);
  });

  it('复现用例：url 与字符串里的 rpx 不被改写', () => {
    expect(rpxToCalc('background:url("/a-10rpx.png");width:100rpx;content:"20rpx"')).toBe(
      'background:url("/a-10rpx.png");width:calc(100 * var(--fmp-rpx));content:"20rpx"'
    );
  });

  it('compileWxss 保留 WXSS 里的 url() 并换算真实长度', () => {
    const compiled = compileWxss('.card { background: url("./bg-10rpx.png"); width: 100rpx; content: "20rpx"; }');
    expect(compiled).toContain('url("./bg-10rpx.png")');
    expect(compiled).toContain(`width: ${calc('100')}`);
    expect(compiled).toContain('content: "20rpx"');
    expect(compiled).not.toContain('calc(-10');
  });

  it('convertRpx 是 rpxToCalc 的同义导出', () => {
    expect(convertRpx).toBe(rpxToCalc);
  });
});

describe('视口单位换算（lengthToCalc）', () => {
  it('vw / vh / vmin / vmax 换算到设备视口变量', () => {
    expect(lengthToCalc('width:100vw')).toBe('width:calc(100 * var(--fmp-vw))');
    expect(lengthToCalc('height:50vh')).toBe('height:calc(50 * var(--fmp-vh))');
    expect(lengthToCalc('width:20vmin')).toBe('width:calc(20 * var(--fmp-vmin))');
    expect(lengthToCalc('height:20vmax')).toBe('height:calc(20 * var(--fmp-vmax))');
    expect(lengthToCalc('margin:-10vw')).toBe('margin:calc(-10 * var(--fmp-vw))');
    expect(lengthToCalc('padding:10vw 20vh')).toBe('padding:calc(10 * var(--fmp-vw)) calc(20 * var(--fmp-vh))');
  });

  it('rpx 与视口单位同批换算，字符串 / 注释 / url 不被误改', () => {
    expect(lengthToCalc('width:100rpx;height:100vw')).toBe(`width:${calc('100')};height:calc(100 * var(--fmp-vw))`);
    expect(lengthToCalc('background:url("/a-10vw.png")')).toBe('background:url("/a-10vw.png")');
    expect(lengthToCalc('content:"20vw"')).toBe('content:"20vw"');
    expect(lengthToCalc('/* 10vw */width:10vw')).toBe('/* 10vw */width:calc(10 * var(--fmp-vw))');
  });

  it('后面紧跟标识符字符时不是长度 token', () => {
    expect(lengthToCalc('width:10vwx')).toBe('width:10vwx');
    expect(lengthToCalc('.w-10vw { width: 20vw }')).toBe('.w-10vw { width: calc(20 * var(--fmp-vw)) }');
  });

  it('compileWxss 同样换算 vw / vh', () => {
    const compiled = compileWxss('.nav { position: fixed; width: 100vw; height: 50vh; }');
    expect(compiled).toContain('width: calc(100 * var(--fmp-vw))');
    expect(compiled).toContain('height: calc(50 * var(--fmp-vh))');
  });
});
