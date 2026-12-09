import { eventOwner } from './events';
import { cloneData } from './definition';
import { boundAttribute, hasBoundAttribute } from './attributes';
import { normalizeSize } from './geometry';
import { logicalElements, logicalParent } from './hosts';
import { tryPlatformBridge } from './api/platform-bridge';
import { failMessage } from './api/util';

const elementStates = {
  bound: new WeakSet<Element>(),
  ready: new WeakSet<Element>()
};

function fire(el: Element, type: string, detail: any = {}) {
  el.dispatchEvent(new CustomEvent(type, { detail }));
}

function parseJson(value: string | null, fallback: any) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function boolAttr(el: Element, name: string): boolean {
  const value = el.getAttribute(name);
  return value !== null && value !== 'false';
}

function numberAttr(el: Element, name: string, fallback: number): number {
  const raw = el.getAttribute(name);
  if (raw === null || raw === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function sizeAttr(el: Element, name: string, fallback: number): number {
  return el.hasAttribute(name) || hasBoundAttribute(el, name) ? normalizeSize(boundAttribute(el, name)) : fallback;
}

/* ------------------------------------------------------------- scroll-view */

class WxScrollView extends HTMLElement {
  static get observedAttributes() {
    return [
      'scroll-x',
      'scroll-y',
      'scroll-top',
      'scroll-left',
      'scroll-into-view',
      'scroll-with-animation',
      'refresher-enabled',
      'refresher-threshold',
      'refresher-default-style',
      'refresher-background',
      'refresher-triggered',
      'enhanced',
      'enable-flex',
      'paging-enabled',
      'using-sticky'
    ];
  }

  private lastTop = 0;
  private lastLeft = 0;
  private upperLocked = { x: true, y: true };
  private lowerLocked = { x: false, y: false };
  private bound = false;
  private refresher: HTMLElement | undefined;
  private refresherBody: HTMLElement | undefined;
  private indicator: HTMLElement | undefined;
  private observer: MutationObserver | undefined;
  private pullOrigin: number | null = null;
  private pullDistance = 0;
  private refreshing = false;
  private flags = {
    scrollEnabled: true,
    bounces: true,
    showScrollbar: true,
    pagingEnabled: false,
    fastDeceleration: false,
    decelerationDisabled: false
  };

  connectedCallback() {
    if (this.bound) return;
    this.bound = true;
    this.addEventListener('scroll', () => this.onScroll(), { passive: true });
    this.addEventListener('touchstart', this.onTouchStart, { passive: true });
    this.addEventListener('touchstart', this.onDragStart, { passive: true });
    this.addEventListener('touchmove', this.onDragging, { passive: true });
    this.addEventListener('touchend', this.onDragEnd, { passive: true });
    this.addEventListener('touchcancel', this.onDragEnd, { passive: true });
    // passive:false：下拉刷新要自己接管这次滑动，不能让浏览器继续滚动
    this.addEventListener('touchmove', this.onTouchMove, { passive: false });
    this.addEventListener('touchend', this.onTouchEnd, { passive: true });
    this.addEventListener('touchcancel', this.onTouchEnd, { passive: true });
    // 桌面预览用鼠标拖拽模拟触摸下拉（原生 touch 序列只在触摸输入时产生）
    this.addEventListener('pointerdown', this.onMousePullStart, { passive: true });
    this.addEventListener('pointermove', this.onMousePullMove, { passive: true });
    this.addEventListener('pointerup', this.onMousePullEnd, { passive: true });
    this.addEventListener('pointercancel', this.onMousePullEnd, { passive: true });
    this.observer = new MutationObserver(() => {
      this.syncRefresher();
    });
    this.observer.observe(this, { childList: true });
    this.syncRefresher();
    if (boolAttr(this, 'refresher-triggered')) this.enterRefreshing(0);
    queueMicrotask(() => this.applyScrollPosition());
  }

  disconnectedCallback() {
    this.observer?.disconnect();
    this.observer = undefined;
  }

  attributeChangedCallback(name: string, _old: string | null, value: string | null) {
    if (name === 'scroll-into-view' && value) {
      const target = this.querySelector(`#${CSS.escape(value)}`) as HTMLElement | null;
      if (target) {
        const smooth = boolAttr(this, 'scroll-with-animation');
        // offsetTop 相对 offsetParent，scroll-view 是 static 时会含自身页面偏移；用 rect 差换算内容坐标
        const rect = this.getBoundingClientRect();
        const box = target.getBoundingClientRect();
        this.scrollTo({
          top: box.top - rect.top + this.scrollTop,
          left: box.left - rect.left + this.scrollLeft,
          behavior: smooth ? 'smooth' : 'auto'
        });
      }
      return;
    }
    if (name === 'scroll-top' || name === 'scroll-left') {
      queueMicrotask(() => this.applyScrollPosition(name));
      return;
    }
    if (name === 'refresher-enabled') {
      this.syncRefresher();
      return;
    }
    if (name === 'refresher-triggered') {
      // 官方语义：refresher-triggered 置 false 结束下拉刷新并派发 refresherrestore
      if (boolAttr(this, 'refresher-triggered')) this.enterRefreshing(this.pullDistance);
      else if (this.refreshing) {
        const dy = this.pullDistance;
        this.leaveRefreshing();
        fire(this, 'refresherrestore', { dy });
      }
      return;
    }
    if (name === 'refresher-default-style' || name === 'refresher-background' || name === 'refresher-threshold') {
      this.renderRefresher();
    }
  }

  private applyScrollPosition(attribute?: string) {
    const top = attribute === 'scroll-left' ? NaN : sizeAttr(this, 'scroll-top', NaN);
    const left = attribute === 'scroll-top' ? NaN : sizeAttr(this, 'scroll-left', NaN);
    const smooth = boolAttr(this, 'scroll-with-animation');
    if (Number.isFinite(top) && Math.abs(top - this.scrollTop) > 0.5) {
      this.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
    }
    if (Number.isFinite(left) && Math.abs(left - this.scrollLeft) > 0.5) {
      this.scrollTo({ left, behavior: smooth ? 'smooth' : 'auto' });
    }
  }

  private onScroll() {
    const top = this.scrollTop;
    const left = this.scrollLeft;
    const upper = sizeAttr(this, 'upper-threshold', 50);
    const lower = sizeAttr(this, 'lower-threshold', 50);

    const deltaX = this.lastLeft - left;
    const deltaY = this.lastTop - top;
    if (!deltaX && !deltaY) return;
    this.lastTop = top;
    this.lastLeft = left;
    fire(this, 'fmp-scroll', {
      scrollTop: top,
      scrollLeft: left,
      scrollHeight: this.scrollHeight,
      scrollWidth: this.scrollWidth,
      deltaX,
      deltaY
    });

    for (const axis of ['x', 'y'] as const) {
      const delta = axis === 'x' ? deltaX : deltaY;
      if (!delta || !boolAttr(this, `scroll-${axis}`)) continue;
      const position = axis === 'x' ? left : top;
      const remaining = axis === 'x' ? this.scrollWidth - this.clientWidth - left : this.scrollHeight - this.clientHeight - top;
      const atUpper = position <= upper;
      const atLower = remaining <= lower;
      if (atUpper && !this.upperLocked[axis]) fire(this, 'scrolltoupper', { direction: axis === 'x' ? 'left' : 'top' });
      if (atLower && !this.lowerLocked[axis]) fire(this, 'scrolltolower', { direction: axis === 'x' ? 'right' : 'bottom' });
      this.upperLocked[axis] = atUpper;
      this.lowerLocked[axis] = atLower;
    }
  }

  /* ---------------------------------------------------------------- refresher */

  private refresherThreshold() {
    return numberAttr(this, 'refresher-threshold', 45);
  }

  private refresherMaxHeight() {
    return this.refresherThreshold() + 20;
  }

  private syncRefresher() {
    if (!boolAttr(this, 'refresher-enabled')) {
      if (this.refresher) {
        // 自定义 refresher 节点还给宿主，避免随容器一起被移除
        for (const custom of Array.from(this.refresherBody?.querySelectorAll('[slot="refresher"]') ?? [])) {
          this.appendChild(custom);
        }
        this.refresher.remove();
      }
      this.refresher = undefined;
      this.refresherBody = undefined;
      this.indicator = undefined;
      this.pullOrigin = null;
      this.pullDistance = 0;
      this.refreshing = false;
      return;
    }
    if (!this.refresher) {
      const refresher = document.createElement('div');
      refresher.className = 'fmp-scroll-refresher';
      const body = document.createElement('div');
      body.className = 'fmp-scroll-refresher-body';
      refresher.appendChild(body);
      this.insertBefore(refresher, this.firstChild);
      this.refresher = refresher;
      this.refresherBody = body;
    }
    // 自定义下拉刷新控件：直接子节点声明 slot="refresher"
    const custom = Array.from(this.children).find(
      child => child !== this.refresher && child.getAttribute('slot') === 'refresher'
    );
    if (custom && custom.parentElement !== this.refresherBody) this.refresherBody!.appendChild(custom);
    const hasCustom = !!this.refresherBody!.querySelector('[slot="refresher"]');
    if (hasCustom) {
      this.indicator?.remove();
      this.indicator = undefined;
    } else if (!this.indicator) {
      const indicator = document.createElement('div');
      indicator.className = 'fmp-scroll-refresher-indicator';
      this.refresherBody!.appendChild(indicator);
      this.indicator = indicator;
    }
    this.renderRefresher();
  }

  private renderRefresher() {
    if (!this.refresher) return;
    const max = this.refresherMaxHeight();
    this.refresher.style.height = (this.refreshing ? max : Math.min(this.pullDistance, max)) + 'px';
    this.refresher.style.background = this.getAttribute('refresher-background') || 'transparent';
    if (this.indicator) {
      const style = this.getAttribute('refresher-default-style') || 'black';
      this.indicator.style.display = style === 'none' ? 'none' : '';
      this.indicator.style.color = style === 'white' ? '#ffffff' : '#000000';
      this.indicator.classList.toggle('is-refreshing', this.refreshing);
    }
  }

  private enterRefreshing(dy: number) {
    if (this.refreshing) return;
    this.refreshing = true;
    this.pullDistance = dy;
    this.renderRefresher();
  }

  private leaveRefreshing() {
    this.refreshing = false;
    this.pullDistance = 0;
    this.renderRefresher();
  }

  /* enhanced 下的拖动事件：dragstart / dragging / dragend */
  private dragLast?: { time: number; top: number; left: number };
  private dragVelocity = 0;

  private onDragStart = () => {
    if (!boolAttr(this, 'enhanced')) return;
    this.dragVelocity = 0;
    this.dragLast = { time: Date.now(), top: this.scrollTop, left: this.scrollLeft };
    fire(this, 'dragstart', { scrollTop: this.scrollTop, scrollLeft: this.scrollLeft });
  };

  private onDragging = () => {
    if (!boolAttr(this, 'enhanced') || !this.dragLast) return;
    const now = Date.now();
    const elapsed = Math.max(1, now - this.dragLast.time);
    this.dragVelocity = Math.hypot(this.scrollTop - this.dragLast.top, this.scrollLeft - this.dragLast.left) / elapsed;
    this.dragLast = { time: now, top: this.scrollTop, left: this.scrollLeft };
    fire(this, 'dragging', { scrollTop: this.scrollTop, scrollLeft: this.scrollLeft });
  };

  private onDragEnd = () => {
    if (!boolAttr(this, 'enhanced') || !this.dragLast) return;
    this.dragLast = undefined;
    fire(this, 'dragend', { scrollTop: this.scrollTop, scrollLeft: this.scrollLeft, velocity: this.dragVelocity });
  };

  private beginPull(clientY: number) {
    if (!boolAttr(this, 'refresher-enabled') || this.refreshing) return;
    if (this.scrollTop > 0) return;
    this.pullOrigin = clientY;
    this.pullDistance = 0;
  }

  private updatePull(clientY: number) {
    if (this.pullOrigin === null) return;
    const delta = clientY - this.pullOrigin;
    if (delta <= 0 || this.scrollTop > 0) {
      if (this.pullDistance) {
        this.pullDistance = 0;
        this.renderRefresher();
      }
      this.pullOrigin = null;
      return;
    }
    if (delta === this.pullDistance) return;
    this.pullDistance = delta;
    this.renderRefresher();
    fire(this, 'refresherpulling', { dy: delta });
  }

  private commitPull() {
    if (this.pullOrigin === null) return;
    const dy = this.pullDistance;
    this.pullOrigin = null;
    if (!dy) return;
    if (dy >= this.refresherThreshold()) {
      this.enterRefreshing(dy);
      fire(this, 'refresherrefresh', { dy });
    } else {
      this.pullDistance = 0;
      this.renderRefresher();
      fire(this, 'refresherabort', { dy });
    }
  }

  private onTouchStart = (event: TouchEvent) => {
    if (!event.touches.length) return;
    this.beginPull(event.touches[0].clientY);
  };

  private onTouchMove = (event: TouchEvent) => {
    if (this.pullOrigin === null || !event.touches.length) return;
    // 下拉全程接管触摸滑动，阻止浏览器原生滚动
    if (event.touches[0].clientY > this.pullOrigin && this.scrollTop === 0) event.preventDefault();
    this.updatePull(event.touches[0].clientY);
  };

  private onTouchEnd = () => this.commitPull();

  private onMousePullStart = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    // 文本框里按下是选择文本，不当作下拉
    if ((event.target as Element | null)?.closest('input, textarea, select, [contenteditable]')) return;
    // 不捕获指针：捕获会把随后的 click 重定向到容器，内部按钮的 tap 会全部丢失
    this.beginPull(event.clientY);
  };

  private onMousePullMove = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' || this.pullOrigin === null) return;
    if (!(event.buttons & 1)) {
      // 拖拽在元素外松开时补一次收尾
      this.commitPull();
      return;
    }
    this.updatePull(event.clientY);
  };

  private onMousePullEnd = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    this.commitPull();
  };

  /* ------------------------------------------------------- ScrollViewContext */

  get scrollEnabled() {
    return this.flags.scrollEnabled;
  }
  set scrollEnabled(value: boolean) {
    this.flags.scrollEnabled = !!value;
    this.style.overflow = value ? '' : 'hidden';
  }

  get bounces() {
    return this.flags.bounces;
  }
  set bounces(value: boolean) {
    this.flags.bounces = !!value;
  }

  get showScrollbar() {
    return this.flags.showScrollbar;
  }
  set showScrollbar(value: boolean) {
    this.flags.showScrollbar = !!value;
  }

  get pagingEnabled() {
    return this.flags.pagingEnabled;
  }
  set pagingEnabled(value: boolean) {
    this.flags.pagingEnabled = !!value;
  }

  get fastDeceleration() {
    return this.flags.fastDeceleration;
  }
  set fastDeceleration(value: boolean) {
    this.flags.fastDeceleration = !!value;
  }

  get decelerationDisabled() {
    return this.flags.decelerationDisabled;
  }
  set decelerationDisabled(value: boolean) {
    this.flags.decelerationDisabled = !!value;
  }

  /** ScrollViewContext.triggerRefresh：进入下拉刷新状态；官方浏览器宿主实测不派发 bind 事件 */
  triggerRefresh(options: any = {}) {
    if (!boolAttr(this, 'refresher-enabled')) return;
    this.syncRefresher();
    const duration = Number(options?.duration ?? 300);
    if (this.refresher && Number.isFinite(duration)) {
      this.refresher.style.transition = `height ${duration}ms ease`;
      queueMicrotask(() => {
        if (this.refresher) this.refresher.style.transition = '';
      });
    }
    this.enterRefreshing(this.pullDistance || this.refresherThreshold());
  }

  /** ScrollViewContext.closeRefresh：结束下拉刷新；官方浏览器宿主实测不派发 bind 事件 */
  closeRefresh() {
    if (!this.refreshing) return;
    this.leaveRefreshing();
  }

  /** ScrollViewContext */
  scrollTo(options: any = {}) {
    const top = options.scrollTop ?? options.top;
    const left = options.scrollLeft ?? options.left;
    const smooth = options.animated ?? options.behavior === 'smooth';
    super.scrollTo({
      ...(top === undefined ? {} : { top: Number(top) }),
      ...(left === undefined ? {} : { left: Number(left) }),
      behavior: smooth ? 'smooth' : 'auto'
    });
    options.success?.({ errMsg: 'scrollTo:ok' });
    options.complete?.({ errMsg: 'scrollTo:ok' });
  }

  scrollIntoView(id?: string | boolean | ScrollIntoViewOptions, options: any = {}) {
    if (typeof id !== 'string') return super.scrollIntoView(id);
    const target = this.querySelector(`#${CSS.escape(id)}`) as HTMLElement | null;
    if (target) {
      const rect = this.getBoundingClientRect();
      const box = target.getBoundingClientRect();
      this.scrollTo({ top: box.top - rect.top + this.scrollTop, left: box.left - rect.left + this.scrollLeft, animated: options.animated });
    }
  }
}

