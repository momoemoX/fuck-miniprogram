import { easeOutCubic, reducedMotion, tween, type Animation } from './native/motion';
import { presentSheet, type SheetHandle } from './native/sheet';
import { motionTokens } from './native/tokens';

export interface ToastOptions {
  title?: string;
  icon?: 'success' | 'error' | 'loading' | 'none';
  image?: string;
  duration?: number;
  mask?: boolean;
}

export interface ModalOptions {
  title?: string;
  content?: string;
  showCancel?: boolean;
  cancelText?: string;
  cancelColor?: string;
  confirmText?: string;
  confirmColor?: string;
  editable?: boolean;
  placeholderText?: string;
  /** 无障碍名称；不传则沿用旧行为（无 aria-label） */
  ariaLabel?: string;
}

export interface ActionSheetOptions {
  alertText?: string;
  itemList: string[];
  itemColor?: string;
  /** 无障碍名称；缺省为「操作菜单」 */
  ariaLabel?: string;
}

export interface PickerColumn {
  values: string[];
  defaultIndex?: number;
  label?: string;
}

export interface PickerOptions {
  title?: string;
  columns: PickerColumn[];
  confirmText?: string;
  cancelText?: string;
  /** 某列滚动后回调，返回新的列定义表示需要联动 */
  onColumnChange?: (columnIndex: number, valueIndex: number) => PickerColumn[] | void;
  onConfirm: (indexes: number[]) => void;
  onCancel?: () => void;
}

function element(tag: string, className: string, text?: string): HTMLElement {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function mask(dim: boolean): HTMLElement {
  return element('div', 'fmp-mask' + (dim ? ' is-dim' : ''));
}

/* ------------------------------------------------------------------ toast */

export interface ToastHandle {
  /** immediate：立刻移除，不等退场补间（替换 Toast 时用，避免新旧两层叠加） */
  hide: (immediate?: boolean) => void;
}

export function showToast(overlay: HTMLElement, options: ToastOptions): ToastHandle {
  const tokens = motionTokens();
  const reduced = reducedMotion();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let animation: Animation | null = null;
  let leaving = false;

  const wrapper = document.createElement('div');
  wrapper.className = 'fmp-toast-wrapper';
  const blocker = options.mask ? mask(false) : null;
  if (blocker) wrapper.appendChild(blocker);

  const icon = options.image ? 'image' : options.icon || 'success';
  const toast = element('div', 'fmp-toast' + (icon === 'none' ? '' : ' has-icon'));
  toast.setAttribute('role', 'alert');
  if (icon === 'loading') {
    toast.appendChild(element('div', 'fmp-toast-spinner'));
  } else if (icon === 'image') {
    const img = document.createElement('img');
    img.src = options.image!;
    img.width = img.height = 40;
    toast.appendChild(img);
  } else if (icon !== 'none') {
    const box = element('div', 'fmp-toast-icon');
    if (icon === 'error') {
      // weui 风格的圆圈警告：颜色跟随 .fmp-toast-icon，尺寸与旧图标盒一致
      box.innerHTML =
        '<svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">' +
        '<circle cx="12" cy="12" r="10"/><path d="M12 7.5v5.5"/><path d="M12 16.6v.4"/></svg>';
    } else {
      box.textContent = '✓';
    }
    toast.appendChild(box);
  }
  toast.appendChild(element('div', 'fmp-toast-title', options.title || ''));
  wrapper.appendChild(toast);

  const settle = () => {
    toast.style.opacity = '';
    toast.style.transform = '';
  };

  const remove = () => {
    animation = null;
    wrapper.remove();
  };

  const hide = (immediate = false) => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (leaving) return;
    leaving = true;
    if (immediate) {
      animation?.cancel();
      remove();
      return;
    }
    // 退场动画期间不该继续吞点击：mask 先失效，和客户端「立即收起」一致
    if (blocker) blocker.style.pointerEvents = 'none';
    wrapper.style.pointerEvents = 'none';
    animation?.cancel();
    if (reduced) {
      remove();
      return;
    }
    animation = tween({
      duration: tokens.toastExit,
      easing: easeOutCubic,
      onUpdate: value => {
        toast.style.opacity = String(1 - value);
        toast.style.transform = `translate(-50%, -50%) scale(${1 - (1 - tokens.toastScale) * (1 - value)})`;
      },
      onDone: remove
    });
  };

  overlay.appendChild(wrapper);

  if (reduced) {
    settle();
  } else {
    toast.style.opacity = '0';
    toast.style.transform = `translate(-50%, -50%) scale(${tokens.toastScale})`;
    animation = tween({
      duration: tokens.toastEnter,
      easing: easeOutCubic,
      onUpdate: value => {
        toast.style.opacity = String(value);
        toast.style.transform = `translate(-50%, -50%) scale(${tokens.toastScale + (1 - tokens.toastScale) * value})`;
      },
      onDone: () => {
        animation = null;
        leaving ? remove() : settle();
      }
    });
  }

  if (icon !== 'loading' || options.duration) {
    timer = setTimeout(hide, options.duration ?? 1500);
  }
  return { hide };
}

