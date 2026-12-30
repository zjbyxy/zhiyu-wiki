import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { build } from 'esbuild';
const original = process.argv[2];
if (!original) throw new Error('Provide a library path; only wiki/ and AGENTS.md will be copied.');
const output = path.resolve('.test-build/work/compatibility-' + Date.now());
fs.mkdirSync(output, { recursive: true });
function fingerprint(root) {
  const files = {};
  function scan(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) scan(file);
      else
        files[path.relative(root, file)] = crypto
          .createHash('sha256')
          .update(fs.readFileSync(file))
          .digest('hex');
    }
  }
  scan(root);
  return files;
}
const before = fingerprint(path.join(original, 'wiki'));
fs.cpSync(path.join(original, 'wiki'), path.join(output, 'wiki'), {
  recursive: true,
  dereference: false
});
if (fs.existsSync(path.join(original, 'AGENTS.md')))
  fs.copyFileSync(path.join(original, 'AGENTS.md'), path.join(output, 'AGENTS.md'));
await build({
  entryPoints: ['electron/library.ts'],
  outfile: '.test-build/library.mjs',
  platform: 'node',
  format: 'esm',
  bundle: true,
  packages: 'external'
});
const { Library } = await import('../.test-build/library.mjs');
const lib = new Library(output);
try {
  const pages = lib.pages();
  const after = fingerprint(path.join(original, 'wiki')),
    copy = fingerprint(path.join(output, 'wiki'));
  const unchanged =
    JSON.stringify(before) === JSON.stringify(after) &&
    JSON.stringify(before) === JSON.stringify(copy);
  if (!unchanged) throw new Error('Compatibility check changed files');
  const report = {
    passed: true,
    pages: pages.length,
    originalAndCopyWikiUnchanged: unchanged,
    originalRawRead: false,
    legacyRulesLoaded: lib.rules().includes('现有知识库规则'),
    scope:
      'Existing real wiki copied to temporary fixture; synthetic tests separately exercise raw junctions.'
  };
  fs.mkdirSync('test-results', { recursive: true });
  fs.writeFileSync('test-results/compatibility-report.json', JSON.stringify(report, null, 2));
  console.log(report);
} finally {
  lib.close();
}
