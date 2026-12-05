/**
 * 手势识别：把 pointer 事件收敛成 tap / double-tap / long-press / drag / pinch
 *
 * 只做识别，不做视觉。预览器、ActionSheet、Picker 共用同一套阈值和速度计算，
 * 避免每个浮层各写一份「滑多远算关闭」。
 */

export interface GesturePoint {
  x: number;
  y: number;
}

export interface DragState {
  dx: number;
  dy: number;
  /** px/ms */
  vx: number;
  vy: number;
  start: GesturePoint;
  point: GesturePoint;
}

export interface PinchState {
  /** 相对本次捏合开始时的倍率 */
  scale: number;
  center: GesturePoint;
  dx: number;
  dy: number;
}

export interface GestureHandlers {
  onTap?(point: GesturePoint, pointerType: string): void;
  onDoubleTap?(point: GesturePoint, pointerType: string): void;
  onLongPress?(point: GesturePoint): void;
  onDragStart?(point: GesturePoint): void;
  onDragMove?(state: DragState): void;
  onDragEnd?(state: DragState): void;
  onPinchStart?(state: PinchState): void;
  onPinchMove?(state: PinchState): void;
  onPinchEnd?(state: PinchState): void;
}

interface PointerRecord extends GesturePoint {
  startX: number;
  startY: number;
}

interface Sample extends GesturePoint {
  t: number;
}

const TAP_SLOP = 8;
const TAP_TIMEOUT = 300;
const DOUBLE_TAP_DELAY = 280;
const DOUBLE_TAP_SLOP = 30;
const LONG_PRESS_DELAY = 500;
const VELOCITY_WINDOW = 100;

