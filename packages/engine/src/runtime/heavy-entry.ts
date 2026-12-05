/**
 * heavy.js 的入口：把重依赖挂到 globalThis.__FMP_HEAVY__，由引擎按需注入。
 */
import { heavy } from './heavy-source';

(globalThis as any).__FMP_HEAVY__ = heavy;
