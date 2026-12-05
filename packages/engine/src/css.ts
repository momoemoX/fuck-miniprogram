/** 按顶层 `}` 切规则，保留 @media 等嵌套结构与引号内的花括号 */
export function walkRules(css: string, onRule: (selector: string, body: string) => string): string {
  let out = '';
  let i = 0;
  while (i < css.length) {
    let quote: string | null = null;
    let brace = -1;
    let lastTopSemicolon = -1;
    for (let k = i; k < css.length; k++) {
      const ch = css[k];
      if (quote) {
        if (ch === quote && css[k - 1] !== '\\') quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") quote = ch;
      else if (ch === ';') lastTopSemicolon = k;
      else if (ch === '{') {
        brace = k;
        break;
      }
    }
    if (brace < 0) {
      out += css.slice(i);
      break;
    }
    if (lastTopSemicolon >= i) {
      out += css.slice(i, lastTopSemicolon + 1);
      i = lastTopSemicolon + 1;
    }
    const head = css.slice(i, brace);
    let depth = 1;
    let j = brace + 1;
    quote = null;
    while (j < css.length && depth > 0) {
      const ch = css[j];
      if (quote) {
        if (ch === quote && css[j - 1] !== '\\') quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
      }
      j++;
    }
    const body = css.slice(brace + 1, j - 1);
    const trimmed = head.trimStart();

    if (/^@(media|supports|container|layer)/i.test(trimmed)) {
      out += `${head.trimEnd()} {${walkRules(body, onRule)}}`;
    } else if (/^@(keyframes|-webkit-keyframes|font-face|page)/i.test(trimmed)) {
      // 这些 at-rule 里的不是 DOM 选择器，不能加属性
      out += `${head.trimEnd()} {${body}}`;
    } else {
      out += onRule(head, body);
    }
    i = j;
  }
  return out;
}

export function splitSelectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let last = 0;
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (quote) {
      if (ch === quote && list[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === ',' && depth === 0) {
      out.push(list.slice(last, i));
      last = i + 1;
    }
  }
  out.push(list.slice(last));
  return out;
}

export function prefixCss(source: string, prefix: string): string {
  return walkRules(
    source,
    (head, body) =>
      `${splitSelectors(head)
        .map(selector => prefix + selector.trim())
        .join(', ')} {${body}}`
  );
}
