import { build } from 'esbuild';
import { readdirSync, mkdirSync } from 'node:fs';
mkdirSync('.test-build/work', { recursive: true });
import { spawnSync } from 'node:child_process';
const files = readdirSync('tests').filter((f) => f.endsWith('.test.ts'));
await build({
  entryPoints: files.map((f) => 'tests/' + f),
  outdir: '.test-build',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external'
});
const result = spawnSync(
  process.execPath,
  ['--test', ...files.map((f) => '.test-build/' + f.replace('.ts', '.mjs'))],
  { stdio: 'inherit' }
);
process.exit(result.status ?? 1);
