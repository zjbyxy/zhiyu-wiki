import { buildBrand } from './brand.mjs';
import { build } from 'esbuild';
import { mkdir, copyFile } from 'node:fs/promises';
await mkdir('dist', { recursive: true });
await Promise.all([
  buildBrand(),
  build({
    entryPoints: ['src/main.tsx'],
    outfile: 'dist/app.js',
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'chrome140',
    minify: true,
    sourcemap: true
  }),
  build({
    entryPoints: ['electron/main.ts'],
    outfile: 'dist-electron/main.js',
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    packages: 'external'
  }),
  build({
    entryPoints: ['electron/preload.ts'],
    outfile: 'dist-electron/preload.cjs',
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron']
  })
]);
await copyFile('src/index.html', 'dist/index.html');
await copyFile('electron/ocr.ps1', 'dist-electron/ocr.ps1');
