/**
 * 原生组件
 *
 * 用自定义元素实现：属性变化由浏览器回调，组件内部拿原生 DOM 元素承接，
 * 和业务代码之间只隔一层事件转发。没有用到的组件不注册，也就没有成本。
 */

import { showPicker } from './overlay';
import { REGIONS } from './region';
import { WxText } from './text';
import { WxEditor, WxEditorPortal, EDITOR_CSS } from './editor';
import { WxSelection, SELECTION_CSS } from './selection';
import { eventOwner, eventResult } from './events';
import { resolveDocumentAssetUrl } from './asset-url';
import { booleanProperty, boundAttribute } from './attributes';
import { normalizeSize } from './geometry';
import { getTempFile } from './api/temp-files';
import BUILTIN_HOST_CSS from './builtin-hosts.css';

const elementStates = {
  audioReady: new WeakSet<Element>(),
  bound: new WeakSet<Element>(),
  cameraReady: new WeakSet<Element>(),
  moveReady: new WeakSet<Element>(),
  pickerReady: new WeakSet<Element>(),
  ready: new WeakSet<Element>(),
  swiperReady: new WeakSet<Element>(),
  videoReady: new WeakSet<Element>(),
  viewReady: new WeakSet<Element>()
};

let navigate: (url: string, openType: string) => void = () => {};

export function setNavigator(fn: (url: string, openType: string) => void) {
  navigate = fn;
}

const IMAGE_FIT: Record<string, string> = {
  scaleToFill: 'fill',
  aspectFit: 'contain',
  aspectFill: 'cover',
  widthFix: 'contain',
  heightFix: 'contain'
};

function maxLength(input: HTMLInputElement | HTMLTextAreaElement, value: string | null) {
  const length = value === null ? 140 : Number(value);
  if (length < 0) input.removeAttribute('maxlength');
  else input.maxLength = Number.isFinite(length) ? Math.floor(length) : 140;
}

class WxImage extends HTMLElement {
  static observedAttributes = ['src', 'mode', 'lazy-load', 'forceHttps'];
  private img = document.createElement('img');
  private bound = false;
  private resize = new ResizeObserver(() => this.fitHost());
  private fittedDimension?: { axis: 'width' | 'height'; original: string; applied: string };

  connectedCallback() {
    if (!this.img.parentNode) {
      this.img.setAttribute('data-fmp', 'image');
      this.appendChild(this.img);
    }
    if (!this.bound) {
      this.bound = true;
      this.img.addEventListener('load', () => {
        this.fitHost();
        this.dispatchEvent(
          new CustomEvent('load', {
            bubbles: true,
            composed: true,
            detail: { width: this.img.naturalWidth, height: this.img.naturalHeight }
          })
        );
      });
      this.img.addEventListener('error', () => {
        this.dispatchEvent(
          new CustomEvent('error', {
            bubbles: true,
            composed: true,
            detail: { errMsg: `GET ${this.getAttribute('src') ?? ''} 404 (Not Found)` }
          })
        );
      });
    }
    this.resize.observe(this);
    this.apply();
  }

  disconnectedCallback() { this.resize.disconnect(); }

  attributeChangedCallback() {
    this.apply();
  }

  private apply() {
    const mode = this.getAttribute('mode') ?? 'scaleToFill';
    const axis = mode === 'widthFix' ? 'height' : mode === 'heightFix' ? 'width' : undefined;
    if (this.fittedDimension && this.fittedDimension.axis !== axis) {
      const fitted = this.fittedDimension;
      if (this.style[fitted.axis] === fitted.applied) this.style[fitted.axis] = fitted.original;
      this.fittedDimension = undefined;
    }
    let src = assetUrl(this, this.getAttribute('src'));
    // forceHttps（WebView 特有）：自动把 http 链接换成 https
    if (this.hasAttribute('forceHttps') && /^http:\/\//i.test(src)) src = src.replace(/^http:/i, 'https:');
    if (src && this.img.getAttribute('src') !== src) this.img.src = getTempFile(src)?.url ?? src;
    this.img.loading = this.hasAttribute('lazy-load') ? 'lazy' : 'eager';
    const CROP_MODES = new Set([
      'top', 'bottom', 'center', 'left', 'right',
      'top left', 'top right', 'bottom left', 'bottom right'
    ]);
    this.img.style.width = '100%';
    this.img.style.height = '100%';
    this.img.style.objectPosition = 'center';
    if (CROP_MODES.has(mode)) {
      this.img.style.objectFit = 'none';
      this.img.style.objectPosition = mode;
    } else if (mode === 'widthFix') {
      this.img.style.objectFit = 'fill';
      this.img.style.width = '100%';
      this.img.style.height = 'auto';
    } else if (mode === 'heightFix') {
      this.img.style.objectFit = 'fill';
      this.img.style.width = 'auto';
      this.img.style.height = '100%';
    } else {
      this.img.style.objectFit = IMAGE_FIT[mode] ?? 'fill';
    }
    this.fitHost();
  }

  private fitHost() {
    if (!this.isConnected || !this.img.complete || !this.img.naturalWidth || !this.img.naturalHeight) return;
    const mode = this.getAttribute('mode');
    if (mode !== 'widthFix' && mode !== 'heightFix') return;
    const axis = mode === 'widthFix' ? 'height' : 'width';
    const layout = getComputedStyle(this);
    const size = axis === 'height'
      ? parseFloat(layout.width) * this.img.naturalHeight / this.img.naturalWidth
      : parseFloat(layout.height) * this.img.naturalWidth / this.img.naturalHeight;
    const applied = `${size}px`;
    if (!this.fittedDimension) this.fittedDimension = { axis, original: this.style[axis], applied };
    else if (this.style[axis] !== this.fittedDimension.applied) this.fittedDimension.original = this.style[axis];
    this.fittedDimension.applied = applied;
    if (this.style[axis] !== applied) this.style[axis] = applied;
  }
}

function applySelection(host: HTMLElement, field: HTMLInputElement | HTMLTextAreaElement) {
  const cursor = Number(host.getAttribute('cursor') ?? -1);
  const start = Number(host.getAttribute('selection-start') ?? -1);
  const end = Number(host.getAttribute('selection-end') ?? -1);
  try {
    if (start >= 0 && end >= 0) field.setSelectionRange(start, end);
    else if (cursor >= 0) field.setSelectionRange(cursor, cursor);
  } catch {
    /* Native number/password controls may not expose selection. */
  }
}

class WxInput extends HTMLElement {
  static observedAttributes = [
    'value',
    'placeholder',
    'password',
    'type',
    'disabled',
    'maxlength',
    'focus',
    'auto-focus',
    'cursor',
    'selection-start',
    'selection-end',
    'confirm-type',
    'cursor-color',
    'placeholder-class'
  ];
  private input = document.createElement('input');
  private lastKeyCode = 0;
  private valueAtFocus = '';

  connectedCallback() {
    const initial = !this.input.parentNode;
    if (initial) {
      this.input.style.width = '100%';
      this.input.style.height = '100%';
      this.input.style.border = '0';
      this.input.style.padding = '0';
      this.input.style.margin = '0';
      this.input.style.boxSizing = 'border-box';
      this.input.style.outline = 'none';
      this.input.style.background = 'transparent';
      this.input.style.font = 'inherit';
      this.input.style.color = 'inherit';
      // 原生 input 的 text-align 默认不复用宿主计算值；补齐后才能继承 WXSS 的 text-align
      this.input.style.textAlign = 'inherit';
      // 原生事件不再冒泡出去，统一换成小程序语义的 CustomEvent（带 detail.value）
      this.input.addEventListener('input', event => {
        event.stopPropagation();
        const value = this.emit('input', { value: this.input.value, cursor: this.input.selectionStart ?? this.input.value.length, keyCode: this.lastKeyCode });
        if (typeof value === 'string') this.input.value = value;
      });
      this.input.addEventListener('keydown', event => {
        this.lastKeyCode = event.keyCode;
        if (event.key !== 'Enter') return;
        this.emit('confirm', { value: this.input.value });
      });
      this.input.addEventListener('focus', () => {
        this.valueAtFocus = this.input.value;
        this.emit('focus', { value: this.input.value, height: 0 });
      });
      this.input.addEventListener('blur', () => {
        this.emit('blur', { value: this.input.value, height: 0 });
        // 官方 change：键盘非聚焦状态内容改变时触发
        if (this.input.value !== this.valueAtFocus) this.emit('change', { value: this.input.value });
      });
      this.appendChild(this.input);
    }
    this.apply(initial, initial);
  }

  attributeChangedCallback(name: string, previous: string | null, value: string | null) {
    if (previous !== value || name === 'value') this.apply(name === 'value', name === 'focus', name);
  }

  __reset() {
    this.setAttribute('value', '');
    this.input.value = '';
  }

  get value() {
    return this.input.value;
  }

  private emit(type: string, detail: Record<string, unknown>) {
    const event = new CustomEvent(type, { detail });
    this.dispatchEvent(event);
    return eventResult(event);
  }

  private apply(valueChanged = false, focusChanged = false, attribute?: string) {
    if (!this.input) return;
    const value = this.getAttribute('value') ?? '';
    if (valueChanged && this.input.value !== value) this.input.value = value;
    this.input.placeholder = this.getAttribute('placeholder') ?? '';
    this.input.type = this.getAttribute('password') !== null ? 'password' : this.getAttribute('type') || 'text';
    this.input.disabled = this.getAttribute('disabled') !== null;
    maxLength(this.input, this.getAttribute('maxlength'));
    const cursorColor = this.getAttribute('cursor-color');
    this.input.style.caretColor = cursorColor || '';
    applyPlaceholderClass(this, this.input, this.getAttribute('placeholder-class'), 'fmp-input-placeholder');
    if (focusChanged) {
      if (this.hasAttribute('focus') || this.hasAttribute('auto-focus')) this.input.focus();
      else this.input.blur();
    }
    // 光标/选区只在聚焦与选区属性变化时生效；value 受控回写不能把光标拉回旧选区
    if (!attribute || attribute === 'focus' || attribute === 'auto-focus' || attribute === 'cursor' || attribute === 'selection-start' || attribute === 'selection-end') {
      applySelection(this, this.input);
    }
  }
}

/** placeholder-class：官方只支持 color / font-size / font-weight，且只作用于占位符。
 * 用一个不可见探针读出这个类在当前作用域下的计算值，再映射到内部原生元素的 ::placeholder。 */
function applyPlaceholderClass(host: HTMLElement, field: HTMLElement, className: string | null, marker: string) {
  field.classList.remove(marker);
  field.style.removeProperty('--fmp-placeholder-color');
  field.style.removeProperty('--fmp-placeholder-size');
  field.style.removeProperty('--fmp-placeholder-weight');
  if (!className) return;
  const probe = document.createElement('span');
  probe.className = className;
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;width:0;height:0';
  host.appendChild(probe);
  const style = getComputedStyle(probe);
  field.style.setProperty('--fmp-placeholder-color', style.color);
  field.style.setProperty('--fmp-placeholder-size', style.fontSize);
  field.style.setProperty('--fmp-placeholder-weight', style.fontWeight);
  probe.remove();
  field.classList.add(marker);
}

class WxTextarea extends HTMLElement {
  static observedAttributes = [
    'value',
    'placeholder',
    'disabled',
    'maxlength',
    'auto-height',
    'focus',
    'auto-focus',
    'cursor',
    'selection-start',
    'selection-end',
    'placeholder-class',
    // WebView 特有：浏览器宿主没有原生键盘层，这两个属性只接受不生效
    'fixed',
    'show-confirm-bar'
  ];
  private area = document.createElement('textarea');
  private lastKeyCode = 0;
  private lastLineHeight = -1;

  get value() {
    return this.area.value;
  }

  connectedCallback() {
    const initial = !this.area.parentNode;
    if (initial) {
      this.area.style.cssText =
        'position:absolute;left:0;top:0;width:100%;height:100%;box-sizing:border-box;padding:inherit;border:0;outline:none;background:transparent;font:inherit;line-height:1.2;color:inherit;text-align:inherit;resize:none';
      this.area.addEventListener('input', event => {
        event.stopPropagation();
        const value = this.emit('input', { value: this.area.value, cursor: this.area.selectionStart ?? this.area.value.length, keyCode: this.lastKeyCode });
        if (typeof value === 'string') this.area.value = value;
        this.resize();
      });
      this.area.addEventListener('keydown', event => {
        this.lastKeyCode = event.keyCode;
        if (event.key !== 'Enter') return;
        // 官方 textarea 默认 confirm-type="return"：回车插入换行；其余取值把回车当确认键
        const confirmType = this.getAttribute('confirm-type') ?? 'return';
        if (confirmType === 'return') return;
        event.preventDefault();
        this.emit('confirm', { value: this.area.value });
      });
      this.area.addEventListener('focus', () => this.emit('focus', { value: this.area.value, height: 0 }));
      this.area.addEventListener('blur', () => this.emit('blur', { value: this.area.value, height: 0 }));
      this.appendChild(this.area);
    }
    this.apply(initial);
  }

  private emit(type: string, detail: Record<string, unknown>) {
    const event = new CustomEvent(type, { detail });
    this.dispatchEvent(event);
    return eventResult(event);
  }

