import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Library, hash } from '../electron/library';
import { createBackup, useBackup } from '../electron/backup';
import { Intelligence } from '../electron/intelligence';
import { initVisionCache } from '../electron/vision-cache';

function fixture(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-backup-'));
  const root = path.join(base, '旧库'),
    output = path.join(base, '存档');
  fs.mkdirSync(root);
  fs.mkdirSync(output);
  const lib = new Library(root, true);
  t.after(() => {
    lib.close();
    fs.rmSync(base, { recursive: true, force: true });
  });
  const controller = new AbortController();
  const opts = { signal: controller.signal, progress: (_p: { phase: string }) => {} };
  const write = (rel: string, text = '原始资料') => fs.writeFileSync(path.join(root, rel), text);
  write('sources/原文.txt');
  write('raw/资料.md');
  write('AGENTS.md', '旧库规则');
  return { base, root, output, lib, opts, controller, write };
}

test('打开中的库可迁移文件、对话、草稿、评测、图片、向量与撤销记录，排除本机配置和索引', async (t) => {
  const { lib, root, output, opts, write } = fixture(t);
  const service = new Intelligence(lib, () => ({
    baseUrl: '',
    key: '',
    model: '',
    consent: false
  }));
  t.after(() => service.dispose());
  initVisionCache(lib);
  const change = {
    path: 'wiki/concepts/主题.md',
    before: null,
    baseHash: hash(null),
    after: '# 主题\n人工内容',
    accepted: true,
    reason: '测试'
  };
  const tx = lib.commit([change], '测试保存');
  lib.putTask({
    id: 't',
    created: '',
    status: 'review',
    kind: 'ingest',
    sources: ['sources/原文.txt'],
    changes: [change],
    progress: '草稿',
    warnings: []
  });
  lib.db.prepare('INSERT INTO chat_conversations VALUES(?,?,?,?)').run('chat', '对话', '1', '2');
  lib.db
    .prepare('INSERT INTO intelligence_records VALUES(?,?,?,?)')
    .run(
      'a',
      'answer',
      JSON.stringify({ question: '这个问题', conversationId: 'chat', text: '回答' }),
      '1'
    );
  lib.db
    .prepare('INSERT INTO vision_notes VALUES(?,?,?)')
    .run('raw/资料.md', '图1', JSON.stringify({ accepted: true, text: '读图' }));
  lib.db
    .prepare('INSERT INTO vector_chunks VALUES(?,?,?,?)')
    .run('model', 'chunk', 1, Buffer.from([0, 0, 128, 63]));
  lib.meta('evalCases', '[{"question":"测试"}]');
  lib.meta('chatActive', 'chat');
  lib.meta('private', 'secret');
  write('settings.json', 'private-key');
  const copy = await createBackup(lib, output, false, opts);
  assert.equal(copy.drafts, 1);
  assert.equal(copy.counts.chat_conversations, 1);
  assert.equal(copy.counts.vector_chunks, 1);
  assert.equal((await useBackup(copy.folder, undefined, opts)).files, copy.files);
  write('sources/原文.txt', '备份后修改');
  const restored = await useBackup(copy.folder, output, opts, lib);
  const other = new Library(restored.folder);
  try {
    assert.ok(other.search('主题').length);
    assert.equal(other.meta('private'), '');
    assert.equal(other.meta('evalCases'), lib.meta('evalCases'));
    assert.equal(other.tasks()[0].changes[0].after, change.after);
    assert.ok(other.rules().includes('旧库规则'));
    assert.equal(fs.existsSync(path.join(other.root, 'settings.json')), false);
    assert.equal(fs.readFileSync(other.sourcePath('sources/原文.txt'), 'utf8'), '原始资料');
    assert.equal(fs.readFileSync(other.sourcePath('raw/资料.md'), 'utf8'), '原始资料');
    assert.equal(
      other.db.prepare("SELECT json_extract(json,'$.text') t FROM vision_notes").get()!.t,
      '读图'
    );
    assert.equal(other.db.prepare('SELECT hex(vector) v FROM vector_chunks').get()!.v, '0000803F');
    assert.equal(
      other.db.prepare("SELECT json_extract(json,'$.text') t FROM intelligence_records").get()!.t,
      '回答'
    );
    assert.equal(
      other.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='source_text'").get(),
      undefined
    );
    other.undo(tx);
    assert.equal(other.read(change.path), null);
    assert.equal(lib.read(change.path), change.after);
  } finally {
    other.close();
  }
});

