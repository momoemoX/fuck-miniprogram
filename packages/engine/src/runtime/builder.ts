/**
 * 渲染辅助：编译产物调用的那组 `$` 方法
 *
 * 每个方法都只做一件事，没有 diff、没有 vnode。效果（effect）按需注册到
 * 当前 holder 上，holder 被销毁时一起注销。
 */

import type { ComponentContext } from './component';
import { invoke as callCallback } from './callbacks';
import { writeText } from './text';
import { RenderRange, type RenderParent } from './range';
import { appendComponent } from './hosts';
import { exposeWxs } from './wxs';
import { observesAttribute, setBoundAttribute, writeBooleanAttribute } from './attributes';
import { loadModule, type ModuleCache } from './modules';
import { markCatch, markLongPress } from './gesture';
import {
  allowsNativeEventCapture,
  bindComponentEvent,
  customTapSurfaces,
  forwardVirtualCapture,
  handleMutEvent,
  miniEvent,
  nativeEventName,
  refreshVirtualEvents,
  setDataset,
  setEventOwner,
  setMark,
  setEventResult
} from './events';
import { SlotProjection, slotProjections } from './slots';
import { notifyComponentMoves } from './relations';
import { classNames } from './styles';
import { cloneData, equalData } from './definition';
import { descriptorOf, flushDescriptorCalls, refreshDescriptorAttributes } from './wxs-descriptor';
import { Holder, KEY_MARK, Store, type Scope } from './store';
import { lengthToCalc } from '../rpx';

interface CondBranch {
  deps: string[][];
  test: (scope: Scope) => boolean;
  build: (host: RenderParent) => void;
}

interface ListOptions {
  key: ((item: any, index: number) => unknown) | null;
  path: string[] | null;
  /** wx:for-item / wx:for-index 的名字，默认 item / index */
  item?: string;
  index?: string;
  /** 用当前作用域求值：嵌套列表要读的是「所在项」上的字段，不是根数据 */
  get: (scope: Scope) => unknown;
  create: (host: RenderParent) => void;
}

interface PropSpec {
  model?: string | null;
  deps: string[][];
  /** 表达式是否调用了 wxs 模块 */
  external?: boolean;
  get: (scope: Scope) => unknown;
}

interface ItemRecord {
  key: string;
  item: any;
  index: number | string;
  el: RenderRange;
  holder: Holder;
}

/** 统一加前缀：`<view>` 渲染成 `<fmp-view>`，避免和 input / image / video 等 HTML 标签冲突 */
const TAG_PREFIX = 'fmp-';

export function str(value: unknown): string {
  if (value === undefined) return '';
  return typeof value === 'string' ? value : String(value);
}

/** Vue 风格的动态 class：字符串、数组（可嵌套）与对象（{ name: enabled }）统一拍平成空格分隔。 */
function classText(value: unknown): string {
  const names: string[] = [];
  const visit = (item: unknown) => {
    if (item == null || item === false) return;
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
      return;
    }
    if (typeof item === 'object') {
      for (const [name, enabled] of Object.entries(item)) if (enabled) names.push(name);
      return;
    }
    const text = String(item).trim();
    if (text) names.push(text);
  };
  visit(value);
  return names.join(' ');
}

const PIXEL_KEYS = new Set(['width', 'height', 'top', 'left', 'bottom', 'right']);
const SCALE_KEYS = new Set(['scale', 'scaleX', 'scaleY', 'scaleZ']);
const DEGREE_KEYS = new Set(['rotate', 'rotateX', 'rotateY', 'rotateZ', 'skewX', 'skewY']);
const PX_TRANSFORM = new Set(['translateX', 'translateY', 'translateZ']);

