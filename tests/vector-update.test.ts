import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Library, hash } from '../electron/library';
import { PassageIndex } from '../electron/passage-index';
import { Intelligence } from '../electron/intelligence';
import { VectorIndex, chunkKey, fingerprint, fuseRanks } from '../electron/vector-index';
import { EmbeddingRateLimit, type EmbeddingConfig } from '../electron/embeddings';
import { defaultRetrieval } from '../src/intelligence-types';

const cfg: EmbeddingConfig = {
  baseUrl: 'http://localhost:1234/v1',
  model: 'test',
  consent: true,
  key: '',
  dimensions: 2,
  testedAt: 'ok'
};
const options = { ...defaultRetrieval, wiki: false, sources: true, engine: 'hybrid' as const };
const signal = new AbortController().signal;
const noop = () => {};
async function finish(s: Intelligence) {
  for (let i = 0; i < 500 && s.busy; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(s.busy, false);
  return s.job!;
}
function setup(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-update-')),
    lib = new Library(root, true);
  const file = path.join(root, 'sources/手册.md');
  const write = (body: string) => fs.writeFileSync(file, body);
  const sent: string[][] = [];
  const send = async (_: EmbeddingConfig, items: string[]) => {
    sent.push(items);
    return items.map((text) => (text.includes('例子') ? [1, 0] : [0, 1]));
  };
  const service = new Intelligence(
    lib,
    () => cfg,
    undefined,
    () => cfg,
    send
  );
  service.configure(options);
  t.after(() => {
    service.dispose();
    lib.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { lib, write, file, sent, service, send };
}

test('检查全程离线，变化后暂停核对，改一段只发送一段，旧向量无法命中新内容', async (t) => {
  const { service: s, sent, write } = setup(t);
  write('# 第一节\n例子\n# 第二节\n正文');
  s.buildVectors(true);
  assert.equal((await finish(s)).status, 'completed');
  assert.equal(sent.length, 0);
  const before = s.vectorStatus().summary!;
  assert.equal(before.total, 2);
  assert.equal(before.pending, 2);
  assert.equal(before.batches, 1);
  s.buildVectors();
  await finish(s);
  assert.equal(before.characters, sent[0].join('').length);
  assert.equal(s.vectorStatus().summary!.indexed, 2);
  s.buildVectors(true);
  await finish(s);
  write('# 第一节\n新版本\n# 第二节\n正文');
  s.buildVectors();
  assert.match((await finish(s)).error!, /资料有变化/);
  assert.equal(sent.length, 1);
  const after = s.vectorStatus().summary!;
  assert.equal(after.pending, 1);
  assert.equal(after.indexed, 1);
  s.buildVectors();
  assert.equal((await finish(s)).status, 'completed');
  assert.equal(sent[1].length, 1);
  assert.match(sent[1][0], /新版本/);
  assert.equal(s.vectorStatus().summary!.pending, 0);
  s.saveCases([{ question: '例子', expectedPaths: ['sources/手册.md'] }]);
  s.evaluate('retrieval');
  await finish(s);
  const row = s.state().reports[0].rows[0];
  assert.deepEqual(row.paths, []);
  assert.equal(row.retrieval!.indexed, 2);
  s.configure({ ...options, wiki: true });
  assert.equal(s.vectorStatus().summary, undefined);
  s.clearVectors();
  assert.equal(s.vectorStatus().cached, 0);
});

test('相同模型输入仅计一次费用，两个位置均能回溯，删除资料后不沿用旧位置', async (t) => {
  const { lib, write, file, send, sent } = setup(t);
  write('# 例子\n段落\n# 例子\n段落');
  const index = new PassageIndex(lib),
    vectors = new VectorIndex(lib, send);
  const read = async () => (await index.sync(options, signal, noop)).vectorCatalog();
  const data = await read();
  const stats = vectors.inspect(data, cfg);
  assert.equal(stats.total, 2);
  assert.equal(stats.pending, 1);
  await vectors.build(data, cfg, signal, noop);
  assert.equal(sent[0].length, 1);
  assert.equal(vectors.coverage(data, cfg), 2);
  const hits = await vectors.search(data, '例子', cfg, 8, signal);
  assert.deepEqual(
    hits.map((h) => h.block),
    [0, 1]
  );
  fs.unlinkSync(file);
  const removed = await read();
  assert.equal(removed.slots.length, 0);
  await assert.rejects(vectors.search(removed, '例子', cfg, 8, signal), /没有可用向量/);
  assert.equal(sent.length, 2);
});

test('兼容旧版向量并隔离不同模型，检索只读取命中片段的正文', async (t) => {
  const { lib, write, send, sent } = setup(t);
  write('# 第一节\n例子\n# 第二节\n其他资料');
  const corpus = await new PassageIndex(lib).sync(options, signal, noop);
  const data = await corpus.vectorCatalog(),
    vectors = new VectorIndex(lib, send);
  const old = data.read(data.slots[0].id);
  lib.db
    .prepare('INSERT INTO vector_chunks VALUES(?,?,?,?)')
    .run(fingerprint(cfg), chunkKey(old), 2, Buffer.from(new Float32Array([1, 0]).buffer));
  assert.equal(vectors.inspect(data, cfg).indexed, 1);
  assert.equal(vectors.inspect(data, { ...cfg, model: 'alternate' }).indexed, 0);
  await vectors.build(data, cfg, signal, noop);
  assert.equal(sent[0].length, 1);
  assert.match(sent[0][0], /其他资料/);
  let reads = 0;
  const hits = await vectors.search(
    {
      ...data,
      read: (id) => {
        reads++;
        return data.read(id);
      }
    },
    '例子',
    cfg,
    1,
    signal
  );
  assert.equal(reads, 1);
  assert.equal(hits[0].text, old.text);
  const fused = fuseRanks([hits[0]], hits, 1);
  assert.equal(fused[0].matchedBy, 'both');
  write('# 第一节\n例子\n# 第二节\n新资料');
  const edited = await new PassageIndex(lib).sync(options, signal, noop);
  assert.equal(vectors.inspect(await edited.vectorCatalog(), cfg).pending, 1);
});

test('限流等待支持立即取消，长等待直接提示，普通错误不自动重发', async (t) => {
  const { lib, file, write } = setup(t);
  write('例子');
  const chunk = {
    path: 'sources/手册.md',
    text: '例子',
    title: '手册',
    hash: lib.sourceHash('sources/手册.md'),
    location: '原文'
  };
  const abort = new AbortController();
  let calls = 0;
  const limited = new VectorIndex(lib, async () => {
    calls++;
    throw new EmbeddingRateLimit(9000);
  });
  await assert.rejects(
    limited.build([chunk], cfg, abort.signal, (msg) => {
      if (msg.includes('限流')) abort.abort();
    }),
    { name: 'AbortError' }
  );
  assert.equal(calls, 1);
  assert.equal(limited.count(cfg), 0);
  for (const error of [new EmbeddingRateLimit(60000), Error('连接中断')]) {
    const index = new VectorIndex(lib, async () => {
      calls++;
      throw error;
    });
    await assert.rejects(index.build([chunk], cfg, signal, noop), error);
  }
  assert.equal(calls, 3);
  assert.equal(fs.readFileSync(file, 'utf8'), '例子');
});

test('短时限流只重试失败的批次，已经提交的批次保持可用', async (t) => {
  const { lib, write } = setup(t);
  write('例子');
  const chunks = Array.from({ length: 17 }, (_, i) => ({
    path: 'sources/手册.md',
    hash: hash('例子'),
    text: '例子' + i,
    title: '手册',
    location: String(i)
  }));
  const calls: number[] = [];
  const index = new VectorIndex(lib, async (_, input) => {
    calls.push(input.length);
    if (calls.length === 2) throw new EmbeddingRateLimit(0);
    return input.map(() => [1, 0]);
  });
  await index.build(chunks, cfg, signal, noop);
  assert.deepEqual(calls, [16, 1, 1]);
  assert.equal(index.count(cfg), 17);
});

test('向量预热复用未变的索引，分段缓存、低内存和完整排序得到相同名次', async (t) => {
  const { lib, send, sent } = setup(t);
  let budget = 256 * 2 * 4;
  const vectors = new VectorIndex(lib, send, () => budget);
  const put = lib.db.prepare('INSERT INTO vector_chunks VALUES(?,?,?,?)');
  const slots = [],
    expected: { id: number; score: number }[] = [];
  const fp = fingerprint(cfg);
  // Make database order different from catalog order, with ties at the cutoff.
  for (let i = 0; i < 540; i++) {
    const key = String(999 - i),
      id = 600 - i;
    const x = Math.fround(((i % 29) - 7) / 22);
    put.run(fp, key, 2, Buffer.from(new Float32Array([x, Math.sqrt(1 - x * x)]).buffer));
    slots.push({ id, key, legacy: 'old-' + key, chars: 1 });
    if (x > 0) expected.push({ id, score: x });
  }
  const duplicate = slots[28];
  slots.push({ ...duplicate, id: 1 });
  expected.push({ id: 1, score: Math.fround(21 / 22) });
  expected.sort((a, b) => b.score - a.score || a.id - b.id);
  const data = {
    slots,
    read: (id: number) => ({
      path: 'wiki/test.md',
      title: '',
      location: String(id),
      text: '例子',
      hash: 'abc'
    })
  };
  const query = async (k: number) => {
    const hits = await vectors.search(data, '例子', cfg, k, signal);
    assert.deepEqual(
      hits.map((h) => ({ id: Number(h.location), score: h.score })),
      expected.slice(0, k)
    );
  };
  const reads = countBlocks(t, lib);
  await vectors.preload(data, cfg, signal, () => false);
  assert.equal(reads(), 0);
  await vectors.preload(data, cfg, signal, () => true);
  assert.equal(reads(), 1);
  assert.equal(sent.length, 0);
  await query(40);
  assert.equal(reads(), 3);
  budget = 10000;
  await query(1);
  assert.equal(reads(), 5);
  await query(80);
  assert.equal(reads(), 5);
  budget = 0;
  await query(500);
  assert.equal(reads(), 8);
  await assert.rejects(
    vectors.search(data, '例子', { ...cfg, model: 'other' }, 40, signal),
    /没有可用向量/
  );
  budget = 10000;
  await query(8);
  assert.equal(reads(), 11);
  vectors.clear();
  await assert.rejects(query(1), /没有可用向量/);
});

function countBlocks(t: test.TestContext, lib: Library) {
  const prepare = lib.db.prepare.bind(lib.db);
  let count = 0;
  t.mock.method(lib.db, 'prepare', (sql: string) => {
    const statement = prepare(sql);
    if (sql.includes('dimensions,vector FROM vector_chunks')) {
      const read = statement.all.bind(statement);
      t.mock.method(statement, 'all', (...args: string[]) => {
        count++;
        return read(...args);
      });
    }
    return statement;
  });
  return () => count;
}

test('相同范围后台刷新复用向量，切换范围或文件改写后重建目录', async (t) => {
  const { lib, write, send } = setup(t);
  const index = new PassageIndex(lib),
    vectors = new VectorIndex(lib, send);
  const sync = async (wiki = false) =>
    (await index.sync({ ...options, wiki }, signal, noop)).vectorCatalog();
  write('这是例子');
  const first = await sync();
  await vectors.build(first, cfg, signal, noop);
  const reads = countBlocks(t, lib);
  await vectors.preload(first, cfg, signal, () => true);
  const same = await sync();
  assert.equal(same, first);
  await vectors.search(same, '例子', cfg, 8, signal);
  assert.equal(reads(), 1);
  assert.notEqual(await sync(true), first);
  const narrowed = await sync();
  write('已变更的其他内容');
  const changed = await sync();
  assert.notEqual(changed, narrowed);
  await assert.rejects(vectors.search(changed, '例子', cfg, 8, signal), /没有可用向量/);
});

test('桌面后台仅预读已有向量，不调用模型', async (t) => {
  const { lib, write, send, sent, service } = setup(t);
  write('例子');
  const catalog = await (await new PassageIndex(lib).sync(options, signal, noop)).vectorCatalog();
  await new VectorIndex(lib, send).build(catalog, cfg, signal, noop);
  sent.length = 0;
  const reads = countBlocks(t, lib);
  service.startBackground();
  for (let i = 0; i < 250 && !reads(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(reads(), 1);
  assert.equal(sent.length, 0);
});