/* ---------------------------------------------------------------- button */

class WxButton extends HTMLElement {
  private bound = false;

  connectedCallback() {
    if (this.bound) return;
    this.bound = true;
    this.setAttribute('role', 'button');
    this.addEventListener(
      'click',
      event => {
        if (boolAttr(this, 'disabled') || this.hasAttribute('loading')) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      true
    );
    this.addEventListener('click', event => this.onClick(event));
  }

  private onClick(event: MouseEvent) {
    if (boolAttr(this, 'disabled') || this.hasAttribute('loading')) {
      event.stopPropagation();
      return;
    }

    const formType = this.getAttribute('form-type');
    if (formType) {
      const form = findForm(this, true) as any;
      if (form) {
        event.stopPropagation();
        if (formType === 'submit') form.submit();
        else if (formType === 'reset') form.reset();
        return;
      }
    }

    const openType = this.getAttribute('open-type');
    if (!openType) return;
    const wx = (globalThis as any).wx;
    if (!wx) return;

    switch (openType) {
      case 'share': {
        const owner = eventOwner(this);
        const page = owner?.__page ?? owner;
        const handler = page?.onShareAppMessage;
        let shared: any;
        if (typeof handler === 'function') {
          try {
            shared = handler.call(page, { from: 'button', target: this });
          } catch {
            // handler 抛错不应中断默认分享链
            shared = undefined;
          }
        }
        const query = Object.entries(page?.options ?? {})
          .map(([key, value]) => `${key}=${String(value)}`)
          .join('&');
        const defaultPath = `/${page?.route ?? ''}${query ? `?${query}` : ''}`;
        fire(this, 'share', {
          from: 'button',
          target: this,
          title: shared?.title || '',
          path: shared?.path || defaultPath,
          imageUrl: shared?.imageUrl || undefined
        });
        break;
      }
      case 'launchApp': {
        // 官方：open-type=launchApp 时成功派发 launchapp，失败派发 error
        const bridged = tryPlatformBridge('launchApp', { appParameter: this.getAttribute('app-parameter') ?? '' });
        if (bridged) {
          bridged.then(
            res => fire(this, 'launchapp', { errMsg: 'launchApp:ok', ...res }),
            err => fire(this, 'error', { ...(err && typeof err === 'object' ? err : {}), errMsg: failMessage('launchApp', err) })
          );
        } else {
          fire(this, 'error', {
            errMsg: 'launchApp:fail launching an app is only available in WeChat client (inject globalThis.__FMP_PLATFORM__.launchApp)'
          });
        }
        break;
      }
      case 'createLiveActivity': {
        // 官方 bind:createliveactivity：一次性订阅消息下发机制，宿主能力
        const bridged = tryPlatformBridge('createLiveActivity', {});
        if (bridged) {
          bridged.then(
            res => fire(this, 'createliveactivity', { errMsg: 'createLiveActivity:ok', ...res }),
            err => fire(this, 'error', { ...(err && typeof err === 'object' ? err : {}), errMsg: failMessage('createLiveActivity', err) })
          );
        } else {
          fire(this, 'error', {
            errMsg: 'createLiveActivity:fail live activities are only available in WeChat client (inject globalThis.__FMP_PLATFORM__.createLiveActivity)'
          });
        }
        break;
      }
      case 'getUserInfo':
        wx.getUserInfo({
          withCredentials: this.hasAttribute('with-credentials'),
          success: (res: any) => fire(this, 'getuserinfo', res),
          fail: (res: any) => fire(this, 'getuserinfo', res)
        });
        break;
      case 'getPhoneNumber': {
        const bridged = tryPlatformBridge('getPhoneNumber', {});
        if (bridged) {
          bridged.then(
            res => fire(this, 'getphonenumber', { errMsg: 'getPhoneNumber:ok', ...res }),
            err => fire(this, 'getphonenumber', { ...(err && typeof err === 'object' ? err : {}), errMsg: failMessage('getPhoneNumber', err) })
          );
        } else {
          fire(this, 'getphonenumber', {
            errMsg: 'getPhoneNumber:fail phone number authorization is only available in WeChat client (inject globalThis.__FMP_PLATFORM__.getPhoneNumber)'
          });
        }
        break;
      }
      case 'getRealtimePhoneNumber': {
        const bridged = tryPlatformBridge('getRealtimePhoneNumber', {}) ?? tryPlatformBridge('getPhoneNumber', {});
        if (bridged) {
          bridged.then(
            res => fire(this, 'getrealtimephonenumber', { errMsg: 'getRealtimePhoneNumber:ok', ...res }),
            err =>
              fire(this, 'getrealtimephonenumber', {
                ...(err && typeof err === 'object' ? err : {}),
                errMsg: failMessage('getRealtimePhoneNumber', err)
              })
          );
        } else {
          fire(this, 'getrealtimephonenumber', {
            errMsg:
              'getRealtimePhoneNumber:fail realtime phone number authorization is only available in WeChat client (inject globalThis.__FMP_PLATFORM__.getRealtimePhoneNumber)'
          });
        }
        break;
      }
      case 'contact': {
        const bridged = tryPlatformBridge('openCustomerServiceConversation', {});
        if (bridged) {
          bridged.then(
            res => fire(this, 'contact', { errMsg: 'contact:ok', ...res }),
            err => fire(this, 'contact', { ...(err && typeof err === 'object' ? err : {}), errMsg: failMessage('contact', err) })
          );
        } else {
          fire(this, 'contact', {
            errMsg: 'contact:fail customer service conversation is only available in WeChat client (inject globalThis.__FMP_PLATFORM__.openCustomerServiceConversation)'
          });
        }
        break;
      }
      case 'openSetting':
        wx.openSetting({ success: (res: any) => fire(this, 'opensetting', res) });
        break;
      case 'chooseAvatar': {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.onchange = () => {
          const file = input.files?.[0];
          if (!file) return;
          fire(this, 'chooseavatar', { avatarUrl: URL.createObjectURL(file) });
        };
        input.click();
        break;
      }
      case 'feedback':
        fire(this, 'feedback', {});
        break;
      case 'agreePrivacy':
      case 'agreePrivacyAuthorization':
        fire(this, 'agreeprivacyauthorization', { errMsg: 'agreePrivacyAuthorization:ok' });
        break;
      default:
        fire(this, openType, {});
    }
  }
}

/* ------------------------------------------------------------------ form */

const FORM_CONTROLS = 'fmp-input, fmp-textarea, fmp-switch, fmp-slider, fmp-checkbox-group, fmp-radio-group, fmp-picker, fmp-editor';

function findForm(el: Element, button = false): Element | null {
  for (let form = logicalParent(el); form; form = logicalParent(form)) {
    if (form.tagName !== 'FMP-FORM') continue;
    const target = eventOwner(form);
    let owner = eventOwner(el);
    while (owner && owner !== target) {
      if (!owner.hasBehavior?.('wx://form-field-group') && !(button && owner.hasBehavior?.('wx://form-field-button'))) break;
      owner = owner.__owner;
    }
    if (owner === target) return form;
  }
  return null;
}

function formFields(form: Element) {
  return logicalElements(form).filter(
    el => (el.matches(FORM_CONTROLS) || (el as any).__wxComponent?.hasBehavior('wx://form-field')) && findForm(el) === form
  );
}

function fieldName(el: Element) {
  const component = (el as any).__wxComponent;
  return component?.hasBehavior('wx://form-field') ? component.data.name : el.getAttribute('name');
}

function readValue(el: any): any {
  if (el.__wxComponent?.hasBehavior('wx://form-field')) return cloneData(el.__wxComponent.data.value);
  if (el.tagName === 'FMP-CHECKBOX-GROUP') return el.__value?.() ?? [];
  if (el.tagName === 'FMP-RADIO-GROUP') return el.__value?.() ?? '';
  if (el.tagName === 'FMP-SWITCH') return boolAttr(el, 'checked');
  if (el.tagName === 'FMP-SLIDER') return numberAttr(el, 'value', 0);
  if (el.tagName === 'FMP-PICKER') return el.__value?.() ?? el.getAttribute('value') ?? '';
  if (el.tagName === 'FMP-INPUT' || el.tagName === 'FMP-TEXTAREA' || el.tagName === 'FMP-EDITOR') {
    const inner = el.querySelector('input, textarea, [contenteditable]') as HTMLInputElement | null;
    return inner?.value ?? inner?.textContent ?? '';
  }
  return el.getAttribute('value') ?? '';
}

class WxForm extends HTMLElement {
  private collect(): Record<string, any> {
    const value: Record<string, any> = Object.create(null);
    for (const el of formFields(this)) {
      const name = fieldName(el);
      if (!name) continue;
      value[name] = readValue(el);
    }
    return value;
  }

