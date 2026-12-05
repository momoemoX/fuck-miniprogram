/**
 * 业务 JS 的模块语法处理
 *
 * 小程序的逻辑层代码可以用 ES Module 写（开发者工具会用 Babel 转成 CommonJS），
 * 而我们的产物是普通 `<script>` + 运行时 require，所以编译期先做同样的降级：
 * 只把 import / export 改写成 require / exports，其余语法原样保留。
 *
 * 纯 CommonJS 文件不做任何改写，避免无谓地改变行号与原始代码。
 *
 * `.ts` 源码（开发者工具 `useCompilerPlugins: ["typescript"]`）总是经过一次
 * transpile：去掉类型、`import type` 等只在类型层面存在的引用，再转成 CommonJS。
 * 不做类型检查，与开发者工具的编译插件一致。
 */

import path from 'node:path';
import type ts from 'typescript';
import { typescript } from './typescript';

/** 参与编译的 TypeScript 源文件；`.d.ts` 只有类型声明，没有运行时代码 */
export function isTypeScriptFile(file: string): boolean {
  return file.endsWith('.ts') && !file.endsWith('.d.ts');
}

/** 业务脚本的模块 id：相对项目根、不带 .js / .ts 扩展名 */
export function scriptModuleId(file: string, root: string): string {
  return path.relative(root, file).replace(/\\/g, '/').replace(/\.(?:js|ts)$/, '');
}

function compilerOptions(): ts.CompilerOptions {
  const compiler = typescript();
  return {
    module: compiler.ModuleKind.CommonJS,
    target: compiler.ScriptTarget.ES2020,
    esModuleInterop: true,
    allowJs: true,
    isolatedModules: true
  };
}

/** 快速预判：连 import / export 字样都没有就不必建语法树（大项目里占多数） */
const MODULE_HINT = /(?:^|[\n;{}])\s*(?:import|export)\b/;

function sourceFile(fileName: string, source: string): ts.SourceFile {
  const compiler = typescript();
  return compiler.createSourceFile(fileName, source, compiler.ScriptTarget.ESNext, false, compiler.ScriptKind.JS);
}

function hasExportModifier(statement: ts.Statement): boolean {
  const compiler = typescript();
  const modifiers = compiler.canHaveModifiers(statement) ? compiler.getModifiers(statement) : undefined;
  return !!modifiers?.some(
    modifier => modifier.kind === compiler.SyntaxKind.ExportKeyword || modifier.kind === compiler.SyntaxKind.DefaultKeyword
  );
}

/** 文件里是否有顶层 import / export（`import()` 动态导入不算，小程序也不支持） */
export function hasModuleSyntax(source: string, fileName = 'module.js'): boolean {
  if (!MODULE_HINT.test(source)) return false;
  const compiler = typescript();
  return sourceFile(fileName, source).statements.some(
    statement =>
      compiler.isImportDeclaration(statement) ||
      compiler.isExportDeclaration(statement) ||
      compiler.isExportAssignment(statement) ||
      hasExportModifier(statement)
  );
}

/** ESM → CommonJS；TypeScript 去类型；没有模块语法的 JS 原样返回 */
export function compileModule(source: string, fileName = 'module.js'): string {
  const typescriptFile = isTypeScriptFile(fileName);
  if (!typescriptFile && !hasModuleSyntax(source, fileName)) return source;
  try {
    return typescript().transpileModule(source, {
      fileName,
      reportDiagnostics: false,
      compilerOptions: compilerOptions()
    }).outputText;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`[fmp-engine] 无法编译模块 ${fileName}：${message}`);
  }
}

/** `require('./data.json')` 里的 JSON 依赖：构建期要注册成模块 */
export function requiredJsonFiles(source: string): string[] {
  if (!source.includes('.json') || !source.includes('require')) return [];
  const found: string[] = [];
  const compiler = typescript();
  const sf = sourceFile('module.js', source);
  const visit = (node: ts.Node) => {
    if (
      compiler.isCallExpression(node) &&
      compiler.isIdentifier(node.expression) &&
      node.expression.text === 'require' &&
      node.arguments.length >= 1 &&
      compiler.isStringLiteralLike(node.arguments[0]) &&
      node.arguments[0].text.endsWith('.json')
    ) {
      found.push(node.arguments[0].text);
    }
    compiler.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}