  /** auto-height：输入时按内容撑高，高度变化触发 linechange */
  private resize() {
    if (!this.hasAttribute('auto-height')) return;
    this.area.style.height = 'auto';
    const height = this.area.scrollHeight;
    this.area.style.height = `${height}px`;
    this.style.height = `${height}px`;
    if (height !== this.lastLineHeight) {
      this.lastLineHeight = height;
      const lineHeight = parseFloat(getComputedStyle(this.area).lineHeight) || height;
      this.emit('linechange', {
        height,
        heightRpx: Math.round((height * 750) / (window.innerWidth || 750)),
        lineHeight,
        lineCount: Math.max(1, Math.round(height / lineHeight))
      });
    }
  }

  attributeChangedCallback(name: string, previous: string | null, value: string | null) {
    if (previous !== value || name === 'value') this.apply(name === 'value', name);
  }

  __reset() {
    this.setAttribute('value', '');
    this.area.value = '';
    this.resize();
  }

  private apply(valueChanged = false, attribute?: string) {
    if (!this.area) return;
    const value = this.getAttribute('value') ?? '';
    if (valueChanged && this.area.value !== value) this.area.value = value;
    this.area.placeholder = this.getAttribute('placeholder') ?? '';
    this.area.disabled = this.getAttribute('disabled') !== null;
    maxLength(this.area, this.getAttribute('maxlength'));
    applyPlaceholderClass(this, this.area, this.getAttribute('placeholder-class'), 'fmp-textarea-placeholder');
    this.resize();
    // 聚焦/失焦与选区只随 focus 类属性变化，value 受控回写不打断正在输入的光标
    if (!attribute || attribute === 'focus' || attribute === 'auto-focus') {
      if (this.hasAttribute('focus') || this.hasAttribute('auto-focus')) this.area.focus();
      else if (document.activeElement === this.area) this.area.blur();
    }
    if (!attribute || attribute === 'focus' || attribute === 'auto-focus' || attribute === 'cursor' || attribute === 'selection-start' || attribute === 'selection-end') {
      applySelection(this, this.area);
    }
  }
}

class WxSwitch extends HTMLElement {
  static observedAttributes = ['checked', 'disabled', 'color', 'type'];
  private box = document.createElement('input');

  connectedCallback() {
    if (!this.box.parentNode) {
      this.box.type = 'checkbox';
      this.box.className = 'fmp-switch__track';
      this.box.addEventListener('change', event => {
        event.stopPropagation();
        this.toggleAttribute('checked', this.box.checked);
        this.dispatchEvent(new CustomEvent('change', { detail: { value: this.box.checked }, bubbles: true }));
      });
      this.appendChild(this.box);
    }
    this.apply();
  }

  attributeChangedCallback() { this.apply(); }

  private apply() {
    this.box.checked = booleanProperty(this, 'checked') ?? false;
    this.box.disabled = booleanProperty(this, 'disabled') ?? false;
    const checkbox = this.getAttribute('type') === 'checkbox';
    this.box.setAttribute('role', checkbox ? 'checkbox' : 'switch');
    this.box.setAttribute('aria-label', this.getAttribute('aria-label') ?? '');
    this.style.setProperty('--fmp-switch-tint', this.getAttribute('color') || (checkbox ? '#09bb07' : '#07c160'));
  }
}

class WxSlider extends HTMLElement {
  static observedAttributes = ['value', 'min', 'max', 'step', 'disabled', 'activecolor', 'active-color', 'selected-color', 'color', 'background-color', 'show-value', 'block-size', 'block-color'];
  private range = document.createElement('input');
  private layout = document.createElement('div');
  private track = document.createElement('div');
  private fill = document.createElement('div');
  private output = document.createElement('output');

  connectedCallback() {
    if (!this.range.parentNode) {
      const row = document.createElement('div');
      row.className = 'fmp-slider__row';
      this.layout.className = 'fmp-slider__rail';
      this.track.className = 'fmp-slider__groove';
      this.fill.className = 'fmp-slider__fill';
      this.track.setAttribute('aria-hidden', 'true');
      this.track.appendChild(this.fill);
      this.range.type = 'range';
      this.range.className = 'fmp-slider__thumb-input';
      this.output.className = 'fmp-slider__value';
      this.output.setAttribute('aria-live', 'off');
      for (const [native, type] of [['input', 'changing'], ['change', 'change']]) {
        this.range.addEventListener(native, event => {
          event.stopPropagation();
          this.setAttribute('value', this.range.value);
          this.dispatchEvent(new CustomEvent(type, { detail: { value: Number(this.range.value) } }));
        });
      }
      this.layout.append(this.track, this.range);
      row.append(this.layout, this.output);
      this.appendChild(row);
    }
    this.apply();
  }

  attributeChangedCallback() { this.apply(); }

  private apply() {
    this.range.min = this.getAttribute('min') ?? '0';
    this.range.max = this.getAttribute('max') ?? '100';
    this.range.step = this.getAttribute('step') ?? '1';
    const value = this.getAttribute('value') ?? this.range.min;
    if (this.range.value !== value) this.range.value = value;
    const disabled = booleanProperty(this, 'disabled') ?? false;
    this.range.disabled = disabled;
    const size = Math.max(12, Math.min(28, Number(this.getAttribute('block-size') ?? 28) || 28));
    this.layout.style.setProperty('--fmp-slider-thumb', `${size}px`);
    this.layout.style.setProperty('--fmp-slider-thumb-tint', this.getAttribute('block-color') || '#fff');
    const active = this.getAttribute('active-color') || this.getAttribute('activecolor');
    this.fill.style.backgroundColor = disabled ? '#ccc' : active && active.toLowerCase() !== '#1aad19' ? active : this.getAttribute('selected-color') || active || '#1aad19';
    this.track.style.backgroundColor = this.getAttribute('background-color') || this.getAttribute('color') || '#e9e9e9';
    const span = Number(this.range.max) - Number(this.range.min);
    const progress = span > 0 ? (Number(this.range.value) - Number(this.range.min)) / span : 0;
    this.fill.style.width = `${Math.max(0, Math.min(1, progress)) * 100}%`;
    this.output.textContent = this.range.value;
    this.output.hidden = !(booleanProperty(this, 'showValue') ?? false);
  }
}


class WxCamera extends HTMLElement {
  static observedAttributes = ['mode', 'resolution', 'device-position', 'flash', 'frame-size'];
  private video?: HTMLVideoElement;
  private stream?: MediaStream;
  private scanTimer: ReturnType<typeof setInterval> | null = null;

  connectedCallback() {
    if (elementStates.cameraReady.has(this)) return;
    elementStates.cameraReady.add(this);
    void this.start();
  }

  disconnectedCallback() {
    this.stop(true);
  }

  attributeChangedCallback() {
    if (this.isConnected && elementStates.cameraReady.has(this)) void this.start();
  }