  submit() {
    fire(this, 'submit', { value: this.collect() });
  }

  reset() {
    for (const el of formFields(this) as any[]) {
      if (!el.matches(FORM_CONTROLS) || eventOwner(el) !== eventOwner(this)) continue;
      if (el.tagName === 'FMP-CHECKBOX-GROUP') el.__setValue?.([]);
      else if (el.tagName === 'FMP-RADIO-GROUP') el.__setValue?.('');
      else if (el.tagName === 'FMP-SWITCH') el.removeAttribute('checked');
      else if (el.tagName === 'FMP-SLIDER') el.setAttribute('value', String(numberAttr(el, 'min', 0)));
      else if (el.tagName === 'FMP-PICKER') el.__reset?.();
      else if (el.tagName === 'FMP-INPUT' || el.tagName === 'FMP-TEXTAREA') el.__reset?.();
      else el.setAttribute('value', '');
    }
    fire(this, 'reset', {});
  }
}

/* ----------------------------------------------------------------- label */

class WxLabel extends HTMLElement {
  connectedCallback() {
    if (elementStates.bound.has(this)) return;
    elementStates.bound.add(this);
    this.addEventListener('click', () => {
      const id = this.getAttribute('for');
      const target = id
        ? (this.getRootNode() as Document | ShadowRoot).querySelector(`#${CSS.escape(id)}`)
        : this.querySelector('fmp-checkbox, fmp-radio, fmp-input, fmp-textarea, fmp-switch, fmp-slider');
      if (!target) return;
      if (target.tagName === 'FMP-CHECKBOX' || target.tagName === 'FMP-RADIO' || target.tagName === 'FMP-SWITCH') {
        (target as any).toggle?.();
      } else {
        const inner = target.querySelector('input, textarea') as HTMLElement | null;
        (inner ?? (target as HTMLElement)).focus?.();
      }
    });
  }
}

/* -------------------------------------------------------------- checkbox */

class WxCheckbox extends HTMLElement {
  connectedCallback() {
    if (elementStates.bound.has(this)) return;
    elementStates.bound.add(this);
    this.setAttribute('role', 'checkbox');
    if (!this.querySelector('.fmp-checkbox__box')) {
      const box = document.createElement('span');
      box.className = 'fmp-checkbox__box';
      this.insertBefore(box, this.firstChild);
    }
    this.sync();
    this.addEventListener('click', event => {
      event.stopPropagation();
      this.toggle();
    });
  }

