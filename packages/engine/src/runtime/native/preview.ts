/**
 * 图片 / 视频预览浮层
 *
 * 行为对齐客户端的图片查看器：左右滑动切换、双指缩放、双击放大、放大后拖动、
 * 下拉关闭、单击切换控件、长按菜单。视觉仍然由本项目自己实现，不依赖任何闭源资源。
 */

import { GestureSurface, type DragState, type GesturePoint, type PinchState } from './gestures';
import { easeOutCubic, spring, tween, type Animation } from './motion';
import { motionTokens } from './tokens';

export interface PreviewItem {
  url: string;
  type?: 'image' | 'video';
  poster?: string;
  /** 原始路径，保存时使用 */
  source?: string;
  release?(): void;
}

export interface PreviewViewerOptions {
  host: HTMLElement;
  items: PreviewItem[];
  index?: number;
  showMenu?: boolean;
  referrerPolicy?: string;
  onSave?(item: PreviewItem): void | Promise<void>;
}

export interface PreviewViewerHandle {
  close(): void;
}

const MAX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2.4;
const SWIPE_RATIO = 0.24;
const SWIPE_VELOCITY = 0.45;
const AUTO_HIDE_DELAY = 4000;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/** 越界后按比例衰减，手指仍跟手但会「拉不动」 */
function rubber(value: number, min: number, max: number, factor = 0.32) {
  if (value < min) return min + (value - min) * factor;
  if (value > max) return max + (value - max) * factor;
  return value;
}

export class PreviewViewer implements PreviewViewerHandle {
  private readonly layer: HTMLDivElement;
  private readonly stage: HTMLDivElement;
  private readonly track: HTMLDivElement;
  private readonly slide: HTMLDivElement;
  private readonly zoom: HTMLDivElement;
  private readonly chrome: HTMLDivElement;
  private readonly counter: HTMLSpanElement;
  private readonly saveButton: HTMLButtonElement;
  private readonly previousButton: HTMLButtonElement;
  private readonly nextButton: HTMLButtonElement;
  private readonly menu: HTMLDivElement;
  private readonly gestures: GestureSurface;
  private readonly items: PreviewItem[];
  private readonly touchOnly = typeof matchMedia !== 'undefined' && matchMedia('(hover: none)').matches;
  private readonly animations = new Set<Animation>();
  private readonly tokens = motionTokens();
  private readonly keyboard = (event: KeyboardEvent) => this.onKeyDown(event);

  private index: number;
  private scale = 1;
  private tx = 0;
  private ty = 0;
  private trackX = 0;
  private dragY = 0;
  private baseScale = 1;
  private baseTx = 0;
  private baseTy = 0;
  private chromeVisible = true;
  private peek: HTMLDivElement | null = null;
  private peekDirection = 0;
  private autoHideTimer: ReturnType<typeof setTimeout> | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private tapCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private stepping = false;
  private opened = false;
  private destroyed = false;
  private closeRequested = false;