test('链接和重新定位的资料默认只记录路径，选择包含时复制成普通文件', async (t) => {
  const { lib, base, root, output, opts } = fixture(t);
  const external = path.join(base, '外部');
  fs.mkdirSync(external);
  fs.writeFileSync(path.join(external, '一.txt'), '外部文件');
  fs.writeFileSync(path.join(external, '不纳入.bin'), 'skip');
  fs.symlinkSync(external, path.join(root, 'raw/链接'), 'junction');
  lib.relocate('sources/重定位.txt', path.join(external, '一.txt'));
  await assert.rejects(createBackup(lib, external, false, opts), /链接资料目录之外/);
  for (const linked of [false, true]) {
    const copy = await createBackup(lib, output, linked, opts);
    assert.deepEqual(copy.skipped, ['raw/链接', 'sources/重定位.txt']);
    assert.equal(copy.included, linked ? 2 : 0);
    const restored = await useBackup(copy.folder, output, opts);
    const other = new Library(restored.folder);
    try {
      assert.equal(other.meta('sourceRemaps'), '');
      assert.equal(fs.existsSync(other.sourcePath('raw/链接/一.txt')), linked);
      assert.equal(fs.existsSync(other.sourcePath('sources/重定位.txt')), linked);
      assert.ok(!fs.existsSync(other.sourcePath('raw/链接/不纳入.bin')));
      if (linked) assert.ok(!fs.lstatSync(other.sourcePath('raw/链接')).isSymbolicLink());
    } finally {
      other.close();
    }
  }
});

test('损坏、清单穿越和额外链接均拒绝恢复，不覆盖同名文件', async (t) => {
  const { lib, output, opts, base } = fixture(t);
  const copy = await createBackup(lib, output, false, opts);
  await assert.rejects(createBackup(lib, copy.folder, false, opts), /备份之外/);
  const file = path.join(copy.folder, 'files/raw/资料.md');
  fs.writeFileSync(file, '破损资料');
  await assert.rejects(useBackup(copy.folder, output, opts), /校验失败/);
  assert.equal(fs.readdirSync(output).length, 1);
  fs.writeFileSync(file, '原始资料');
  const link = path.join(copy.folder, 'files/wiki/链接');
  fs.symlinkSync(base, link, 'junction');
  await assert.rejects(useBackup(copy.folder, output, opts), /链接/);
  fs.unlinkSync(link);
  const manifest = path.join(copy.folder, 'manifest.json');
  fs.appendFileSync(manifest, ' ');
  await assert.rejects(useBackup(copy.folder, undefined, opts), /清单校验/);
  const m = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  m.files[0].path = '../outside';
  const changed = JSON.stringify(m);
  fs.writeFileSync(manifest, changed);
  fs.writeFileSync(
    path.join(copy.folder, 'manifest.sha256'),
    createHash('sha256').update(changed).digest('hex')
  );
  await assert.rejects(useBackup(copy.folder, output, opts), /清单不符/);
  assert.deepEqual(fs.readdirSync(output), [path.basename(copy.folder)]);
});

test('中途取消、源文件被修改或目标在原库内时均不发布备份', async (t) => {
  const { lib, output, opts, controller, root, write } = fixture(t);
  await assert.rejects(createBackup(lib, root, false, opts), /之外/);
  let changed = false;
  await assert.rejects(
    createBackup(lib, output, false, {
      ...opts,
      progress: (p) => {
        if (!changed && p.phase === '复制并校验') {
          write('sources/新增.txt');
          changed = true;
        }
      }
    }),
    /有变化/
  );
  await assert.rejects(
    createBackup(lib, output, false, {
      ...opts,
      progress: (p) => {
        if (p.phase === '复制并校验' && p.done > 0) controller.abort();
      }
    }),
    { name: 'AbortError' }
  );
  assert.deepEqual(fs.readdirSync(output), []);
  assert.equal(fs.readFileSync(path.join(root, 'sources/原文.txt'), 'utf8'), '原始资料');
});
