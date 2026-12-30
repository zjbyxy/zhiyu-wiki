import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Library, hash } from '../electron/library';
import { TaskRunner } from '../electron/model';
import { initVisionCache } from '../electron/vision-cache';
import { ingestProgress, incrementalPaths } from '../src/ingest-progress';
import type { Task, Change } from '../src/shared';

const a = 'sources/文档.txt',
  b = 'raw/文档.txt',
  summary = 'wiki/summaries/别名.md';
function fixture(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'incremental-')),
    lib = new Library(root, true);
  t.after(() => {
    lib.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const write = (p: string, s: string) => fs.writeFileSync(path.join(root, p), s);
  write(a, '甲');
  write(b, '乙');
  function page(file: string, source: string, accepted = true): Change {
    const before = lib.read(file);
    return {
      path: file,
      before,
      after: '# 原有摘要\n人工保留的描述\n\n## 本次整理来源\n- [[' + source + ']]\n',
      sources: [source],
      accepted,
      baseHash: hash(before),
      reason: '测试'
    };
  }
  function save(changes: Change[], kind: Task['kind'] = 'ingest') {
    const task: Task = {
      id: crypto.randomUUID(),
      created: new Date().toISOString(),
      kind,
      sources: [a, b],
      status: 'completed',
      changes,
      progress: '已保存',
      warnings: [],
      sourceHashes: { [a]: lib.sourceHash(a), [b]: lib.sourceHash(b) },
      visualHashes: { [a]: lib.visualHash(a), [b]: lib.visualHash(b) }
    };
    task.transactionId = lib.commit(changes, '整理任务 ' + task.id);
    lib.putTask(task);
    return task;
  }
  const state = async () => ingestProgress(await lib.overview());
  return { lib, write, page, save, state };
}

test('同名资料按路径识别，排除的摘要与单独生成的专题都不算已整理', async (t) => {
  const { lib, page, save, state } = fixture(t);
  const first = save([page(summary, a), page('wiki/summaries/乙.md', b, false)]);
  save([page('wiki/syntheses/专题.md', b)], 'synthesis');
  assert.equal((await state()).get(a), 'current');
  assert.equal((await state()).get(b), 'pending');
  delete first.changes[0].sources;
  lib.putTask(first);
  assert.equal((await state()).get(a), 'current');
  delete first.sourceHashes;
  lib.putTask(first);
  assert.equal((await state()).get(a), 'unknown');
});

test('同长度外部修改、还原、撤销新旧两次保存、摘要移走均能重新判定', async (t) => {
  const { lib, write, page, save, state } = fixture(t);
  const first = save([page(summary, a)]);
  assert.equal((await state()).get(a), 'current');
  write(a, '丙');
  assert.equal((await state()).get(a), 'changed');
  assert.throws(() => lib.verifySources(first), /重新整理/);
  const change = page(summary, a);
  change.after += '\n新内容';
  const next = save([change]);
  assert.equal((await state()).get(a), 'current');
  lib.undo(next.transactionId!);
  assert.equal((await state()).get(a), 'changed');
  write(a, '甲');
  assert.equal((await state()).get(a), 'current');
  const file = lib.safeWrite(summary),
    content = fs.readFileSync(file);
  fs.unlinkSync(file);
  lib.refresh();
  assert.equal((await state()).get(a), 'changed');
  fs.writeFileSync(file, content);
  lib.undo(first.transactionId!);
  assert.equal((await state()).get(a), 'pending');
});

test('已确认图片说明变化会触发更新，增量选择跳过未解读图片、在途任务和待审阅草稿', async (t) => {
  const { lib, write, page, save } = fixture(t);
  save([page(summary, a)]);
  write('sources/待解读.png', 'fixture');
  initVisionCache(lib);
  lib.db.prepare('INSERT INTO vision_notes VALUES(?,?,?)').run(
    a,
    'sample',
    JSON.stringify({
      assetId: 'sample',
      sourceHash: lib.sourceHash(a),
      accepted: true,
      text: '补充图文'
    })
  );
  const info = await lib.overview();
  assert.equal(ingestProgress(info).get(a), 'changed');
  assert.equal(ingestProgress(info).get('sources/待解读.png'), 'vision');
  assert.deepEqual(incrementalPaths(info.sources, ingestProgress(info)).sort(), [a, b].sort());
  const large = { ...info.sources[0], path: 'sources/large.pdf', size: 51 * 1024 * 1024 };
  info.sources.push(large);
  assert.equal(ingestProgress(info).get(large.path), 'unknown');
  info.tasks.push(
    { ...info.tasks[0], sources: [a], status: 'review' },
    { ...info.tasks[0], sources: [b], status: 'queued' }
  );
  assert.deepEqual(incrementalPaths(info.sources, ingestProgress(info)), []);
});

test('重新整理会给模型提供标题不匹配的旧摘要，旧页在审阅保存前不变', async (t) => {
  const { lib, write, page, save } = fixture(t);
  save([page(summary, a)]);
  write(a, '全新的文件正文');
  const previous = lib.read(summary);
  let prompt = '';
  const runner = new TaskRunner(
    lib,
    () => ({ model: 'test', baseUrl: 'http://localhost', key: '', consent: true }),
    async (_cfg, system, input) => {
      if (!system.includes('只输出 JSON')) return '全新内容';
      prompt = input;
      return JSON.stringify({ pages: [{ path: summary, content: '更新草稿', sources: [a] }] });
    }
  );
  const id = runner.enqueue([a], 'ingest').id;
  for (let i = 0; i < 300 && runner.busy; i++) await new Promise((r) => setTimeout(r, 10));
  const task = lib.tasks().find((t) => t.id === id)!;
  assert.equal(task.status, 'review', task.error);
  assert.match(prompt, /人工保留的描述/);
  assert.ok(prompt.includes('"previousSummaryFor":' + JSON.stringify([a])));
  assert.deepEqual(task.changes[0].sources, [a]);
  assert.equal(lib.read(summary), previous);
});