  static get observedAttributes() {
    return ['checked', 'disabled', 'color'];
  }

  attributeChangedCallback() {
    this.sync();
  }

  private sync() {
    const checked = boolAttr(this, 'checked');
    this.setAttribute('aria-checked', String(checked));
    this.classList.toggle('is-checked', checked);
    this.classList.toggle('is-disabled', boolAttr(this, 'disabled'));
    this.style.setProperty('--fmp-choice-tint', this.getAttribute('color') || (this.tagName === 'FMP-RADIO' ? '#07c160' : '#09bb07'));
  }

  get value(): string {
    return this.getAttribute('value') ?? '';
  }

  get checked(): boolean {
    return boolAttr(this, 'checked');
  }

  toggle() {
    if (boolAttr(this, 'disabled')) return;
    const group = this.closest('fmp-checkbox-group') as any;
    if (group) {
      group.__toggle(this);
      return;
    }
    if (this.checked) this.removeAttribute('checked');
    else this.setAttribute('checked', '');
    fire(this, 'change', { value: this.checked });
  }
}

class WxCheckboxGroup extends HTMLElement {
  connectedCallback() {
    if (elementStates.bound.has(this)) return;
    elementStates.bound.add(this);
    if (this.hasAttribute('value')) this.__setValue(parseJson(this.getAttribute('value'), []));
  }

  static get observedAttributes() {
    return ['value'];
  }

  attributeChangedCallback(name: string, _old: string | null, value: string | null) {
    if (name === 'value') this.__setValue(parseJson(value, []));
  }

  __setValue(value: string[]) {
    const selected = new Set(Array.isArray(value) ? value.map(String) : []);
    for (const child of Array.from(this.querySelectorAll('fmp-checkbox'))) {
      if (child.closest('fmp-checkbox-group') !== this) continue;
      if (selected.has((child as any).value)) child.setAttribute('checked', '');
      else child.removeAttribute('checked');
    }
  }

  __toggle(child: Element) {
    if (boolAttr(child, 'checked')) child.removeAttribute('checked');
    else child.setAttribute('checked', '');
    fire(this, 'change', { value: this.__value() });
  }

  __value(): string[] {
    return Array.from(this.querySelectorAll('fmp-checkbox'))
      .filter(child => child.closest('fmp-checkbox-group') === this && boolAttr(child, 'checked'))
      .map(child => (child as any).value);
  }
}

/* ----------------------------------------------------------------- radio */

class WxRadio extends HTMLElement {
  connectedCallback() {
    if (elementStates.bound.has(this)) return;
    elementStates.bound.add(this);
    this.setAttribute('role', 'radio');
    if (!this.querySelector('.fmp-radio__box')) {
      const box = document.createElement('span');
      box.className = 'fmp-radio__box';
      this.insertBefore(box, this.firstChild);
    }
    this.sync();
    this.addEventListener('click', event => {
      event.stopPropagation();
      this.toggle();
    });
  }

  static get observedAttributes() {
    return ['checked', 'disabled', 'color'];
  }

  attributeChangedCallback() {
    this.sync();
  }

  private sync() {
    const checked = boolAttr(this, 'checked');
    this.setAttribute('aria-checked', String(checked));
    this.classList.toggle('is-checked', checked);
    this.classList.toggle('is-disabled', boolAttr(this, 'disabled'));
    this.style.setProperty('--fmp-choice-tint', this.getAttribute('color') || (this.tagName === 'FMP-RADIO' ? '#07c160' : '#09bb07'));
  }

  get value(): string {
    return this.getAttribute('value') ?? '';
  }

  get checked(): boolean {
    return boolAttr(this, 'checked');
  }

  toggle() {
    if (boolAttr(this, 'disabled') || this.checked) return;
    const group = this.closest('fmp-radio-group') as any;
    if (group) {
      group.__select(this);
      return;
    }
    this.setAttribute('checked', '');
    fire(this, 'change', { value: this.value });
  }
}

class WxRadioGroup extends HTMLElement {
  connectedCallback() {
    if (elementStates.bound.has(this)) return;
    elementStates.bound.add(this);
    if (this.hasAttribute('value')) this.__setValue(this.getAttribute('value') ?? '');
  }

  static get observedAttributes() {
    return ['value'];
  }

  attributeChangedCallback(name: string, _old: string | null, value: string | null) {
    if (name === 'value') this.__setValue(value ?? '');
  }

  __setValue(value: string) {
    const selected = value == null ? '' : String(value);
    let chosen = false;
    for (const child of Array.from(this.querySelectorAll('fmp-radio'))) {
      if (child.closest('fmp-radio-group') !== this) continue;
      if (!chosen && selected && (child as any).value === selected) {
        child.setAttribute('checked', '');
        chosen = true;
      } else child.removeAttribute('checked');
    }
  }

  __select(selected: Element) {
    for (const child of Array.from(this.querySelectorAll('fmp-radio'))) {
      if (child.closest('fmp-radio-group') !== this) continue;
      if (child === selected) child.setAttribute('checked', '');
      else child.removeAttribute('checked');
    }
    fire(this, 'change', { value: this.__value() });
  }

  __value(): string {
    const child = Array.from(this.querySelectorAll('fmp-radio')).find(
      child => child.closest('fmp-radio-group') === this && boolAttr(child, 'checked')
    );
    return (child as any)?.value ?? '';
  }
}

/* ------------------------------------------------------------------ icon */

const ICONS: Record<string, string> = {
  success:
    '<circle cx="12" cy="12" r="10" fill="currentColor"/><path d="m7 12 3.3 3.3 6.7-6.7" fill="none" stroke="#fff" stroke-width="1.6"/>',
  success_no_circle:
    '<path d="m3 12 6 6L21 6" fill="none" stroke="currentColor" stroke-width="2"/>',
  info: '<circle cx="12" cy="12" r="9.5" fill="currentColor"/><path d="M12 7.2v1.6M12 11v6" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>',
  warn: '<circle cx="12" cy="12" r="9.5" fill="currentColor"/><path d="M12 6.8v6.4" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/><circle cx="12" cy="17" r="1.4" fill="#fff"/>',
  waiting:
    '<circle cx="12" cy="12" r="10" fill="currentColor"/><path d="M12 5v7l4 3" fill="none" stroke="#fff" stroke-width="1.6"/>',
  cancel:
    '<circle cx="12" cy="12" r="9.5" fill="currentColor"/><path d="M8.6 8.6l6.8 6.8M15.4 8.6l-6.8 6.8" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/>',
  download:
    '<circle cx="12" cy="12" r="10" fill="none" stroke="currentColor"/><path d="M12 5v12m-5-5 5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.6"/>',
  search:
    '<circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="m16 16 5 5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>',
  clear:
    '<circle cx="12" cy="12" r="9.5" fill="currentColor"/><path d="M8.8 8.8l6.4 6.4M15.2 8.8l-6.4 6.4" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/>',
  circle: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2.4"/>'
};

class WxIcon extends HTMLElement {
  static get observedAttributes() {
    return ['type', 'size', 'color'];
  }

  connectedCallback() {
    this.render();
  }

  attributeChangedCallback() {
    this.render();
  }

