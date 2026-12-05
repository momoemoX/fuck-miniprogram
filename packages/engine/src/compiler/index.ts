/**
 * 模板编译原语：宿主打包器（Vite / webpack 插件等）用它们把 WXML / WXSS / WXS / 业务模块
 * 翻译成运行时能吃的形式，再通过 `__FMP__.define` / `__FMP__.module` 喂给引擎。
 *
 * 这里只提供"翻译一个文件"的能力；把整个小程序目录装配成站点是宿主的事。
 */

export { attr, hasAttr, parse } from './parser';
export type { ElementNode, TemplateContent, TemplateDefinition, TemplateMap, TextNode, WxmlNode } from './parser';
export { tokenize } from './lexer';
export type { RawAttr, Token } from './lexer';
export { generate } from './codegen';
export type { GenerateOptions } from './codegen';
export { compileExpr, findExpressionEnd, isDynamic, splitExpression } from './expr';
export type { Chunk, ExprResult } from './expr';
export { compileWxss, inlineImports, rebaseAssetUrls, rpxToCalc, scopeWxss } from './wxss';
export { compileWxs } from './wxs';
export { compileModule, hasModuleSyntax, isTypeScriptFile, requiredJsonFiles, scriptModuleId } from './js';
export { bundleWorker, collectWorkerPaths, workerBundleScript } from './worker';