/* ------------------------------------------------------------------ modal */

export function showModal(
  overlay: HTMLElement,
  options: ModalOptions
): Promise<{ confirm: boolean; cancel: boolean; content?: string }> {
  return new Promise(resolve => {
    const layer = document.createElement('div');
    const dim = mask(true);
    layer.appendChild(dim);
    const modal = element('div', 'fmp-modal');
    modal.setAttribute('role', 'dialog');
    if (options.ariaLabel) modal.setAttribute('aria-label', options.ariaLabel);
    if (options.title) modal.appendChild(element('div', 'fmp-modal-title', options.title));
    if (options.content && !options.editable) modal.appendChild(element('div', 'fmp-modal-content', options.content));

    let input: HTMLInputElement | null = null;
    if (options.editable) {
      input = document.createElement('input');
      input.className = 'fmp-modal-input';
      input.value = options.content || '';
      input.placeholder = options.placeholderText || '';
      modal.appendChild(input);
    }

    const actions = element('div', 'fmp-modal-actions');
    let settled = false;
    let handle: SheetHandle | null = null;
    const close = (confirm: boolean) => {
      if (settled) return;
      settled = true;
      handle?.close();
      resolve({ confirm, cancel: !confirm, ...(options.editable ? { content: input!.value } : {}) });
    };
    if (options.showCancel !== false) {
      const cancel = element('button', 'fmp-modal-cancel', options.cancelText || '取消');
      cancel.style.color = options.cancelColor || '#000';
      cancel.addEventListener('click', () => close(false));
      actions.appendChild(cancel);
    }
    const confirm = element('button', 'fmp-modal-confirm', options.confirmText || '确定');
    confirm.style.color = options.confirmColor || '#576b95';
    confirm.addEventListener('click', () => close(true));
    actions.appendChild(confirm);
    modal.appendChild(actions);

    layer.appendChild(modal);
    handle = presentSheet({
      overlay,
      layer,
      panel: modal,
      mask: dim,
      placement: 'center',
      // 微信的 modal 只能通过按钮结束，点背景不关闭
      dismissOnBackdrop: false
    });
    if (input) requestAnimationFrame(() => (input as HTMLInputElement).focus());
  });
}

/* ------------------------------------------------------------- actionSheet */

export function showActionSheet(overlay: HTMLElement, options: ActionSheetOptions): Promise<number | null> {
  return new Promise(resolve => {
    const layer = element('div', 'fmp-dialog-layer');
    const dim = mask(true);
    const sheet = element('div', 'fmp-actionsheet');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-label', options.ariaLabel || '操作菜单');

    let settled = false;
    let handle: SheetHandle | null = null;
    const settle = (index: number | null) => {
      if (settled) return false;
      settled = true;
      resolve(index);
      return true;
    };
    const select = (index: number | null) => {
      if (settle(index)) handle?.close();
    };

    if (options.alertText) sheet.appendChild(element('div', 'fmp-actionsheet-alert', options.alertText));
    options.itemList.forEach((text, index) => {
      const button = element('button', 'fmp-actionsheet-item', text);
      button.style.color = options.itemColor || '#000';
      button.addEventListener('click', () => select(index));
      sheet.appendChild(button);
    });
    const cancel = element('button', 'fmp-actionsheet-cancel', '取消');
    cancel.addEventListener('click', () => select(null));
    sheet.appendChild(cancel);

    layer.append(dim, sheet);
    handle = presentSheet({
      overlay,
      layer,
      panel: sheet,
      mask: dim,
      placement: 'bottom',
      dismissOnBackdrop: true,
      onDismiss: () => {
        settle(null);
      }
    });
  });
}

/* --------------------------------------------------------- contact form */

const CONTACT_FIELDS: Array<[string, string]> = [
  ['firstName', '名字'],
  ['lastName', '姓氏'],
  ['mobilePhoneNumber', '手机号'],
  ['email', '邮箱'],
  ['organization', '公司'],
  ['title', '职位']
];

