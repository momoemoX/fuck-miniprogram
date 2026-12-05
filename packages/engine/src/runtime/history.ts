/**
 * 页面栈 ↔ 浏览器 history。
 *
 * URL 用 hash（`#/pages/x/index?a=1`，file:// 打开的产物也能用），`history.state` 记录完整页面栈。
 * 同步按快照比较而不是按路由类型：每次路由结束后拿运行时的栈和当前条目的 state 对比，
 * 页面变少就让浏览器真的后退，变多就逐层 push，其余替换当前条目。浏览器后退 / 前进（popstate）
 * 反过来把运行时的栈对齐到目标条目；对齐期间不写 history，所以两边不会互相触发。
 */

export interface HistoryEntry {
  route: string;
  query: Record<string, string>;
  /** 页面实例的身份：同名页面重新打开是另一个实例，不能当成同一层 */
  key: string;
}

export interface HistoryHost {
  /** 当前页面栈，栈底在前 */
  pages(): Array<{ route: string; query: Record<string, string>; instance: object }>;
  /** 运行时的导航；目标在未加载的分包里时返回 Promise */
  open(url: string, mode: 'navigate' | 'reLaunch' | 'switchTab'): boolean | Promise<boolean>;
  back(delta: number): void;
  isTab(route: string): boolean;
}

interface StoredState {
  /** 写入这条记录的文档；刷新后旧文档的条目要整页加载，不能当作同文档后退的目标 */
  doc: string;
  /** 本文档里，当前条目身后还有几条依次是当前栈前缀的条目 */
  depth: number;
  stack: HistoryEntry[];
}

const MARK = '__fmp_history__';
/** 与 navigateTo 的 webview 上限一致 */
const MAX_PAGES = 10;
/** history.go 之后等 popstate 的上限；越界的 go 不会有事件 */
const GO_TIMEOUT = 1000;

const documentId = Math.random().toString(36).slice(2);
let keySequence = 0;

function newKey() {
  return `${documentId}-${++keySequence}`;
}

function readState(state: any): StoredState | null {
  const value = state?.[MARK];
  if (!value || !Array.isArray(value.stack) || !value.stack.length) return null;
  return value as StoredState;
}

function parseHash(hash: string): { route: string; query: Record<string, string> } | null {
  if (!hash.startsWith('#/')) return null;
  const raw = hash.slice(2);
  const at = raw.indexOf('?');
  let route = at < 0 ? raw : raw.slice(0, at);
  try {
    route = decodeURIComponent(route);
  } catch {
    /* 非法转义按原样使用 */
  }
  route = route.replace(/^\/+/, '').replace(/\.html$/, '');
  if (!route) return null;
  const query: Record<string, string> = {};
  if (at >= 0) {
    // 与运行时的 parseUrl 一致：查询值原样保留，不再解码
    for (const pair of raw.slice(at + 1).split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      query[eq < 0 ? pair : pair.slice(0, eq)] = eq < 0 ? '' : pair.slice(eq + 1);
    }
  }
  return { route, query };
}

export function entryUrl(entry: { route: string; query: Record<string, string> }) {
  const query = Object.entries(entry.query)
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
  return `/${entry.route}${query ? `?${query}` : ''}`;
}

/**
 * 刷新恢复按官方 `restartStrategy: homePageAndLatestPage`：先打开首页，再打开最近页。
 * 最近页就是首页时只留一层；最近页是 tab 页时无法 navigateTo，直接以它为唯一页面。
 */
function homeAndLatest(latest: HistoryEntry, home: string, isTab: (route: string) => boolean): HistoryEntry[] {
  const homeEntry = parseHash(`#/${home.replace(/^\/+/, '')}`);
  if (!homeEntry || homeEntry.route === latest.route || isTab(latest.route)) return [latest];
  return [{ ...homeEntry, key: newKey() }, latest];
}

function baseUrl() {
  return location.href.split('#')[0];
}

