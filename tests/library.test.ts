import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Library, hash } from '../electron/library';
import type { Change } from '../src/shared';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llmwiki-'));
  const lib = new Library(root, true);
  return {
    root,
    lib,
    close: () => {
      lib.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
}
function change(
  content = '# 防火规范\n\n测试中文搜索。',
  p = 'wiki/concepts/防火规范.md',
  before: string | null = null
): Change {
  return {
    path: p,
    before,
    after: content,
    baseHash: hash(before),
    reason: '测试',
    accepted: true
  };
}

test('commit updates pages/index/log and short Chinese search; undo restores original files', () => {
  const f = fixture();
  try {
    const originalIndex = f.lib.read('wiki/index.md'),
      originalLog = f.lib.read('wiki/log.md');
    const id = f.lib.commit([change()], '测试保存');
    assert.equal(f.lib.search('防火')[0].title, '防火规范');
    assert.ok(f.lib.search('防火规范').some((p) => p.path === 'wiki/concepts/防火规范.md'));
    assert.match(f.lib.read('wiki/index.md')!, /concepts\/防火规范/);
    assert.match(f.lib.read('wiki/log.md')!, /测试保存/);
    f.lib.undo(id);
    assert.equal(f.lib.read('wiki/concepts/防火规范.md'), null);
    assert.equal(f.lib.read('wiki/index.md'), originalIndex);
    assert.equal(f.lib.read('wiki/log.md'), originalLog);
  } finally {
    f.close();
  }
});
test('external edits block both commit and undo without overwriting user content', () => {
  const f = fixture();
  try {
    const id = f.lib.commit([change()], 'test');
    const before = f.lib.read('wiki/concepts/防火规范.md')!;
    fs.writeFileSync(path.join(f.root, 'wiki/concepts/防火规范.md'), '# 外部编辑');
    assert.throws(
      () => f.lib.commit([change('# AI 改写', 'wiki/concepts/防火规范.md', before)], 'test'),
      /外部修改/
    );
    assert.throws(() => f.lib.undo(id), /撤销冲突/);
    assert.equal(f.lib.read('wiki/concepts/防火规范.md'), '# 外部编辑');
  } finally {
    f.close();
  }
});
test('failed multi-file commit rolls back pages, index and log', () => {
  const f = fixture();
  try {
    const index = f.lib.read('wiki/index.md');
    f.lib.afterWrite = (i) => {
      if (i === 1) throw new Error('模拟磁盘写入失败');
    };
    assert.throws(
      () => f.lib.commit([change(), change('# 二', 'wiki/entities/二.md')], 'test'),
      /模拟/
    );
    assert.equal(f.lib.read('wiki/concepts/防火规范.md'), null);
    assert.equal(f.lib.read('wiki/entities/二.md'), null);
    assert.equal(f.lib.read('wiki/index.md'), index);
    assert.equal(f.lib.transactions()[0].status, 'rolled-back');
  } finally {
    f.close();
  }
});
test('restart repairs interrupted journal; preserves conflicting external edits', () => {
  const f = fixture();
  try {
    const c = change();
    fs.writeFileSync(path.join(f.root, c.path), c.after);
    fs.writeFileSync(
      path.join(f.root, '.llmwiki/transactions/crash.json'),
      JSON.stringify({
        id: 'crash',
        date: new Date().toISOString(),
        label: 'crash',
        status: 'applying',
        changes: [c]
      })
    );
    f.lib.recover();
    assert.equal(f.lib.read(c.path), null);
    fs.writeFileSync(path.join(f.root, c.path), '# 编辑器后来写入');
    fs.writeFileSync(
      path.join(f.root, '.llmwiki/transactions/crash2.json'),
      JSON.stringify({
        id: 'crash2',
        date: new Date().toISOString(),
        label: 'crash',
        status: 'applying',
        changes: [c]
      })
    );
    f.lib.recover();
    assert.equal(f.lib.read(c.path), '# 编辑器后来写入');
    assert.equal(f.lib.blocked, true);
    assert.throws(() => f.lib.commit([change('# x', 'wiki/entities/x.md')], 'test'), /恢复冲突/);
  } finally {
    f.close();
  }
});
test('reject traversal, Windows ADS, reserved names, duplicate paths and writable junctions', () => {
  const f = fixture();
  const external = fs.mkdtempSync(path.join(os.tmpdir(), 'external-'));
  try {
    for (const p of [
      'raw/a.md',
      'wiki/../raw/a.md',
      'wiki/concepts/a.md:secret',
      'wiki/concepts/CON.md',
      'wiki/concepts/a.',
      'C:/a.md'
    ])
      assert.throws(() => f.lib.safeWrite(p));
    assert.throws(() => f.lib.commit([change(), change()], 'bad'), /重复/);
    fs.symlinkSync(external, path.join(f.root, 'wiki/concepts/link'), 'junction');
    assert.throws(() => f.lib.safeWrite('wiki/concepts/link/x.md'), /链接/);
  } finally {
    f.close();
    fs.rmSync(external, { recursive: true, force: true });
  }
});
test('exclude dependent change catches unresolved link and same-name ambiguity', () => {
  const f = fixture();
  try {
    const a = change('# A\n[[entities/B]]', 'wiki/concepts/A.md'),
      b = change('# B', 'wiki/entities/B.md');
    b.accepted = false;
    assert.throws(() => f.lib.commit([a, b], 'test'), /链接目标不存在/);
    assert.equal(f.lib.read(a.path), null);
    b.accepted = true;
    f.lib.commit([a, b], 'test');
    assert.equal(f.lib.brokenLinks([a]).length, 0);
    f.lib.commit([change('# B', 'wiki/concepts/B.md')], 'test');
    assert.match(f.lib.brokenLinks([change('# X\n[[B]]', 'wiki/concepts/X.md')])[0], /同名/);
  } finally {
    f.close();
  }
});
test('existing legacy pages and raw junctions remain unchanged; import never overwrites', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '旧库-')),
    external = fs.mkdtempSync(path.join(os.tmpdir(), '来源-'));
  fs.mkdirSync(path.join(root, 'wiki/concepts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'raw'));
  fs.writeFileSync(path.join(root, 'wiki/concepts/旧页.md'), '# 旧页\n没有 YAML');
  fs.writeFileSync(path.join(external, '原文.md'), '# 原文');
  fs.symlinkSync(external, path.join(root, 'raw/外部资料'), 'junction');
  const lib = new Library(root);
  try {
    assert.equal(lib.pages().length, 1);
    assert.equal(lib.read('wiki/concepts/旧页.md'), '# 旧页\n没有 YAML');
    assert.equal(lib.read('wiki/index.md'), null);
    assert.equal(lib.sources()[0].path, 'raw/外部资料/原文.md');
    lib.importFiles([path.join(external, '原文.md')]);
    lib.importFiles([path.join(external, '原文.md')]);
    assert.ok(fs.existsSync(path.join(root, 'sources/原文-1.md')));
    assert.equal(fs.readFileSync(path.join(external, '原文.md'), 'utf8'), '# 原文');
    lib.relocate('raw/失效资料', external);
    assert.ok(lib.sources().some((s) => s.path === 'raw/失效资料/原文.md'));
  } finally {
    lib.close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(external, { recursive: true, force: true });
  }
});
test('search treats punctuation, quotes and SQL wildcards as literal input', () => {
  const f = fixture();
  try {
    f.lib.commit([change('# 100%\n"SQL" 和 _ 通配符', 'wiki/concepts/百分比.md')], 'test');
    assert.ok(f.lib.search('%').some((p) => p.title === '100%'));
    assert.equal(f.lib.search('不存在').length, 0);
    assert.doesNotThrow(() => f.lib.search('" OR *'));
  } finally {
    f.close();
  }
});