  private async start() {
    this.stop(true);
    if (!navigator.mediaDevices?.getUserMedia) {
      this.fail('camera:fail getUserMedia is not available in this host');
      return;
    }
    const resolution = this.getAttribute('resolution') ?? 'medium';
    const ideal = resolution === 'high' ? 1920 : resolution === 'low' ? 640 : 1280;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: this.getAttribute('device-position') === 'front' ? 'user' : 'environment',
          width: { ideal },
          height: { ideal: Math.round((ideal * 9) / 16) }
        },
        audio: false
      });
    } catch (error) {
      // 用户拒绝摄像头权限时派发 error
      this.fail(`camera:fail ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    const video = this.video ?? (this.video = document.createElement('video'));
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block';
    video.srcObject = this.stream;
    if (!video.parentNode) this.appendChild(video);
    this.querySelector('.fmp-camera__placeholder')?.remove();
    void this.applyFlash();
    for (const track of this.stream.getVideoTracks()) {
      track.addEventListener('ended', () => this.dispatchEvent(new CustomEvent('stop', { detail: { errMsg: 'camera:stop' } })));
    }
    this.dispatchEvent(new CustomEvent('initdone', { detail: { errMsg: 'camera:initdone' } }));
    if (this.getAttribute('mode') === 'scanCode') this.startScan();
  }

  private async applyFlash() {
    const flash = this.getAttribute('flash') ?? 'auto';
    const track = this.stream?.getVideoTracks()[0];
    if (!track || flash === 'auto') return;
    try {
      await track.applyConstraints({ advanced: [{ torch: flash === 'on' } as any] });
    } catch {
      /* 宿主不支持 torch 时忽略 */
    }
  }

  /** mode="scanCode"：宿主有 BarcodeDetector 时轮询识别，否则不派发 scancode */
  private startScan() {
    const Detector = (globalThis as any).BarcodeDetector;
    if (!Detector || !this.video) return;
    const detector = new Detector();
    this.scanTimer = setInterval(() => {
      void detector
        .detect(this.video!)
        .then((results: any[]) => {
          if (results?.length) {
            this.dispatchEvent(new CustomEvent('scancode', { detail: { result: results[0].rawValue } }));
          }
        })
        .catch(() => undefined);
    }, 300);
  }

  private stop(silent: boolean) {
    if (this.scanTimer) clearInterval(this.scanTimer);
    this.scanTimer = null;
    const hadStream = !!this.stream;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = undefined;
    if (hadStream && !silent) this.dispatchEvent(new CustomEvent('stop', { detail: { errMsg: 'camera:stop' } }));
  }

  private fail(errMsg: string) {
    if (!this.querySelector('.fmp-camera__placeholder')) {
      const view = document.createElement('div');
      view.className = 'fmp-camera__placeholder';
      view.textContent = '未找到摄像头';
      this.appendChild(view);
    }
    this.dispatchEvent(new CustomEvent('error', { detail: { errMsg } }));
  }
}

/** 属性里存的 JSON（picker 的 range / value 可能是数组） */
function jsonAttr(el: Element, name: string, fallback: any) {
  const raw = el.getAttribute(name);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function pad2(value: number) {
  return String(value).padStart(2, '0');
}

/** picker：点击弹出滚轮选择器，change 事件的 detail.value 按模式给出索引或字符串 */
class WxPicker extends HTMLElement {
  static observedAttributes = ['mode', 'range', 'range-key', 'value', 'start', 'end', 'fields', 'level', 'custom-item'];
  private selectedValue?: { value: unknown };

  connectedCallback() {
    if (elementStates.pickerReady.has(this)) return;
    elementStates.pickerReady.add(this);
    this.addEventListener('click', () => {
      if (this.getAttribute('disabled') !== null) return;
      this.open();
    });
  }

  __value() {
    if (this.selectedValue) return this.selectedValue.value;
    const mode = this.getAttribute('mode') ?? 'selector';
    return mode === 'multiSelector' || mode === 'region' ? jsonAttr(this, 'value', []) : (this.getAttribute('value') ?? '');
  }

  __reset() {
    const mode = this.getAttribute('mode') ?? 'selector';
    this.setValue(mode === 'selector' ? -1 : mode === 'multiSelector' || mode === 'region' ? [] : '');
  }

  attributeChangedCallback(name: string) {
    if (name === 'value') this.selectedValue = undefined;
  }

  private setValue(value: unknown) {
    this.setAttribute('value', typeof value === 'string' ? value : JSON.stringify(value));
    this.selectedValue = { value };
  }

  private emit(type: string, detail: Record<string, unknown>) {
    if (type === 'change') this.setValue(detail.value);
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  private overlay(): HTMLElement | null {
    return document.querySelector('.fmp-overlay');
  }

  private open() {
    const overlay = this.overlay();
    if (!overlay) return;
    const mode = this.getAttribute('mode') ?? 'selector';
    const headerText = this.getAttribute('header-text') ?? '';

    if (mode === 'time') {
      this.openTime(overlay, headerText);
      return;
    }
    if (mode === 'date') {
      this.openDate(overlay, headerText);
      return;
    }
    if (mode === 'region') {
      this.openRegion(overlay, headerText);
      return;
    }

    const range = jsonAttr(this, 'range', []) as any[];
    const rangeKey = this.getAttribute('range-key');
    const label = (item: any) => (item && typeof item === 'object' && rangeKey ? String(item[rangeKey] ?? '') : String(item ?? ''));

    if (mode === 'multiSelector') {
      const columns = (range as any[][]).map(column => ({ values: (column ?? []).map(label) }));
      const current = (jsonAttr(this, 'value', []) as number[]) ?? [];
      const session = showPicker(overlay, {
        title: headerText,
        columns: columns.map((column, index) => ({ ...column, defaultIndex: current[index] ?? 0 })),
        onColumnChange: (columnIndex, valueIndex) => {
          const previous = this.getAttribute('value');
          this.emit('columnchange', { column: columnIndex, value: valueIndex });
          // 父级 setData 更新 range 后再刷新后续列
          setTimeout(() => {
            const next = jsonAttr(this, 'range', []) as any[][];
            const selected = jsonAttr(this, 'value', []) as number[];
            session.update(
              next.map(column => ({ values: (column ?? []).map(label) })),
              previous === this.getAttribute('value') ? undefined : selected
            );
          }, 30);
        },
        onConfirm: indexes => this.emit('change', { value: indexes }),
        onCancel: () => this.emit('cancel', {})
      });
      return;
    }

    const values = (range as any[]).map(label);
    const index = Number(jsonAttr(this, 'value', 0)) || 0;
    showPicker(overlay, {
      title: headerText,
      columns: [{ values, defaultIndex: index }],
      onConfirm: ([selected]) => this.emit('change', { value: selected }),
      onCancel: () => this.emit('cancel', {})
    });
  }

  private openTime(overlay: HTMLElement, title: string) {
    const current = (this.getAttribute('value') || '00:00').split(':').map(Number);
    const parse = (text: string | null, fallback: number) => {
      const [hour, minute] = text ? text.split(':').map(Number) : [fallback, 0];
      return { hour: Number.isFinite(hour) ? hour : fallback, minute: Number.isFinite(minute) ? minute : 0 };
    };
    const start = parse(this.getAttribute('start'), 0);
    const end = parse(this.getAttribute('end'), 23);

    const hours: string[] = [];
    for (let hour = start.hour; hour <= end.hour; hour++) hours.push(pad2(hour));

    showPicker(overlay, {
      title,
      columns: [
        { values: hours, label: '时', defaultIndex: Math.max(0, hours.indexOf(pad2(current[0] || 0))) },
        {
          label: '分',
          values: Array.from({ length: 60 }, (_, minute) => pad2(minute)),
          defaultIndex: Number.isFinite(current[1]) ? current[1] : 0
        }
      ],
      onConfirm: ([hourIndex, minuteIndex]) => {
        this.emit('change', { value: `${hours[hourIndex] ?? '00'}:${pad2(minuteIndex ?? 0)}` });
      },
      onCancel: () => this.emit('cancel', {})
    });
  }

  private openDate(overlay: HTMLElement, title: string) {
    const fields = this.getAttribute('fields') ?? 'day';
    const value = this.getAttribute('value') || '2026-01-01';
    const [year, month, day] = value.split('-').map(Number);
    const start = (this.getAttribute('start') || '1900-01-01').split('-').map(Number);
    const end = (this.getAttribute('end') || '2100-12-31').split('-').map(Number);

    const years: string[] = [];
    for (let y = start[0]; y <= end[0]; y++) years.push(String(y));
    const months = Array.from({ length: 12 }, (_, index) => pad2(index + 1));
    const daysInMonth = (y: number, m: number) => new Date(y, m, 0).getDate();
    let days = Array.from({ length: daysInMonth(year, month) }, (_, index) => pad2(index + 1));

    const columns =
      fields === 'year'
        ? [{ values: years, label: '年', defaultIndex: Math.max(0, years.indexOf(String(year))) }]
        : fields === 'month'
          ? [
              { values: years, label: '年', defaultIndex: Math.max(0, years.indexOf(String(year))) },
              { values: months, label: '月', defaultIndex: month - 1 }
            ]
          : [
              { values: years, label: '年', defaultIndex: Math.max(0, years.indexOf(String(year))) },
              { values: months, label: '月', defaultIndex: month - 1 },
              { values: days, label: '日', defaultIndex: day - 1 }
            ];

    let selectedYear = year, selectedMonth = month;
    const session = showPicker(overlay, {
      title,
      columns,
      onColumnChange: (columnIndex, valueIndex) => {
        if (fields !== 'day' || columnIndex > 1) return;
        if (columnIndex === 0) selectedYear = Number(years[valueIndex]);
        if (columnIndex === 1) selectedMonth = valueIndex + 1;
        const nextYear = selectedYear, nextMonth = selectedMonth;
        const nextDays = Array.from({ length: daysInMonth(nextYear, nextMonth) }, (_, index) => pad2(index + 1));
        setTimeout(() => {
          days = nextDays;
          session.update(
            [
              { values: years, label: '年', defaultIndex: Math.max(0, years.indexOf(String(nextYear))) },
              { values: months, label: '月', defaultIndex: nextMonth - 1 },
              { values: nextDays, label: '日', defaultIndex: 0 }
            ],
            [Math.max(0, years.indexOf(String(nextYear))), nextMonth - 1, Math.min(session.selectedIndexes()[2] ?? 0, nextDays.length - 1)]
          );
        }, 30);
      },
      onConfirm: indexes => {
        const y = years[indexes[0]] ?? String(year);
        const m = months[indexes[1] ?? 0] ?? pad2(month);
        const d = days[indexes[2] ?? 0] ?? pad2(day);
        this.emit('change', { value: fields === 'year' ? y : fields === 'month' ? `${y}-${m}` : `${y}-${m}-${d}` });
      },
      onCancel: () => this.emit('cancel', {})
    });
  }

  private openRegion(overlay: HTMLElement, title: string) {
    const level = this.getAttribute('level') ?? 'region';
    const custom = this.getAttribute('custom-item');
    const current = (jsonAttr(this, 'value', []) as string[]) ?? [];

    const provinces = REGIONS;
    const provinceIndex = Math.max(
      0,
      provinces.findIndex(province => province.name === current[0])
    );
    const cities = provinces[provinceIndex]?.children ?? [];
    const cityIndex = Math.max(
      0,
      cities.findIndex(city => city.name === current[1])
    );
    const districts = cities[cityIndex]?.children ?? [];
    const districtIndex = Math.max(
      0,
      districts.findIndex(district => district.name === current[2])
    );

    const names = (nodes: { name: string }[]) => nodes.map(node => node.name);
    const withCustom = (list: string[]) => (custom ? [custom, ...list] : list);

    const columns =
      level === 'city'
        ? [
            { values: names(provinces), defaultIndex: provinceIndex },
            { values: names(cities), defaultIndex: cityIndex }
          ]
        : level === 'sub-district'
          ? [
              { values: names(provinces), defaultIndex: provinceIndex },
              { values: names(cities), defaultIndex: cityIndex },
              { values: names(districts), defaultIndex: districtIndex },
              { values: withCustom(['全部街道']), defaultIndex: 0 }
            ]
          : [
              { values: names(provinces), defaultIndex: provinceIndex },
              { values: names(cities), defaultIndex: cityIndex },
              { values: names(districts), defaultIndex: districtIndex }
            ];

    const session = showPicker(overlay, {
      title,
      columns,
      onColumnChange: (columnIndex, valueIndex) => {
        if (columnIndex >= 2) return;
        const selection = session.selectedIndexes();
        const selectedProvince = columnIndex === 0 ? valueIndex : selection[0];
        const nextProvince = provinces[selectedProvince];
        const nextCities = nextProvince?.children ?? [];
        const nextCity = columnIndex === 1 ? nextCities[valueIndex] : nextCities[0];
        const nextDistricts = nextCity?.children ?? [];
        session.update(
            level === 'city'
              ? [
                  { values: names(provinces), defaultIndex: selectedProvince },
                  { values: names(nextCities), defaultIndex: columnIndex === 1 ? valueIndex : 0 }
                ]
              : [
                  { values: names(provinces), defaultIndex: selectedProvince },
                  { values: names(nextCities), defaultIndex: columnIndex === 1 ? valueIndex : 0 },
                  { values: names(nextDistricts), defaultIndex: 0 }
                ],
            [selectedProvince, columnIndex === 1 ? valueIndex : 0, 0]
          );
      },
      onConfirm: indexes => {
        const province = provinces[indexes[0]];
        const city = province?.children?.[indexes[1] ?? 0];
        const district = city?.children?.[indexes[2] ?? 0];
        const value =
          level === 'city'
            ? [province?.name, city?.name]
            : level === 'sub-district'
              ? [province?.name, city?.name, district?.name, '全部街道']
              : [province?.name, city?.name, district?.name];
        this.emit('change', { value });
      },
      onCancel: () => this.emit('cancel', {})
    });
  }
}

/** picker-view：内嵌的多列滚轮，滚动停下后触发 change */
class WxPickerView extends HTMLElement {
  static observedAttributes = ['value', 'indicator-style', 'indicator-class', 'mask-style', 'mask-class'];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private suppressScroll = 0;
  private picking = false;
  private columnViews = new Map<HTMLElement, { viewport: HTMLDivElement; indicator: HTMLDivElement; fade: HTMLDivElement }>();
  private resize = new ResizeObserver(() => this.syncScroll());

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = '.layout{display:flex;position:relative;overflow:hidden;height:100%;width:100%;contain:size}slot{display:contents}';
    const layout = document.createElement('div');
    layout.className = 'layout';
    const slot = document.createElement('slot');
    slot.addEventListener('slotchange', () => this.syncScroll());
    layout.appendChild(slot);
    shadow.append(style, layout);
  }

  connectedCallback() { this.resize.observe(this); requestAnimationFrame(() => this.syncScroll()); }
  disconnectedCallback() { this.resize.disconnect(); if (this.timer) clearTimeout(this.timer); }
  attributeChangedCallback() { if (this.isConnected) this.syncScroll(); }

  private itemHeight(): number {
    const indicator = this.columnViews.values().next().value?.indicator;
    return indicator ? parseFloat(getComputedStyle(indicator).height) || 34 : 34;
  }

  private decorationStyle(value: string | null) {
    return (value ?? '').replace(/-?\d+(?:\.\d+)?rpx/g, value => `${normalizeSize(value)}px`);
  }

  private columns(): HTMLElement[] { return Array.from(this.children).filter(node => node.tagName === 'FMP-PICKER-VIEW-COLUMN') as HTMLElement[]; }

  private viewFor(column: HTMLElement) {
    const previous = this.columnViews.get(column);
    if (previous) return previous;
    const shadow = column.shadowRoot ?? column.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = '.viewport{height:100%;overflow-y:auto;scroll-snap-type:y mandatory;scrollbar-width:none;box-sizing:border-box;position:relative}.viewport::-webkit-scrollbar{display:none}slot{display:contents}.rows::slotted(*){height:var(--row-height,34px);scroll-snap-align:center}';
    const viewport = document.createElement('div');
    viewport.className = 'viewport';
    const rows = document.createElement('slot');
    rows.className = 'rows';
    viewport.appendChild(rows);
    viewport.addEventListener('scroll', () => {
      // 程序化对齐初始 value 触发的 scroll 不算用户选择，不应发 change
      if (this.suppressScroll > 0) { this.suppressScroll--; return; }
      if (!this.picking) {
        this.picking = true;
        this.dispatchEvent(new CustomEvent('pickstart', { detail: {} }));
      }
      this.scheduleChange();
    });
    const fade = document.createElement('div');
    fade.slot = 'fmp-picker-view__overlay';
    const indicator = document.createElement('div');
    indicator.slot = 'fmp-picker-view__overlay';
    const decorations = document.createElement('slot');
    decorations.name = 'fmp-picker-view__overlay';
    column.append(fade, indicator);
    shadow.append(style, viewport, decorations);
    const view = { viewport, indicator, fade };
    this.columnViews.set(column, view);
    return view;
  }

  private syncScroll() {
    if (!this.isConnected) return;
    const values = jsonAttr(this, 'value', []) as number[];
    const columns = this.columns();
    for (const [column, view] of this.columnViews) if (!columns.includes(column)) {
      view.fade.remove();
      view.indicator.remove();
      this.columnViews.delete(column);
    }
    columns.forEach(column => {
      const { indicator, fade } = this.viewFor(column);
      indicator.className = `fmp-picker-view__indicator ${this.getAttribute('indicator-class') ?? ''}`;
      fade.className = `fmp-picker-view__fade ${this.getAttribute('mask-class') ?? ''}`;
      indicator.style.cssText = this.decorationStyle(this.getAttribute('indicator-style'));
      fade.style.cssText = this.decorationStyle(this.getAttribute('mask-style'));
    });
    const height = this.itemHeight();
    columns.forEach((column, index) => {
      const { viewport } = this.viewFor(column);
      column.style.setProperty('--row-height', `${height}px`);
      viewport.style.paddingBlock = `${Math.max(0, (column.clientHeight - height) / 2)}px`;
      const target = (values[index] ?? 0) * height;
      if (Math.abs(viewport.scrollTop - target) > 1) { this.suppressScroll++; viewport.scrollTop = target; }
    });
  }

  private scheduleChange() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (!this.isConnected) return;
      const height = this.itemHeight();
      const value = this.columns().map(column => Math.round(this.viewFor(column).viewport.scrollTop / height));
      this.dispatchEvent(new CustomEvent('change', { detail: { value } }));
      if (this.picking) {
        this.picking = false;
        this.dispatchEvent(new CustomEvent('pickend', { detail: {} }));
      }
    }, 120);
  }
}


class FmpAudio extends HTMLElement {
  static observedAttributes = ['src', 'name', 'author', 'poster', 'loop', 'controls'];

  private audio = document.createElement('audio');
  private card = document.createElement('div');
  private cover = document.createElement('div');
  private toggle = document.createElement('div');
  private titleEl = document.createElement('div');
  private authorEl = document.createElement('div');
  private clockEl = document.createElement('div');
  private pendingSeek: number | null = null;
  private lastPublishedTime = 0;

  connectedCallback() {
    if (elementStates.audioReady.has(this)) { this.apply('reconnect'); return; }
    elementStates.audioReady.add(this);

    this.audio.style.display = 'none';
    this.audio.preload = 'metadata';

    const card = this.card;
    card.className = 'fmp-audio__card';
    card.setAttribute('role', 'application');
    card.setAttribute('aria-label', '音频播放器');
    this.cover.className = 'fmp-audio__cover';
    this.toggle.className = 'fmp-audio__toggle is-paused';
    this.toggle.innerHTML = '<svg width="25" height="25" viewBox="0 0 25 25"><circle cx="12.5" cy="12.5" r="11.2" fill="#acacac" stroke="rgba(255,255,255,.85)" stroke-width="1.4"/><path d="M10.1 8.3 17.1 12.5 10.1 16.7Z" fill="#fff"/></svg>';
    this.cover.appendChild(this.toggle);

    const body = document.createElement('div');
    body.className = 'fmp-audio__body';
    this.clockEl.className = 'fmp-audio__clock';
    this.clockEl.textContent = '00:00';
    const meta = document.createElement('div');
    meta.className = 'fmp-audio__meta';
    this.titleEl.className = 'fmp-audio__title';
    this.authorEl.className = 'fmp-audio__author';
    meta.append(this.titleEl, this.authorEl);
    body.append(this.clockEl, meta);

    card.append(this.cover, body);
    this.append(this.audio, card);

    this.toggle.addEventListener('click', event => {
      event.stopPropagation();
      if (this.audio.paused) void this.audio.play().catch(() => undefined);
      else this.audio.pause();
    });
    this.audio.addEventListener('play', () => {
      this.toggle.classList.remove('is-paused');
      this.toggle.innerHTML =
        '<svg width="24" height="24" viewBox="0 0 24 24" fill="#fff"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>';
      this.emit('play');
    });
    this.audio.addEventListener('pause', () => {
      this.toggle.classList.add('is-paused');
      this.toggle.innerHTML = '<svg width="25" height="25" viewBox="0 0 25 25"><circle cx="12.5" cy="12.5" r="11.2" fill="#acacac" stroke="rgba(255,255,255,.85)" stroke-width="1.4"/><path d="M10.1 8.3 17.1 12.5 10.1 16.7Z" fill="#fff"/></svg>';
      this.emit('pause');
    });
    this.audio.addEventListener('timeupdate', () => {
      this.syncTime();
      if (Math.abs(this.audio.currentTime - this.lastPublishedTime) % this.audio.duration >= 1) {
        this.emit('timeupdate', { currentTime: this.audio.currentTime, duration: this.audio.duration });

        this.lastPublishedTime = this.audio.currentTime * 1000;
      }
    });
    this.audio.addEventListener('loadedmetadata', () => this.syncTime());
    this.audio.addEventListener('ended', () => this.emit('ended'));
    this.audio.addEventListener('waiting', () => this.emit('waiting'));
    this.audio.addEventListener('progress', () => this.emit('progress', { buffered: this.audio.currentTime / this.audio.duration * 100 }));
    this.audio.addEventListener('ratechange', () => this.emit('ratechange', { playbackRate: this.audio.playbackRate }));
    this.audio.addEventListener('error', () => {
      const messages: Record<number, string> = { 1: 'MEDIA_ERR_ABORTED', 2: 'MEDIA_ERR_NETWORK', 3: 'MEDIA_ERR_DECODE', 4: 'MEDIA_ERR_SRC_NOT_SUPPORTED' };
      if (this.audio.error) this.emit('error', { errMsg: messages[this.audio.error.code] });
    });
    this.audio.addEventListener('canplay', () => {
      if (this.pendingSeek !== null) { this.audio.currentTime = this.pendingSeek; this.pendingSeek = null; }
    });

    this.apply();
  }

  disconnectedCallback() {
    queueMicrotask(() => {
      if (this.isConnected) return;
      this.pendingSeek = null;
      this.audio.pause(); this.audio.removeAttribute('src'); this.audio.load();
    });
  }

  attributeChangedCallback(name: string) {
    this.apply(name);
  }

  private emit(name: string, detail: Record<string, unknown> = {}) {
    if (this.isConnected) this.dispatchEvent(new CustomEvent(name, { detail }));
  }

  private apply(attribute?: string) {
    if (!elementStates.audioReady.has(this)) return;
    const name = this.getAttribute('name') ?? '未知歌曲';
    const author = this.getAttribute('author') ?? '未知作者';
    this.titleEl.textContent = name;
    this.authorEl.textContent = author;
    this.titleEl.style.display = name ? '' : 'none';
    this.authorEl.style.display = author ? '' : 'none';
    const poster = assetUrl(this, this.getAttribute('poster'));
    this.cover.style.backgroundImage = poster ? `url("${poster}")` : '';
    this.audio.loop = booleanProperty(this, 'loop') ?? false;
    this.card.style.display = (booleanProperty(this, 'controls') ?? false) ? '' : 'none';
    const src = assetUrl(this, this.getAttribute('src'));
    if (!attribute || attribute === 'src' || (attribute === 'reconnect' && !this.audio.getAttribute('src'))) this.setSource(src);
  }

  play() {
    return this.audio.play().catch(() => undefined);
  }

  pause() {
    this.audio.pause();
  }

  seek(time: number) {
    time = parseFloat(String(time));
    if (Number.isNaN(time)) return;
    if (this.audio.readyState < 2) this.pendingSeek = time;
    else this.audio.currentTime = time;
  }

  setSource(source: string) {
    if (typeof source !== 'string' || !source || this.audio.getAttribute('src') === source) return;
    this.pendingSeek = null;
    this.audio.src = getTempFile(source)?.url ?? source;
    this.syncTime();
  }

  private syncTime() {
    this.clockEl.textContent = formatTime(this.audio.currentTime);
    this.audio.dataset.time = String(this.audio.currentTime);
  }
}

interface TimedDanmu { text: string; color: string; sent: boolean }


class WxVideo extends HTMLElement {
  static observedAttributes = [
    'src', 'poster', 'controls', 'autoplay', 'loop', 'muted', 'object-fit', 'initial-time', 'enable-danmu', 'danmu-list', 'danmu-btn',
    'show-progress', 'show-fullscreen-btn', 'show-play-btn', 'show-center-play-btn', 'show-mute-btn', 'show-background-playback-button',
    'enable-system-pip'
  ];

  private video = document.createElement('video');
  private stage = document.createElement('div');
  private overlay = document.createElement('div');
  private elapsedEl = document.createElement('div');
  private durationEl = document.createElement('div');
  private trackEl = document.createElement('div');
  private chrome = document.createElement('div');
  private playButton = document.createElement('button');
  private centerPlayButton = document.createElement('button');
  private muteButton = document.createElement('button');
  private danmuButton = document.createElement('button');
  private fullscreenButton = document.createElement('button');
  private pipButton = document.createElement('button');
  private timelineEl = document.createElement('div');
  private seekEl = document.createElement('div');
  private readonly sizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.syncControls());
  private childObserver = new MutationObserver(() => this.collectChildren());
  private loaded = false;
  private pendingSeek: number | null = null;
  private danmuEl = document.createElement('div');
  private danmuLanes: Array<{ width: number; started: number }> | null = null;
  private readonly danmuAnimations = new Map<HTMLElement, Animation>();
  private readonly danmuTimeline = new Map<number, TimedDanmu[]>();
  private lastDanmuPosition = -1;
  private danmuVisible = false;
  private fullscreen = false;
  private fullscreenDirection: 'vertical' | 'horizontal' = 'vertical';
  private readonly onFullscreenChange = () => {
    const fullScreen = document.fullscreenElement === this.stage;
    if (this.fullscreen === fullScreen) return;
    this.fullscreen = fullScreen;
    this.syncControls();
    this.emit('fullscreenchange', { fullScreen, direction: this.fullscreenDirection });
  };

  connectedCallback() {
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
    this.sizeObserver?.observe(this);
    if (elementStates.videoReady.has(this)) {
      this.childObserver.observe(this, { childList: true });
      this.collectChildren();
      this.apply('reconnect');
      return;
    }
    elementStates.videoReady.add(this);

    this.stage.className = 'fmp-video__stage';
    this.stage.addEventListener('fullscreenchange', event => {
      event.stopPropagation();
      this.onFullscreenChange();
    });
    this.video.setAttribute('playsinline', '');
    this.video.className = 'fmp-video__media';
    this.video.style.cssText = 'object-fit:contain';

    const chrome = this.chrome;
    chrome.className = 'fmp-video__chrome';
    const timeline = this.timelineEl;
    timeline.className = 'fmp-video__timeline';
    this.elapsedEl.className = 'fmp-video__elapsed';
    this.elapsedEl.textContent = '00:00';
    const seek = this.seekEl;
    seek.className = 'fmp-video__seek';
    seek.setAttribute('role', 'slider');
    seek.setAttribute('aria-label', '播放进度');
    seek.setAttribute('aria-valuemin', '0');
    seek.tabIndex = 0;
    seek.addEventListener('click', event => {
      event.stopPropagation();
      const rect = seek.getBoundingClientRect();
      if (this.duration && rect.width) this.seek(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * this.duration);
    });
    seek.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      this.seek(Math.max(0, Math.min(this.duration, this.video.currentTime + (event.key === 'ArrowLeft' ? -5 : 5))));
    });
    this.trackEl.className = 'fmp-video__track';
    seek.appendChild(this.trackEl);
    this.durationEl.className = 'fmp-video__duration';
    this.durationEl.textContent = '00:00';
    timeline.append(this.elapsedEl, seek, this.durationEl);

    const fullscreen = this.fullscreenButton;
    fullscreen.type = 'button';
    fullscreen.className = 'fmp-video__action fmp-video__action--fullscreen';
    fullscreen.innerHTML =
      '<svg width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 7.2V4A1.5 1.5 0 0 1 4 2.5h3.2M19.5 14.8V18a1.5 1.5 0 0 1-1.5 1.5h-3.2M15.8 2.5H19a.5.5 0 0 1 .5.5v3.7M19 3l-5.8 5.8M6.2 19.5H3a.5.5 0 0 1-.5-.5v-3.7M3 19l5.8-5.8"/></svg>';
    fullscreen.addEventListener('click', event => {
      event.stopPropagation();
      if (this.fullscreen) this.exitFullScreen();
      else this.requestFullScreen();
    });

    this.pipButton.type = 'button';
    this.pipButton.className = 'fmp-video__action fmp-video__action--pip';
    this.pipButton.setAttribute('aria-label', '后台播放');
    this.pipButton.innerHTML =
      '<svg width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 15.8H4.5A2 2 0 0 1 2.5 13.8V5A2 2 0 0 1 4.5 3h9.8A2 2 0 0 1 16.3 5v2.5"/><rect x="11.5" y="11.7" width="7.7" height="7.3" rx="1.8"/></svg>';
    this.pipButton.addEventListener('click', event => {
      event.stopPropagation();
      if (document.pictureInPictureElement === this.video) void document.exitPictureInPicture().catch(() => undefined);
      else void (this.video as any).requestPictureInPicture?.().catch(() => undefined);
    });

    const togglePlayback = (event: Event) => {
      event.stopPropagation();
      if (this.video.paused) void this.play();
      else this.pause();
    };
    for (const button of [this.playButton, this.centerPlayButton]) {
      button.type = 'button';
      button.className = 'fmp-video__action fmp-video__action--play';
      button.addEventListener('click', togglePlayback);
    }
    this.centerPlayButton.classList.add('fmp-video__center-play');
    this.muteButton.type = 'button';
    this.muteButton.className = 'fmp-video__action fmp-video__action--mute';
    this.muteButton.addEventListener('click', event => {
      event.stopPropagation();
      this.video.muted = !this.video.muted;
      this.syncControls();
    });
    this.danmuButton.type = 'button';
    this.danmuButton.className = 'fmp-video__action fmp-video__action--danmu';
    this.danmuButton.textContent = '弹';
    this.danmuButton.addEventListener('click', event => {
      event.stopPropagation();
      this.danmuVisible = !this.danmuVisible;
      this.syncDanmuVisibility();
    });
    chrome.append(this.playButton, timeline, this.muteButton, fullscreen);

    this.overlay.className = 'fmp-video__overlay';

    this.danmuEl.className = 'fmp-video__danmu';
    this.stage.append(this.video, this.danmuEl, this.pipButton, this.centerPlayButton, chrome, this.overlay);
    this.appendChild(this.stage);

    this.collectChildren();
    this.childObserver.observe(this, { childList: true });

    this.video.addEventListener('timeupdate', () => {
      this.syncProgress();
      this.syncDanmu();
      this.emit('timeupdate', { currentTime: this.video.currentTime, duration: this.duration });
    });
    this.video.addEventListener('loadedmetadata', () => {
      if (!this.isConnected) return;
      if (this.pendingSeek !== null) {
        this.video.currentTime = this.pendingSeek;
        this.pendingSeek = null;
      }
      this.durationEl.textContent = formatTime(this.video.duration);
      this.syncProgress();
      this.emit('loadedmetadata', { width: this.video.videoWidth, height: this.video.videoHeight, duration: this.duration });
    });
    this.video.addEventListener('play', () => { this.syncControls(); this.emit('play'); });
    this.video.addEventListener('pause', () => { this.syncControls(); this.emit('pause'); });
    this.video.addEventListener('ended', () => this.emit('ended'));
    this.video.addEventListener('waiting', () => this.emit('waiting'));
    for (const type of ['enterpictureinpicture', 'leavepictureinpicture']) this.video.addEventListener(type, event => {
      event.stopPropagation();
      this.emit(type);
    });
    this.video.addEventListener('progress', () => {
      const buffered = this.video.buffered;
      const percent = this.duration && buffered.length ? (buffered.end(buffered.length - 1) / this.duration) * 100 : 0;
      this.emit('progress', { buffered: Math.min(100, Math.max(0, percent)) });
    });
    this.video.addEventListener('error', () => this.emit('error', { errMsg: 'MEDIA_ERR_SRC_NOT_SUPPORTED' }));
    this.video.addEventListener('seeked', () => this.emit('seekcomplete', { position: this.video.currentTime }));
    this.video.addEventListener('volumechange', () => this.emit('audiovolumenotify', { volume: this.video.volume }));

    this.apply();
  }

  disconnectedCallback() {
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    this.sizeObserver?.disconnect();
    this.fullscreen = false;
    this.childObserver.disconnect();
    queueMicrotask(() => {
      if (this.isConnected) return;
      if (document.pictureInPictureElement === this.video) void document.exitPictureInPicture().catch(() => undefined);
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
      this.loaded = false;
      this.pendingSeek = null;
      this.resetDanmu();
    });
  }

  private collectChildren() {
    for (const node of Array.from(this.childNodes)) {
      if (node !== this.stage) this.overlay.appendChild(node);
    }
  }

  attributeChangedCallback(name: string) {
    if (name === 'danmu-list') this.readDanmuList();
    if (name === 'src') this.resetDanmu();
    if (name === 'controls') this.emit('controlstoggle', { show: this.hasAttribute('controls') });
    const reload = name === 'src' && this.loaded;
    if (reload) {
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
      this.loaded = false;
      this.pendingSeek = null;
    }
    this.apply(name);
    if (reload) this.ensureLoaded();
  }

  private emit(type: string, detail?: Record<string, unknown>) {
    if (!this.isConnected) return;
    this.dispatchEvent(
      new CustomEvent(type, {
        detail: detail ?? {}
      })
    );
  }

  private apply(name?: string) {
    if (!elementStates.videoReady.has(this)) return;
    const controls = booleanProperty(this, 'controls') ?? true;
    const poster = assetUrl(this, this.getAttribute('poster'));
    if (poster && controls) this.video.poster = poster;
    else this.video.removeAttribute('poster');
    this.chrome.style.display = controls ? '' : 'none';
    const fit = this.getAttribute('object-fit') ?? 'contain';
    this.video.style.objectFit = ['contain', 'cover', 'fill'].includes(fit) ? fit : 'contain';
    this.video.controls = false;
    this.video.loop = booleanProperty(this, 'loop') ?? false;
    if (!name || name === 'muted') this.video.muted = booleanProperty(this, 'muted') ?? false;
    this.video.autoplay = booleanProperty(this, 'autoplay') ?? false;
    if (!name || name === 'enable-danmu') this.danmuVisible = booleanProperty(this, 'enable-danmu') ?? false;
    this.syncDanmuVisibility();
    if (this.video.autoplay && this.isConnected) this.ensureLoaded();
    this.stage.style.display = '';
    this.syncControls();
  }


  private ensureLoaded() {
    if (this.loaded) return;
    const src = assetUrl(this, this.getAttribute('src'));
    if (!src) return;
    const initialTime = Number(this.getAttribute('initial-time'));
    this.pendingSeek = Number.isFinite(initialTime) ? Math.max(0, initialTime) : 0;
    this.video.src = getTempFile(src)?.url ?? src;
    this.loaded = true;
  }

  play() {
    this.ensureLoaded();
    return this.video.play().catch(() => undefined);
  }

  pause() {
    this.video.pause();
  }

  stop() {
    this.video.pause();
    this.video.currentTime = 0;
    this.pendingSeek = this.video.readyState < HTMLMediaElement.HAVE_METADATA ? 0 : null;
  }

  seek(time: number) {
    this.ensureLoaded();
    this.video.currentTime = time;
    this.pendingSeek = this.video.readyState < HTMLMediaElement.HAVE_METADATA ? time : null;
  }

  get duration() {
    return Number.isFinite(this.video.duration) ? this.video.duration : 0;
  }

  get currentTime() {
    return this.video.currentTime;
  }

  get enableDanmu() {
    return this.danmuVisible;
  }

  private syncDanmuVisibility() {
    this.danmuEl.style.opacity = this.danmuVisible ? '1' : '0';
    this.danmuButton.classList.toggle('is-danmu-off', !this.danmuVisible);
    this.danmuButton.setAttribute('aria-label', this.danmuVisible ? '关闭弹幕' : '打开弹幕');
  }

  set playbackRate(rate: number) {
    this.video.playbackRate = rate;
  }

  sendDanmu(data: { text: string; color?: string }) {
    if (!this.isConnected || typeof data?.text !== 'string' || !data.text) return;
    const time = Math.trunc(this.lastDanmuPosition);
    let bucket = this.danmuTimeline.get(time);
    if (!bucket) this.danmuTimeline.set(time, bucket = []);
    bucket.push({ text: data.text, color: data.color || '#ffffff', sent: false });
  }

  private renderDanmu(data: { text: string; color?: string }) {
    const node = document.createElement('span');
    node.className = 'fmp-video__danmu-item';
    node.textContent = data.text;
    node.style.cssText = 'position:absolute;left:0;white-space:pre;font-size:16px;line-height:20px;color:white';
    if (data.color) node.style.color = data.color;
    this.danmuEl.appendChild(node);
    this.danmuLanes ??= Array.from({ length: Math.floor(this.danmuEl.clientHeight / 20) }, () => ({ width: 0, started: 0 }));
    const width = node.offsetWidth;
    const now = Date.now();
    const lane = this.danmuLanes.findIndex(previous => (previous.width + this.clientWidth) / 3000 * (now - previous.started) > width);
    if (lane < 0) {
      node.remove();
      return;
    }
    this.danmuLanes[lane] = { width, started: now };
    node.style.top = `${lane * 20}px`;
    const animation = node.animate([
      { transform: `translateX(${this.clientWidth}px)` },
      { transform: `translateX(${-width}px)` }
    ], { duration: 3000, easing: 'linear' });
    this.danmuAnimations.set(node, animation);
    animation.onfinish = () => {
      node.remove();
      this.danmuAnimations.delete(node);
    };
  }

  private readDanmuList() {
    this.danmuTimeline.clear();
    const list = boundAttribute(this, 'danmu-list');
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || typeof item.time !== 'number' || item.time < 0 || typeof item.text !== 'string' || !item.text) continue;
      let bucket = this.danmuTimeline.get(item.time);
      if (!bucket) this.danmuTimeline.set(item.time, bucket = []);
      bucket.push({ text: item.text, color: item.color || '#ffffff', sent: false });
    }
  }

  private syncDanmu() {
    if (!this.duration) return;
    const position = this.video.currentTime;
    const previous = this.lastDanmuPosition;
    this.lastDanmuPosition = position;
    if (this.video.paused || position <= previous) return;
    for (const item of this.danmuTimeline.get(Math.trunc(position)) ?? []) {
      if (item.sent) continue;
      item.sent = true;
      this.renderDanmu(item);
    }
  }

  private resetDanmu() {
    for (const [node, animation] of this.danmuAnimations) {
      animation.cancel();
      node.remove();
    }
    this.danmuAnimations.clear();
    this.lastDanmuPosition = -1;
    for (const bucket of this.danmuTimeline.values()) for (const item of bucket) item.sent = false;
  }

  requestFullScreen(options?: { direction?: number }) {
    const direction = options?.direction ?? (this.hasAttribute('direction') ? Number(this.getAttribute('direction')) : undefined);
    this.fullscreenDirection = direction === 0 ? 'vertical' : direction === 90 || direction === -90
      ? 'horizontal' : this.video.videoWidth > this.video.videoHeight ? 'horizontal' : 'vertical';
    void this.stage.requestFullscreen?.().catch(() => undefined);
  }

  exitFullScreen() {
    if (document.fullscreenElement === this.stage) void document.exitFullscreen().catch(() => undefined);
  }

  private syncControls() {
    const controls = booleanProperty(this, 'controls') ?? true;
    const paused = this.video.paused;
    const icon = paused ? '<path d="M5 3v18l15-9z"/>' : '<path d="M5 3h5v18H5zM14 3h5v18h-5z"/>';
    for (const button of [this.playButton, this.centerPlayButton]) {
      const label = paused ? '播放' : '暂停';
      if (button.getAttribute('aria-label') !== label) {
        button.setAttribute('aria-label', label);
        button.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">${icon}</svg>`;
      }
    }
    const playable = !!this.getAttribute('src');
    this.playButton.style.display = playable && (booleanProperty(this, 'show-play-btn') ?? true) ? '' : 'none';
    this.centerPlayButton.style.display = playable && controls && paused && (booleanProperty(this, 'show-center-play-btn') ?? true) ? '' : 'none';
    this.fullscreenButton.style.display = (booleanProperty(this, 'show-fullscreen-btn') ?? true) ? '' : 'none';
    this.fullscreenButton.setAttribute('aria-label', this.fullscreen ? '退出全屏' : '进入全屏');
    const pipAttr = boundAttribute(this, 'show-background-playback-button');
    const showPip = pipAttr === null ? true : pipAttr !== false && pipAttr !== 'false';
    this.pipButton.style.display = controls && showPip ? '' : 'none';
    this.muteButton.style.display = booleanProperty(this, 'show-mute-btn') ? '' : 'none';
    this.muteButton.setAttribute('aria-label', this.video.muted ? '取消静音' : '静音');
    if (booleanProperty(this, 'danmu-btn')) this.fullscreenButton.before(this.danmuButton);
    else this.danmuButton.remove();
    const sound = this.video.muted ? '<path d="m17 9 6 6m0-6-6 6"/>' : '<path d="M16 8a5 5 0 0 1 0 8m3-11a9 9 0 0 1 0 14"/>';
    this.muteButton.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 9h4l6-5v16l-6-5H2z"/>${sound}</svg>`;
    const progress = this.hasAttribute('show-progress') ? booleanProperty(this, 'show-progress') : this.clientWidth > 240;
    this.timelineEl.style.display = progress ? '' : 'none';
  }

  private syncProgress() {
    const duration = this.duration;
    const ratio = duration ? Math.min(this.video.currentTime / duration, 1) : 0;
    this.trackEl.style.setProperty('--fmp-video-progress', String(ratio));
    this.trackEl.style.background =
      ratio > 0 ? `linear-gradient(to right, #fff ${ratio * 100}%, rgba(217,217,217,.1) ${ratio * 100}%)` : '';
    this.elapsedEl.textContent = formatTime(this.video.currentTime);
    this.seekEl.setAttribute('aria-valuemax', String(duration));
    this.seekEl.setAttribute('aria-valuenow', String(this.video.currentTime));
    if (duration) this.durationEl.textContent = formatTime(duration);
  }
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const mm = String(Math.floor(total / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

/** 可拖拽视图：拖动、边界回弹，change 事件给出相对 area 的位置 */
class WxMovableView extends HTMLElement {
  static observedAttributes = ['x', 'y', 'direction', 'disabled'];

  private start: { x: number; y: number; left: number; top: number; pointerId: number } | null = null;
  private velocity = { x: 0, y: 0 };
  private lastMove: { x: number; y: number; t: number } | null = null;
  private inertiaRaf = 0;
  private applied: { x: number; y: number } | null = null;

  connectedCallback() {
    if (elementStates.moveReady.has(this)) return;
    elementStates.moveReady.add(this);
    this.style.position = 'absolute';
    this.style.touchAction = 'none';
    this.addEventListener('pointerdown', event => this.down(event));
    this.addEventListener('pointermove', event => this.move(event));
    this.addEventListener('pointerup', event => this.up(event));
    this.addEventListener('pointercancel', event => this.up(event));
    requestAnimationFrame(() => this.applyPosition());
  }

  attributeChangedCallback() {
    requestAnimationFrame(() => this.applyPosition());
  }

  private area(): HTMLElement | null {
    return this.parentElement as HTMLElement | null;
  }

  private applyPosition() {
    if (this.start) return;
    const x = Number(this.getAttribute('x') ?? 0) || 0;
    const y = Number(this.getAttribute('y') ?? 0) || 0;
    this.style.left = `${x}px`;
    this.style.top = `${y}px`;
    // 官方对 x / y 的程序化改动也派发 change，source 为空字符串；挂载时的首次落位不算移动
    const previous = this.applied;
    this.applied = { x, y };
    if (previous && (previous.x !== x || previous.y !== y)) this.emitChange(x, y, '');
  }

  private down(event: PointerEvent) {
    if (this.getAttribute('disabled') !== null) return;
    const area = this.area();
    if (!area) return;
    const areaBox = area.getBoundingClientRect();
    const box = this.getBoundingClientRect();
    this.start = {
      x: event.clientX,
      y: event.clientY,
      left: box.left - areaBox.left,
      top: box.top - areaBox.top,
      pointerId: event.pointerId
    };
    this.setPointerCapture(event.pointerId);
    this.style.transition = '';
    this.velocity = { x: 0, y: 0 };
    this.lastMove = { x: event.clientX, y: event.clientY, t: performance.now() };
    if (this.inertiaRaf) { cancelAnimationFrame(this.inertiaRaf); this.inertiaRaf = 0; }
  }

  private move(event: PointerEvent) {
    if (!this.start || event.pointerId !== this.start.pointerId) return;
    const direction = this.getAttribute('direction') ?? 'none';
    const area = this.area();
    if (!area) return;
    const bounds = area.getBoundingClientRect();
    const box = this.getBoundingClientRect();
    let left = this.start.left;
    let top = this.start.top;
    if (direction === 'all' || direction === 'horizontal') left += event.clientX - this.start.x;
    if (direction === 'all' || direction === 'vertical') top += event.clientY - this.start.y;

    const outOfBounds = this.getAttribute('out-of-bounds') !== null;
    const maxLeft = bounds.width - box.width;
    const maxTop = bounds.height - box.height;
    if (!outOfBounds) {
      left = Math.min(Math.max(left, 0), Math.max(maxLeft, 0));
      top = Math.min(Math.max(top, 0), Math.max(maxTop, 0));
    }

    this.style.left = `${left}px`;
    this.style.top = `${top}px`;
    const now = performance.now();
    if (this.lastMove) {
      const dt = now - this.lastMove.t;
      if (dt > 0) {
        this.velocity = {
          x: direction === 'all' || direction === 'horizontal' ? (event.clientX - this.lastMove.x) / dt : 0,
          y: direction === 'all' || direction === 'vertical' ? (event.clientY - this.lastMove.y) / dt : 0
        };
      }
    }
    this.lastMove = { x: event.clientX, y: event.clientY, t: now };
    this.emitChange(left, top, 'touch');
  }

  private up(event: PointerEvent) {
    if (!this.start || event.pointerId !== this.start.pointerId) return;
    this.start = null;
    const area = this.area();
    if (!area) return;
    const bounds = area.getBoundingClientRect();
    const box = this.getBoundingClientRect();
    let left = box.left - bounds.left;
    let top = box.top - bounds.top;
    const maxLeft = Math.max(bounds.width - box.width, 0);
    const maxTop = Math.max(bounds.height - box.height, 0);
    const friction = Number(this.getAttribute('friction') ?? 2) || 2;
    // inertia：松手后按摩擦系数衰减滑行，change 的 source 变为 friction
    if (this.hasAttribute('inertia') && (Math.abs(this.velocity.x) > 0.02 || Math.abs(this.velocity.y) > 0.02)) {
      let last = performance.now();
      const step = () => {
        this.inertiaRaf = 0;
        if (!this.isConnected) return;
        const now = performance.now();
        const dt = Math.min(now - last, 40);
        last = now;
        const damp = Math.pow(0.9, (friction * dt) / 16);
        this.velocity.x *= damp;
        this.velocity.y *= damp;
        left += this.velocity.x * dt;
        top += this.velocity.y * dt;
        const clampedLeft = Math.min(Math.max(left, 0), maxLeft);
        const clampedTop = Math.min(Math.max(top, 0), maxTop);
        const hitBoundary = clampedLeft !== left || clampedTop !== top;
        left = clampedLeft;
        top = clampedTop;
        this.style.left = `${left}px`;
        this.style.top = `${top}px`;
        this.emitChange(left, top, 'friction');
        const stopped = Math.abs(this.velocity.x) < 0.02 && Math.abs(this.velocity.y) < 0.02;
        if (!stopped && !hitBoundary) this.inertiaRaf = requestAnimationFrame(step);
      };
      this.inertiaRaf = requestAnimationFrame(step);
      return;
    }
    // out-of-bounds：松手弹回边界内
    const nextLeft = Math.min(Math.max(left, 0), maxLeft);
    const nextTop = Math.min(Math.max(top, 0), maxTop);
    if (nextLeft !== left || nextTop !== top) {
      this.style.transition = 'left .2s ease, top .2s ease';
      this.style.left = `${nextLeft}px`;
      this.style.top = `${nextTop}px`;
      this.emitChange(nextLeft, nextTop, 'touch');
    }
  }

  private emitChange(x: number, y: number, source: string) {
    this.dispatchEvent(new CustomEvent('change', { detail: { x, y, source } }));
  }
}

/** 轮播：scroll-snap 视口；circular 用锚点回中布局实现无限循环，切换动画按 duration 用 rAF 推进 */
class WxSwiper extends HTMLElement {
  static observedAttributes = [
    'current',
    'current-item-id',
    'autoplay',
    'interval',
    'circular',
    'vertical',
    'direction',
    'clip',
    'indicator-dots',
    'duration',
    'easing-function',
    'display-multiple-items',
    'previous-margin',
    'next-margin',
    'indicator-color',
    'indicator-active-color'
  ];

  private viewport = document.createElement('div');
  private surface = document.createElement('div');
  private extentMarker = document.createElement('div');
  private resize = new ResizeObserver(() => this.resetLayout());
  private internalCurrent = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private scrollTimer: ReturnType<typeof setTimeout> | null = null;
  private dots: HTMLElement | null = null;
  private dotIndex = 0;
  private lastPosition?: number;
  private drag?: { id: number; start: number; offset: number };
  private touching = false;
  private animationFrame: number | null = null;
  private navigating = false;
  /** circular 布局锚点：动画期间不随 current 属性移动，落位后再回中 */
  private layoutIndex = 0;

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = '.surface{position:relative;width:100%;height:100%}.viewport{position:relative;width:100%;height:100%;overflow:auto;scrollbar-width:none}.viewport::-webkit-scrollbar{display:none}slot{display:contents}.dots{position:absolute;left:50%;bottom:10px;transform:translateX(-50%);display:flex;gap:8px;font-size:0;pointer-events:none}.dots.vertical{left:auto;bottom:auto;right:10px;top:50%;transform:translateY(-50%);flex-direction:column;gap:9px}.dot{width:8px;height:8px;border-radius:50%;background:rgba(0,0,0,.3)}';
    this.surface.className = 'surface';
    this.viewport.className = 'viewport';
    this.viewport.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'mouse' || event.button !== 0) return;
      this.stopAnimation();
      this.navigating = false;
      const vertical = this.hasAttribute('vertical');
      this.drag = { id: event.pointerId, start: vertical ? event.clientY : event.clientX, offset: vertical ? this.viewport.scrollTop : this.viewport.scrollLeft };
      this.viewport.style.scrollSnapType = 'none';
      this.viewport.setPointerCapture(event.pointerId);
    });
    this.viewport.addEventListener('pointermove', event => {
      if (!this.drag || event.pointerId !== this.drag.id) return;
      const vertical = this.hasAttribute('vertical');
      const delta = this.drag.start - (vertical ? event.clientY : event.clientX);
      const next = this.drag.offset + delta;
      const current = vertical ? this.viewport.scrollTop : this.viewport.scrollLeft;
      // direction（3.8.10）：positive 只允许内容向上/向左滚动，negative 相反
      const direction = this.getAttribute('direction') ?? 'all';
      const blocked = (direction === 'positive' && next < current) || (direction === 'negative' && next > current);
      if (!blocked) this.viewport[vertical ? 'scrollTop' : 'scrollLeft'] = next;
      event.preventDefault();
    });
    const endDrag = (event: PointerEvent) => {
      if (!this.drag || event.pointerId !== this.drag.id) return;
      this.drag = undefined;
      const vertical = this.hasAttribute('vertical');
      const size = this.itemExtent();
      const offset = vertical ? this.viewport.scrollTop : this.viewport.scrollLeft;
      this.viewport.style.scrollSnapType = vertical ? 'y mandatory' : 'x mandatory';
      this.viewport.scrollTo({ [vertical ? 'top' : 'left']: Math.round(offset / size) * size, behavior: 'smooth' });
      this.syncAutoplay();
    };
    this.viewport.addEventListener('pointerup', endDrag);
    this.viewport.addEventListener('pointercancel', endDrag);
    // 触摸走原生滚动；手势期间挂起动画与落位判定
    this.viewport.addEventListener(
      'touchstart',
      () => {
        this.touching = true;
        this.stopAnimation();
        this.navigating = false;
      },
      { passive: true }
    );
    const endTouch = () => {
      if (!this.touching) return;
      this.touching = false;
      this.armSettle();
      this.syncAutoplay();
    };
    this.viewport.addEventListener('touchend', endTouch, { passive: true });
    this.viewport.addEventListener('touchcancel', endTouch, { passive: true });
    const slot = document.createElement('slot');
    slot.addEventListener('slotchange', () => this.resetLayout());
    this.extentMarker.style.cssText = 'position:absolute;width:1px;height:1px;pointer-events:none';
    this.viewport.append(slot, this.extentMarker);
    this.surface.appendChild(this.viewport);
    shadow.append(style, this.surface);
  }

  connectedCallback() {
    if (!elementStates.swiperReady.has(this)) {
      elementStates.swiperReady.add(this);
      this.viewport.addEventListener('scroll', () => this.onScroll());
      this.syncStyle();
      this.syncDots();
      requestAnimationFrame(() => this.resetLayout());
    }
    this.resize.observe(this);
    this.syncAutoplay();
  }

  disconnectedCallback() {
    this.resize.disconnect();
    this.drag = undefined;
    this.touching = false;
    this.stopAnimation();
    this.navigating = false;
    if (this.scrollTimer) clearTimeout(this.scrollTimer);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  attributeChangedCallback(name: string, previous: string | null, value: string | null) {
    if (elementStates.swiperReady.has(this)) {
      if (name === 'current' || name === 'current-item-id') {
        // 内部落位/自动播放自行推进动画，这里只处理外部受控更新
        if (previous !== value && !this.internalCurrent && this.items()[this.currentIndex()]) this.applyExternal(this.currentIndex());
      } else this.resetLayout();
    } else this.syncStyle();
    this.syncDots();
    this.syncAutoplay();
  }

  private onScroll() {
    const vertical = this.hasAttribute('vertical');
    const position = vertical ? this.viewport.scrollTop : this.viewport.scrollLeft;
    const previous = this.lastPosition ?? position;
    this.lastPosition = position;
    const moved = position - previous;
    // 官方 transition：swiper-item 位置发生改变时触发，detail { dx, dy }
    if (moved) {
      this.dispatchEvent(
        new CustomEvent('transition', { detail: vertical ? { dx: 0, dy: -moved } : { dx: -moved, dy: 0 } })
      );
    }
    // 圆点跟随最近的页，不必等停顿判定
    if (!this.navigating && this.dots) {
      const index = this.indexAt(position);
      if (index !== this.dotIndex) this.syncDots(index);
    }
    this.armSettle();
  }

  private armSettle() {
    if (this.scrollTimer) clearTimeout(this.scrollTimer);
    this.scrollTimer = setTimeout(() => this.settle(), 120);
  }

  private settle() {
    if (this.drag || this.touching || this.navigating) return;
    const items = this.items();
    if (!items.length) return;
    const vertical = this.hasAttribute('vertical');
    const position = vertical ? this.viewport.scrollTop : this.viewport.scrollLeft;
    const index = this.indexAt(position);
    if (index === this.currentIndex()) {
      this.rebase(index);
      return;
    }
    const itemId = items[index]?.getAttribute('item-id') ?? '';
    this.internalCurrent = true;
    this.setAttribute('current', String(index));
    this.internalCurrent = false;
    this.dispatchEvent(new CustomEvent('change', { detail: { current: index, currentItemId: itemId, source: 'touch' } }));
    this.syncDots(index);
    this.dispatchEvent(new CustomEvent('animationfinish', { detail: { current: index, currentItemId: itemId, source: 'touch' } }));
    this.rebase(index);
  }

  /** 外部受控 current：change 立即派发，滚动到位后 animationfinish */
  private applyExternal(index: number) {
    const item = this.items()[index];
    if (!item) return;
    this.navigating = true;
    this.syncDots(index);
    this.dispatchEvent(new CustomEvent('change', { detail: { current: index, currentItemId: item.getAttribute('item-id') ?? '', source: '' } }));
    this.animateToIndex(index, false, () => {
      this.navigating = false;
      this.rebase(index);
      this.dispatchEvent(new CustomEvent('animationfinish', { detail: { current: index, currentItemId: this.items()[index]?.getAttribute('item-id') ?? '', source: '' } }));
    });
  }

  private autoAdvance() {
    if (this.drag || this.touching || this.navigating || document.hidden) return;
    const items = this.items();
    const total = items.length;
    if (total < 2) return;
    const current = this.currentIndex();
    if (current + 1 >= total && !this.hasAttribute('circular')) return;
    const next = (current + 1) % total;
    const itemId = items[next]?.getAttribute('item-id') ?? '';
    this.internalCurrent = true;
    this.setAttribute('current', String(next));
    this.internalCurrent = false;
    this.navigating = true;
    this.dispatchEvent(new CustomEvent('change', { detail: { current: next, currentItemId: itemId, source: 'autoplay' } }));
    this.syncDots(next);
    this.animateToIndex(next, true, () => {
      this.navigating = false;
      this.rebase(next);
      this.dispatchEvent(new CustomEvent('animationfinish', { detail: { current: next, currentItemId: items[next]?.getAttribute('item-id') ?? '', source: 'autoplay' } }));
    });
  }

  private animateToIndex(index: number, forward: boolean, done: () => void) {
    const total = this.items().length;
    const size = this.itemExtent();
    let target = index * size;
    if (this.circularActive() && total) {
      let delta = (((index - this.layoutIndex) % total) + total) % total;
      // 受控切换取最短方向，自动播放固定向前
      if (!forward && delta > total / 2) delta -= total;
      target = this.anchor() + delta * size;
    }
    this.animatePosition(target, this.durationMs(), done);
  }

  private animatePosition(target: number, duration: number, done: () => void) {
    this.stopAnimation();
    const vertical = this.hasAttribute('vertical');
    const read = () => (vertical ? this.viewport.scrollTop : this.viewport.scrollLeft);
    const write = (value: number) => {
      if (vertical) this.viewport.scrollTop = value;
      else this.viewport.scrollLeft = value;
    };
    const start = read();
    if (duration <= 0 || Math.abs(target - start) < 1 || document.hidden) {
      write(target);
      done();
      return;
    }
    // mandatory snap 会把逐帧写入吸回最近的页，动画期间先关掉，结束再恢复
    this.viewport.style.scrollSnapType = 'none';
    const ease = this.easingFn();
    const began = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - began) / duration));
      write(start + (target - start) * ease(progress));
      if (progress < 1) {
        this.animationFrame = requestAnimationFrame(step);
        return;
      }
      this.animationFrame = null;
      this.restoreSnap();
      done();
    };
    this.animationFrame = requestAnimationFrame(step);
  }

  private stopAnimation() {
    if (this.animationFrame !== null) {
      cancelAnimationFrame(this.animationFrame);
      this.animationFrame = null;
      this.restoreSnap();
    }
  }

  private restoreSnap() {
    const vertical = this.hasAttribute('vertical');
    this.viewport.style.scrollSnapType = this.drag ? 'none' : vertical ? 'y mandatory' : 'x mandatory';
  }

  private durationMs() {
    const value = Number(this.getAttribute('duration') ?? 500);
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  private easingFn(): (t: number) => number {
    switch (this.getAttribute('easing-function')) {
      case 'linear':
        return t => t;
      case 'easeInCubic':
        return t => t * t * t;
      case 'easeOutCubic':
        return t => 1 - Math.pow(1 - t, 3);
      default:
        return t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    }
  }

  /** 回到当前页的稳定布局：初始挂载、尺寸变化、非 current 属性更新时调用 */
  private resetLayout() {
    this.stopAnimation();
    this.navigating = false;
    const items = this.items();
    const index = this.currentIndex();
    this.layoutIndex = items.length ? Math.min(Math.max(index, 0), items.length - 1) : 0;
    this.syncStyle();
    const vertical = this.hasAttribute('vertical');
    const position = this.circularActive() ? this.anchor() : items[index] ? index * this.itemExtent() : vertical ? this.viewport.scrollTop : this.viewport.scrollLeft;
    if (vertical) this.viewport.scrollTop = position;
    else this.viewport.scrollLeft = position;
    this.lastPosition = vertical ? this.viewport.scrollTop : this.viewport.scrollLeft;
    this.syncDots();
  }

  /** circular 落位后把当前页挪回锚点：视觉不变，但两侧重新有相邻页 */
  private rebase(index: number) {
    if (!this.circularActive() || this.drag || this.touching) return;
    const items = this.items();
    if (!items.length) return;
    this.layoutIndex = ((index % items.length) + items.length) % items.length;
    this.syncStyle();
    const vertical = this.hasAttribute('vertical');
    const anchor = this.anchor();
    if (vertical) this.viewport.scrollTop = anchor;
    else this.viewport.scrollLeft = anchor;
    this.lastPosition = vertical ? this.viewport.scrollTop : this.viewport.scrollLeft;
  }

  private indexAt(position: number) {
    const items = this.items();
    const total = items.length;
    if (!total) return 0;
    const size = this.itemExtent();
    if (!size) return this.currentIndex();
    if (this.circularActive()) {
      const delta = Math.round((position - this.anchor()) / size);
      return (((this.layoutIndex + delta) % total) + total) % total;
    }
    return Math.min(total - 1, Math.max(0, Math.round(position / size)));
  }

  private circularActive() {
    // 两页时没有可挂到左侧的“上一页”，退化为线性布局，circular 只影响自动播放回绕
    return this.hasAttribute('circular') && this.items().length > 2;
  }

  private anchor() {
    return this.circularActive() ? this.itemExtent() : 0;
  }

  private syncDots(active = this.currentIndex()) {
    if (!this.hasAttribute('indicator-dots')) {
      this.dots?.remove();
      this.dots = null;
      this.dotIndex = active;
      return;
    }
    if (!this.dots) {
      this.dots = document.createElement('div');
      this.dots.className = 'dots';
      this.surface.appendChild(this.dots);
    }
    this.dots.classList.toggle('vertical', this.hasAttribute('vertical'));
    const color = this.getAttribute('indicator-color') ?? 'rgba(0,0,0,.3)';
    const activeColor = this.getAttribute('indicator-active-color') ?? '#000';
    const items = this.items();
    if (this.dots.childElementCount !== items.length) {
      this.dots.replaceChildren(
        ...items.map(() => {
          const dot = document.createElement('span');
          dot.className = 'dot';
          return dot;
        })
      );
    }
    this.dotIndex = active;
    Array.from(this.dots.children).forEach((dot, index) => {
      (dot as HTMLElement).style.background = index === active ? activeColor : color;
    });
  }

  private items(): HTMLElement[] {
    return Array.from(this.children).filter(node => node.tagName === 'FMP-SWIPER-ITEM') as HTMLElement[];
  }

  private visibleCount() { return Math.max(1, Number(this.getAttribute('display-multiple-items') ?? 1) || 1); }

  private itemExtent() {
    const length = this.hasAttribute('vertical') ? this.viewport.clientHeight : this.viewport.clientWidth;
    return Math.max(1, (length - normalizeSize(this.getAttribute('previous-margin') ?? 0) - normalizeSize(this.getAttribute('next-margin') ?? 0)) / this.visibleCount());
  }

  private syncStyle() {
    const vertical = this.hasAttribute('vertical');
    const clip = this.getAttribute('clip') !== 'false';
    this.viewport.style.overflowY = !clip ? 'visible' : vertical ? 'auto' : 'hidden';
    this.viewport.style.overflowX = !clip ? 'visible' : vertical ? 'hidden' : 'auto';
    this.viewport.style.scrollSnapType = this.drag ? 'none' : vertical ? 'y mandatory' : 'x mandatory';
    const size = this.itemExtent();
    const previous = normalizeSize(this.getAttribute('previous-margin') ?? 0);
    const next = normalizeSize(this.getAttribute('next-margin') ?? 0);
    const items = this.items();
    const circular = this.circularActive();
    const total = items.length;
    items.forEach((item, index) => {
      // circular：当前页贴第一屏，最后一页挂到左侧一屏当“上一页”
      let offset = index * size;
      if (circular) {
        const delta = (((index - this.layoutIndex) % total) + total) % total;
        offset = delta === total - 1 ? 0 : (delta + 1) * size;
      }
      item.style.width = vertical ? '100%' : `${size}px`;
      item.style.height = vertical ? `${size}px` : '100%';
      item.style.left = vertical ? '0' : `${previous + offset}px`;
      item.style.top = vertical ? `${previous + offset}px` : '0';
      item.style.scrollSnapAlign = 'start';
      item.style.scrollMarginLeft = vertical ? '0' : `${previous}px`;
      item.style.scrollMarginTop = vertical ? `${previous}px` : '0';
    });
    const end = circular && total
      ? previous + (total - 1 + this.visibleCount()) * size + next
      : Math.max(0, previous + total * size + next - 1);
    this.extentMarker.style.left = vertical ? '0' : `${end}px`;
    this.extentMarker.style.top = vertical ? `${end}px` : '0';
  }

  /** current-item-id 与 current 互斥：给了 item-id 就按 item-id 定位 */
  private currentIndex() {
    const itemId = this.getAttribute('current-item-id');
    if (itemId) {
      const index = this.items().findIndex(item => item.getAttribute('item-id') === itemId);
      if (index >= 0) return index;
    }
    return Number(this.getAttribute('current') ?? 0) || 0;
  }

  private syncAutoplay() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.getAttribute('autoplay') === null) return;
    const interval = Number(this.getAttribute('interval') ?? 5000) || 5000;
    this.timer = setInterval(() => this.autoAdvance(), Math.max(16, interval));
  }
}


