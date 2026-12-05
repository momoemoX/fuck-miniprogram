/**
 * 弹层外壳：进场 / 退场 / 背景点击 / 下拉关闭
 *
 * actionSheet、modal、picker 共用这一层，动效和手势都走 native/ 里的内核，
 * 不再用 CSS keyframes 各写一套。
 */

import { GestureSurface, type DragState } from './gestures';
import { easeOutCubic, reducedMotion, spring, tween, type Animation } from './motion';
import { motionTokens } from './tokens';

export interface SheetOptions {
  overlay: HTMLElement;
  layer: HTMLElement;
  panel: HTMLElement;
  mask: HTMLElement;
  placement?: 'bottom' | 'center';
  /** 点背景是否关闭；modal 传 false */
  dismissOnBackdrop?: boolean;
  /** 从哪个元素起手可以下拉；不传则整个面板 */
  dragHandle?: HTMLElement;
  onDismiss?(): void;
}

export interface SheetHandle {
  close(): void;
  readonly element: HTMLElement;
}

export function presentSheet(options: SheetOptions): SheetHandle {
  const { overlay, layer, panel, mask } = options;
  const placement = options.placement ?? 'bottom';
  const tokens = motionTokens();
  const reduced = reducedMotion();
  const animations = new Set<Animation>();

  let exiting = false;
  let removed = false;
  let offset = 0;
  let progress = 1;
  let suppressUntil = 0;

  const clear = () => {
    for (const animation of animations) animation.cancel();
    animations.clear();
  };

  const run = (duration: number, apply: (progress: number) => void, done?: () => void) => {
    clear();
    if (reduced || duration <= 0) {
      apply(1);
      done?.();
      return;
    }
    const animation = tween({
      duration,
      easing: easeOutCubic,
      onUpdate: apply,
      onDone: () => {
        animations.delete(animation);
        done?.();
      }
    });
    animations.add(animation);
  };

  const runSpring = (
    from: number,
    to: number,
    velocity: number,
    apply: (value: number) => void,
    done?: () => void
  ) => {
    clear();
    const animation = spring({
      from,
      to,
      velocity,
      stiffness: tokens.springStiffness,
      damping: tokens.springDamping,
      onUpdate: apply,
      onDone: () => {
        animations.delete(animation);
        done?.();
      }
    });
    animations.add(animation);
  };

  const height = () => Math.max(1, panel.offsetHeight);

  const remove = () => {
    if (removed) return;
    removed = true;
    clear();
    gestures?.detach();
    document.removeEventListener('keydown', onKey);
    mask.removeEventListener('click', onMask);
    panel.removeEventListener('click', suppressClick, true);
    layer.remove();
  };

  const close = () => {
    if (exiting || removed) return;
    exiting = true;
    gestures?.detach();
    document.removeEventListener('keydown', onKey);
    clear();
    if (placement === 'bottom') {
      const from = offset;
      const end = height();
      run(
        tokens.sheetExit,
        value => {
          const current = from + (end - from) * value;
          panel.style.transform = `translateY(${current}px)`;
          mask.style.opacity = String(1 - value);
        },
        remove
      );
      return;
    }
    const from = progress;
    const floor = tokens.dialogScale;
    run(
      tokens.dialogExit,
      value => {
        const remaining = from * (1 - value);
        panel.style.opacity = String(remaining);
        panel.style.transform = `translate(-50%, -50%) scale(${floor + (1 - floor) * remaining})`;
      },
      remove
    );
  };

  const onMask = () => {
    if (!options.dismissOnBackdrop || exiting) return;
    options.onDismiss?.();
    close();
  };

  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || exiting || !options.onDismiss) return;
    event.preventDefault();
    options.onDismiss();
    close();
  };

  const suppressClick = (event: Event) => {
    if (performance.now() > suppressUntil) return;
    event.preventDefault();
    event.stopPropagation();
  };

  let gestures: GestureSurface | null = null;
  if (placement === 'bottom') {
    gestures = new GestureSurface(options.dragHandle ?? panel, {
      onDragStart: () => {
        if (!exiting) clear();
      },
      onDragMove: (state: DragState) => {
        if (exiting) return;
        const end = height();
        offset = state.dy >= 0 ? state.dy : state.dy * 0.22;
        panel.style.transform = `translateY(${offset}px)`;
        mask.style.opacity = String(Math.max(0.08, 1 - Math.max(0, offset) / end));
      },
      onDragEnd: (state: DragState) => {
        if (exiting) return;
        const end = height();
        // 拖动结束后浏览器仍可能补一个 click，短暂吞掉，避免误选项
        suppressUntil = performance.now() + tokens.clickGuard;
        if (offset > tokens.dismissDistance || state.vy > tokens.dismissVelocity) {
          options.onDismiss?.();
          close();
          return;
        }
        runSpring(
          offset,
          0,
          state.vy * 1000,
          value => {
            offset = value;
            panel.style.transform = `translateY(${value}px)`;
            mask.style.opacity = String(Math.max(0.08, 1 - Math.max(0, value) / end));
          },
          () => {
            offset = 0;
            panel.style.transform = '';
            mask.style.opacity = '';
          }
        );
      }
    });
    gestures.attach();
  }

  mask.addEventListener('click', onMask);
  panel.addEventListener('click', suppressClick, true);
  document.addEventListener('keydown', onKey);

  mask.style.opacity = '0';
  overlay.appendChild(layer);

  if (placement === 'bottom') {
    const end = height();
    offset = end;
    panel.style.transform = `translateY(${end}px)`;
    run(
      tokens.sheetEnter,
      value => {
        offset = end * (1 - value);
        panel.style.transform = `translateY(${offset}px)`;
        mask.style.opacity = String(value);
      },
      () => {
        offset = 0;
        panel.style.transform = '';
        mask.style.opacity = '';
      }
    );
  } else {
    progress = 0;
    panel.style.opacity = '0';
    panel.style.transform = `translate(-50%, -50%) scale(${tokens.dialogScale})`;
    run(
      tokens.dialogEnter,
      value => {
        progress = value;
        panel.style.opacity = String(value);
        panel.style.transform = `translate(-50%, -50%) scale(${tokens.dialogScale + (1 - tokens.dialogScale) * value})`;
      },
      () => {
        progress = 1;
        panel.style.opacity = '';
        panel.style.transform = '';
      }
    );
  }

  return {
    close,
    get element() {
      return layer;
    }
  };
}