  private render() {
    const type = this.getAttribute('type') ?? '';
    if (!type) {
      this.style.width = '';
      this.style.height = '';
      this.innerHTML = '';
      return;
    }
    const size = numberAttr(this, 'size', 23);
    const defaults: Record<string, string> = { success: '#07c160', success_no_circle: '#07c160', success_circle: '#07c160', info: '#10aeff', info_circle: '#10aeff', warn: '#fa5151', safe_warn: '#ffbe00', waiting: '#10aeff', waiting_circle: '#10aeff', cancel: '#fa5151', download: '#07c160', search: '#7f7f7f', clear: '#b2b2b2', circle: '#c9c9c9' };
    const color = this.getAttribute('color') || defaults[type] || '#07c160';
    this.style.display = 'inline-block';
    this.style.width = `${size}px`;
    this.style.height = `${size}px`;
    this.style.color = color;
    this.innerHTML = `<svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">${ICONS[type] ?? ICONS.success}</svg>`;
  }
}

/* -------------------------------------------------------------- progress */

class WxProgress extends HTMLElement {
  static get observedAttributes() {
    return ['percent', 'stroke-width', 'active-color', 'color', 'background-color', 'show-info', 'font-size', 'border-radius', 'active', 'active-mode', 'duration'];
  }

  private fillAnimation?: Animation;
  private displayedPercent = 0;

  disconnectedCallback() {
    this.fillAnimation?.cancel();
  }

  connectedCallback() {
    if (!this.querySelector('.fmp-progress__bar')) {
      this.innerHTML = '<div class="fmp-progress__track"><div class="fmp-progress__bar"></div></div><span class="fmp-progress__label"></span>';
    }
    this.render();
  }

  attributeChangedCallback() {
    this.render();
  }

  private render() {
    const percent = Math.min(100, Math.max(0, numberAttr(this, 'percent', 0)));
    const height = numberAttr(this, 'stroke-width', 6);
    const active = this.getAttribute('active-color') ?? this.getAttribute('color') ?? '#09bb07';
    const background = this.getAttribute('background-color') ?? '#ebebeb';
    const radius = Math.max(0, numberAttr(this, 'border-radius', 0));
    const track = this.querySelector('.fmp-progress__track') as HTMLElement;
    const bar = this.querySelector('.fmp-progress__bar') as HTMLElement;
    const info = this.querySelector('.fmp-progress__label') as HTMLElement;
    if (!track || !bar || !info) return;
    track.style.cssText = `height:${height}px;background:${background};border-radius:${radius}px;overflow:hidden;`;
    bar.style.cssText = `width:${percent}%;height:100%;background:${active};border-radius:${radius}px;`;
    this.fillAnimation?.cancel();
    this.fillAnimation = undefined;
    if (boolAttr(this, 'active')) {
      const start = this.getAttribute('active-mode') === 'forwards' ? this.displayedPercent : 0;
      const animation = bar.animate([{ width: `${start}%` }, { width: `${percent}%` }], {
        duration: Math.abs(percent - start) * Math.max(0, numberAttr(this, 'duration', 30)),
        fill: 'forwards',
        easing: 'linear'
      });
      this.fillAnimation = animation;
      animation.onfinish = () => {
        if (this.isConnected && this.fillAnimation === animation) fire(this, 'activeend', { curPercent: percent });
      };
      bar.style.backgroundImage = `linear-gradient(45deg, rgba(255,255,255,.35) 25%, transparent 25%, transparent 50%, rgba(255,255,255,.35) 50%, rgba(255,255,255,.35) 75%, transparent 75%)`;
      bar.style.backgroundSize = '20px 20px';
      bar.style.animation = 'fmp-progress-stripes 1s linear infinite';
    }
    this.displayedPercent = percent;
    info.textContent = boolAttr(this, 'show-info') ? `${percent}%` : '';
    info.style.fontSize = `${Math.max(0, numberAttr(this, 'font-size', 16))}px`;
    info.style.display = boolAttr(this, 'show-info') ? 'block' : 'none';
  }
}

/* ------------------------------------------------------------ rich-text */

const RICH_TAGS = new Set(
  'a abbr b blockquote br code col colgroup dd del div dl dt em fieldset font h1 h2 h3 h4 h5 h6 hr i img ins label legend li ol p q span strong sub sup table tbody td tfoot th thead tr u ul'.split(
    ' '
  )
);

function richTextContent(value: unknown) {
  const decoder = document.createElement('textarea');
  decoder.innerHTML = String(value ?? '');
  return decoder.value;
}

class WxRichText extends HTMLElement {
  static get observedAttributes() {
    return ['nodes', 'user-select', 'space'];
  }

  connectedCallback() {
    if (!elementStates.bound.has(this)) {
      elementStates.bound.add(this);
      this.addEventListener('click', event => {
        const target = event.target as Element;
        if (target.closest('a')) event.preventDefault();
      });
    }
    this.render();
  }

  attributeChangedCallback(name: string) {
    if (name === 'nodes' || name === 'space') this.render();
  }

  private render() {
    const nodes = boundAttribute(this, 'nodes');
    if (typeof nodes === 'string') {
      this.innerHTML = sanitize(nodes);
    } else if (!Array.isArray(nodes)) {
      this.replaceChildren();
    } else {
      this.replaceChildren(...nodes.map((node: any) => buildNode(node)));
    }
    const spaces: Record<string, string> = { ensp: '\u2002', emsp: '\u2003', nbsp: '\u00a0' };
    const space = spaces[this.getAttribute('space') ?? ''];
    if (space) {
      const walker = document.createTreeWalker(this, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const text = walker.currentNode as Text;
        text.data = text.data.replace(/ /g, space);
      }
    }
  }
}

function buildNode(node: any): Node {
  if (node == null) return document.createTextNode('');
  if (typeof node !== 'object') return document.createTextNode('');
  if (node.type === 'text') return document.createTextNode(richTextContent(node.text));
  if (typeof node.name !== 'string' || !RICH_TAGS.has(node.name.toLowerCase())) return document.createTextNode('');
  const el = document.createElement(node.name);
  for (const [key, value] of Object.entries(node.attrs ?? {})) {
    if (/^on/i.test(key)) continue;
    if (typeof value === 'string') el.setAttribute(key, value);
    else if (value !== undefined && value !== null) el.setAttribute(key, String(value));
  }
  for (const child of node.children ?? []) el.appendChild(buildNode(child));
  return el;
}

/** rich-text 只允许基础排版标签 */
function sanitize(html: string): string {
  const template = document.createElement('template');
  template.innerHTML = html;
  const walk = (node: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 1) {
        if (!RICH_TAGS.has((child as Element).tagName.toLowerCase())) {
          child.remove();
          continue;
        }
        for (const attr of Array.from((child as Element).attributes)) {
          if (/^on/i.test(attr.name)) (child as Element).removeAttribute(attr.name);
        }
        walk(child);
      }
    }
  };
  walk(template.content);
  return template.innerHTML;
}

/* -------------------------------------------------------------- page-meta */

class WxPageMeta extends HTMLElement {
  private prevRootFontSize: string | null = null;
  private appliedRootFontSize = false;

  static get observedAttributes() {
    return [
      'background-color',
      'background-text-style',
      'background-color-top',
      'background-color-bottom',
      'root-background-color',
      'page-style',
      'root-font-size',
      'page-font-size',
      'scroll-top',
      'scroll-duration',
      'page-orientation'
    ];
  }

  connectedCallback() {
    this.prevRootFontSize = document.documentElement.style.fontSize;
    this.apply();
    const page = this.closest('fmp-page') as HTMLElement | null;
    if (!page) return;
    this.resizeObserver = new ResizeObserver(() => fire(this, 'resize', { width: page.clientWidth, height: page.clientHeight }));
    this.resizeObserver.observe(page);
    this.onPageScroll = () => fire(this, 'scroll', { scrollTop: page.scrollTop });
    page.addEventListener('scroll', this.onPageScroll, { passive: true });
  }

  disconnectedCallback() {
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    const page = this.closest('fmp-page') as HTMLElement | null;
    if (page && this.onPageScroll) page.removeEventListener('scroll', this.onPageScroll);
    this.onPageScroll = undefined;
    if (this.appliedRootFontSize) {
      document.documentElement.style.fontSize = this.prevRootFontSize ?? '';
      this.appliedRootFontSize = false;
    }
  }

  private resizeObserver?: ResizeObserver;
  private onPageScroll?: () => void;

  attributeChangedCallback() {
    this.apply();
  }