class WxCanvas extends HTMLElement {
  private canvas = document.createElement('canvas');

  connectedCallback() {
    if (!this.canvas.parentNode) {
      this.canvas.style.cssText = 'width:100%;height:100%;display:block';
      this.appendChild(this.canvas);
    }
    this.sync();
  }

  attributeChangedCallback() {
    this.sync();
  }

  private sync() {
    const rect = this.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    if (rect.width) {
      this.canvas.width = Math.round(rect.width * ratio);
      this.canvas.height = Math.round(rect.height * ratio);
      // type="webgl" 的画布留给业务侧获取 webgl 上下文（createMediaRecorder 也依赖），
      // 只有默认与 2d 类型绑定 2d 上下文
      if (this.getAttribute('type') !== 'webgl') {
        const ctx = this.canvas.getContext('2d');
        ctx?.scale(ratio, ratio);
      }
    }
  }
}

class WxNavigator extends HTMLElement {
  connectedCallback() {
    this.style.cursor = 'pointer';
    if (elementStates.bound.has(this)) return;
    elementStates.bound.add(this);
    this.addEventListener('click', () => this.open());
  }

  private open() {
    const openType = this.getAttribute('open-type') ?? 'navigate';
    if (openType !== 'navigateToMiniProgram') {
      const url = this.getAttribute('url') ?? '';
      if (url) navigate(url, openType);
      return;
    }
    // 官方只在跳转小程序时派发 success / fail / complete
    const done = (type: string, res: any) =>
      this.dispatchEvent(new CustomEvent(type, { detail: res ?? {} }));
    const wx = (globalThis as any).wx;
    if (typeof wx?.navigateToMiniProgram !== 'function') {
      const res = { errMsg: 'navigateToMiniProgram:fail not supported' };
      done('fail', res);
      done('complete', res);
      return;
    }
    let extraData: any = {};
    try {
      extraData = JSON.parse(this.getAttribute('extra-data') ?? '{}');
    } catch {
      /* 官方 extra-data 是对象，解析失败按空对象 */
    }
    wx.navigateToMiniProgram({
      appId: this.getAttribute('app-id') ?? '',
      path: this.getAttribute('path') ?? '',
      extraData,
      version: this.getAttribute('version') ?? 'release',
      shortLink: this.getAttribute('short-link') ?? undefined,
      success: (res: any) => {
        done('success', res);
        done('complete', res);
      },
      fail: (res: any) => {
        done('fail', res);
        done('complete', res);
      }
    });
  }
}

