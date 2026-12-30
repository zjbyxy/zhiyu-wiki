import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { listPackage, extractFile } from '@electron/asar';
const pkg = JSON.parse(fs.readFileSync('package.json'));
const dir = path.join(process.argv[2] || pkg.build.directories.output, 'win-unpacked');
const archive = path.join(dir, 'resources/app.asar');
const files = listPackage(archive).map((f) => f.replaceAll('\\', '/').replace(/^\//, ''));
for (const name of [
  'LICENSE',
  'THIRD_PARTY_NOTICES.md',
  'licenses/DISTRIBUTION.md',
  'licenses/WINDOWS-NOTICES.txt'
]) {
  assert.deepEqual(
    fs.readFileSync(path.join(dir, path.basename(name))),
    fs.readFileSync(name),
    name
  );
}
for (const name of [
  'LICENSE.electron.txt',
  'LICENSES.chromium.html',
  'ffmpeg.dll',
  'LLM Wiki.exe'
]) {
  assert.ok(fs.statSync(path.join(dir, name)).size > 0, name);
}
assert.equal(JSON.parse(extractFile(archive, 'package.json')).version, pkg.version);
assert.ok(!files.some((f) => /LiberationSans.*\.ttf$/i.test(f)), 'Unexpected Liberation font');
const native = 'node_modules/@napi-rs/canvas-win32-x64-msvc/';
assert.deepEqual(
  files.filter((f) => f.endsWith('.node')),
  [native + 'skia.win32-x64-msvc.node']
);
for (const name of ['sbom.cdx.json', 'skia.win32-x64-msvc.node']) {
  assert.deepEqual(
    extractFile(archive, path.normalize(native + name)),
    fs.readFileSync(native + name),
    name
  );
}
const notices = fs.readFileSync('THIRD_PARTY_NOTICES.md', 'utf8');
for (const name of files.filter(
  (f) => /^node_modules\/pdfjs-dist\/[^/]+\/LICENSE/i.test(f) && !f.endsWith('LICENSE_LIBERATION')
)) {
  assert.ok(notices.includes(name.slice('node_modules/pdfjs-dist/'.length)), name);
}
console.log(
  'Distribution matches reviewed notices, native module, PDF resources and version',
  pkg.version
);
