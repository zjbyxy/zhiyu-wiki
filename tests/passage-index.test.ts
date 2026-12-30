import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../electron/library';
import { PassageIndex } from '../electron/passage-index';
import { rankChunks } from '../electron/retrieval';
import { passages } from '../electron/chunking';
import { defaultRetrieval } from '../src/intelligence-types';
import { VectorIndex } from '../electron/vector-index';

const signal = new AbortController().signal;
const noop = () => {};
const fixture = () => new Library(fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-search-')), true);

test('口语查询排除仅匹配前缀的会议记录，保留专业短语与英文编号', () => {
  const docs = [
    '隧道疏散通道的净宽',
    '住宅疏散走道净宽度',
    '帮我查一下这个项目的进展',
    '配置 TCP-123 连接'
  ].map((text, i) => ({ title: '资料', text, path: String(i), hash: '1', location: '1' }));
  const hits = rankChunks(docs, '帮我查一下疏散通道的净宽', 5);
  assert.deepEqual(
    hits.map((x) => x.path),
    ['0', '1']
  );
  assert.equal(rankChunks(docs, '请问 TCP-123 是什么？', 2)[0].path, '3');
  assert.equal(rankChunks(docs, '查询一下住宅疏散走道净宽度', 2)[0].path, '1');
});
test('保留 Markdown 章节、长段和可回溯偏移，Word 续表带表头', () => {
  const text = '# 主题\n## 子主题\n' + '这是一段正文。'.repeat(500) + '\n## 新主题\n最后一段';
  const chunks = [...passages('wiki/a.md', '文档', 'x', [{ location: '正文', text }])];
  assert.equal(chunks.map((c) => c.text).join(''), text);
  assert.ok(chunks.every((c) => c.text.length <= 1400 && text.startsWith(c.text, c.offset)));
  assert.match(chunks[2].location, /主题 \/ 子主题/);
  assert.match(chunks.at(-1)!.location, /新主题/);
  const table = [
    ...passages('sources/a.docx', '表', 'x', [
      { location: '表1', text: '列名\n' + '表格内容\n'.repeat(700), table: { rows: [] } }
    ])
  ];
  assert.ok(table.length > 1 && table.every((c) => c.text.startsWith('列名\n')));
});
test('重开后复用索引，修改、改名、移除、切换范围和损坏文件不会残留旧证据', async () => {
  let lib = fixture();
  const root = lib.root,
    a = path.join(root, 'sources/a.txt'),
    b = path.join(root, 'sources/b.txt'),
    wiki = path.join(root, 'wiki/test.md');
  fs.writeFileSync(a, '蓝鲸种群');
  fs.writeFileSync(wiki, '# 蓝鲸观察');
  const sync = (wiki = true, sources = true) =>
    new PassageIndex(lib).sync({ ...defaultRetrieval, wiki, sources }, signal, noop);
  try {
    assert.equal((await sync()).rank('蓝鲸', 10).length, 2);
    lib.close();
    lib = new Library(root);
    const original = lib.sourceHash.bind(lib);
    lib.sourceHash = () => {
      throw Error('unexpected read');
    };
    const warm = await sync();
    assert.equal(warm.updated, 0);
    assert.equal(warm.rank('蓝鲸', 10).length, 2);
    lib.sourceHash = original;
    assert.deepEqual(
      (await sync(false)).rank('蓝鲸', 5).map((c) => c.path),
      ['sources/a.txt']
    );
    fs.renameSync(a, b);
    fs.writeFileSync(wiki, '# 海豚观察');
    assert.deepEqual(
      (await sync()).rank('蓝鲸', 5).map((c) => c.path),
      ['sources/b.txt']
    );
    assert.equal((await sync(true, false)).rank('海豚', 5).length, 1);
    fs.writeFileSync(b, Buffer.from([255, 255, 255]));
    const broken = await sync();
    assert.ok(broken.warnings.some((w) => w.includes('未纳入检索')));
    assert.equal(broken.rank('蓝鲸', 5).length, 0);
    fs.unlinkSync(wiki);
    assert.equal((await sync()).rank('海豚', 5).length, 0);
  } finally {
    lib.close();
  }
});
test('超过 30000 片段时百炼仍可启动，按十段分批并保留取消前的进度', async () => {
  const lib = fixture(),
    abort = new AbortController();
  const hash = lib.pages().find((p) => p.path === 'wiki/log.md')!.hash;
  const chunks = Array.from({ length: 30466 }, (_, i) => ({
    path: 'wiki/log.md',
    text: '测试 ' + i,
    hash,
    title: '日志',
    location: String(i)
  }));
  const cfg = {
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    key: '',
    model: 'text-embedding-v4',
    dimensions: 2,
    consent: true,
    testedAt: 'ok'
  };
  const batches: number[] = [];
  const vectors = new VectorIndex(lib, async (_, input) => {
    batches.push(input.length);
    if (batches.length === 2) abort.abort();
    return input.map(() => [1, 0]);
  });
  try {
    await assert.rejects(() => vectors.build(chunks, cfg, abort.signal, noop), {
      name: 'AbortError'
    });
    assert.deepEqual(batches, [10, 10]);
    assert.equal(vectors.count(cfg), 10);
  } finally {
    lib.close();
  }
});

test('查完整编号时不把同前缀、同数字和更长的编号当成命中', () => {
  const items = ['ZX-74290', 'ZX-7429', 'YX-7429', 'ZX-7419', 'ABZX-7429', 'ZX7429', 'ZX 7429'];
  const docs = items.map((text, i) => ({
    text,
    title: '登记表',
    location: '正文',
    path: String(i),
    hash: 'id'
  }));
  assert.deepEqual(
    rankChunks(docs, '请问 ZX-7429？', 12)
      .map((r) => r.text)
      .sort(),
    ['ZX 7429', 'ZX-7429', 'ZX7429']
  );
  assert.equal(rankChunks(docs, 'ZX-9999', 5).length, 0);
});
test('命中缓存后修改结果不能影响下一次检索，范围变化时不复用', async () => {
  const lib = fixture();
  try {
    fs.writeFileSync(path.join(lib.root, 'sources/资料.txt'), '书房活动');
    const index = new PassageIndex(lib),
      corpus = await index.sync(defaultRetrieval, signal, noop);
    const first = corpus.rank('书房', 10);
    first[0].text = '变更';
    first.length = 0;
    assert.match(corpus.rank('书房', 10)[0].text, /书房活动/);
    const wiki = await index.sync({ ...defaultRetrieval, sources: false }, signal, noop);
    assert.equal(wiki.rank('书房', 10).length, 0);
  } finally {
    lib.close();
    fs.rmSync(lib.root, { recursive: true, force: true });
  }
});