  private apply() {
    const page = this.closest('fmp-page') as HTMLElement | null;
    if (!page) return;
    const background = this.getAttribute('background-color');
    if (background) page.style.background = background;
    const style = this.getAttribute('page-style');
    if (style) page.setAttribute('style', `${page.getAttribute('style') ?? ''};${style}`);
    const fontSize = this.getAttribute('root-font-size');
    if (fontSize) {
      page.style.fontSize = fontSize;
      document.documentElement.style.fontSize = fontSize;
      this.appliedRootFontSize = true;
    }
    const rotate = this.getAttribute('page-orientation');
    if (rotate) page.style.transform = `rotate(${rotate === 'landscape' ? 90 : 0}deg)`;
    // background-text-style：下拉背景字体 / loading 图样式，落在 shell 的下拉刷新节点上
    const textStyle = this.getAttribute('background-text-style');
    const refresher = document.querySelector('.fmp-refresher') as HTMLElement | null;
    if (textStyle && refresher) refresher.dataset.style = textStyle;
    // 顶部 / 底部窗口背景色（官方仅 iOS 支持）：挂成 CSS 变量，默认不改变任何渲染
    const top = this.getAttribute('background-color-top');
    const bottom = this.getAttribute('background-color-bottom');
    page.style.setProperty('--fmp-window-bg-top', top ?? '');
    page.style.setProperty('--fmp-window-bg-bottom', bottom ?? '');
    const rootBackground = this.getAttribute('root-background-color');
    if (rootBackground && page.parentElement) page.parentElement.style.background = rootBackground;
    const pageFontSize = this.getAttribute('page-font-size');
    if (pageFontSize && pageFontSize !== 'system') page.style.fontSize = pageFontSize;
    const rawTop = this.getAttribute('scroll-top');
    if (rawTop !== null && rawTop !== '') {
      const parsed = parseFloat(rawTop);
      if (Number.isFinite(parsed)) {
        const px = rawTop.trim().endsWith('rpx') ? parsed * (window.innerWidth / 750) : parsed;
        const duration = numberAttr(this, 'scroll-duration', 300);
        if (duration > 0) {
          page.scrollTo({ top: px, behavior: 'smooth' });
          // 官方：scroll-top 驱动的滚动结束后派发 scrolldone
          setTimeout(() => fire(this, 'scrolldone', { scrollTop: page.scrollTop }), duration);
        } else {
          page.scrollTop = px;
          fire(this, 'scrolldone', { scrollTop: page.scrollTop });
        }
      }
    }
  }
}

/* --------------------------------------------------------- navigation-bar */

class WxNavigationBar extends HTMLElement {
  static get observedAttributes() {
    return ['title', 'background', 'color', 'loading', 'back'];
  }

  connectedCallback() {
    this.apply();
  }

  attributeChangedCallback() {
    this.apply();
  }

  private apply() {
    const wx = (globalThis as any).wx;
    if (!wx) return;
    const title = this.getAttribute('title');
    if (title) wx.setNavigationBarTitle({ title });
    const background = this.getAttribute('background');
    const color = this.getAttribute('color');
    if (background || color) {
      wx.setNavigationBarColor({
        backgroundColor: background ?? '#000000',
        frontColor: color ?? '#ffffff'
      });
    }
    if (boolAttr(this, 'loading')) wx.showNavigationBarLoading();
    else wx.hideNavigationBarLoading();
  }
}

/* --------------------------------------------------------- page-container */

class WxPageContainer extends HTMLElement {
  static observedAttributes = ['show', 'position', 'round', 'overlay', 'duration'];
  private shown = false;
  private completion?: ReturnType<typeof setTimeout>;

  connectedCallback() { this.apply(); }

  disconnectedCallback() {
    clearTimeout(this.completion);
    this.shown = false;
    this.classList.remove('is-show', 'is-leaving');
  }

  attributeChangedCallback() { if (this.isConnected) this.apply(); }

  private apply() {
    const show = boolAttr(this, 'show');
    const position = this.getAttribute('position') ?? 'bottom';
    const duration = Math.max(0, numberAttr(this, 'duration', 300));
    this.setAttribute('fmp-position', position);
    this.classList.toggle('no-overlay', this.getAttribute('overlay') === 'false');
    this.style.setProperty('--fmp-popup-duration', `${duration}ms`);
    if (show === this.shown) return;
    clearTimeout(this.completion);
    this.shown = show;
    fire(this, show ? 'beforeenter' : 'beforeleave');
    this.classList.toggle('is-show', show);
    this.classList.toggle('is-leaving', !show);
    fire(this, show ? 'enter' : 'leave');
    this.completion = setTimeout(() => {
      if (!this.isConnected) return;
      this.classList.remove('is-leaving');
      fire(this, show ? 'afterenter' : 'afterleave');
    }, duration);
  }
}

/* ------------------------------------------------------------- cover-view */

class WxCoverView extends HTMLElement {}

class WxCoverImage extends HTMLElement {
  static get observedAttributes() {
    return ['src'];
  }

  connectedCallback() {
    if (!this.querySelector('img')) {
      const img = document.createElement('img');
      img.style.cssText = 'width:100%;height:100%;display:block';
      img.addEventListener('load', () => fire(this, 'load', {}));
      img.addEventListener('error', () => fire(this, 'error', {}));
      this.appendChild(img);
    }
    this.sync();
  }

  attributeChangedCallback() {
    this.sync();
  }

  private sync() {
    const img = this.querySelector('img');
    const src = this.getAttribute('src');
    if (img && src) img.src = src;
  }
}

/* --------------------------------------------------------------- open-data */

class WxOpenData extends HTMLElement {
  static get observedAttributes() {
    return ['type', 'open-gid', 'lang', 'default-text', 'default-avatar'];
  }

  connectedCallback() {
    this.render();
  }

  attributeChangedCallback() {
    this.render();
  }

  private render() {
    const type = this.getAttribute('type') ?? '';
    const wx = (globalThis as any).wx;
    if (!type) return;
    const defaultText = this.getAttribute('default-text');
    const defaultAvatar = this.getAttribute('default-avatar');
    const empty = () => {
      // 官方：群名称或用户信息为空时触发 error，并回落到 default-text / default-avatar
      fire(this, 'error', { errMsg: 'open-data:fail data is empty' });
      if (defaultText !== null) this.textContent = defaultText;
    };
    if (type === 'userAvatarUrl') {
      wx?.getUserInfo?.({
        lang: this.getAttribute('lang') ?? 'en',
        success: (res: any) => {
          const avatar = res?.userInfo?.avatarUrl || defaultAvatar;
          if (!avatar) return empty();
          this.innerHTML = `<img src="${avatar}" style="width:100%;height:100%;display:block" />`;
        },
        fail: () => empty()
      });
      return;
    }
    if (type === 'groupName') {
      const gid = this.getAttribute('open-gid');
      const bridged = tryPlatformBridge('getGroupName', { openGid: gid ?? '' });
      if (bridged) {
        bridged.then(
          res => {
            const name = (res as any)?.name;
            if (!name) return empty();
            this.textContent = String(name);
          },
          () => empty()
        );
      } else {
        empty();
      }
      return;
    }
    const labels: Record<string, string> = {
      userNickName: 'fmp 用户',
      userGender: '未知',
      userCity: '深圳',
      userProvince: '广东',
      userCountry: '中国',
      userLanguage: 'zh_CN'
    };
    const label = labels[type];
    if (label === undefined) return empty();
    this.textContent = label;
  }
}

/* ------------------------------------------------------------ match-media */

class WxMatchMedia extends HTMLElement {
  static get observedAttributes() {
    return ['min-width', 'max-width', 'min-height', 'max-height', 'orientation'];
  }

  connectedCallback() {
    this.apply();
    window.addEventListener('resize', () => this.apply());
  }

  attributeChangedCallback() {
    this.apply();
  }

  private apply() {
    const width = window.innerWidth;
    const height = window.innerHeight;
    let matched = true;
    const minWidth = numberAttr(this, 'min-width', NaN);
    const maxWidth = numberAttr(this, 'max-width', NaN);
    const minHeight = numberAttr(this, 'min-height', NaN);
    const maxHeight = numberAttr(this, 'max-height', NaN);
    if (Number.isFinite(minWidth) && width < minWidth) matched = false;
    if (Number.isFinite(maxWidth) && width > maxWidth) matched = false;
    if (Number.isFinite(minHeight) && height < minHeight) matched = false;
    if (Number.isFinite(maxHeight) && height > maxHeight) matched = false;
    const orientation = this.getAttribute('orientation');
    if (orientation === 'portrait' && width > height) matched = false;
    if (orientation === 'landscape' && height >= width) matched = false;
    this.style.display = matched ? '' : 'none';
  }
}

/* -------------------------------------------------------------- root-portal */

class WxRootPortal extends HTMLElement {
  connectedCallback() {
    queueMicrotask(() => {
      const page = this.closest('fmp-page');
      if (!page || this.parentElement === page) return;
      const host = document.createElement('div');
      host.className = 'fmp-root-portal';
      host.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:20';
      host.append(...Array.from(this.childNodes));
      host.querySelectorAll('*').forEach(node => ((node as HTMLElement).style.pointerEvents = 'auto'));
      page.appendChild(host);
    });
  }
}

/* ------------------------------------------------------------- live-player */