  constructor(private readonly options: PreviewViewerOptions) {
    this.items = options.items.slice();
    this.index = clamp(options.index ?? 0, 0, Math.max(0, this.items.length - 1));

    this.layer = document.createElement('div');
    this.layer.className = 'fmp-preview';
    this.layer.setAttribute('role', 'dialog');
    this.layer.setAttribute('aria-modal', 'true');
    this.layer.setAttribute('aria-label', '图片预览');
    // 进场和退场时长不同；退场时再改写这个变量
    this.layer.style.setProperty('--fmp-preview-fade', `${this.tokens.previewEnter}ms`);

    this.stage = document.createElement('div');
    this.stage.className = 'fmp-preview-stage';
    this.track = document.createElement('div');
    this.track.className = 'fmp-preview-track';
    this.slide = document.createElement('div');
    this.slide.className = 'fmp-preview-slide';
    this.zoom = document.createElement('div');
    this.zoom.className = 'fmp-preview-zoom';
    this.slide.appendChild(this.zoom);
    this.track.appendChild(this.slide);
    this.stage.appendChild(this.track);

    this.chrome = document.createElement('div');
    this.chrome.className = 'fmp-preview-chrome';
    this.chrome.setAttribute('data-gesture-ignore', '');
    this.chrome.innerHTML = `
      <div class="fmp-preview-top">
        <button type="button" class="fmp-preview-close" aria-label="关闭">✕</button>
        <span class="fmp-preview-counter"></span>
      </div>
      <button type="button" class="fmp-preview-prev" aria-label="上一张">‹</button>
      <button type="button" class="fmp-preview-next" aria-label="下一张">›</button>
      <div class="fmp-preview-bottom"><button type="button" class="fmp-preview-save">保存图片</button></div>`;

    this.menu = document.createElement('div');
    this.menu.className = 'fmp-preview-menu';
    this.menu.hidden = true;
    this.menu.setAttribute('role', 'menu');
    this.menu.setAttribute('data-gesture-ignore', '');
    this.menu.innerHTML = `
      <div class="fmp-preview-sheet">
        <button type="button" role="menuitem" data-action="save">保存图片</button>
        <button type="button" role="menuitem" data-action="share" aria-disabled="true">发送给朋友</button>
        <button type="button" role="menuitem" data-action="cancel">取消</button>
      </div>`;

    this.layer.append(this.stage, this.chrome, this.menu);

    this.counter = this.chrome.querySelector('.fmp-preview-counter')!;
    this.saveButton = this.chrome.querySelector('.fmp-preview-save')!;
    this.previousButton = this.chrome.querySelector('.fmp-preview-prev')!;
    this.nextButton = this.chrome.querySelector('.fmp-preview-next')!;

    this.gestures = new GestureSurface(this.layer, {
      onTap: (_point, pointerType) => {
        // 触摸端与客户端一致：单击只切换控件显隐；
        // 鼠标端保留「单击关闭」的桌面习惯，延迟一点让双击缩放可以取消它。
        if (pointerType === 'mouse') {
          this.clearTapClose();
          this.tapCloseTimer = setTimeout(() => {
            this.tapCloseTimer = null;
            this.close();
          }, this.tokens.tapClose);
        } else {
          this.setChrome(!this.chromeVisible);
        }
      },
      onDoubleTap: point => {
        this.clearTapClose();
        // 双击只负责缩放；第一次 tap 可能已经把控件藏起来了，这里恢复
        this.setChrome(true);
        this.zoomAt(point);
      },
      onLongPress: () => this.openMenu(),
      onDragStart: () => this.beginDrag(),
      onDragMove: state => this.moveDrag(state),
      onDragEnd: state => this.endDrag(state),
      onPinchStart: () => this.beginPinch(),
      onPinchMove: state => this.movePinch(state),
      onPinchEnd: () => this.endPinch()
    });

    this.chrome.querySelector('.fmp-preview-close')!.addEventListener('click', () => this.close());
    this.previousButton.addEventListener('click', () => this.step(-1));
    this.nextButton.addEventListener('click', () => this.step(1));
    this.saveButton.addEventListener('click', () => void this.save());
    this.menu.addEventListener('click', event => this.onMenuClick(event));
  }

  open() {
    if (this.opened || this.destroyed) return;
    this.opened = true;
    this.options.host.appendChild(this.layer);
    this.render();
    this.paint();
    this.gestures.attach();
    document.addEventListener('keydown', this.keyboard);
    requestAnimationFrame(() => this.layer.classList.add('is-open'));
    this.scheduleAutoHide();
  }

  close() {
    if (this.closeRequested || this.destroyed) return;
    this.closeRequested = true;
    this.gestures.detach();
    this.cancelAnimations();
    this.clearAutoHide();
    this.clearTapClose();
    this.closeMenu();
    // 立即摘掉媒体，只让黑色底做退场：观察方不能在淡出期间还看到上一张图
    const video = this.zoom.querySelector('video');
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
    this.zoom.replaceChildren();
    this.removePeek();
    this.layer.style.setProperty('--fmp-preview-fade', `${this.tokens.previewExit}ms`);
    this.layer.classList.remove('is-open');
    this.closeTimer = setTimeout(() => this.destroy(), this.tokens.previewExit);
  }

