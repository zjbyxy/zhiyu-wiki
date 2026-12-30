import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Library } from '../electron/library';
import { ImportQueue } from '../electron/import-queue';
import { readSource } from '../electron/source-cache';
import { TaskRunner } from '../electron/model';

function fixture() {
  const work = fs.mkdtempSync(path.resolve('.test-build/work/import-test-'));
  const root = path.join(work, '知识库'),
    input = path.join(work, '原资料');
  fs.mkdirSync(root);
  fs.mkdirSync(input);
  return { work, root, input, lib: new Library(root, true) };
}
async function wait(queue: ImportQueue) {
  for (let i = 0; i < 500 && queue.busy; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(queue.busy, false);
  return queue.state()[0];
}

test('folder preview is read-only; preserves directories, deduplicates and caches parsed sources', async () => {
  const f = fixture();
  try {
    fs.mkdirSync(path.join(f.input, '子目录'));
    fs.writeFileSync(path.join(f.input, '子目录', '笔记.md'), '# 原资料\n资料甲');
    fs.writeFileSync(path.join(f.input, '重复.md'), '# 原资料\n资料甲');
    fs.writeFileSync(path.join(f.input, '图.bin'), 'not an image');
    const queue = new ImportQueue(f.lib),
      before = f.lib.read('wiki/index.md');
    const plan = await queue.plan([f.input]);
    assert.equal(f.lib.sources().length, 0);
    assert.equal(plan.items.length, 3);
    assert.equal(plan.items.filter((i) => i.status === 'skipped').length, 1);
    assert.ok(plan.items.every((i) => !('input' in i) && !('digest' in i)));
    queue.start(plan.id);
    const result = await wait(queue);
    assert.equal(result.status, 'partial');
    assert.equal(result.items.filter((i) => i.status === 'completed').length, 1);
    assert.equal(result.items.filter((i) => i.status === 'duplicate').length, 1);
    assert.equal(f.lib.sources().length, 1);
    assert.ok(f.lib.sources()[0].path.startsWith('sources/原资料/'));
    assert.equal(f.lib.read('wiki/index.md'), before);
    const second = await queue.plan([f.input]);
    assert.equal(second.items.filter((i) => i.status === 'duplicate').length, 2);
    const source = f.lib.sources()[0].path;
    const cached = await readSource(f.lib, source, {}, async () => {
      throw Error('cache was not reused');
    });
    assert.equal(cached.schemaVersion, 2);
    assert.ok(cached.blocks[0].id);
    assert.equal(cached.blocks[0].kind, 'text');
  } finally {
    f.lib.close();
  }
});

test('same-name files never overwrite, and preview-to-copy source changes fail explicitly', async () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.root, 'sources', '笔记.txt'), 'existing');
    const source = path.join(f.input, '笔记.txt');
    fs.writeFileSync(source, 'new');
    const queue = new ImportQueue(f.lib),
      plan = await queue.plan([source]);
    queue.start(plan.id);
    const result = await wait(queue);
    assert.equal(result.items[0].target, 'sources/笔记-1.txt');
    assert.equal(fs.readFileSync(path.join(f.root, 'sources', '笔记.txt'), 'utf8'), 'existing');
    fs.writeFileSync(source, 'newer');
    const changed = await queue.plan([source]);
    fs.writeFileSync(source, 'after preview');
    queue.start(changed.id);
    assert.match((await wait(queue)).items[0].error!, /发生变化/);
    assert.equal(f.lib.sources().length, 2);
  } finally {
    f.lib.close();
  }
});

test('parse failure preserves imported bytes, retries only failed items, and detects later edits', async () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.input, 'a.txt'), 'first');
    fs.writeFileSync(path.join(f.input, 'b.txt'), 'second');
    let calls = 0,
      fail = true;
    const queue = new ImportQueue(
      f.lib,
      () => false,
      () => {},
      async (lib, p, options) => {
        calls++;
        if (p.endsWith('b.txt') && fail) throw Error('temporary parse failure');
        return readSource(lib, p, options);
      }
    );
    const plan = await queue.plan([f.input]);
    queue.start(plan.id);
    let result = await wait(queue);
    assert.equal(result.items.filter((i) => i.status === 'failed').length, 1);
    assert.equal(calls, 2);
    fail = false;
    queue.start(plan.id);
    result = await wait(queue);
    assert.equal(result.status, 'completed');
    assert.equal(calls, 3);
    assert.equal(f.lib.sources().length, 2);
    const third = path.join(f.input, 'c.txt');
    fs.writeFileSync(third, 'third');
    const failing = new ImportQueue(
      f.lib,
      () => false,
      () => {},
      async () => {
        throw Error('parse failure');
      }
    );
    const plan2 = await failing.plan([third]);
    failing.start(plan2.id);
    const failed = await wait(failing);
    fs.writeFileSync(f.lib.sourcePath(failed.items[0].target!), 'external edit');
    failing.start(plan2.id);
    assert.match((await wait(failing)).items[0].error!, /副本被修改/);
    assert.equal(
      fs.readFileSync(f.lib.sourcePath(failed.items[0].target!), 'utf8'),
      'external edit'
    );
  } finally {
    f.lib.close();
  }
});