class WxLivePlayer extends HTMLElement {
  static get observedAttributes() {
    return [
      'src', 'mode', 'autoplay', 'muted', 'orientation', 'object-fit', 'background-mute', 'min-cache', 'max-cache',
      'sound-mode', 'auto-pause-if-navigate', 'auto-pause-if-open-native', 'picture-in-picture-mode',
      'picture-in-picture-init-position', 'enable-system-pip', 'enable-auto-rotation', 'referrer-policy',
      'enable-casting', 'mute-on-audio-conflict', 'enable-ipv6-first'
    ];
  }

  private video?: HTMLVideoElement;

  connectedCallback() {
    if (!this.video) {
      const video = document.createElement('video');
      video.setAttribute('playsinline', '');
      video.style.cssText = 'width:100%;height:100%;display:block;background:#000';
      video.addEventListener('play', () => this.emit('statechange', { code: 2004 }));
      video.addEventListener('pause', () => this.emit('statechange', { code: 2003 }));
      video.addEventListener('waiting', () => this.emit('statechange', { code: 2002 }));
      video.addEventListener('ended', () => this.emit('statechange', { code: 2005 }));
      video.addEventListener('volumechange', () => this.emit('audiovolumenotify', { volume: video.volume }));
      video.addEventListener('progress', () => this.emit('netstatus', { videoWidth: video.videoWidth, videoHeight: video.videoHeight }));
      for (const type of ['enterpictureinpicture', 'leavepictureinpicture']) {
        video.addEventListener(type, event => {
          event.stopPropagation();
          this.emit(type, {});
        });
      }
      video.addEventListener('error', () => this.emit('error', { errMsg: 'live-player:fail media error' }));
      this.video = video;
      this.appendChild(video);
      document.addEventListener('visibilitychange', this.onVisibility);
    }
    this.sync();
  }

  disconnectedCallback() {
    document.removeEventListener('visibilitychange', this.onVisibility);
  }

  private onVisibility = () => {
    if (!this.video || !this.hasAttribute('background-mute')) return;
    this.video.muted = document.hidden ? true : this.hasAttribute('muted');
  };

  attributeChangedCallback() {
    this.sync();
  }

  private emit(type: string, detail: Record<string, unknown>) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  private sync() {
    const video = this.video;
    if (!video) return;
    const src = this.getAttribute('src');
    if (src && video.src !== src) video.src = src;
    video.autoplay = this.hasAttribute('autoplay');
    video.muted = this.hasAttribute('muted');
    video.style.objectFit = this.getAttribute('object-fit') || 'contain';
    const orientation = this.getAttribute('orientation');
    video.style.transform = orientation === 'horizontal' ? 'rotate(90deg)' : '';
    (video as any).disablePictureInPicture =
      !this.hasAttribute('enable-system-pip') && this.getAttribute('picture-in-picture-mode') !== '[]';
    const referrer = this.getAttribute('referrer-policy');
    if (referrer) video.setAttribute('referrerpolicy', referrer);
  }
}

class WxLivePusher extends HTMLElement {
  static get observedAttributes() {
    return [
      'url', 'mode', 'autopush', 'enableVideoCustomRender', 'muted', 'enable-camera', 'auto-focus', 'orientation', 'beauty', 'whiteness', 'aspect',
      'min-bitrate', 'max-bitrate', 'audio-quality', 'audio-format', 'waiting-image', 'waiting-image-hash', 'zoom',
      'device-position', 'background-mute', 'mirror', 'remote-mirror', 'local-mirror', 'audio-reverb-type', 'enable-mic',
      'enable-agc', 'enable-ans', 'audio-volume-type', 'video-width', 'video-height', 'beauty-style', 'filter',
      'picture-in-picture-mode', 'voice-changer-type', 'custom-effect', 'skin-whiteness', 'skin-smoothness',
      'face-thinness', 'eye-bigness', 'fps', 'mute-on-audio-conflict'
    ];
  }

  private stream?: MediaStream;
  private preview?: HTMLVideoElement;

  connectedCallback() {
    if (elementStates.ready.has(this)) return;
    elementStates.ready.add(this);
    void this.start();
  }

  disconnectedCallback() {
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = undefined;
  }

  attributeChangedCallback() {
    if (this.isConnected) void this.start();
  }

  private async start() {
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = undefined;
    // 推流由宿主实现：这里只做本地预览，没有宿主桥接时按连接失败派发 statechange
    const bridged = tryPlatformBridge('livePusher', { url: this.getAttribute('url') ?? '' });
    if (bridged) {
      bridged.then(
        res => this.emit('statechange', { code: 1001, ...(res as object) }),
        err => {
          this.emit('statechange', { code: 1002 });
          this.emit('error', { errMsg: failMessage('livePusher', err) });
        }
      );
      return;
    }
    if (!this.hasAttribute('enable-camera') || !navigator.mediaDevices?.getUserMedia) {
      this.emit('statechange', { code: 1002 });
      this.emit('error', {
        errMsg: 'livePusher:fail pushing is only available in WeChat client (inject globalThis.__FMP_PLATFORM__.livePusher)'
      });
      return;
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: this.getAttribute('device-position') === 'front' ? 'user' : 'environment',
          width: { ideal: Number(this.getAttribute('video-width')) || 360 },
          height: { ideal: Number(this.getAttribute('video-height')) || 640 }
        },
        audio: this.hasAttribute('enable-mic')
      });
    } catch (error) {
      this.emit('statechange', { code: 1002 });
      this.emit('error', { errMsg: `livePusher:fail ${error instanceof Error ? error.message : String(error)}` });
      return;
    }
    const preview = this.preview ?? (this.preview = document.createElement('video'));
    preview.autoplay = true;
    preview.muted = true;
    preview.playsInline = true;
    preview.style.cssText = 'width:100%;height:100%;display:block;background:#000';
    preview.style.transform = this.hasAttribute('mirror') ? 'scaleX(-1)' : '';
    preview.srcObject = this.stream;
    if (!preview.parentNode) this.appendChild(preview);
    this.querySelector('.fmp-live-pusher__placeholder')?.remove();
    this.emit('statechange', { code: 1000 });
  }

  private emit(type: string, detail: Record<string, unknown>) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}

/** voip-room：实时通话需要宿主能力，按官方契约声明属性并诚实失败 */
class WxVoipRoom extends HTMLElement {
  static get observedAttributes() {
    return ['openid', 'mode', 'device-position', 'object-fit'];
  }

  connectedCallback() {
    if (elementStates.ready.has(this)) return;
    elementStates.ready.add(this);
    const box = document.createElement('div');
    box.className = 'fmp-voip-room-placeholder';
    box.textContent = '实时通话不可用';
    this.appendChild(box);
    this.dispatchEvent(
      new CustomEvent('error', {
        detail: {
          errMsg: 'voip-room:fail real-time calls are only available in WeChat client (inject globalThis.__FMP_PLATFORM__.voipRoom)'
        }
      })
    );
  }
}

/** keyboard-accessory：键盘上方的工具栏容器，自身没有属性 */
class WxKeyboardAccessory extends HTMLElement {}

/** channel-live：视频号直播入口，宿主能力占位 */
class WxChannelLive extends HTMLElement {
  connectedCallback() {
    if (elementStates.ready.has(this)) return;
    elementStates.ready.add(this);
    const box = document.createElement('div');
    box.className = 'fmp-channel-live-placeholder';
    box.textContent = '视频号直播';
    this.appendChild(box);
  }
}

/* ------------------------------------------------------------------ misc */

class WxOfficialAccount extends HTMLElement {
  connectedCallback() {
    if (elementStates.ready.has(this)) return;
    elementStates.ready.add(this);
    this.innerHTML = '<div class="fmp-official-account__body">关注公众号</div>';
  }
}

class WxFunctionalPageNavigator extends HTMLElement {
  static get observedAttributes() {
    return ['version', 'name', 'args'];
  }

  connectedCallback() {
    this.style.cursor = 'pointer';
    if (elementStates.bound.has(this)) return;
    elementStates.bound.add(this);
    this.addEventListener('click', () => this.open());
  }

  private open() {
    // 官方：功能页返回时按结果派发 success / fail，用户操作返回派发 cancel
    let args: any = {};
    try {
      args = JSON.parse(this.getAttribute('args') ?? '{}');
    } catch {
      /* args 是对象，解析失败按空对象 */
    }
    const bridged = tryPlatformBridge('openFunctionalPage', {
      name: this.getAttribute('name') ?? '',
      version: this.getAttribute('version') ?? 'release',
      args
    });
    if (!bridged) {
      fire(this, 'fail', {
        errMsg: 'openFunctionalPage:fail functional pages are only available in WeChat client (inject globalThis.__FMP_PLATFORM__.openFunctionalPage)'
      });
      return;
    }
    bridged.then(
      res => fire(this, 'success', res ?? {}),
      err => {
        const detail = err && typeof err === 'object' ? { ...err } : {};
        if ((detail as any).canceled) fire(this, 'cancel', detail);
        else fire(this, 'fail', { ...detail, errMsg: failMessage('openFunctionalPage', err) });
      }
    );
  }
}

