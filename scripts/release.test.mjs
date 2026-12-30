import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { issues, publicFiles, readPublicFile, sampleHash } from './release-policy.mjs';

test('拒绝越界、私有路径与目录链接', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-public-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of [
    '..',
    'a/../b',
    '/root',
    'a\\b',
    '.env.local',
    'example/.llmwiki/index.sqlite',
    'settings.json',
    'cert.pfx',
    'notes/raw/doc.md',
    'backup/Wiki/page.md',
    'sources/item.txt',
    '.obsidian/workspace.json',
    '.trash/note.md',
    'client.db-wal',
    'saved.bak',
    'cache.sqlite3'
  ])
    assert.throws(() => readPublicFile(root, name), /拒绝发布路径/);
  fs.mkdirSync(path.join(root, 'data'));
  fs.symlinkSync(path.join(root, 'data'), path.join(root, 'alias'), 'junction');
  assert.throws(() => readPublicFile(root, 'alias/doc.md'), /目录链接/);
});
test('敏感内容只返回类别，不输出匹配内容', () => {
  const secret = 'sk-' + 'a'.repeat(32);
  for (const text of [
    secret,
    'key="' + 'a'.repeat(28) + '"',
    ['C:', 'Users', 'example', 'notes'].join('/'),
    '-----BEGIN ' + 'PRIVATE KEY-----'
  ]) {
    const result = issues(Buffer.from(text));
    assert.ok(result.length);
    assert.ok(!result.join().includes(text));
  }
});
test('从明确清单发布，忽略新增文件，拒绝示例正文被改写', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-export-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const add = (name, data) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
  };
  const version = '0.9.5';
  const files = ['package.json', 'package-lock.json', 'scripts/public-files.json'];
  add('package.json', {
    version,
    build: {
      directories: { output: 'release-' + version },
      extraResources: [{ from: 'example-library', to: 'example-library', filter: ['a.md'] }]
    }
  });
  add('package-lock.json', { version, packages: { '': { version } } });
  const sample = 'example-library/a.md';
  add('scripts/public-files.json', { files, examples: { [sample]: sampleHash('公开示例\n') } });
  add(sample, '公开示例\r\n');
  add('example-library/sources/私人笔记.md', '隐私');
  add('草稿.md', '草稿');
  assert.deepEqual(Object.keys(publicFiles(root)), [...files, sample].sort());
  add(sample, '个人信息');
  assert.throws(() => publicFiles(root), /示例资料已变化/);
});

test('公开截图按路径和已审阅内容校验，拒绝替换及额外二进制文件', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-preview-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const name = 'docs/preview/chat.png';
  const bytes = readPublicFile(process.cwd(), name);
  fs.mkdirSync(path.join(root, 'docs/preview'), { recursive: true });
  fs.writeFileSync(path.join(root, name), Buffer.concat([bytes, Buffer.from('extra')]));
  assert.throws(() => readPublicFile(root, name), /截图已变更/);
  fs.writeFileSync(path.join(root, 'other.png'), bytes);
  assert.throws(() => readPublicFile(root, 'other.png'), /二进制内容/);
});

test('窗口图标与 Windows 多尺寸图标来自同一份源文件', async () => {
  const { buildBrand, iconSizes } = await import('./brand.mjs');
  await buildBrand();
  const ico = fs.readFileSync('dist/zhiyu.ico');
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), iconSizes.length);
  for (const [i, size] of iconSizes.entries()) {
    const p = 6 + 16 * i,
      offset = ico.readUInt32LE(p + 12);
    assert.equal(ico[p] || 256, size);
    const png = ico.subarray(offset, offset + ico.readUInt32LE(p + 8));
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
    if (size === 256) assert.deepEqual(png, fs.readFileSync('dist/zhiyu.png'));
  }
});

test('首页、路线图和首发说明中的本地链接均指向公开文件', () => {
  const entries = publicFiles(process.cwd());
  for (const name of [
    'README.md',
    'README.en.md',
    'ROADMAP.md',
    'docs/releases/v0.9.8.md',
    'docs/windows.md'
  ]) {
    const content = entries[name].toString('utf8');
    const links = content.matchAll(/(?:\]\(|(?:href|src)=")([^)"\s]+)/g);
    for (const [, href] of links) {
      if (href.startsWith('#') || /^https?:\/\//.test(href)) continue;
      const target = path.posix.join(path.posix.dirname(name), href.split('#')[0]);
      assert.ok(Object.hasOwn(entries, target), name + ' 缺少公开文件 ' + target);
    }
  }
});

test('Windows 验证工作流只读，不保留检出凭据或自动上传产物', () => {
  const { scripts } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  assert.match(scripts.dist, /electron-builder\b.*--publish never$/);
  const workflow = fs.readFileSync('.github/workflows/windows.yml', 'utf8');
  assert.match(workflow, /contents:\s*read\b/);
  assert.match(workflow, /persist-credentials:\s*false\b/);
  assert.doesNotMatch(
    workflow,
    /actions\/upload-artifact|contents:\s*write\b|pull_request_target:/i
  );
  assert.match(workflow, /npm run source:archive/);
});
