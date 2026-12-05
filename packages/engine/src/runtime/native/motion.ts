/**
 * 原生浮层的动效内核：可中断补间 + 弹簧
 *
 * 和 CSS transition 的区别是每一帧都归调用方所有：手势可以在任意一帧接管当前值，
 * 松手时把速度交给弹簧继续跑，而不是从一个写死的起点重新开始。
 */

export interface MotionClock {
  now(): number;
  request(callback: (time: number) => void): number;
  cancel(handle: number): void;
}

export const rafClock: MotionClock = {
  now: () => (typeof performance === 'undefined' ? Date.now() : performance.now()),
  request: callback => requestAnimationFrame(callback),
  cancel: handle => cancelAnimationFrame(handle)
};

export type Easing = (progress: number) => number;

/** 系统开启了「减弱动态效果」时，浮层直接跳终态 */
export function reducedMotion(): boolean {
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export const linear: Easing = progress => progress;
export const easeOutCubic: Easing = progress => 1 - Math.pow(1 - progress, 3);
export const easeInOutCubic: Easing = progress =>
  progress < 0.5 ? 4 * progress * progress * progress : 1 - Math.pow(-2 * progress + 2, 3) / 2;

export interface Animation {
  cancel(): void;
  finish(): void;
}

export interface TweenOptions {
  duration: number;
  onUpdate(value: number): void;
  onDone?(): void;
  easing?: Easing;
  clock?: MotionClock;
}

/** 0 → 1 的补间；`finish()` 会直接跳到终点，用于「松手即完成」的场景 */
export function tween(options: TweenOptions): Animation {
  const clock = options.clock ?? rafClock;
  const easing = options.easing ?? easeOutCubic;
  const started = clock.now();
  let handle = 0;
  let settled = false;
  const stop = () => {
    settled = true;
    clock.cancel(handle);
  };
  const step = () => {
    if (settled) return;
    const progress = options.duration <= 0 ? 1 : Math.min(1, (clock.now() - started) / options.duration);
    options.onUpdate(easing(progress));
    if (progress >= 1) {
      settled = true;
      options.onDone?.();
      return;
    }
    handle = clock.request(step);
  };
  handle = clock.request(step);
  return {
    cancel: stop,
    finish: () => {
      if (settled) return;
      stop();
      options.onUpdate(1);
      options.onDone?.();
    }
  };
}

export interface SpringOptions {
  from: number;
  to: number;
  /** px/s，松手时的速度 */
  velocity?: number;
  stiffness?: number;
  damping?: number;
  mass?: number;
  onUpdate(value: number): void;
  onDone?(): void;
  clock?: MotionClock;
}

/**
 * 阻尼弹簧。用来做「滑不到阈值就弹回去」「缩放到边界外的回弹」。
 * 固定子步长积分，掉帧时不会发散。
 */
export function spring(options: SpringOptions): Animation {
  const clock = options.clock ?? rafClock;
  const stiffness = options.stiffness ?? 210;
  const damping = options.damping ?? 26;
  const mass = options.mass ?? 1;
  let value = options.from;
  let velocity = options.velocity ?? 0;
  let last = clock.now();
  let handle = 0;
  let settled = false;

  const step = () => {
    if (settled) return;
    const now = clock.now();
    let remaining = Math.min(0.064, Math.max(0, now - last) / 1000);
    last = now;
    while (remaining > 0) {
      const dt = Math.min(1 / 240, remaining);
      remaining -= dt;
      const acceleration = (-stiffness * (value - options.to) - damping * velocity) / mass;
      velocity += acceleration * dt;
      value += velocity * dt;
    }
    if (Math.abs(value - options.to) < 0.3 && Math.abs(velocity) < 30) {
      settled = true;
      options.onUpdate(options.to);
      options.onDone?.();
      return;
    }
    options.onUpdate(value);
    handle = clock.request(step);
  };
  handle = clock.request(step);

  return {
    cancel: () => {
      settled = true;
      clock.cancel(handle);
    },
    finish: () => {
      if (settled) return;
      settled = true;
      clock.cancel(handle);
      options.onUpdate(options.to);
      options.onDone?.();
    }
  };
}