class WxWebView extends HTMLElement {
  static observedAttributes = ['src'];
  private frame = document.createElement('iframe');

  connectedCallback() {
    if (!this.frame.parentNode) {
      this.frame.style.cssText = 'width:100%;height:100%;border:0';
      this.appendChild(this.frame);
    }
    this.apply();
  }

  attributeChangedCallback() {
    this.apply();
  }

  private apply() {
    const src = this.getAttribute('src');
    if (src && this.frame.getAttribute('src') !== src) this.frame.src = src;
  }
}

/** 本地资源按所在页面 / 组件目录解析并相对文档输出；网络地址、data url 原样返回 */
function assetUrl(el: Element, source?: string | null): string {
  const value = source ?? '';
  return value ? resolveDocumentAssetUrl(value, eventOwner(el)?.__path) : '';
}

const ELEMENTS: Record<string, CustomElementConstructor> = {
  'fmp-text': WxText,
  'fmp-image': WxImage,
  'fmp-input': WxInput,
  'fmp-textarea': WxTextarea,
  'fmp-switch': WxSwitch,
  'fmp-slider': WxSlider,
  'fmp-video': WxVideo,
  'fmp-canvas': WxCanvas,
  'fmp-navigator': WxNavigator,
  'fmp-web-view': WxWebView,
  'fmp-map': WxMap,
  'fmp-camera': WxCamera,
  'fmp-audio': FmpAudio,
  'fmp-editor': WxEditor,
  'fmp-editor-portal': WxEditorPortal,
  'fmp-selection': WxSelection,
  'fmp-picker-view': WxPickerView,
  'fmp-picker': WxPicker,
  'fmp-movable-view': WxMovableView,
  'fmp-swiper': WxSwiper
};