function distance(a: GesturePoint, b: GesturePoint) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export class GestureSurface {
  private readonly pointers = new Map<number, PointerRecord>();
  private mode: 'idle' | 'press' | 'drag' | 'pinch' = 'idle';
  private origin: GesturePoint = { x: 0, y: 0 };
  private originTime = 0;
  private originPointerType = 'mouse';
  private samples: Sample[] = [];
  private pinchOrigin = { distance: 1, center: { x: 0, y: 0 } };
  private lastScale = 1;
  private lastPinchCenter: GesturePoint = { x: 0, y: 0 };
  private lastTap: { point: GesturePoint; time: number } | null = null;
  private longPressTimer: ReturnType<typeof setTimeout> | null = null;
  private longPressFired = false;
  private attached = false;

  constructor(private readonly element: HTMLElement, private readonly handlers: GestureHandlers) {}

  attach() {
    if (this.attached) return;
    this.attached = true;
    this.element.addEventListener('pointerdown', this.onPointerDown);
    this.element.addEventListener('pointermove', this.onPointerMove);
    this.element.addEventListener('pointerup', this.onPointerUp);
    this.element.addEventListener('pointercancel', this.onPointerCancel);
  }

  detach() {
    if (!this.attached) return;
    this.attached = false;
    this.element.removeEventListener('pointerdown', this.onPointerDown);
    this.element.removeEventListener('pointermove', this.onPointerMove);
    this.element.removeEventListener('pointerup', this.onPointerUp);
    this.element.removeEventListener('pointercancel', this.onPointerCancel);
    this.clearLongPress();
    this.pointers.clear();
    this.mode = 'idle';
  }

  private blocked(event: PointerEvent) {
    if (event.pointerType === 'mouse' && event.button !== 0) return true;
    const target = event.target as Element | null;
    return !!target?.closest?.('[data-gesture-ignore]');
  }

  private onPointerDown = (event: PointerEvent) => {
    if (this.blocked(event)) return;
    const point = { x: event.clientX, y: event.clientY };
    if (this.pointers.size === 0) {
      this.origin = point;
      this.originTime = performance.now();
      this.originPointerType = event.pointerType || 'mouse';
      this.samples = [{ ...point, t: this.originTime }];
      this.longPressFired = false;
      this.mode = 'press';
      this.armLongPress(point);
    }
    this.pointers.set(event.pointerId, { ...point, startX: point.x, startY: point.y });
    if (this.pointers.size === 2) this.beginPinch();
    // 不在 pointerdown 就捕获指针：那会把 click 重定向到面板，
    // 里面的按钮收不到点击。等确认是拖动 / 捏合后再捕获。
    event.preventDefault();
  };

  private onPointerMove = (event: PointerEvent) => {
    const record = this.pointers.get(event.pointerId);
    if (!record) return;
    record.x = event.clientX;
    record.y = event.clientY;
    const now = performance.now();
    this.samples.push({ x: record.x, y: record.y, t: now });
    while (this.samples.length > 2 && now - this.samples[0].t > VELOCITY_WINDOW) this.samples.shift();

    if (this.mode === 'pinch' && this.pointers.size >= 2) {
      const [a, b] = Array.from(this.pointers.values());
      const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const span = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      this.lastScale = span / this.pinchOrigin.distance;
      this.lastPinchCenter = center;
      this.handlers.onPinchMove?.({
        scale: this.lastScale,
        center,
        dx: center.x - this.pinchOrigin.center.x,
        dy: center.y - this.pinchOrigin.center.y
      });
      return;
    }

    if (this.mode === 'press') {
      if (distance(record, this.origin) <= TAP_SLOP) return;
      this.clearLongPress();
      this.mode = 'drag';
      this.capture(event.pointerId);
      this.handlers.onDragStart?.(this.origin);
    }
    if (this.mode === 'drag') this.handlers.onDragMove?.(this.dragState());
  };

  private onPointerUp = (event: PointerEvent) => {
    const record = this.pointers.get(event.pointerId);
    if (!record) return;
    // 先取状态再删指针：dragState 依赖最后一个指针的坐标
    const drag = this.mode === 'drag' ? this.dragState() : null;
    this.pointers.delete(event.pointerId);

    if (this.mode === 'pinch') {
      if (this.pointers.size > 0) return;
      this.clearLongPress();
      this.mode = 'idle';
      this.handlers.onPinchEnd?.({ scale: this.lastScale, center: this.lastPinchCenter, dx: 0, dy: 0 });
      return;
    }

    if (this.mode === 'drag' && drag) {
      this.mode = 'idle';
      this.handlers.onDragEnd?.(drag);
      return;
    }

    if (this.mode !== 'press') return;
    this.clearLongPress();
    this.mode = 'idle';
    const now = performance.now();
    if (this.longPressFired) return;
    if (distance(record, this.origin) > TAP_SLOP || now - this.originTime > TAP_TIMEOUT) return;

    const previous = this.lastTap;
    if (previous && now - previous.time <= DOUBLE_TAP_DELAY && distance(previous.point, this.origin) <= DOUBLE_TAP_SLOP) {
      this.lastTap = null;
      this.handlers.onDoubleTap?.(this.origin, this.originPointerType);
      return;
    }
    this.lastTap = { point: this.origin, time: now };
    this.handlers.onTap?.(this.origin, this.originPointerType);
  };

  private onPointerCancel = (event: PointerEvent) => {
    if (!this.pointers.has(event.pointerId)) return;
    const drag = this.mode === 'drag' ? { ...this.dragState(), vx: 0, vy: 0 } : null;
    this.pointers.delete(event.pointerId);
    if (this.mode === 'drag' && drag) {
      this.mode = 'idle';
      this.handlers.onDragEnd?.(drag);
      return;
    }
    if (this.mode === 'pinch') {
      if (this.pointers.size > 0) return;
      this.mode = 'idle';
      this.handlers.onPinchEnd?.({ scale: this.lastScale, center: this.lastPinchCenter, dx: 0, dy: 0 });
      return;
    }
    this.clearLongPress();
    this.mode = 'idle';
  };

  private beginPinch() {
    this.clearLongPress();
    const [a, b] = Array.from(this.pointers.values());
    const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    this.pinchOrigin = { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), center };
    this.lastScale = 1;
    this.lastPinchCenter = center;
    this.mode = 'pinch';
    for (const id of this.pointers.keys()) this.capture(id);
    this.handlers.onPinchStart?.({ scale: 1, center, dx: 0, dy: 0 });
  }

  private capture(pointerId: number) {
    try {
      this.element.setPointerCapture(pointerId);
    } catch {
      // 指针已失效或元素已卸载时忽略
    }
  }

  private dragState(): DragState {
    const point = this.currentPoint();
    const { vx, vy } = this.velocity();
    return {
      dx: point.x - this.origin.x,
      dy: point.y - this.origin.y,
      vx,
      vy,
      start: this.origin,
      point
    };
  }

  private currentPoint(): GesturePoint {
    const records = Array.from(this.pointers.values());
    const record = records[records.length - 1];
    return record ? { x: record.x, y: record.y } : { x: this.origin.x, y: this.origin.y };
  }

  private velocity() {
    const now = performance.now();
    const recent = this.samples.filter(sample => now - sample.t <= VELOCITY_WINDOW);
    if (recent.length < 2) return { vx: 0, vy: 0 };
    const first = recent[0];
    const last = recent[recent.length - 1];
    const elapsed = Math.max(1, last.t - first.t);
    return { vx: (last.x - first.x) / elapsed, vy: (last.y - first.y) / elapsed };
  }

  private armLongPress(point: GesturePoint) {
    this.clearLongPress();
    this.longPressTimer = setTimeout(() => {
      if (this.mode !== 'press' || this.pointers.size !== 1) return;
      this.longPressFired = true;
      this.handlers.onLongPress?.(point);
    }, LONG_PRESS_DELAY);
  }

  private clearLongPress() {
    if (this.longPressTimer) clearTimeout(this.longPressTimer);
    this.longPressTimer = null;
  }
}