/** restartMiniProgram：去掉当前条目的页面栈记录和 hash，重启后从入口冷启动 */
export function clearHistoryRecord() {
  if (!readState(history.state) && !parseHash(location.hash)) return;
  try {
    history.replaceState(null, '', baseUrl());
  } catch {
    /* 浏览器拒绝时保持原状 */
  }
}

export class BrowserHistory {
  private readonly keys = new WeakMap<object, string>();
  /** 启动时的栈：没有 hash、没有 state 的原始条目代表它 */
  private launch: HistoryEntry[] | null = null;
  private pendingGo: ReturnType<typeof setTimeout> | null = null;
  private scheduled = false;
  /** 启动 / 恢复 / 对齐期间不写 history，结束后统一同步一次 */
  private busy = true;
  private queued: HistoryEntry[] | null = null;
  private disabled = false;
  /** 配置的首页（入口页）：刷新恢复和跨文档重建都以它为底 */
  private home = '';
  private readonly onPopState = (event: PopStateEvent) => this.popState(event.state);

  constructor(private readonly host: HistoryHost) {
    window.addEventListener('popstate', this.onPopState);
  }

  dispose() {
    this.disabled = true;
    window.removeEventListener('popstate', this.onPopState);
    if (this.pendingGo) clearTimeout(this.pendingGo);
    this.pendingGo = null;
  }

  /**
   * 启动时要打开的页面：
   * - 刷新（有 history.state）：首页 + 最近页，被覆盖的中间页不恢复；
   * - 分享链接（只有 URL hash）：以该页面为入口直接打开；
   * - 都没有：返回 null，按配置的入口启动。
   */
  plan(home: string): HistoryEntry[] | null {
    this.home = home;
    const stored = readState(history.state);
    const hash = parseHash(location.hash);
    if (stored && (!hash || stored.stack[stored.stack.length - 1].route === hash.route)) {
      return homeAndLatest(stored.stack[stored.stack.length - 1], home, this.host.isTab);
    }
    return hash ? [{ ...hash, key: newKey() }] : null;
  }

  /**
   * 打开 plan 里的页面：第一层 reLaunch，其余 navigateTo（刷新时即首页 → 最近页）。
   * 第一层页面不存在时运行时已经派发 onPageNotFound；回调里没有同步重定向就回到配置的入口页。
   * 最近页打不开（例如页面已从配置里删除）时停在首页，URL 随后按实际页面栈改写。
   */
  async restore(plan: HistoryEntry[], fallback: string) {
    try {
      const [first, ...rest] = plan;
      if (await this.attempt(entryUrl(first), 'reLaunch')) {
        this.adopt(first);
        for (const entry of rest) if (!(await this.forward(entry))) break;
      } else if (!this.host.pages().length) {
        await this.attempt(fallback, 'reLaunch');
      }
    } finally {
      this.launched();
    }
  }

  /** 启动导航完成：开始跟随路由同步 */
  launched() {
    this.launch = this.entries();
    this.busy = false;
    this.sync();
  }