let defined = false;

import { CONTROL_CSS, CONTROL_ELEMENTS } from './controls';
import { WxMap } from './map-view';

export function defineNativeElements() {
  if (defined) return;
  defined = true;
  for (const [tag, ctor] of Object.entries({ ...ELEMENTS, ...CONTROL_ELEMENTS })) {
    if (!customElements.get(tag)) customElements.define(tag, ctor);
  }
}

export const NATIVE_CSS =
  SELECTION_CSS +
  EDITOR_CSS +
  `
fmp-audio {
  --fmp-audio-card-width: 304px;
  --fmp-audio-card-height: 67px;
  --fmp-audio-cover-size: 65px;
  --fmp-audio-ink: #353535;
  --fmp-audio-muted-ink: #888;
  display: inline-block; line-height: 0;
}
.fmp-audio__card { display: flex; width: var(--fmp-audio-card-width); height: var(--fmp-audio-card-height); border: 1px solid #e0e0e0; border-radius: 2.5px; background: #fcfcfc; box-sizing: border-box; overflow: hidden; line-height: normal; }
.fmp-audio__cover { position: relative; flex: none; width: var(--fmp-audio-cover-size); height: var(--fmp-audio-cover-size); background: #e6e6e6 center / 100% 100% no-repeat; }
.fmp-audio__toggle { position: absolute; left: 20px; top: 20px; width: 25px; height: 25px; display: flex; align-items: center; justify-content: center; cursor: pointer; }
.fmp-audio__body { position: relative; flex: 1; min-width: 0; padding: 11px 16.5px 13.5px 15px; box-sizing: border-box; }
.fmp-audio__clock { position: absolute; right: 16.5px; top: 6px; font-size: 12px; color: var(--fmp-audio-muted-ink); }
.fmp-audio__title { font-size: 14px; color: var(--fmp-audio-ink); line-height: 22.5px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.fmp-audio__author { font-size: 12px; color: var(--fmp-audio-muted-ink); line-height: 14.5px; margin-top: 3px; }
fmp-video {
  --fmp-video-chrome-height: 48px;
  --fmp-video-row-height: 38px;
  --fmp-video-clock-size: 14px;
  --fmp-video-clock-leading: 24px;
  --fmp-video-clock-color: rgba(255,255,255,.5);
  --fmp-video-action-size: 24px;
  --fmp-video-action-color: rgba(255,255,255,.36);
  --fmp-video-track-height: 4px;
  --fmp-video-track-radius: 20px;
  --fmp-video-track-color: rgba(217,217,217,.1);
  --fmp-video-thumb-size: 8px;
  --fmp-video-center-play-size: 48px;
  display: inline-block; position: relative; overflow: hidden; width: 300px; height: 225px; line-height: 0;
}
.fmp-video__stage { position: absolute; inset: 0; background: #000; overflow: hidden; }
.fmp-video__media { display: block; width: 100%; height: 100%; background: #000; }
.fmp-video__overlay { position: absolute; inset: 0; pointer-events: none; }
.fmp-video__overlay > * { pointer-events: auto; }
.fmp-video__danmu { position: absolute; inset: 0; margin-bottom: 60px; overflow: hidden; pointer-events: none; }
.fmp-video__chrome { position: absolute; left: 0; right: 0; bottom: 0; z-index: 2; display: flex; align-items: center; justify-content: space-between; height: var(--fmp-video-chrome-height); padding: 2px 16px 0; box-sizing: border-box; }
:where(fmp-video) .fmp-video__timeline,
:where(fmp-video) .fmp-video__seek { display: flex; flex: 1; align-items: center; height: var(--fmp-video-row-height); min-width: 0; }
.fmp-video__seek { margin: 0 10px; cursor: pointer; }
.fmp-video__elapsed, .fmp-video__duration { font-size: var(--fmp-video-clock-size); line-height: var(--fmp-video-clock-leading); color: var(--fmp-video-clock-color); white-space: nowrap; }
.fmp-video__track { position: relative; width: 100%; height: var(--fmp-video-track-height); border-radius: var(--fmp-video-track-radius); background: var(--fmp-video-track-color); }
.fmp-video__track::after { content: ''; position: absolute; left: calc(var(--fmp-video-progress, 0) * 100%); top: 50%; width: var(--fmp-video-thumb-size); height: var(--fmp-video-thumb-size); border-radius: 50%; background: #fff; transform: translate(-50%, -50%); }
.fmp-video__action { display: flex; flex: none; align-items: center; justify-content: center; width: var(--fmp-video-action-size); height: var(--fmp-video-action-size); padding: 0; border: 0; color: var(--fmp-video-action-color); background: transparent; cursor: pointer; }
.fmp-video__action--fullscreen { margin-left: 12px; margin-right: -1px; }
.fmp-video__action--pip { position: absolute; top: 19px; right: 14px; z-index: 2; width: 22px; height: 22px; color: rgba(255,255,255,.30); }
.fmp-video__center-play { position: absolute; left: 50%; top: 50%; z-index: 1; width: var(--fmp-video-center-play-size); height: var(--fmp-video-center-play-size); border-radius: 50%; background: rgba(0,0,0,.5); transform: translate(-50%, -50%); }
fmp-movable-area { position: relative; display: block; width: 10px; height: 10px; overflow: visible; }
fmp-movable-view { position: absolute; display: block; width: 10px; height: 10px; }
fmp-swiper { display: block; height: var(--fmp-swiper-height, 150px); }
fmp-swiper-item { display: block; position: absolute; width: 100%; height: 100%; overflow: hidden; }
fmp-map { position: relative; overflow: visible; width: 300px; height: 150px; background: transparent; }
fmp-camera { position: relative; overflow: hidden; background: #808080; }
.fmp-camera__placeholder { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: rgba(255,255,255,.85); font-size: 14px; }
fmp-page { display: block; position: absolute; inset: 0; overflow-y: auto; -webkit-overflow-scrolling: touch; font-family: initial; font-size: 16px; -webkit-font-smoothing: auto; }
fmp-custom-tab-bar { font-family: initial; font-size: 16px; }
fmp-view, fmp-picker, fmp-picker-view, fmp-picker-view-column, fmp-radio-group, fmp-checkbox-group,
fmp-custom-tab-bar, fmp-movable-area, fmp-movable-view, fmp-map, fmp-camera,
fmp-web-view, fmp-editor, fmp-cover-view, fmp-scroll-view { display: block; }
fmp-picker-view-column {
  --fmp-picker-row-height: 34px;
  position: relative; overflow: hidden; height: 100%; flex: 1; z-index: 0; min-width: 0; contain: size;
}
.fmp-picker-view__indicator { position: absolute; height: var(--fmp-picker-row-height, 34px); top: 50%; left: 0; right: 0; transform: translateY(-50%); pointer-events: none; box-sizing: border-box; border: 0 solid #e5e5e5; }
.fmp-picker-view__indicator::before, .fmp-picker-view__indicator::after { content: ''; position: absolute; left: 0; right: 0; height: 1px; pointer-events: none; }
.fmp-picker-view__indicator::before { top: 0; border-top: 1px solid; border-top-color: inherit; transform-origin: 0 0; transform: scaleY(.5); }
.fmp-picker-view__indicator::after { bottom: 0; border-bottom: 1px solid; border-bottom-color: inherit; transform-origin: 0 100%; transform: scaleY(.5); }
.fmp-picker-view__fade { position: absolute; inset: 0; pointer-events: none; background-image: linear-gradient(180deg, rgba(255,255,255,.95), rgba(255,255,255,.6)), linear-gradient(0deg, rgba(255,255,255,.95), rgba(255,255,255,.6)); background-position: top, bottom; background-repeat: no-repeat; background-size: 100% calc(50% - var(--fmp-picker-row-height, 34px) / 2); }
fmp-form { display: inline; }
fmp-canvas { display: none; position: relative; }
fmp-canvas[canvas-id], fmp-canvas[type] { display: block; width: 300px; height: 150px; }
fmp-text, fmp-label { display: inline; }
fmp-scroll-view { -webkit-overflow-scrolling: touch; }
fmp-scroll-view[scroll-y] { overflow-y: auto; }
fmp-scroll-view[scroll-x] { overflow-x: auto; }
fmp-scroll-view[scroll-y][scroll-x] { overflow: auto; }
.fmp-scroll-refresher { overflow: hidden; display: flex; align-items: center; justify-content: center; flex: none; }
.fmp-scroll-refresher-body { display: flex; align-items: center; justify-content: center; gap: 0; }
.fmp-scroll-refresher-indicator { width: 20px; height: 20px; border: 2px solid currentColor; border-radius: 50%; box-sizing: border-box; opacity: .35; }
.fmp-scroll-refresher-indicator.is-refreshing { opacity: 1; border-color: transparent; border-top-color: currentColor; animation: fmp-spin .8s linear infinite; }
fmp-image { display: inline-block; overflow: hidden; width: var(--fmp-image-width, 320px); height: var(--fmp-image-height, 240px); }
fmp-image > img { width: var(--fmp-image-fill, 100%); height: var(--fmp-image-fill, 100%); display: block; }
fmp-input { display: block; height: 22.4px; min-height: 22.4px; overflow: hidden; white-space: nowrap; }
.fmp-input-placeholder::placeholder, .fmp-textarea-placeholder::placeholder { color: var(--fmp-placeholder-color); font-size: var(--fmp-placeholder-size); font-weight: var(--fmp-placeholder-weight); }
fmp-textarea { display: block; width: 300px; height: 150px; position: relative; overflow: hidden; }
fmp-editor { display: block; position: relative; box-sizing: border-box; height: 200px; overflow: hidden; }
/* switch：原生 checkbox 承接交互，轨道由 __track 绘制，滑块是它的 ::after 伪元素 */
fmp-switch {
  --fmp-switch-width: 52px;
  --fmp-switch-height: 32px;
  --fmp-switch-thumb: 28px;
  --fmp-switch-edge: 2px solid transparent;
  --fmp-switch-shadow: 0 2px 3px rgba(0,0,0,.06);
  --fmp-switch-tint: #07c160;
  display: inline-block; cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.fmp-switch__track {
  appearance: none; -webkit-appearance: none;
  display: inline-block; vertical-align: middle; position: relative;
  box-sizing: border-box; width: var(--fmp-switch-width); height: var(--fmp-switch-height);
  margin: 0 5px 0 0; padding: 0;
  border: var(--fmp-switch-edge); border-radius: 16px; outline: 0;
  background: rgba(0,0,0,.1); cursor: inherit;
  transition: background-color .1s, border-color .1s;
}
.fmp-switch__track::after {
  content: ''; position: absolute; top: 0; left: 0;
  width: var(--fmp-switch-thumb); height: var(--fmp-switch-thumb);
  border-radius: 50%; background: #fff; box-shadow: var(--fmp-switch-shadow);
  transition: transform .3s;
}
.fmp-switch__track:checked { background: var(--fmp-switch-tint); border-color: var(--fmp-switch-tint); }
.fmp-switch__track:checked::after { transform: translateX(20px); }
.fmp-switch__track:disabled { opacity: .3; cursor: default; }
.fmp-switch__track:focus-visible { outline: 2px solid #576b95; outline-offset: 2px; }
/* switch[type=checkbox]：同一轨道换方形皮肤，勾选态画对勾 */
fmp-switch[type="checkbox"] {
  --fmp-switch-width: 24px;
  --fmp-switch-height: 24px;
  --fmp-switch-edge: 1px solid #d1d1d1;
  --fmp-switch-tint: #09bb07;
}
fmp-switch[type="checkbox"] .fmp-switch__track { border-radius: 3px; background: #fff; color: var(--fmp-switch-tint); }
fmp-switch[type="checkbox"] .fmp-switch__track::after { display: none; }
fmp-switch[type="checkbox"] .fmp-switch__track:checked::after { display: block; width: 6px; height: 11px; top: 3px; left: 7px; border-radius: 0; border: solid currentColor; border-width: 0 2px 2px 0; background: transparent; box-shadow: none; transform: rotate(45deg); }
fmp-switch[type="checkbox"] .fmp-switch__track:disabled { opacity: 1; background: #e1e1e1; color: #adadad; }
/* slider：自绘轨道条，原生 range 只负责拖拽与键盘 */
fmp-slider {
  --fmp-slider-height: 18px;
  --fmp-slider-rail: #e9e9e9;
  --fmp-slider-fill: #1aad19;
  --fmp-slider-thumb: 28px;
  --fmp-slider-thumb-tint: #fff;
  --fmp-slider-shadow: 0 0 4px rgba(0,0,0,.2);
  --fmp-slider-value-ink: #888;
  display: block; margin: 10px 18px; height: var(--fmp-slider-height);
}
.fmp-slider__row { display: flex; align-items: center; min-height: var(--fmp-slider-row-height, 16px); }
.fmp-slider__rail { position: relative; flex: 1; min-width: 0; height: 18px; }
.fmp-slider__groove { position: absolute; top: 8px; left: 0; right: 0; height: 2px; border-radius: 5px; background: var(--fmp-slider-rail); }
.fmp-slider__fill { height: 100%; border-radius: 6px; background: var(--fmp-slider-fill); }
.fmp-slider__thumb-input { appearance: none; -webkit-appearance: none; display: block; position: absolute; left: calc(var(--fmp-slider-thumb) * -.5); top: 0; width: calc(100% + var(--fmp-slider-thumb)); height: 18px; margin: 0; padding: 0; border: 0; outline: 0; background: transparent; cursor: pointer; }
.fmp-slider__thumb-input::-webkit-slider-runnable-track { height: 2px; background: transparent; }
.fmp-slider__thumb-input::-webkit-slider-thumb { appearance: none; -webkit-appearance: none; width: var(--fmp-slider-thumb); height: var(--fmp-slider-thumb); margin-top: calc((2px - var(--fmp-slider-thumb)) / 2); border: 0; border-radius: 50%; background: var(--fmp-slider-thumb-tint); box-shadow: var(--fmp-slider-shadow); }
.fmp-slider__thumb-input::-moz-range-track { height: 2px; background: transparent; }
.fmp-slider__thumb-input::-moz-range-thumb { width: var(--fmp-slider-thumb); height: var(--fmp-slider-thumb); border: 0; border-radius: 50%; background: var(--fmp-slider-thumb-tint); box-shadow: var(--fmp-slider-shadow); }
.fmp-slider__thumb-input:disabled { cursor: default; }
.fmp-slider__thumb-input:focus-visible { outline: 2px solid #576b95; outline-offset: 3px; }
.fmp-slider__value { flex: none; color: var(--fmp-slider-value-ink); font-size: 14px; margin-left: 1em; min-width: 24px; text-align: center; }
[hidden] { display: none !important; }
fmp-navigator { display: block; }
fmp-web-view { height: 100%; }
fmp-button {
  display: block; position: relative; box-sizing: border-box; margin: 0 auto;
  width: 184px; padding: 8px 24px; min-height: 40px; line-height: 24px;
  font-size: 17px; font-weight: 700;
  text-align: center; text-decoration: none; border-radius: 4px; overflow: hidden;
  color: #000; background: #f8f8f8; border: 0;
  -webkit-tap-highlight-color: transparent; cursor: pointer;
}
fmp-button::after { content: ''; position: absolute; inset: 0; background: #000; opacity: 0; transition: opacity .15s; pointer-events: none; }
fmp-button:active::after { opacity: .1; }
fmp-button[size="mini"] { display: inline-block; width: auto; min-height: 32px; padding: 0 12px; line-height: 32px; font-size: 16px; }
fmp-button[type="default"] { background: #f2f2f2; color: #06ae56; }
fmp-button[type="primary"] { background: #07c160; color: #fff; }
fmp-button[type="warn"] { background: #f2f2f2; color: #fa5151; }
fmp-button[plain] { background: transparent; color: #353535; border: 1px solid #353535; }
fmp-button[type="primary"][plain] { background: transparent; color: #07c160; border: 1px solid #07c160; }
fmp-button[type="warn"][plain] { background: transparent; color: #fa5151; border: 1px solid #fa5151; }
fmp-button[type="primary"][disabled], fmp-button[type="warn"][disabled], fmp-button[type="default"][disabled] { background: #fafafa; color: rgba(0,0,0,.18); }
fmp-button[disabled] { background: #fafafa; color: rgba(0,0,0,.18); cursor: default; }
${CONTROL_CSS}
${BUILTIN_HOST_CSS}
`;
