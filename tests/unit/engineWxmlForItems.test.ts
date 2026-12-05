import { describe, expect, it } from 'vitest';
import { parse } from '../../packages/engine/src/compiler/parser';
import { generate } from '../../packages/engine/src/compiler/codegen';

describe('wx:for-items 旧版别名', () => {
  it('与 wx:for 生成相同的列表代码', () => {
    const canonical = generate(
      'pages/home/index',
      parse('<view wx:for="{{items}}" wx:key="*this" data-v="{{index + \':\' + item}}"/>')
    );
    const legacy = generate(
      'pages/home/index',
      parse('<view wx:for-items="{{items}}" wx:key="*this" data-v="{{index + \':\' + item}}"/>')
    );
    expect(legacy).toBe(canonical);
  });
});
