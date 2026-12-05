import { describe, expect, it } from 'vitest';
import { compileWxs } from '../../packages/engine/src/compiler/wxs';
import { Store } from '../../packages/engine/src/runtime/store';
import { exposeWxs, wxsCall, wxsProperty } from '../../packages/engine/src/runtime/wxs';

function execute(source: string) {
  const module = { exports: {} as any };
  new Function('__FMP__', 'module', 'exports', compileWxs(source))({ wxsProperty, wxsCall }, module, module.exports);
  return module.exports;
}

describe('WXS 属性语义', () => {
  it('WXS 不暴露宿主全局对象和未提供的 JavaScript 构造器', () => {
    expect(
      execute(
        `module.exports = [typeof globalThis, typeof process, typeof Function, typeof Array, typeof Object, typeof String, typeof Boolean, typeof Promise, typeof setTimeout, typeof exports];`
      )
    ).toEqual(Array(10).fill('undefined'));
  });

  it('WXS 保留 Number Date Math JSON 与本地同名变量的词法作用域', () => {
    expect(
      execute(
        `function local(Array) { var Object = 'local'; return Array + ':' + Object; } module.exports = [typeof Number, typeof Date, typeof Math, typeof JSON, local('array'), typeof Array, typeof Object];`
      )
    ).toEqual(['function', 'function', 'object', 'object', 'array:local', 'undefined', 'undefined']);
  });

  it('WXS 的对象字段名不会遮蔽模块顶层变量', () => {
    expect(execute(`var label = 'value'; module.exports = { label: label, globalThis: 'field', constructor: 'own' };`)).toEqual({
      label: 'value',
      globalThis: 'field',
      constructor: 'own'
    });
  });

  it('WXS 拒绝 this、动态依赖和 JavaScript 模块依赖', () => {
    expect(() => compileWxs('module.exports = typeof this;')).toThrow();
    expect(() => compileWxs('var path = "./other.wxs"; module.exports = require(path);')).toThrow();
    expect(() => compileWxs('module.exports = require("./logic.js");')).toThrow();
  });

  it('WXS 的 require 只能用于静态依赖调用', () => {
    expect(() => compileWxs('module.exports = typeof require;')).toThrow();
    expect(() => compileWxs('var load = require; module.exports = load;')).toThrow();
  });

  it('WXS 调用与返回的对象不会修改调用方数据或模块内部状态', () => {
    const state = { count: 0 };
    const source = {
      state,
      change(value: any) {
        value.count = 99;
        this.state.count++;
        return this.state;
      }
    };
    const module = exposeWxs(source);
    const input = { count: 1 };
    const result = module.change(input);
    result.count = 100;
    expect(input).toEqual({ count: 1 });
    expect(source.state).toEqual({ count: 1 });
    expect(module.change).toBe(module.change);
  });
  it('WXS 将内置构造器读取为类型名称并保留用户字段', () => {
    expect(
      execute(
        `var key = 'constructor'; var object = { constructor: 'own' }; module.exports = [ [].constructor, ({})[key], (1).constructor, ''.constructor, true.constructor, object.constructor ];`
      )
    ).toEqual(['Array', 'Object', 'Number', 'String', 'Boolean', 'own']);
  });

  it('WXS 的计算属性调用保留方法接收者和参数顺序', () => {
    expect(
      execute(`var a = [1, 2], method = 'join'; module.exports = { joined: a[method]('-'), length: a['length'], item: a[1] };`)
    ).toEqual({ joined: '1-2', length: 2, item: 2 });
  });

  it('WXS 在参数改变方法前取得计算属性调用的函数', () => {
    expect(
      execute(
        `var value = { run: function(arg) { return 'old:' + arg; } }; function replace() { value.run = function() { return 'new'; }; return 'argument'; } module.exports = value['run'](replace());`
      )
    ).toBe('old:argument');
  });

  it('WXS 的属性赋值、自增和删除继续修改原对象', () => {
    expect(
      execute(
        `var value = { constructor: 'old', count: 1 }; value['count']++; value.constructor = 'new'; value['other'] = 5; delete value['other']; module.exports = [value.constructor, value.count, value.other];`
      )
    ).toEqual(['new', 2, undefined]);
  });

  it('WXS 的字符串和注释不参与属性改写', () => {
    expect(
      execute(`// [].constructor
      module.exports = 'array.constructor|value["constructor"]';`)
    ).toBe('array.constructor|value["constructor"]');
  });
});