/** wx.createAnimation().export() 的结果直接绑在 animation 属性上，用 Web Animations 播放 */
function applyAnimation(el: Element, data: any) {
  if (!data || !(el as HTMLElement).animate) return;
  const actions: any[] = Array.isArray(data) ? data : (data.actions ?? data.animation ?? []);
  if (!Array.isArray(actions) || !actions.length) return;

  const frames: Keyframe[] = [];
  let duration = 400;
  let easing = 'linear';
  let delay = 0;

  for (const action of actions) {
    const frame: Record<string, any> = {};
    const transform: string[] = [];
    for (const [key, value] of Object.entries<any>(action ?? {})) {
      if (key === '__options') {
        duration = Number(value?.duration ?? duration);
        easing = String(value?.timingFunction ?? easing);
        delay = Number(value?.delay ?? delay);
        continue;
      }
      if (key === 'opacity') frame.opacity = String(value);
      else if (key === 'backgroundColor') frame.backgroundColor = String(value);
      else if (PIXEL_KEYS.has(key)) frame[key] = typeof value === 'number' ? `${value}px` : String(value);
      else if (PX_TRANSFORM.has(key)) transform.push(`${key}(${value}px)`);
      else if (SCALE_KEYS.has(key)) transform.push(`${key}(${value})`);
      else if (DEGREE_KEYS.has(key)) transform.push(`${key}(${value}deg)`);
      else if (key === 'translate') transform.push(`translate(${value[0]}px,${value[1]}px)`);
      else if (key === 'scale3d') transform.push(`scale3d(${value.join(',')})`);
      else if (key === 'translate3d') transform.push(`translate3d(${value[0]}px,${value[1]}px,${value[2]}px)`);
      else if (key === 'rotate3d') transform.push(`rotate3d(${value.join(',')}deg)`);
      else if (key === 'skew') transform.push(`skew(${value[0]}deg,${value[1]}deg)`);
    }
    if (transform.length) frame.transform = transform.join(' ');
    frames.push(frame as Keyframe);
  }

  if (!frames.length) return;
  try {
    (el as HTMLElement).animate(frames, { duration, delay, easing, fill: 'forwards' });
  } catch {
    /* 关键帧不合法时忽略 */
  }
}

/** 样式作用域标记：页面 fmp-page，组件 fmp-component */
export interface ScopeMark {
  attr: string;
  value: string;
}

export class Builder {
  private locals = new WeakMap<Scope, Map<string, string[]>>();
  private holders: Holder[] = [];
  private wxs: Record<string, any> = {};
  private classNodes = new WeakSet<Element>();
  private templateDepth = 0;
  private projections = new WeakMap<RenderParent, SlotProjection>();
  private moduleCache: ModuleCache = new Map();
  /** 样式作用域数组与其 join 结果：每个元素都要写一遍 fmp-style，缓存省掉重复 join */
  private styleScopes?: unknown;
  private styleAttr?: string;

  constructor(
    private readonly store: Store,
    private readonly instance: any,
    private readonly context: ComponentContext,
    private readonly scope?: ScopeMark
  ) {}

  /** 根 holder：页面级绑定挂在这里，整页销毁时一次性注销 */
  root(holder: Holder) {
    this.holders = [holder];
    holder.scope.wxs = this.wxs;
  }

  /** 模板里引用的 wxs 模块 */
  private wxsModules(modules: Record<string, string>) {
    return Object.fromEntries(Object.entries(modules).map(([name, id]) => [name, exposeWxs(loadModule(id, undefined, this.moduleCache))]));
  }

  setWxs(modules: Record<string, string>) {
    this.wxs = this.wxsModules(modules);
    for (const holder of this.holders) holder.scope.wxs = this.wxs;
  }

  useWxs(modules: Record<string, string>) {
    this.current().scope.wxs = this.wxsModules(modules);
  }

  callTemplate(_template: object, build: () => void) {
    if (this.templateDepth >= 256) throw new RangeError('template recursion limit exceeded');
    this.templateDepth++;
    try {
      build();
    } finally {
      this.templateDepth--;
    }
  }

  scopeWxs(parent: RenderParent, modules: Record<string, string>, build: (host: RenderParent) => void) {
    const owner = this.current();
    const scope: Scope = Object.create(owner.scope);
    const holder = this.store.holder(scope, owner);
    this.locals.set(scope, new Map(this.locals.get(owner.scope)));
    const host = this.range(parent);
    this.holders.push(holder);
    try {
      this.useWxs(modules);
      build(host);
    } finally {
      this.holders.pop();
    }
    host.move(parent);
    this.projections.get(parent)?.refresh();
  }