  private destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.closeTimer = null;
    this.gestures.detach();
    this.cancelAnimations();
    this.clearAutoHide();
    this.clearTapClose();
    this.removePeek();
    document.removeEventListener('keydown', this.keyboard);
    const media = this.zoom.querySelector('video');
    if (media) {
      media.pause();
      media.removeAttribute('src');
      media.load();
    }
    for (const item of this.items) item.release?.();
    this.layer.remove();
  }

  private render() {
    const item = this.items[this.index];
    if (!item) return;
    this.removePeek();
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this.trackX = 0;
    this.dragY = 0;
    this.stepping = false;
    this.zoom.replaceChildren(this.buildMedia(item));
    this.counter.textContent = this.items.length > 1 ? `${this.index + 1}/${this.items.length}` : '';
    this.layer.setAttribute('aria-label', item.type === 'video' ? '视频预览' : '图片预览');
    this.saveButton.hidden = item.type === 'video' || !this.options.onSave;
    this.previousButton.disabled = this.index === 0;
    this.nextButton.disabled = this.index === this.items.length - 1;
    this.paint();
    this.preload();
  }

  private buildMedia(item: PreviewItem) {
    if (item.type === 'video') {
      const video = document.createElement('video');
      video.controls = true;
      video.autoplay = true;
      video.playsInline = true;
      video.src = item.url;
      if (item.poster) video.poster = item.poster;
      return video;
    }
    const image = document.createElement('img');
    image.alt = '';
    image.draggable = false;
    image.decoding = 'async';
    if (this.options.referrerPolicy) image.referrerPolicy = this.options.referrerPolicy as ReferrerPolicy;
    image.src = item.url;
    return image;
  }

  /**
   * 预排项只是一个视觉替身。用背景图而不是 <img>，
   * 是为了在切换动画期间 DOM 里始终只有一个真实媒体元素。
   */
  private buildPeek(item: PreviewItem) {
    const holder = document.createElement('div');
    holder.className = 'fmp-preview-peek-media';
    if (item.type === 'video') {
      if (item.poster) holder.style.backgroundImage = `url(${JSON.stringify(item.poster)})`;
      return holder;
    }
    holder.style.backgroundImage = `url(${JSON.stringify(item.url)})`;
    return holder;
  }

  private preload() {
    for (const offset of [-1, 1]) {
      const item = this.items[this.index + offset];
      if (!item || item.type === 'video') continue;
      const image = new Image();
      if (this.options.referrerPolicy) image.referrerPolicy = this.options.referrerPolicy as ReferrerPolicy;
      image.src = item.url;
    }
  }

  private paint() {
    this.track.style.transform = `translate3d(${this.trackX}px, 0, 0)`;
    const dismiss = Math.max(0, this.dragY);
    this.stage.style.transform = dismiss
      ? `translate3d(0, ${dismiss}px, 0) scale(${1 - Math.min(0.16, dismiss / 2400)})`
      : '';
    this.zoom.style.transform =
      this.scale === 1 && this.tx === 0 && this.ty === 0
        ? ''
        : `translate3d(${this.tx}px, ${this.ty}px, 0) scale(${this.scale})`;
    this.layer.style.backgroundColor = dismiss ? `rgba(0, 0, 0, ${1 - Math.min(0.62, dismiss / 620)})` : '';
  }

  private setChrome(visible: boolean) {
    this.chromeVisible = visible;
    this.layer.classList.toggle('is-chrome-hidden', !visible);
    if (!visible) this.closeMenu();
    this.scheduleAutoHide();
  }

  private scheduleAutoHide() {
    this.clearAutoHide();
    if (!this.touchOnly || !this.chromeVisible || !this.menu.hidden) return;
    this.autoHideTimer = setTimeout(() => {
      this.autoHideTimer = null;
      if (this.menu.hidden) this.setChrome(false);
    }, AUTO_HIDE_DELAY);
  }

  private clearAutoHide() {
    if (this.autoHideTimer) clearTimeout(this.autoHideTimer);
    this.autoHideTimer = null;
  }

  private clearTapClose() {
    if (this.tapCloseTimer) clearTimeout(this.tapCloseTimer);
    this.tapCloseTimer = null;
  }

  private openMenu() {
    if (!this.options.showMenu || !this.menu.hidden) return;
    this.menu.hidden = false;
    this.setChrome(true);
    this.clearAutoHide();
  }

  private closeMenu() {
    this.menu.hidden = true;
  }

  private onMenuClick(event: MouseEvent) {
    const target = (event.target as Element).closest('[data-action]');
    if (!target) {
      this.closeMenu();
      return;
    }
    const action = target.getAttribute('data-action');
    if (action === 'save') void this.save();
    else if (action === 'cancel') this.closeMenu();
  }

  private async save() {
    const item = this.items[this.index];
    if (!item || !this.options.onSave) return;
    this.closeMenu();
    try {
      await this.options.onSave(item);
    } catch {
      // 保存失败不打断预览；客户端同样是静默失败
    }
  }

  private onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.step(-1);
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.step(1);
    }
  }

  private step(direction: number) {
    if (this.stepping) return;
    const next = this.index + direction;
    if (next < 0 || next >= this.items.length) return;
    this.stepping = true;
    this.ensurePeek(direction);
    const width = this.stage.clientWidth || 1;
    this.animateValue(0, -direction * width, this.tokens.pageSettle, value => {
      this.trackX = value;
      this.paint();
    }, () => {
      this.index = next;
      this.trackX = 0;
      this.stepping = false;
      this.render();
    });
  }

  private beginDrag() {
    this.cancelAnimations();
    this.baseScale = this.scale;
    this.baseTx = this.tx;
    this.baseTy = this.ty;
    this.trackX = 0;
    this.dragY = 0;
    this.paint();
  }

  private moveDrag(state: DragState) {
    if (this.scale > 1.01) {
      const bounds = this.panBounds();
      this.tx = rubber(this.baseTx + state.dx, -bounds.x, bounds.x);
      this.ty = rubber(this.baseTy + state.dy, -bounds.y, bounds.y);
      this.paint();
      return;
    }

    if (Math.abs(state.dx) > Math.abs(state.dy)) {
      const width = this.stage.clientWidth || 1;
      const direction = state.dx < 0 ? 1 : -1;
      const neighbor = this.items[this.index + direction];
      if (neighbor) {
        this.trackX = clamp(state.dx, -width, width);
        this.ensurePeek(direction);
      } else {
        this.trackX = rubber(state.dx, -width * 0.14, width * 0.14);
        this.removePeek();
      }
    } else if (state.dy > 0) {
      this.dragY = state.dy;
    }
    this.paint();
  }

  private endDrag(state: DragState) {
    if (this.scale > 1.01) {
      this.settleZoom();
      return;
    }
    if (Math.abs(state.dx) > Math.abs(state.dy)) {
      this.finishSwipe(state);
      return;
    }
    this.finishDismiss(state);
  }

  private finishSwipe(state: DragState) {
    const width = this.stage.clientWidth || 1;
    const direction = this.trackX < 0 ? 1 : -1;
    const neighbor = this.items[this.index + direction];
    const commit = !!neighbor && (Math.abs(this.trackX) > width * SWIPE_RATIO || Math.abs(state.vx) > SWIPE_VELOCITY);
    if (!commit) {
      this.springValue(this.trackX, 0, state.vx * 1000, value => {
        this.trackX = value;
        this.paint();
      }, () => this.removePeek());
      return;
    }
    this.animateValue(this.trackX, -direction * width, this.tokens.snapBack, value => {
      this.trackX = value;
      this.paint();
    }, () => {
      this.index += direction;
      this.trackX = 0;
      this.render();
    });
  }

  private finishDismiss(state: DragState) {
    const height = this.stage.clientHeight || 1;
    if (this.dragY > this.tokens.previewDismissDistance || state.vy > this.tokens.previewDismissVelocity) {
      this.animateValue(this.dragY, height, 210, value => {
        this.dragY = value;
        this.paint();
      }, () => this.destroy());
      return;
    }
    this.springValue(this.dragY, 0, state.vy * 1000, value => {
      this.dragY = value;
      this.paint();
    });
  }

  private beginPinch() {
    this.cancelAnimations();
    this.removePeek();
    this.trackX = 0;
    this.dragY = 0;
    this.baseScale = this.scale;
    this.baseTx = this.tx;
    this.baseTy = this.ty;
    this.paint();
  }

  private movePinch(state: PinchState) {
    const rect = this.stage.getBoundingClientRect();
    const point = {
      x: state.center.x - rect.left - rect.width / 2,
      y: state.center.y - rect.top - rect.height / 2
    };
    const next = clamp(this.baseScale * state.scale, 0.85, MAX_SCALE);
    const localX = (point.x - this.baseTx) / this.baseScale;
    const localY = (point.y - this.baseTy) / this.baseScale;
    this.scale = next;
    this.tx = point.x - localX * next;
    this.ty = point.y - localY * next;
    this.paint();
  }

  private endPinch() {
    this.settleZoom();
  }

  private settleZoom() {
    if (this.scale <= 1.02) {
      this.animateView(1, 0, 0, this.tokens.snapBack);
      return;
    }
    const bounds = this.panBounds();
    this.animateView(this.scale, clamp(this.tx, -bounds.x, bounds.x), clamp(this.ty, -bounds.y, bounds.y), this.tokens.snapBack);
  }

  private zoomAt(point: GesturePoint) {
    if (this.scale > 1.01) {
      this.animateView(1, 0, 0, this.tokens.snapBack);
      return;
    }
    const rect = this.stage.getBoundingClientRect();
    const x = point.x - rect.left - rect.width / 2;
    const y = point.y - rect.top - rect.height / 2;
    const scale = DOUBLE_TAP_SCALE;
    this.animateView(scale, x * (1 - scale), y * (1 - scale), this.tokens.zoomEnter);
  }

  private animateView(scale: number, tx: number, ty: number, duration: number) {
    const from = { scale: this.scale, tx: this.tx, ty: this.ty };
    this.animateValue(0, 1, duration, progress => {
      this.scale = from.scale + (scale - from.scale) * progress;
      this.tx = from.tx + (tx - from.tx) * progress;
      this.ty = from.ty + (ty - from.ty) * progress;
      this.paint();
    });
  }

  private panBounds() {
    const media = this.zoom.firstElementChild as HTMLElement | null;
    const width = media?.offsetWidth || this.stage.clientWidth;
    const height = media?.offsetHeight || this.stage.clientHeight;
    return {
      x: Math.max(0, (width * this.scale - this.stage.clientWidth) / 2),
      y: Math.max(0, (height * this.scale - this.stage.clientHeight) / 2)
    };
  }

  private ensurePeek(direction: number) {
    const item = this.items[this.index + direction];
    if (!item) return;
    if (this.peek && this.peekDirection === direction) return;
    this.removePeek();
    const peek = document.createElement('div');
    peek.className = 'fmp-preview-slide fmp-preview-peek';
    peek.style.transform = `translateX(${direction > 0 ? 100 : -100}%)`;
    const wrap = document.createElement('div');
    wrap.className = 'fmp-preview-zoom';
    wrap.appendChild(this.buildPeek(item));
    peek.appendChild(wrap);
    this.track.appendChild(peek);
    this.peek = peek;
    this.peekDirection = direction;
  }

  private removePeek() {
    this.peek?.remove();
    this.peek = null;
    this.peekDirection = 0;
  }

  private animateValue(from: number, to: number, duration: number, apply: (value: number) => void, done?: () => void) {
    this.cancelAnimations();
    const animation = tween({
      duration,
      easing: easeOutCubic,
      onUpdate: progress => apply(from + (to - from) * progress),
      onDone: () => {
        this.animations.delete(animation);
        done?.();
      }
    });
    this.animations.add(animation);
  }

  private springValue(from: number, to: number, velocity: number, apply: (value: number) => void, done?: () => void) {
    this.cancelAnimations();
    const animation = spring({
      from,
      to,
      velocity,
      onUpdate: apply,
      onDone: () => {
        this.animations.delete(animation);
        done?.();
      }
    });
    this.animations.add(animation);
  }

  private cancelAnimations() {
    for (const animation of this.animations) animation.cancel();
    this.animations.clear();
  }
}

export function openPreviewViewer(options: PreviewViewerOptions): PreviewViewerHandle {
  const viewer = new PreviewViewer(options);
  viewer.open();
  return viewer;
}