  /** 路由结束后调用；同一轮任务里的多次路由合并成一次同步 */
  schedule() {
    if (this.disabled || this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.sync();
    });
  }

  private entries(): HistoryEntry[] {
    return this.host.pages().map(page => {
      let key = this.keys.get(page.instance);
      if (!key) {
        key = newKey();
        this.keys.set(page.instance, key);
      }
      return { route: page.route, query: { ...page.query }, key };
    });
  }

  private adopt(entry: HistoryEntry) {
    const pages = this.host.pages();
    const top = pages[pages.length - 1];
    if (top && top.route === entry.route) this.keys.set(top.instance, entry.key);
  }

  private async attempt(url: string, mode: 'navigate' | 'reLaunch' | 'switchTab') {
    try {
      return (await this.host.open(url, mode)) !== false;
    } catch {
      return false;
    }
  }

  private async forward(entry: HistoryEntry) {
    if (this.host.pages().length >= MAX_PAGES) return false;
    const ok = await this.attempt(entryUrl(entry), 'navigate');
    if (ok) this.adopt(entry);
    return ok;
  }

  private current(): StoredState | null {
    const stored = readState(history.state);
    if (stored) return stored;
    if (!parseHash(location.hash) && this.launch?.length) return { doc: documentId, depth: 0, stack: this.launch };
    return null;
  }

  private sync() {
    if (this.disabled || this.busy || this.pendingGo) return;
    const next = this.entries();
    if (!next.length) return;
    const current = this.current();
    const stack = current?.stack ?? [];
    const depth = current && current.doc === documentId ? current.depth : 0;
    // 身后的条目正是当前栈的前缀：页面变少就真的后退，浏览器后退键才和页面栈对得上
    const shrink = Math.min(stack.length - next.length, depth);
    if (shrink > 0) {
      this.go(-shrink);
      return;
    }
    const base = Math.max(1, Math.min(stack.length, next.length));
    const prefix = next.slice(0, base);
    const same = stack.length === base && prefix.every((entry, i) => entry.key === stack[i].key);
    if (!same && !this.write('replace', prefix, depth)) return;
    for (let length = base + 1; length <= next.length; length++) {
      if (!this.write('push', next.slice(0, length), depth + length - base)) return;
    }
  }

  private write(kind: 'push' | 'replace', stack: HistoryEntry[], depth: number) {
    const top = stack[stack.length - 1];
    const state = { [MARK]: { doc: documentId, depth, stack } satisfies StoredState };
    try {
      if (kind === 'push') history.pushState(state, '', `${baseUrl()}#${entryUrl(top)}`);
      else history.replaceState(state, '', `${baseUrl()}#${entryUrl(top)}`);
    } catch (error) {
      return this.disable(error);
    }
    // 浏览器节流 history 调用时会静默丢弃；之后的后退判断依赖 state，丢了就停止同步
    const written = readState(history.state);
    if (written?.depth !== depth || written.stack[written.stack.length - 1]?.key !== top.key) return this.disable('history 写入被丢弃');
    return true;
  }

  private disable(reason: unknown): false {
    console.warn('[fmp-engine] 停止同步浏览器 history', reason);
    this.dispose();
    return false;
  }

  private go(delta: number) {
    this.pendingGo = setTimeout(() => {
      this.pendingGo = null;
      this.sync();
    }, GO_TIMEOUT);
    history.go(delta);
  }

  private popState(state: any) {
    if (this.disabled) return;
    if (this.pendingGo) {
      // 自己发起的后退落地：按落到的条目再对一次，补上替换 / push
      clearTimeout(this.pendingGo);
      this.pendingGo = null;
      this.sync();
      return;
    }
    let target = readState(state)?.stack ?? null;
    if (!target) {
      const hash = parseHash(location.hash);
      target = hash ? [{ ...hash, key: newKey() }] : this.launch;
    }
    if (target?.length) void this.reconcile(target.length > MAX_PAGES ? target.slice(-MAX_PAGES) : target);
  }

  /**
   * 浏览器后退 / 前进：目标是当前栈的前缀 → navigateBack(delta)；当前栈是目标的前缀 → 逐层重新进入；
   * 没有共同的栈底（刷新前的旧条目、reLaunch / switchTab 之前的条目）→ 与刷新恢复一致，只重建
   * 首页 + 目标的最近页，tab 页走 switchTab 以复用缓存。
   */
  private async reconcile(target: HistoryEntry[]) {
    if (this.busy) {
      this.queued = target;
      return;
    }
    this.busy = true;
    try {
      const current = this.entries();
      let common = 0;
      while (common < current.length && common < target.length && current[common].key === target[common].key) common++;
      if (common === 0) {
        target = homeAndLatest(target[target.length - 1], this.home || entryUrl(target[0]), this.host.isTab);
        const [first] = target;
        if (!(await this.attempt(entryUrl(first), this.host.isTab(first.route) ? 'switchTab' : 'reLaunch'))) return;
        this.adopt(first);
        common = 1;
      } else if (common < current.length) {
        this.host.back(current.length - common);
      }
      for (const entry of target.slice(common)) if (!(await this.forward(entry))) break;
    } finally {
      this.busy = false;
      const queued = this.queued;
      this.queued = null;
      if (queued) void this.reconcile(queued);
      else this.sync();
    }
  }
}