  dispose() {
    this.holders[0]?.dispose();
  }

  private current(): Holder {
    return this.holders[this.holders.length - 1];
  }

  private absolute(dep: string[]): string[] {
    const path = this.locals.get(this.current().scope)?.get(dep[0]);
    if (path) return path.concat(dep.slice(1));
    return dep;
  }

  el(tag: string): Element {
    const el = document.createElement(TAG_PREFIX + tag);
    setEventOwner(el, this.instance);
    if (this.scope) el.setAttribute(this.scope.attr, this.scope.value);
    const scopes = this.instance.__styleScopes;
    if (scopes) {
      if (this.styleScopes !== scopes) {
        this.styleScopes = scopes;
        this.styleAttr = scopes.join(' ');
      }
      el.setAttribute('fmp-style', this.styleAttr!);
    }
    return el;
  }

  private range(parent: RenderParent) {
    const range = new RenderRange();
    const projection = this.projections.get(parent);
    if (projection) this.projections.set(range, projection);
    return range;
  }

  slotBody(host: Element, build: (host: RenderParent) => void) {
    const projection = new SlotProjection();
    slotProjections.set(host, projection);
    this.current().onDispose(() => projection.dispose());
    const root = new RenderRange();
    this.projections.set(root, projection);
    build(root);
    projection.refresh();
  }

  slotSource(parent: RenderParent, spec: PropSpec, build: (host: RenderParent) => void) {
    const projection = this.projections.get(parent);
    if (!projection) {
      build(parent);
      return;
    }
    const owner = this.current();
    const anchor = document.createComment('slot-source');
    parent.appendChild(anchor);
    const range = new RenderRange();
    build(range);
    const source = projection.add(range, str(spec.get(owner.scope) ?? ''), anchor);
    owner.onDispose(() => projection.remove(source));
    if (spec.deps.length)
      this.store.register(
        spec.deps.map(dep => this.absolute(dep)),
        () => projection.rename(source, str(spec.get(owner.scope) ?? '')),
        owner,
        !spec.external
      );
  }

  slot(parent: RenderParent, name = '') {
    const range = new RenderRange();
    range.move(parent);
    const projection = slotProjections.get(this.instance?.__el);
    if (projection) {
      const remove = projection.outlet(range, name, !!this.instance.__multipleSlots);
      this.current().onDispose(remove);
    }
    return range;
  }

  /** 编译产物里的 `$.str()`：undefined 为空，null 保留字面文本。 */
  str(value: unknown): string {
    return str(value);
  }

  txt(parent: Node | RenderRange, value?: string): Text {
    const node = document.createTextNode(value ?? '');
    parent.appendChild(node);
    // 动态文本由紧随其后的 text() 写入，这里不再先写一遍空串
    if (value !== undefined) writeText(node, value);
    return node;
  }

  text(node: Text, deps: string[][], fn: (scope: Scope) => string, external = false) {
    const holder = this.current();
    this.store.register(
      deps.map(dep => this.absolute(dep)),
      () => {
        writeText(node, str(fn(holder.scope)));
      },
      holder,
      !external
    );
    writeText(node, str(fn(holder.scope)));
  }

  classes(el: Element, value: unknown) {
    const text = classText(value);
    if (this.instance.__applyClasses) {
      this.instance.__applyClasses(el, text);
      if (!this.classNodes.has(el)) {
        this.classNodes.add(el);
        this.current().onDispose(() => this.instance.__forgetClasses?.(el));
      }
    } else {
      const classText = classNames(this.instance, text).join(' ');
      // 没人观察 class 且值没变时不重写
      if (observesAttribute(el, 'class') || el.getAttribute('class') !== classText) el.setAttribute('class', classText);
    }
    refreshDescriptorAttributes(el);
  }

  attr(el: Element, name: string, deps: string[][], fn: (scope: Scope) => unknown, external = false) {
    const holder = this.current();
    const apply = () => this.attribute(el, name, fn(holder.scope));
    this.store.register(
      deps.map(dep => this.absolute(dep)),
      apply,
      holder,
      !external
    );
    apply();
  }