export function showContactForm(
  overlay: HTMLElement,
  values: Record<string, string | undefined>
): Promise<Record<string, string> | null> {
  return new Promise(resolve => {
    const layer = document.createElement('div');
    const dim = mask(true);
    layer.appendChild(dim);
    const modal = element('div', 'fmp-modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-label', '添加联系人');
    modal.appendChild(element('div', 'fmp-modal-title', '添加联系人'));

    const inputs: Record<string, HTMLInputElement> = {};
    for (const [key, label] of CONTACT_FIELDS) {
      const input = document.createElement('input');
      input.className = 'fmp-modal-input';
      input.setAttribute('aria-label', label);
      input.placeholder = label;
      input.value = values[key] ?? '';
      modal.appendChild(input);
      inputs[key] = input;
    }

    const actions = element('div', 'fmp-modal-actions');
    let settled = false;
    let handle: SheetHandle | null = null;
    const close = (confirmed: boolean) => {
      if (settled) return;
      // 官方 firstName 必填：未填时不关闭表单
      if (confirmed && !inputs.firstName.value.trim()) {
        inputs.firstName.focus();
        return;
      }
      settled = true;
      handle?.close();
      if (!confirmed) {
        resolve(null);
        return;
      }
      const contact: Record<string, string> = {};
      for (const [key] of CONTACT_FIELDS) contact[key] = inputs[key].value.trim();
      resolve(contact);
    };
    const cancel = element('button', 'fmp-modal-cancel', '取消');
    cancel.addEventListener('click', () => close(false));
    actions.appendChild(cancel);
    const confirm = element('button', 'fmp-modal-confirm', '完成');
    confirm.style.color = '#576b95';
    confirm.addEventListener('click', () => close(true));
    actions.appendChild(confirm);
    modal.appendChild(actions);

    layer.appendChild(modal);
    handle = presentSheet({
      overlay,
      layer,
      panel: modal,
      mask: dim,
      placement: 'center',
      dismissOnBackdrop: false
    });
    requestAnimationFrame(() => inputs.firstName.focus());
  });
}

/* --------------------------------------------------------- settings form */

export interface SettingRow {
  scope: string;
  label: string;
  checked: boolean;
}

/** 权限设置：逐 scope 开关；完成返回开关值，关闭返回 null（不改动） */
export function showSettingsForm(overlay: HTMLElement, rows: SettingRow[]): Promise<Record<string, boolean> | null> {
  return new Promise(resolve => {
    const layer = document.createElement('div');
    const dim = mask(true);
    layer.appendChild(dim);
    const modal = element('div', 'fmp-modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-label', '权限设置');
    modal.appendChild(element('div', 'fmp-modal-title', '权限设置'));

    const list = element('div', 'fmp-settings-list');
    const switches: Record<string, HTMLInputElement> = {};
    for (const row of rows) {
      const item = element('label', 'fmp-settings-row');
      item.appendChild(element('span', 'fmp-settings-label', row.label));
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.setAttribute('role', 'switch');
      input.setAttribute('aria-label', row.label);
      input.checked = row.checked;
      item.appendChild(input);
      list.appendChild(item);
      switches[row.scope] = input;
    }
    modal.appendChild(list);

    const actions = element('div', 'fmp-modal-actions');
    let settled = false;
    let handle: SheetHandle | null = null;
    const close = (confirmed: boolean) => {
      if (settled) return;
      settled = true;
      handle?.close();
      if (!confirmed) {
        resolve(null);
        return;
      }
      const values: Record<string, boolean> = {};
      for (const [scope, input] of Object.entries(switches)) values[scope] = input.checked;
      resolve(values);
    };
    const cancel = element('button', 'fmp-modal-cancel', '关闭');
    cancel.addEventListener('click', () => close(false));
    actions.appendChild(cancel);
    const confirm = element('button', 'fmp-modal-confirm', '完成');
    confirm.style.color = '#576b95';
    confirm.addEventListener('click', () => close(true));
    actions.appendChild(confirm);
    modal.appendChild(actions);

    layer.appendChild(modal);
    handle = presentSheet({
      overlay,
      layer,
      panel: modal,
      mask: dim,
      placement: 'center',
      dismissOnBackdrop: false
    });
  });
}

/* ----------------------------------------------------------------- picker */

const PICKER_ITEM_HEIGHT = 48;

export interface PickerSession {
  close: () => void;
  selectedIndexes: () => number[];
  /** 列定义变化后（联动）刷新后续列 */
  update: (columns: PickerColumn[], indexes?: number[]) => void;
}

