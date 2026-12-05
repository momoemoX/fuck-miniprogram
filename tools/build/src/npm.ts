import fs from 'node:fs';
import path from 'node:path';

export interface NpmBuildResult {
  root: string;
  built: string[];
  skipped: string[];
}

const IGNORED = new Set(['node_modules', '.git', '.github', '.vscode', '.idea']);

function readJson(file: string): any | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** 从项目目录向上找包：pnpm / npm 的 node_modules 都可能被提升到上层 */
function locatePackage(projectDir: string, name: string): string | null {
  let dir = projectDir;
  for (;;) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function miniprogramRoot(projectDir: string): string {
  const config = readJson(path.join(projectDir, 'project.config.json'));
  const declared = typeof config?.miniprogramRoot === 'string' ? config.miniprogramRoot : '';
  if (!declared) return projectDir;
  const candidate = path.resolve(projectDir, declared);
  return fs.existsSync(path.join(candidate, 'app.json')) ? candidate : projectDir;
}

function copyInto(source: string, target: string, filter?: (file: string) => boolean) {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {
    /* 目录被占用时直接覆盖写，残留文件由后续拷贝覆盖 */
  }
  fs.mkdirSync(target, { recursive: true });
  fs.cpSync(source, target, {
    recursive: true,
    filter: file => !IGNORED.has(path.basename(file)) && (filter ? filter(file) : true)
  });
}

/**
 * 构建 npm：把 package.json 的依赖摊平到 `<小程序目录>/miniprogram_npm/`，
 * 与开发者工具「构建 npm」的产物布局一致——包内 `miniprogram` 字段指定的目录就是包内容，
 * 没有该字段时整包拷贝，入口不是 index.js 的补一个转发文件。
 */
export function buildNpmPackages(projectDir: string): NpmBuildResult {
  const base = path.resolve(projectDir);
  const root = miniprogramRoot(base);
  const manifest = readJson(path.join(base, 'package.json'));
  if (!manifest) throw new Error(`没有 package.json：${base}`);
  const dependencies = Object.keys({ ...(manifest.dependencies ?? {}), ...(manifest.optionalDependencies ?? {}) });
  const built: string[] = [];
  const skipped: string[] = [];
  const queue = [...dependencies];
  const seen = new Set<string>();

  while (queue.length) {
    const name = queue.shift()!;
    if (seen.has(name)) continue;
    seen.add(name);
    const packageDir = locatePackage(base, name);
    const meta = packageDir ? readJson(path.join(packageDir, 'package.json')) : null;
    if (!packageDir || !meta) {
      skipped.push(name);
      continue;
    }
    const target = path.join(root, 'miniprogram_npm', name);
    const declared = typeof meta.miniprogram === 'string' ? meta.miniprogram : '';
    const main = typeof meta.main === 'string' && meta.main ? meta.main : 'index.js';

    if (declared) {
      const source = path.join(packageDir, declared);
      if (!fs.existsSync(source)) {
        skipped.push(name);
        continue;
      }
      copyInto(source, target);
    } else {
      copyInto(packageDir, target, file => {
        let isDirectory = false;
        try {
          isDirectory = fs.statSync(file).isDirectory();
        } catch {
          return false;
        }
        return isDirectory || /\.(js|json|wxml|wxss|wxs|png|jpe?g|gif|svg|webp|ttf|woff2?)$/.test(file);
      });
    }

    const entry = path.relative(packageDir, path.resolve(packageDir, main)).replace(/\\/g, '/');
    if (!declared && entry && entry !== 'index.js' && fs.existsSync(path.join(packageDir, main))) {
      fs.writeFileSync(path.join(target, 'index.js'), `module.exports = require('./${entry}');\n`);
    }
    for (const nested of Object.keys(meta.dependencies ?? {})) queue.push(nested);
    built.push(name);
  }

  return { root, built, skipped };
}