  attribute(el: Element, name: string, value: unknown) {
    if (name === 'style' && (el as any).__wxVirtual) return;
    if (name.startsWith('data-')) setDataset(el, name, value);
    if (name.startsWith('mark:')) setMark(el, name, value);
    if (name === 'class') {
      this.classes(el, value);
      return;
    }
    if (name === 'hidden') {
      el.toggleAttribute(name, !!value);
      return;
    }
    if (name === 'animation') {
      applyAnimation(el, value);
      return;
    }
    if (writeBooleanAttribute(el, name, value)) return;
    // 数组 / 对象属性保留结构：picker 的 range、value 都要按原类型读取
    let text = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    // 内联 style 里的 rpx 也要换算
    if (name === 'style' && /rpx|vw|vh/.test(text)) text = lengthToCalc(text);
    setBoundAttribute(el, name, value, text);
    // 没人观察这个属性且值没变时不重写：setAttribute 值相同也会触发 attributeChangedCallback
    if (observesAttribute(el, name) || el.getAttribute(name) !== text) el.setAttribute(name, text);
    if (name === 'style') refreshDescriptorAttributes(el);
  }

  on(
    el: Element,
    type: string,
    handler: string | ((scope: Scope) => unknown),
    stop: boolean,
    capture = false,
    custom = false,
    mut = false
  ) {
    const holder = this.current();
    if (type === 'longpress' || type === 'longtap') markLongPress(el);
    const invoke = (event: any, native?: Event) => {
      const resolved = typeof handler === 'function' ? handler(holder.scope) : handler;
      if (typeof resolved === 'function') {
        // WXS 事件响应器：在视图层执行 (event, ownerInstance)，返回 false 阻止冒泡
        event.instance = descriptorOf(el, this.instance);
        if (event.touches == null) event.touches = event.detail?.touches;
        if (event.changedTouches == null) event.changedTouches = event.detail?.changedTouches;
        const result = resolved(event, descriptorOf(this.instance?.__el ?? el, this.instance));
        if (result === false) {
          native?.stopPropagation();
          native?.preventDefault();
        }
        return result;
      }
      if (native) flushDescriptorCalls();
      const fn = typeof resolved === 'string' ? this.instance?.[resolved] : null;
      return callCallback(this.instance, fn, [event]);
    };
    holder.onDispose(bindComponentEvent(el, type, { owner: this.instance, capture, stop, mut, invoke }));
    const eventName = nativeEventName(type, el);
    // catchtouchmove 需要在原生 touchmove 上 preventDefault，先登记到手势层
    if (stop && type.startsWith('touch')) markCatch(el, type);
    const listen = (event: any) => {
      if (type === 'tap' && event.type === 'click' && customTapSurfaces.has(event.target)) return;
      if (capture && !allowsNativeEventCapture(event)) return;
      if (capture && forwardVirtualCapture(event, el)) return;
      if (mut && !handleMutEvent(event)) return;
      if (stop) event.stopPropagation();
      // 输入类事件补上小程序约定的 detail.value（原生 UIEvent 的 detail 只读）
      if (!event.detail && (type === 'input' || type === 'change') && 'value' in event.target) {
        const el = event.target as HTMLInputElement;
        const detail: Record<string, unknown> = { value: el.value, cursor: el.selectionStart ?? el.value.length };
        try {
          Object.defineProperty(event, 'detail', { value: detail, configurable: true });
        } catch {
          /* 只读就算了，业务代码仍能读 target.value */
        }
      }
      const result = invoke(miniEvent(event, el, type, this.instance), event);
      if (type === 'input' && event.target === el && typeof result === 'string') setEventResult(event, result);
    };
    el.addEventListener(eventName, listen, capture);
    if (custom && eventName !== type) el.addEventListener(type, listen, capture);
    holder.onDispose(() => {
      el.removeEventListener(eventName, listen, capture);
      if (custom && eventName !== type) el.removeEventListener(type, listen, capture);
    });
  }

  /**
   * `model:value="{{field}}"`（原生组件）：属性照常下发，用户输入再写回数据。
   * 官方只支持单一数据字段，复杂表达式没有可回写的路径。
   */
  private writeModel(path: string[], value: unknown) {
    if (this.instance?.setData) this.instance.setData({ [path[0]]: value });
    else this.store.setByPath(path, value);
  }