export function showPicker(overlay: HTMLElement, options: PickerOptions): PickerSession {
  const layer = element('div', 'fmp-picker-layer fmp-dialog-layer');
  const dim = mask(true);
  const panel = element('div', 'fmp-picker');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', options.title || '选择器');
  const header = element('div', 'fmp-picker-header');
  const cancel = element('button', 'fmp-picker-cancel', options.cancelText || '取消');
  const confirm = element('button', 'fmp-picker-confirm', options.confirmText || '确定');
  header.append(cancel, confirm);
  const body = element('div', 'fmp-picker-body');
  body.append(element('div', 'fmp-picker-mask'), element('div', 'fmp-picker-indicator'));
  let columns = options.columns.map(column => ({ ...column }));
  const clamp = (value: number, index: number) => Math.min(Math.max(value, 0), Math.max(columns[index].values.length - 1, 0));
  let indexes = columns.map((column, index) => clamp(column.defaultIndex ?? 0, index));
  let closed = false;
  let handle: SheetHandle | null = null;
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  const stopTimers = () => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  };
  const notify = (index: number) => {
    if (closed) return;
    const updated = options.onColumnChange?.(index, indexes[index]);
    if (updated) {
      columns = updated.map(column => ({ ...column }));
      indexes = columns.map((column, i) => clamp(i <= index ? indexes[i] : column.defaultIndex ?? 0, i));
      build(index + 1);
    }
  };
  const build = (from = 0) => {
    for (const [index, timer] of timers) if (index >= from) { clearTimeout(timer); timers.delete(index); }
    for (const node of Array.from(body.querySelectorAll('.fmp-picker-column')).slice(from)) node.remove();
    columns.forEach((column, index) => {
      if (index < from) return;
      const list = element('div', 'fmp-picker-column');
      list.setAttribute('role', 'listbox');
      list.setAttribute('aria-label', column.label || `第${index + 1}列`);
      const paint = () => {
        Array.from(list.children).forEach((item, i) => item.setAttribute('aria-selected', String(i === indexes[index])));
      };
      const select = (next: number) => {
        clearTimeout(timers.get(index));
        const changed = next !== indexes[index];
        indexes[index] = clamp(next, index);
        list.scrollTop = indexes[index] * PICKER_ITEM_HEIGHT;
        paint();
        if (changed) notify(index);
      };
      column.values.forEach((value, valueIndex) => {
        const item = element('div', 'fmp-picker-item', value);
        item.setAttribute('role', 'option');
        if (column.label) item.setAttribute('aria-label', `${value}${column.label}`);
        item.addEventListener('click', () => select(valueIndex));
        list.appendChild(item);
      });
      list.addEventListener('scroll', () => {
        if (closed || !list.isConnected) return;
        const next = clamp(Math.round(list.scrollTop / PICKER_ITEM_HEIGHT), index);
        if (next === indexes[index]) return;
        indexes[index] = next;
        paint();
        clearTimeout(timers.get(index));
        timers.set(index, setTimeout(() => notify(index), 80));
      });
      body.appendChild(list);
      paint();
      list.scrollTop = indexes[index] * PICKER_ITEM_HEIGHT;
    });
  };
  const close = () => {
    if (closed) return;
    closed = true;
    stopTimers();
    handle?.close();
  };
  const dismiss = () => {
    if (closed) return;
    closed = true;
    stopTimers();
    options.onCancel?.();
  };
  cancel.addEventListener('click', () => { close(); options.onCancel?.(); });
  confirm.addEventListener('click', () => { const result = indexes.slice(); close(); options.onConfirm(result); });
  panel.append(header, body);
  layer.append(dim, panel);
  handle = presentSheet({
    overlay,
    layer,
    panel,
    mask: dim,
    placement: 'bottom',
    dismissOnBackdrop: true,
    // 只从标题栏起手，滚轮区域留给真实滚动
    dragHandle: header,
    onDismiss: dismiss
  });
  build();
  return {
    close,
    selectedIndexes: () => indexes.slice(),
    update: (next, nextIndexes) => {
      if (closed) return;
      const previous = columns;
      const previousIndexes = indexes;
      let from = 0;
      while (from < Math.min(previous.length, next.length) &&
        previous[from].label === next[from].label &&
        previous[from].values.length === next[from].values.length &&
        previous[from].values.every((value, index) => value === next[from].values[index])) from++;
      columns = next.map(column => ({ ...column }));
      indexes = columns.map((column, index) => clamp(nextIndexes?.[index] ?? indexes[index] ?? column.defaultIndex ?? 0, index));
      Array.from(body.querySelectorAll<HTMLElement>('.fmp-picker-column')).slice(0, from).forEach((list, index) => {
        Array.from(list.children).forEach((item, i) => item.setAttribute('aria-selected', String(i === indexes[index])));
        if (previousIndexes[index] !== indexes[index]) list.scrollTop = indexes[index] * PICKER_ITEM_HEIGHT;
      });
      build(from);
    }
  };
}

export { PICKER_ITEM_HEIGHT };
