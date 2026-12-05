import fs from 'node:fs';
import path from 'node:path';

/** 去掉 JSONC 的注释与尾逗号，tsconfig 允许这两种写法 */
function parseJsonc(text: string): any {
  let output = '';
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === '"') {
      let cursor = index + 1;
      while (cursor < text.length && text[cursor] !== '"') cursor += text[cursor] === '\\' ? 2 : 1;
      output += text.slice(index, Math.min(cursor + 1, text.length));
      index = cursor + 1;
      continue;
    }
    if (char === '/' && text[index + 1] === '/') {
      while (index < text.length && text[index] !== '\n') index++;
      continue;
    }
    if (char === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2);
      index = end < 0 ? text.length : end + 2;
      continue;
    }
    output += char;
    index++;
  }
  return JSON.parse(output.replace(/,(\s*[}\]])/g, '$1'));
}

function stripExtension(target: string): string {
  return target.replace(/\.(ts|tsx|js|jsx|mjs|cjs)$/, '');
}

/**
 * `tsconfig.json` 的 `compilerOptions.paths` 转成 `resolveAlias`：
 * 键保留通配符（`@/*`），值换成相对小程序根目录的模块 id（`utils/*`）。
 * 开发者工具里这类别名只影响 JS 的 import，和 app.json 的 resolveAlias 是同一件事。
 */
export function tsconfigAliases(projectDir: string, root: string): Record<string, string> {
  const candidates = [path.join(projectDir, 'tsconfig.json'), path.join(root, 'tsconfig.json')];
  const file = candidates.find(candidate => fs.existsSync(candidate));
  if (!file) return {};
  let config: any;
  try {
    config = parseJsonc(fs.readFileSync(file, 'utf8'));
  } catch {
    console.warn(`[fmp-engine] ${path.relative(projectDir, file) || 'tsconfig.json'} 解析失败，忽略 paths`);
    return {};
  }
  const options = config?.compilerOptions ?? {};
  const paths = options.paths;
  if (!paths || typeof paths !== 'object') return {};
  const baseUrl = path.resolve(path.dirname(file), typeof options.baseUrl === 'string' ? options.baseUrl : '.');
  const aliases: Record<string, string> = {};
  for (const [pattern, values] of Object.entries<any>(paths)) {
    const target = Array.isArray(values) ? values[0] : null;
    if (typeof target !== 'string' || !target) continue;
    const resolved = path.resolve(baseUrl, target);
    const relative = path.relative(root, resolved).replace(/\\/g, '/');
    // 指向小程序目录之外的目标没法进产物，交给运行时按原样报错
    if (relative.startsWith('..')) continue;
    aliases[pattern] = stripExtension(relative) || '*';
  }
  return aliases;
}