/** 套件 components/template-probe 的 format.wxs / arithmetic.wxs，只保留 describe 用到的部分 */
const ARITHMETIC = `module.exports.sum = function(values) {
  var total = 0;
  for (var i = 0; i < values.length; i++) total += values[i];
  return total;
};`;
const FORMAT = `var math = require('./arithmetic.wxs');
function describe(value) {
  return value.name + '/' + math.sum(value.items);
}
module.exports = {describe: describe};`;

function executeWithRequire(source: string, require: (id: string) => any) {
  const module = { exports: {} as any };
  new Function('__FMP__', 'module', 'exports', 'require', compileWxs(source))({ wxsProperty, wxsCall }, module, module.exports, require);
  return module.exports;
}

function probeModule() {
  const arithmetic = executeWithRequire(ARITHMETIC, id => {
    throw new Error(`unexpected require: ${id}`);
  });
  const format = executeWithRequire(FORMAT, id => {
    if (id !== './arithmetic.wxs') throw new Error(`unexpected require: ${id}`);
    return arithmetic;
  });
  return exposeWxs(format);
}

/**
 * 复刻 template-probe 的两个绑定：`#description` 读 `format.describe(sample)`（依赖 `sample`），
 * `#direct-item` 读 `sample.items[1]`（依赖完整路径）。deep 决定 `#description` 是否跟随祖先失效。
 */
function mountWxsBinding(deep: boolean) {
  const store = new Store({ sample: { items: [1, 2], name: 'seed' } });
  const scope = store.rootScope();
  const holder = store.holder(scope);
  const wxs = probeModule();
  const rendered = {
    direct: scope.data.sample.items[1] as unknown,
    description: wxs.describe(scope.data.sample) as string
  };
  store.register(
    [['sample']],
    () => {
      rendered.description = wxs.describe(scope.data.sample);
    },
    holder,
    deep
  );
  store.register(
    [['sample', 'items', '1']],
    () => {
      rendered.direct = scope.data.sample.items[1];
    },
    holder
  );
  return { store, scope, rendered };
}

describe('WXS 对象参数的刷新时机（官方 3.7.12 契约）', () => {
  it('下层路径更新后 WXS 文本保持更新前的值，直接表达式读到新值', () => {
    const { store, rendered } = mountWxsBinding(false);
    store.setData({ 'sample.items[1]': 5 });
    store.flushSync();
    expect([rendered.direct, rendered.description]).toEqual([5, 'seed/3']);
  });

  it('整体替换后 WXS 文本读到新值', () => {
    const { store, rendered } = mountWxsBinding(false);
    store.setData({ sample: { items: [1, 5], name: 'seed' } });
    store.flushSync();
    expect(rendered.description).toBe('seed/6');
  });

  it('跟随祖先失效（deep = true）会让 WXS 文本在下层路径更新后被重算', () => {
    const { store, rendered } = mountWxsBinding(true);
    store.setData({ 'sample.items[1]': 5 });
    store.flushSync();
    expect([rendered.direct, rendered.description]).toEqual([5, 'seed/6']);
  });

  it('实参本身无法区分「下层路径更新」和「整体替换」', () => {
    const byPath = mountWxsBinding(false);
    const beforePath = byPath.scope.data.sample;
    byPath.store.setData({ 'sample.items[1]': 5 });
    byPath.store.flushSync();

    const byReplacement = mountWxsBinding(false);
    const beforeReplacement = byReplacement.scope.data.sample;
    byReplacement.store.setData({ sample: { items: [1, 5], name: 'seed' } });
    byReplacement.store.flushSync();

    // 两种更新交给 WXS 的实参完全一致：结构、键序相同，也都不复用旧快照里的任何对象引用
    expect(byPath.scope.data.sample).toEqual(byReplacement.scope.data.sample);
    expect(Object.keys(byPath.scope.data.sample)).toEqual(Object.keys(byReplacement.scope.data.sample));
    expect(byPath.scope.data.sample).not.toBe(beforePath);
    expect(byPath.scope.data.sample.items).not.toBe(beforePath.items);
    expect(byReplacement.scope.data.sample).not.toBe(beforeReplacement);
    expect(byReplacement.scope.data.sample.items).not.toBe(beforeReplacement.items);

    // 官方对两者给出不同结果，所以只看实参（wxs.ts 能看到的全部信息）无法复现官方行为
    expect(byPath.rendered.description).toBe('seed/3');
    expect(byReplacement.rendered.description).toBe('seed/6');
  });
});
