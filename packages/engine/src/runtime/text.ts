const rawText = new WeakMap<Text, string>();
const rendered = new WeakMap<Text, { owner: Element; span: HTMLSpanElement; value: string }>();
/** fmp-text 的 decode / space 读一次就够，属性变化时由 attributeChangedCallback 清掉 */
const textOptions = new WeakMap<Element, { decoded: boolean; space: string | null }>();
const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  ensp: '\u2002',
  emsp: '\u2003'
};

function optionsOf(text: Element) {
  let options = textOptions.get(text);
  if (!options) {
    options = {
      decoded: text.hasAttribute('decode') && text.getAttribute('decode') !== 'false',
      space: text.getAttribute('space')
    };
    textOptions.set(text, options);
  }
  return options;
}

function paint(node: Text) {
  if (!rawText.has(node)) return;
  const raw = rawText.get(node)!;
  const text = node.parentElement?.closest('fmp-text');
  let state = rendered.get(node);
  if (!text) {
    if (state) {
      state.span.replaceWith(node);
      rendered.delete(node);
    }
    if (node.data !== raw) node.data = raw;
    return;
  }
  const { decoded, space } = optionsOf(text);
  let value = decoded ? raw.replace(/&(amp|lt|gt|quot|apos|nbsp|ensp|emsp);/g, (_match, name: string) => entities[name]) : raw;
  if (space && ['nbsp', 'ensp', 'emsp'].includes(space)) value = value.replace(/ /g, entities[space]);
  if (!state) {
    // 只有多行文本才需要包一层 span 来放 <br>；单行直接写在原节点上，少一个元素
    if (!/[\r\n]/.test(value)) {
      if (node.data !== value) node.data = value;
      return;
    }
    const span = document.createElement('span');
    node.replaceWith(span);
    span.appendChild(node);
    state = { owner: text, span, value: '' };
    rendered.set(node, state);
  } else if (state.owner === text && state.value === value) return;
  state.owner = text;
  state.value = value;
  const parts = value.split(/\r\n?|\n/);
  node.data = parts[0];
  state.span.replaceChildren(node, ...parts.slice(1).flatMap(part => [document.createElement('br'), document.createTextNode(part)]));
}

export function writeText(node: Text, value: string) {
  rawText.set(node, value);
  paint(node);
}

export class WxText extends HTMLElement {
  static observedAttributes = ['decode', 'space', 'selectable', 'user-select'];

  connectedCallback() {
    textOptions.delete(this);
    observeText(this);
    this.paint();
  }

  attributeChangedCallback() {
    textOptions.delete(this);
    this.paint();
  }

  paint() {
    const walker = document.createTreeWalker(this, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    for (const node of nodes) paint(node);
  }
}

/**
 * 所有 fmp-text 共用一个 MutationObserver：文本节点数量大时，逐个建观察器
 * 的开销（构造 + observe）在挂载期占比很高。回调里按 record.target 向上收集
 * 受影响的 fmp-text，由外向内重画，与逐个观察器的重画顺序一致。
 *
 * MutationObserver 没有单点注销，观察器对节点是弱引用，节点摘掉后不会留下记录；
 * 重新挂载时 connectedCallback 会再 observe 一次，行为与逐个观察器一致。
 */
let sharedObserver: MutationObserver | null = null;

function observeText(el: WxText) {
  if (!sharedObserver) {
    sharedObserver = new MutationObserver(records => {
      const targets: WxText[] = [];
      for (const record of records) {
        for (let node: Node | null = record.target; node; node = node.parentNode) {
          if (node instanceof WxText && node.isConnected && !targets.includes(node)) targets.push(node);
        }
      }
      // 收集顺序是由内向外，重画顺序保持由外向内
      for (let i = targets.length - 1; i >= 0; i--) targets[i].paint();
    });
  }
  sharedObserver.observe(el, { childList: true, subtree: true });
}