test('cancelled import resumes after reopening without duplicate copies or automatic model calls', async () => {
  const f = fixture();
  let lib = f.lib;
  try {
    fs.writeFileSync(path.join(f.input, 'a.txt'), 'first');
    fs.writeFileSync(path.join(f.input, 'b.txt'), 'second');
    let entered = false;
    const queue = new ImportQueue(
      lib,
      () => false,
      () => {},
      async (_lib, _p, options) => {
        entered = true;
        await new Promise((_, reject) =>
          options!.signal!.addEventListener('abort', () => reject(Error('aborted')), { once: true })
        );
        throw Error('unreachable');
      }
    );
    const plan = await queue.plan([f.input]);
    queue.start(plan.id);
    for (let i = 0; i < 300 && !entered; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(entered);
    queue.cancel();
    assert.equal((await wait(queue)).status, 'paused');
    assert.equal(lib.sources().length, 1);
    lib.close();
    lib = new Library(f.root);
    const reopened = new ImportQueue(lib);
    assert.equal(reopened.busy, false);
    reopened.start(plan.id);
    assert.equal((await wait(reopened)).status, 'completed');
    assert.equal(lib.sources().length, 2);
    assert.equal(lib.tasks().length, 0);
  } finally {
    lib.close();
  }
});

test('crash marker is paused on restart and a completed reserved copy is recovered', async () => {
  const f = fixture();
  let lib = f.lib;
  try {
    const file = path.join(f.input, 'a.txt');
    fs.writeFileSync(file, 'first');
    const queue = new ImportQueue(lib);
    const plan = await queue.plan([file]);
    queue.start(plan.id);
    await wait(queue);
    const record = JSON.parse(
      (lib.db.prepare('SELECT json FROM imports WHERE id=?').get(plan.id) as any).json
    );
    record.status = 'running';
    record.items[0].status = 'parsing';
    lib.db.prepare('UPDATE imports SET json=? WHERE id=?').run(JSON.stringify(record), plan.id);
    lib.close();
    lib = new Library(f.root);
    const reopened = new ImportQueue(lib);
    assert.equal(reopened.state()[0].status, 'paused');
    reopened.start(plan.id);
    assert.equal((await wait(reopened)).status, 'completed');
    assert.equal(lib.sources().length, 1);
  } finally {
    lib.close();
  }
});

test('source cache invalidates on content, parser version and OCR configuration', async () => {
  const f = fixture();
  try {
    const relative = 'sources/a.txt',
      file = path.join(f.root, relative);
    fs.writeFileSync(file, 'first');
    let calls = 0;
    const parser = async () => ({
      path: relative,
      blocks: [{ text: String(++calls), location: 'test' }],
      warnings: []
    });
    const a = await readSource(f.lib, relative, {}, parser);
    await readSource(f.lib, relative, {}, parser);
    assert.equal(calls, 1);
    fs.writeFileSync(file, 'second');
    const b = await readSource(f.lib, relative, {}, parser);
    assert.notEqual(a.blocks[0].id, b.blocks[0].id);
    assert.equal(calls, 2);
    await readSource(f.lib, relative, { ocr: true }, parser);
    assert.equal(calls, 3);
    f.lib.db.prepare('UPDATE source_text SET hash=?').run('old-parser');
    await readSource(f.lib, relative, { ocr: true }, parser);
    assert.equal(calls, 4);
  } finally {
    f.lib.close();
  }
});

test('more than twenty sources create bounded serial tasks after full validation', async () => {
  const f = fixture();
  try {
    const sources = Array.from({ length: 23 }, (_, i) => `sources/${i}.txt`);
    for (const p of sources) fs.writeFileSync(path.join(f.root, p), 'content');
    const runner = new TaskRunner(
      f.lib,
      () => ({ baseUrl: 'http://localhost', model: 'test', key: '', consent: true }),
      async () => {
        throw Error('mock offline');
      }
    );
    assert.throws(() => runner.enqueueBatch([...sources, 'sources/missing.txt']), /未知资料/);
    assert.equal(f.lib.tasks().length, 0);
    const tasks = runner.enqueueBatch(sources);
    assert.deepEqual(
      tasks.map((t) => t.sources.length),
      [20, 3]
    );
    for (const t of tasks) runner.cancel(t.id);
    for (let n = 0; n < 300 && runner.busy; n++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(runner.busy, false);
    assert.equal(f.lib.tasks().filter((t) => t.status === 'cancelled').length, 2);
  } finally {
    f.lib.close();
  }
});