  model(el: Element, name: string, spec: PropSpec) {
    const holder = this.current();
    const path = spec.model ? [spec.model] : [];
    if (spec.deps.length) {
      this.store.register(
        spec.deps.map(dep => this.absolute(dep)),
        () => this.attribute(el, name, spec.get(holder.scope)),
        holder,
        !spec.external
      );
    }
    this.attribute(el, name, spec.get(holder.scope));

    if (!path.length) return;
    const write = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      const value = detail && 'value' in detail ? detail.value : (el as any).value;
      this.writeModel(path, value);
    };
    // input 覆盖 input / textarea，change 覆盖 picker / slider / switch / checkbox
    el.addEventListener('input', write);
    el.addEventListener('change', write);
    holder.onDispose(() => {
      el.removeEventListener('input', write);
      el.removeEventListener('change', write);
    });
  }

  /**
   * `change:<prop>="{{module.fn}}"`：属性值首次渲染及变更时调用 WXS 函数
   * `(newVal, oldVal, ownerInstance, instance)`。
   */
  change(el: Element, name: string, spec: PropSpec, handler: (scope: Scope) => unknown) {
    const holder = this.current();
    const owner = descriptorOf(this.instance?.__el ?? el, this.instance);
    const target = descriptorOf(el, this.instance);
    let last: unknown;
    let started = false;
    const queue: Array<[unknown, unknown]> = [];

    const deliver = (value: unknown, previous: unknown) => {
      const fn = handler(holder.scope);
      if (typeof fn !== 'function') return;
      try {
        fn(value, previous, owner, target);
      } catch (error) {
        this.context.reportError?.(error);
      }
    };

    const capture = () => {
      if (!started) return;
      const value = spec.get(holder.scope);
      const isObj = value !== null && typeof value === 'object';
      if (!isObj && Object.is(value, last)) return;
      if (isObj && equalData(value, last)) return;
      const snap = isObj ? cloneData(value) : value;
      const previous = last;
      last = snap;
      queue.push([snap, previous]);
    };

    const run = () => {
      if (queue.length) {
        const items = queue.splice(0, queue.length);
        for (const [value, previous] of items) deliver(value, previous);
      }
      const value = spec.get(holder.scope);
      const isObj = value !== null && typeof value === 'object';
      if (started && (!isObj ? Object.is(value, last) : equalData(value, last))) return;
      const snap = isObj ? cloneData(value) : value;
      const previous = started ? last : undefined;
      started = true;
      last = snap;
      deliver(snap, previous);
    };

    this.store.onCommit(capture, holder);
    this.store.register(spec.deps.length ? spec.deps.map(dep => this.absolute(dep)) : [[]], run, holder, !spec.external);
    // 首次调用要等整棵模板建完：#flag / .wxs-chip 这类后续兄弟节点此时才存在
    this.store.afterFlush(run);
    void name;
  }

  component(
    el: Element,
    id: string,
    specs: Record<string, PropSpec>,
    events: Record<string, string>,
    generics: Record<string, string> = {},
    models: Record<string, PropSpec> = {}
  ) {
    const holder = this.current();
    const evaluate = () => {
      const props: Record<string, unknown> = {};
      for (const name of Object.keys(specs)) props[name] = specs[name].get(holder.scope);
      return props;
    };

    const resolve = (id: string) => (id.startsWith('@generic:') ? this.instance.__generics?.[id.slice(9)] : id);
    id = resolve(id);
    if (!id) return;
    (el as any).__wxGenerics = Object.fromEntries(Object.entries(generics).map(([name, id]) => [name, resolve(id)]));

    // model:<prop>：子组件 setData 该属性时回写到父级数据路径
    const writers: Record<string, (value: unknown) => void> = {};
    for (const [prop, spec] of Object.entries(models)) {
      const path = spec.model ? [spec.model] : [];
      if (!path.length) continue;
      writers[prop] = value => this.writeModel(path, value);
    }

    const handle = this.context.mount(el, id, this.instance, events, evaluate(), { models: writers });
    holder.onDispose(() => handle.dispose());

    const deps = Object.keys(specs).flatMap(name => specs[name].deps.map(dep => this.absolute(dep)));
    if (deps.length) this.store.register(deps, () => handle.setProps(evaluate()), holder);
  }

  appendComponent(parent: RenderParent, host: Element) {
    appendComponent(parent, host);
    refreshVirtualEvents();
  }

  cond(parent: RenderParent, branches: CondBranch[]) {
    const anchor = document.createComment('if');
    parent.appendChild(anchor);

    let holder: Holder | null = null;
    let nodes: RenderRange[] = [];
    let currentIndex = -1;

    const owner = this.current();
    const paint = () => {
      const scope = owner.scope;
      let index = -1;
      for (let i = 0; i < branches.length; i++) {
        if (branches[i].test(scope)) {
          index = i;
          break;
        }
      }
      if (index === currentIndex) return;
      currentIndex = index;

      if (holder) holder.dispose();
      for (const node of nodes) node.remove();
      nodes = [];
      holder = null;
      if (index < 0) return;

      const box = this.range(parent);
      const childHolder = this.store.holder(scope, owner);
      this.holders.push(childHolder);
      branches[index].build(box);
      this.holders.pop();

      box.move(parent, anchor);
      this.projections.get(parent)?.refresh();
      nodes = [box];
      holder = childHolder;
    };

    const deps = branches.flatMap(branch => branch.deps.map(dep => this.absolute(dep)));
    this.store.register(deps.length ? deps : [[]], paint, owner);
    paint();
  }

  /**
   * template：数据变化时整块重建。
   * 模板作用域只能看到 data 传进来的字段，看不到外层的 item / index。
   */
  template(
    parent: RenderParent,
    deps: string[][],
    dataFn: (scope: Scope) => any,
    build: (host: RenderParent, name?: unknown) => void,
    select?: (scope: Scope) => unknown
  ) {
    const owner = this.current();
    const anchor = document.createComment('template');
    parent.appendChild(anchor);
    let holder: Holder | null = null;
    let nodes: RenderRange[] = [];

    const paint = () => {
      holder?.dispose();
      for (const node of nodes) node.remove();
      nodes = [];

      const value = dataFn(owner.scope) ?? {};
      const merged = Object.assign(Object.create(null), value);
      const scope: Scope = {
        get data() {
          return merged;
        },
        wxs: this.wxs,
        templates: owner.scope.templates
      };

      const child = this.store.holder(scope, owner);
      const box = this.range(parent);
      this.holders.push(child);
      build(box, select?.(owner.scope));
      this.holders.pop();

      box.move(parent, anchor);
      this.projections.get(parent)?.refresh();
      nodes = [box];
      holder = child;
    };

    this.store.register(deps.length ? deps.map(dep => this.absolute(dep)) : [[]], paint, owner);
    paint();
  }

  list(parent: RenderParent, deps: string[][], options: ListOptions) {
    const anchor = document.createComment('for');
    parent.appendChild(anchor);

    const dep = deps[0] ?? [];
    const itemName = options.item ?? 'item';
    const indexName = options.index ?? 'index';
    const abs = this.absolute(options.path ?? dep);
    const keyFn = (item: any, index: any) => options.key?.(item, index) ?? index;
    const owner = this.current();
    // 复合表达式不是可按下标寻址的数据路径，依赖变化时重新求值。
    const direct = options.path !== null;
    if (direct) owner.onDispose(this.store.setKeyed(abs, keyFn));

    let records: ItemRecord[] = [];
    /** 上一轮对账后的键序列；键没变时下一轮可以跳过增删与重排 */
    let lastKeys: string[] | null = null;
    let lastKeysUnique = false;

    const createRecord = (item: any, index: number | string, key: string): ItemRecord => {
      const el = this.range(parent);
      const scope: Scope = Object.create(owner.scope);
      scope[itemName] = item;
      scope[indexName] = index;
      const locals = new Map(this.locals.get(owner.scope));
      locals.set(itemName, abs.concat([KEY_MARK + key]));
      locals.set(indexName, abs.concat([KEY_MARK + key]));
      this.locals.set(scope, locals);
      const holder = this.store.holder(scope, owner);

      this.holders.push(holder);
      options.create(el);
      this.holders.pop();

      return { key, item, index, el, holder };
    };

    const diff = () => {
      const value = options.get(owner.scope);
      const items: any[] = [];
      const indices: Array<number | string> = [];
      const nextKeys: string[] = [];
      if (Array.isArray(value)) {
        for (let index = 0; index < value.length; index++) {
          const item = value[index];
          items.push(item);
          indices.push(index);
          nextKeys.push(String(keyFn(item, index)));
        }
      } else if (value && typeof value === 'object') {
        for (const [index, item] of Object.entries(value)) {
          items.push(item);
          indices.push(index);
          nextKeys.push(String(keyFn(item, index)));
        }
      }

      // 键与顺序都没变、且上一轮键唯一、且没有节点被摘走时，完整流程的结果是
      // 「零增删、零移动」，只需要刷新引用变了的项。
      if (direct && lastKeys && lastKeysUnique && lastKeys.length === nextKeys.length) {
        let settled = true;
        for (let i = 0; i < nextKeys.length; i++) {
          if (lastKeys[i] !== nextKeys[i] || !records[i].el.parentNode) {
            settled = false;
            break;
          }
        }
        if (settled) {
          for (let i = 0; i < nextKeys.length; i++) {
            const record = records[i];
            const item = items[i];
            const index = indices[i];
            if (record.item !== item || record.index !== index) {
              const unchanged = record.index === index && equalData(record.item, item);
              record.item = item;
              record.index = index;
              const scope = record.holder.scope;
              scope[itemName] = item;
              scope[indexName] = index;
              if (!unchanged) record.holder.refresh();
            }
          }
          this.projections.get(parent)?.refresh();
          return;
        }
      }

      const byKey = new Map<string, ItemRecord>();
      for (const record of records) byKey.set(record.key, record);

      const next: ItemRecord[] = [];
      const alive = new Set(nextKeys);

      for (const record of records) {
        if (!alive.has(record.key)) {
          record.holder.dispose();
          record.el.remove();
        }
      }

      for (let i = 0; i < nextKeys.length; i++) {
        const key = nextKeys[i];
        const index = indices[i];
        const item = items[i];
        let record = byKey.get(key);

        if (!record) {
          record = createRecord(item, index, key);
        } else if (record.item !== item || record.index !== index || !direct) {
          // 内容没变（数组整体 setData 会给每一项换新引用）时不必重跑绑定
          const unchanged = direct && record.index === index && equalData(record.item, item);
          record.item = item;
          record.index = index;
          const scope = record.holder.scope;
          scope[itemName] = item;
          scope[indexName] = index;
          if (!unchanged) record.holder.refresh();
        }

        next.push(record);
        if (!record.el.parentNode) record.el.move(parent, anchor);
      }

      // 重排：从前往后保证「当前项紧跟在上一项之后」，只有真正错位的节点才移动。
      // 倒序遍历会把末尾被顶开的项全部挪一遍，moved 生命周期就会多触发。
      // 游标取「仍在容器里的最靠前的旧项」，直接按文档顺序扫容器即可，不必逐项比较位置。
      const container = parent instanceof RenderRange ? parent.end.parentNode : parent;
      const starts = new Set<Node>();
      for (const record of records) starts.add(record.el.start);
      let cursor: Node = anchor;
      for (let node = container?.firstChild ?? null; node; node = node.nextSibling) {
        if (starts.has(node)) {
          cursor = node;
          break;
        }
      }
      const moved: Element[] = [];
      for (const record of next) {
        const el = record.el;
        if (el.start !== cursor) {
          el.move(parent, cursor);
          moved.push(...el.elements());
        }
        cursor = el.end.nextSibling ?? anchor;
      }

      records = next;
      lastKeys = nextKeys;
      lastKeysUnique = alive.size === nextKeys.length;
      this.projections.get(parent)?.refresh();
      notifyComponentMoves(moved);
    };

    this.store.register(deps.length ? deps.map(dep => this.absolute(dep)) : [[]], diff, owner, !direct);
    diff();
  }
}
