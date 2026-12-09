/**
 * rpx 词法换算
 *
 * 只有真正的长度 token 才换成 `calc(N * var(--fmp-rpx))`。字符串、注释和
 * `url(...)` 载荷里的文字原样保留，避免把 `/a-10rpx.png`、`content: "20rpx"`
 * 这类内容改成非法 CSS：
 *
 * `rpxToCalc('background:url("/a-10rpx.png");width:100rpx;content:"20rpx"')`
 * → `background:url("/a-10rpx.png");width:calc(100 * var(--fmp-rpx));content:"20rpx"`
 */

/** 数字 token：与原来的 `-?\d*\.?\d+` 等价，`10.` 不算完整数字 */
const NUMBER = /-?(?:\d+(?:\.\d+)?|\.\d+)/y;
/** 函数名 `url(` 不区分大小写，括号前允许空白 */
const URL_HEAD = /url\s*\(/iy;
const IDENT_CHAR = /[A-Za-z0-9_-]/;
/** 数字前面是标识符、类名/ID 或自定义属性的一部分时，不是独立长度 token */
const NOT_BEFORE = /[A-Za-z0-9_.\-#]/;

/** 引号字符串的结束位置（含右引号），反斜杠转义的下一个字符不参与判定 */
function skipQuoted(source: string, start: number): number {
  const quote = source[start];
  for (let i = start + 1; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\') i++;
    else if (ch === quote) return i + 1;
  }
  return source.length;
}

/** 注释的结束位置（含结束标记），未闭合时一直保留到结尾 */
function skipComment(source: string, start: number): number {
  const end = source.indexOf('*/', start + 2);
  return end < 0 ? source.length : end + 2;
}

/** `url(...)` 的结束位置（含右括号）：引号内的括号不算，未加引号的括号按配对计数 */
function skipUrl(source: string, open: number): number {
  let depth = 1;
  let quote = '';
  for (let i = open + 1; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i + 1;
  }
  return source.length;
}

/** 视口相对单位 → 运行时按设备尺寸注入的 CSS 变量 */
const UNIT_VARS: Record<string, string> = {
  rpx: '--fmp-rpx',
  vw: '--fmp-vw',
  vh: '--fmp-vh',
  vmin: '--fmp-vmin',
  vmax: '--fmp-vmax'
};

function convertUnits(source: string, units: Record<string, string>): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '"' || ch === "'") {
      const end = skipQuoted(source, i);
      out += source.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = skipComment(source, i);
      out += source.slice(i, end);
      i = end;
      continue;
    }
    // 标识符中间的 url 不是函数，例如 `myurl(`，交给普通字符处理
    if ((ch === 'u' || ch === 'U') && (i === 0 || !IDENT_CHAR.test(source[i - 1]))) {
      URL_HEAD.lastIndex = i;
      const head = URL_HEAD.exec(source);
      if (head) {
        const end = skipUrl(source, i + head[0].length - 1);
        out += source.slice(i, end);
        i = end;
        continue;
      }
    }
    NUMBER.lastIndex = i;
    const number = NUMBER.exec(source);
    if (number) {
      const end = i + number[0].length;
      const before = i > 0 ? source[i - 1] : '';
      // 前面紧跟标识符/类名/ID/自定义属性字符（`.w-10rpx`、`abc10rpx`、`#a-10rpx`）时
      // 不是长度 token；直接跟在值分隔符后面的负数（`margin:-10rpx`）仍要换算。
      if (!(before && NOT_BEFORE.test(before))) {
        let matched = false;
        for (const [unit, variable] of Object.entries(units)) {
          if (source.startsWith(unit, end) && !IDENT_CHAR.test(source.charAt(end + unit.length))) {
            out += `calc(${number[0]} * var(${variable}))`;
            i = end + unit.length;
            matched = true;
            break;
          }
        }
        if (matched) continue;
      }
      out += number[0];
      i = end;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export function rpxToCalc(source: string): string {
  return convertUnits(source, { rpx: UNIT_VARS.rpx });
}

/** rpx / vw / vh / vmin / vmax 一次性换算；vw 等相对单位按模拟设备视口而不是浏览器窗口 */
export function lengthToCalc(source: string): string {
  return convertUnits(source, UNIT_VARS);
}

export const convertRpx = rpxToCalc;
