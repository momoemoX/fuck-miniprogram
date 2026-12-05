import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { build: 'src/build.ts' },
  external: ['typescript'],
  format: ['esm'],
  platform: 'node',
  target: 'node18',
  sourcemap: true,
  outExtension: () => ({ js: '.js' })
});
