/**
 * 重依赖的静态聚合：只有「从源码打包」的场景（引擎单测、宿主 bundler 直接引源码）
 * 才会把它内联进产物；发布产物里它被拆成独立的 heavy.js，按需注入。
 */
import * as pdfjs from 'pdfjs-dist';
import workerSource from 'pdfjs-dist/build/pdf.worker.min.mjs' with { type: 'text' };
import { Mp3Encoder } from '@breezystack/lamejs';

export const heavy = { pdfjs, pdfWorker: workerSource, Mp3Encoder };

export type Heavy = typeof heavy;