class FmpAd extends HTMLElement {
  connectedCallback() {
    if (elementStates.ready.has(this)) return;
    elementStates.ready.add(this);
    this.innerHTML = '<div class="fmp-ad__placeholder">广告</div>';
  }
}

export const CONTROL_ELEMENTS: Record<string, CustomElementConstructor> = {
  'fmp-scroll-view': WxScrollView,
  'fmp-button': WxButton,
  'fmp-form': WxForm,
  'fmp-label': WxLabel,
  'fmp-checkbox': WxCheckbox,
  'fmp-checkbox-group': WxCheckboxGroup,
  'fmp-radio': WxRadio,
  'fmp-radio-group': WxRadioGroup,
  'fmp-icon': WxIcon,
  'fmp-progress': WxProgress,
  'fmp-rich-text': WxRichText,
  'fmp-page-meta': WxPageMeta,
  'fmp-navigation-bar': WxNavigationBar,
  'fmp-page-container': WxPageContainer,
  'fmp-cover-view': WxCoverView,
  'fmp-cover-image': WxCoverImage,
  'fmp-open-data': WxOpenData,
  'fmp-match-media': WxMatchMedia,
  'fmp-root-portal': WxRootPortal,
  'fmp-live-player': WxLivePlayer,
  'fmp-live-pusher': WxLivePusher,
  'fmp-voip-room': WxVoipRoom,
  'fmp-keyboard-accessory': WxKeyboardAccessory,
  'fmp-channel-live': WxChannelLive,
  'fmp-official-account': WxOfficialAccount,
  'fmp-functional-page-navigator': WxFunctionalPageNavigator,
  'fmp-ad': FmpAd
};

export const CONTROL_CSS = `
fmp-scroll-view { position: static; overflow: visible; clip-path: inset(0); }
fmp-scroll-view[using-sticky] { clip-path: none; }
fmp-scroll-view[enable-flex] { display: flex; }
fmp-scroll-view[enhanced][paging-enabled] { scroll-snap-type: both mandatory; }
fmp-scroll-view[enhanced][paging-enabled] > * { scroll-snap-align: start; }
/* button busy state --------------------------------------------------- */
fmp-button[loading] { --fmp-busy-size: 16px; --fmp-busy-stroke: 2px; --fmp-busy-ink: #999; color: transparent; }
fmp-button[loading]::before {
  content: '';
  position: absolute;
  left: 50%;
  top: 50%;
  width: var(--fmp-busy-size);
  height: var(--fmp-busy-size);
  margin: calc(var(--fmp-busy-size) / -2) 0 0 calc(var(--fmp-busy-size) / -2);
  border: var(--fmp-busy-stroke) solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: fmp-spin .8s linear infinite;
  color: var(--fmp-busy-ink);
}

/* choice marks: checkbox / radio -------------------------------------- */
fmp-checkbox, fmp-radio {
  --fmp-mark-size: 24px;
  --fmp-mark-edge: #d1d1d1;
  display: inline-block;
  cursor: pointer;
  vertical-align: baseline;
}
fmp-checkbox { --fmp-choice-tint: #09bb07; }
fmp-radio { --fmp-choice-tint: #07c160; }
.fmp-checkbox__box, .fmp-radio__box {
  display: inline-block;
  position: relative;
  box-sizing: border-box;
  width: var(--fmp-mark-size);
  height: var(--fmp-mark-size);
  margin-right: 5px;
  vertical-align: middle;
  border: 1px solid var(--fmp-mark-edge);
  background: #fff;
}
.fmp-checkbox__box { border-radius: 3px; }
.fmp-radio__box { border-radius: 50%; }

fmp-checkbox.is-checked .fmp-checkbox__box { background: #fff; color: var(--fmp-choice-tint, #09bb07); }
fmp-checkbox.is-checked .fmp-checkbox__box::after {
  content: '';
  position: absolute;
  left: 7.5px;
  top: 3.5px;
  width: 6px;
  height: 11px;
  border-right: 1.5px solid currentColor;
  border-bottom: 2px solid currentColor;
  transform: rotate(45deg);
}
fmp-checkbox.is-disabled .fmp-checkbox__box { background: #e1e1e1; border-color: #dedede; color: #adadad; }

fmp-radio.is-checked .fmp-radio__box { border-color: var(--fmp-choice-tint, #07c160); background: var(--fmp-choice-tint, #07c160); }
fmp-radio.is-checked .fmp-radio__box::after {
  content: '';
  position: absolute;
  left: 7.5px;
  top: 4.5px;
  width: 4.5px;
  height: 9px;
  border: solid #fff;
  border-width: 0 1.8px 1.8px 0;
  transform: rotate(45deg);
}
fmp-radio.is-disabled .fmp-radio__box { background: #e1e1e1; border-color: #d1d1d1; border-width: 1.5px; color: #adadad; }
fmp-radio.is-disabled .fmp-radio__box::after { border-color: #adadad; }

fmp-icon { display: inline-block; font-size: 0; vertical-align: baseline; }

/* progress ------------------------------------------------------------ */
fmp-progress {
  --fmp-progress-gap: 15px;
  --fmp-progress-note: 16px;
  display: flex;
  align-items: center;
}
.fmp-progress__track { flex: 1; min-width: 0; }
.fmp-progress__label { flex: none; margin-left: var(--fmp-progress-gap); min-width: 2em; font-size: var(--fmp-progress-note); }
fmp-rich-text { display: inline; }
fmp-rich-text p { margin:0; }
fmp-page-meta, fmp-navigation-bar { display: none; }
fmp-root-portal { display: contents; }
fmp-page-container { position: fixed; inset: 0; display: none; z-index: 100; }
fmp-page-container.is-show, fmp-page-container.is-leaving { display: block; }
fmp-page-container::before { content: ''; position: absolute; inset: 0; background: rgba(0,0,0,.7); opacity: 0; transition: opacity var(--fmp-popup-duration, 300ms); }
fmp-page-container.is-show::before { opacity: 1; }
fmp-page-container.no-overlay::before { display: none; }
fmp-page-container > * { position: absolute; box-sizing: border-box; left: 0; right: 0; bottom: 0; max-height: 100%; overflow: hidden; background: #fff;
  transform: translateY(100%); transition: transform var(--fmp-popup-duration, 300ms), opacity var(--fmp-popup-duration, 300ms); }
fmp-page-container.is-show > * { transform: translateY(0); }
fmp-page-container[fmp-position="top"] > * { top: 0; bottom: auto; transform: translateY(-100%); }
fmp-page-container[fmp-position="top"].is-show > * { transform: translateY(0); }
fmp-page-container[fmp-position="left"] > * { left: 0; right: auto; top: 0; height: 100%; transform: translateX(-100%); }
fmp-page-container[fmp-position="right"] > * { left: auto; right: 0; top: 0; height: 100%; transform: translateX(100%); }
fmp-page-container[fmp-position="left"].is-show > *, fmp-page-container[fmp-position="right"].is-show > * { transform: translateX(0); }
fmp-page-container[fmp-position="center"] > * { top: 50%; left: 50%; right: auto; bottom: auto; transform: translate(-50%, -50%) scale(.9); opacity: 0; }
fmp-page-container[fmp-position="center"].is-show > * { transform: translate(-50%, -50%) scale(1); opacity: 1; }
fmp-page-container[round]:not([round="false"])[fmp-position="bottom"] > * { border-radius: 20px 20px 0 0; }
fmp-page-container[round]:not([round="false"])[fmp-position="top"] > * { border-radius: 0 0 20px 20px; }
fmp-page-container[round]:not([round="false"])[fmp-position="right"] > * { border-radius: 20px 0 0 20px; }
fmp-page-container[round]:not([round="false"])[fmp-position="left"] > * { border-radius: 0 20px 20px 0; }
fmp-page-container[round]:not([round="false"])[fmp-position="center"] > * { border-radius: 20px; }
fmp-cover-view { display: block; position: static; line-height: 19.2px; overflow: hidden; white-space: nowrap; }
fmp-cover-image { display: block; line-height: 19.2px; overflow: hidden; }
fmp-match-media { display: block; }
fmp-open-data { display: inline-block; overflow: hidden; }
fmp-live-player { display: block; position: relative; overflow: hidden; background: #000; }
.fmp-live-pusher__placeholder { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; background: #111; color: #888; }
.fmp-official-account__body { padding: 8px 12px; font-size: 12px; color: #576b95; background: #f7f7f7; }
.fmp-ad__placeholder { display: flex; align-items: center; justify-content: center; min-height: 60px; background: #f2f2f2; color: #999; font-size: 12px; }
@keyframes fmp-progress-stripes { from { background-position: 0 0; } to { background-position: 20px 0; } }
`;