test('existing library rules are used without changing AGENTS.md', () => {
  const f = fixture();
  try {
    const instructions = '只生成简短摘要，引用来源。';
    fs.writeFileSync(path.join(f.root, 'AGENTS.md'), instructions);
    assert.ok(f.lib.rules().includes(instructions));
    f.lib.meta('rules', '自定义规则');
    assert.equal(f.lib.rules(), '自定义规则');
    assert.equal(fs.readFileSync(path.join(f.root, 'AGENTS.md'), 'utf8'), instructions);
  } finally {
    f.close();
  }
});
test('source changes after draft generation prevent approval', () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.root, 'sources/a.md'), '原始事实');
    const task = { sourceHashes: { 'sources/a.md': f.lib.sourceHash('sources/a.md') } } as any;
    fs.writeFileSync(path.join(f.root, 'sources/a.md'), '后来修改的事实');
    assert.throws(() => f.lib.verifySources(task), /来源资料已发生变化/);
  } finally {
    f.close();
  }
});
test('reopening library persists searchable content and marks interrupted tasks failed', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'restart-'));
  let lib = new Library(root, true);
  try {
    lib.commit([change()], 'test');
    lib.putTask({
      id: 'interrupted',
      kind: 'ingest',
      sources: [],
      status: 'generating',
      progress: 'generating',
      created: new Date().toISOString(),
      changes: [],
      warnings: []
    });
    lib.close();
    lib = new Library(root);
    assert.equal(lib.tasks()[0].status, 'failed');
    assert.ok(lib.search('规范').some((p) => p.title === '防火规范'));
    assert.equal(lib.transactions()[0].status, 'committed');
  } finally {
    lib.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
