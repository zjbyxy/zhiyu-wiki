import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  embed,
  normalizeVector,
  updateEmbedding,
  type EmbeddingConfig
} from '../electron/embeddings';
import { embeddingEndpoint } from '../src/embedding-types';
import { Library, hash } from '../electron/library';
import { Intelligence } from '../electron/intelligence';
import { VectorIndex, chunkKey, fingerprint, fuseRanks } from '../electron/vector-index';
import { defaultRetrieval } from '../src/intelligence-types';
const cfg: EmbeddingConfig = {
  baseUrl: 'http://localhost:1234/v1',
  model: 'vectors',
  key: '',
  consent: true,
  dimensions: 2,
  testedAt: '2026-12-11'
};
const chat = { baseUrl: cfg.baseUrl, model: 'chat', key: '', consent: true };
const options = { ...defaultRetrieval, wiki: false, sources: true, engine: 'hybrid' as const };
const fixture = () => new Library(fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-vectors-')), true);
const semantic = async (_cfg: EmbeddingConfig, input: string[]) =>
  input.map((s) => (/汽车|automobile/.test(s) ? [1, 0] : [0, 1]));
async function done(s: Intelligence) {
  for (let i = 0; i < 500 && s.busy; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.busy, false);
  return s.state();
}

test('embedding credentials bind to exact endpoint, test state invalidates, and malformed inputs are rejected', () => {
  const old = { ...cfg, encryptedKey: 'protected' };
  const save = (baseUrl: string, key = '') =>
    updateEmbedding(
      old,
      { baseUrl, key, model: cfg.model, consent: true },
      (x) => 'encrypted:' + x
    );
  assert.equal(save('http://localhost:1234/v1/embeddings/').encryptedKey, 'protected');
  assert.equal(save('http://localhost:1234/v1/embeddings/').dimensions, 2);
  assert.equal(save('http://localhost:1234/other').encryptedKey, undefined);
  assert.equal(save(cfg.baseUrl, 'new').testedAt, undefined);
  for (const url of [
    'http://remote.test/v1',
    'https://key@remote.test/v1',
    'https://remote.test/v1?secret=x',
    'https://remote.test/chat/completions'
  ])
    assert.throws(() => embeddingEndpoint(url));
  for (const vector of [[], [0, 0], [NaN, 1], [Infinity, 1], ['1', 2], [1]])
    assert.throws(() => normalizeVector(vector, 2));
  assert.deepEqual(normalizeVector([3, 4]), [0.6, 0.8]);
});
test('HTTP embedding adapter validates order, counts, dimensions, errors and denies redirects without leaking credentials', async () => {
  let mode = 'valid',
    forwarded = 0;
  const requests: any[] = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
    if (req.url === '/redirected') {
      forwarded++;
      res.end('{}');
      return;
    }
    if (mode === 'redirect') {
      res.writeHead(307, { Location: '/redirected' }).end();
      return;
    }
    if (mode === 'rate') {
      res.writeHead(429).end('secret remote response');
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        data:
          mode === 'count'
            ? []
            : mode === 'index'
              ? [
                  { index: 0, embedding: [1, 0] },
                  { index: 0, embedding: [1, 0] }
                ]
              : mode === 'dimension'
                ? [
                    { index: 0, embedding: [1] },
                    { index: 1, embedding: [1] }
                  ]
                : [
                    { index: 1, embedding: [0, 3] },
                    { index: 0, embedding: [4, 0] }
                  ]
      })
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const c = {
    ...cfg,
    baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
    key: 'unit-secret'
  };
  try {
    assert.deepEqual(await embed(c, ['a', 'b']), [
      [1, 0],
      [0, 1]
    ]);
    assert.equal(requests[0].url, '/v1/embeddings');
    assert.equal(requests[0].body.encoding_format, 'float');
    assert.equal(requests[0].auth, 'Bearer unit-secret');
    for (const next of ['count', 'index', 'dimension', 'rate', 'redirect']) {
      mode = next;
      await assert.rejects(() => embed(c, ['a', 'b']));
    }
    assert.equal(forwarded, 0);
    const abort = new AbortController();
    abort.abort();
    const n = requests.length;
    await assert.rejects(() => embed(c, ['x'], abort.signal));
    assert.equal(requests.length, n);
    await assert.rejects(() => embed({ ...c, consent: false }, ['x']));
    assert.equal(requests.length, n);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
test('RRF deduplicates chunks, combines independent rankings and renumbers citation IDs', () => {
  const a = { path: 'a', hash: 'a', title: 'a', location: '1', text: 'a', id: 99, score: 20 },
    b = { ...a, path: 'b' },
    c = { ...a, path: 'c' };
  const result = fuseRanks([a, b], [b, c], 3);
  assert.equal(result[0].path, 'b');
  assert.equal(result.length, 3);
  assert.deepEqual(
    result.map((x) => x.id),
    [1, 2, 3]
  );
  assert.notEqual(chunkKey(a), chunkKey({ ...a, hash: 'new' }));
  assert.notEqual(fingerprint(cfg), fingerprint({ ...cfg, model: 'other' }));
});
test('hybrid retrieval finds semantic paraphrases and evaluates them; normal asking never uploads missing corpus', async () => {
  const lib = fixture();
  fs.writeFileSync(path.join(lib.root, 'sources/随笔.txt'), '汽车采用电动机驱动。');
  fs.writeFileSync(path.join(lib.root, 'sources/果园.txt'), '苹果是一种水果。');
  const calls: string[][] = [];
  const s = new Intelligence(
    lib,
    () => chat,
    async () => JSON.stringify({ answer: '采用电动机 [1]', insufficient: false }),
    () => cfg,
    async (c, input) => {
      calls.push(input);
      return semantic(c, input);
    }
  );
  try {
    s.configure(options);
    s.saveCases([{ question: 'automobile', expectedPaths: ['sources/随笔.txt'] }]);
    s.evaluate('retrieval');
    let state = await done(s);
    assert.equal(state.reports[0].rows[0].hit, false);
    assert.equal(calls.length, 0);
    assert.match(state.reports[0].rows[0].warnings.join(''), /退回关键词/);
    s.buildVectors();
    state = await done(s);
    assert.equal(state.job?.status, 'completed');
    assert.equal(s.vectorStatus().cached, 2);
    s.evaluate('retrieval');
    state = await done(s);
    assert.equal(state.reports[0].rows[0].hit, true);
    assert.equal(state.reports[0].rows[0].retrieval?.used, 'hybrid');
    const before = calls.length;
    s.ask('automobile');
    state = await done(s);
    assert.equal(state.answers[0].evidence[0].path, 'sources/随笔.txt');
    assert.equal(state.answers[0].retrieval?.indexed, 2);
    assert.deepEqual(calls.slice(before), [['automobile']]);
    fs.writeFileSync(path.join(lib.root, 'sources/新.txt'), '新资料不应自动发送');
    s.ask('automobile');
    state = await done(s);
    assert.match(state.answers[0].warnings.join(''), /2\/3/);
    assert.deepEqual(calls.at(-1), ['automobile']);
  } finally {
    s.dispose();
    lib.close();
  }
});
test('edited/deleted sources and different model vectors cannot contaminate current evidence; keyword mode stays offline', async () => {
  const lib = fixture();
  const file = path.join(lib.root, 'sources/随笔.txt');
  fs.writeFileSync(file, '汽车采用电动机驱动。');
  let current = { ...cfg },
    calls = 0;
  const s = new Intelligence(
    lib,
    () => chat,
    async () => JSON.stringify({ answer: '原文 [1]', insufficient: false }),
    () => current,
    async (c, input) => {
      calls++;
      return semantic(c, input);
    }
  );
  try {
    s.configure(options);
    s.buildVectors();
    await done(s);
    fs.writeFileSync(file, '苹果观察记录');
    s.ask('automobile');
    let state = await done(s);
    assert.equal(state.answers[0].refused, true);
    assert.equal(state.answers[0].retrieval?.indexed, 0);
    s.buildVectors();
    await done(s);
    const before = calls;
    current = { ...cfg, model: 'new' };
    s.ask('苹果');
    state = await done(s);
    assert.equal(calls, before);
    assert.equal(state.answers[0].retrieval?.used, 'keyword');
    assert.match(state.answers[0].warnings.join(''), /退回/);
    current = cfg;
    s.configure({ ...options, engine: 'keyword' });
    s.ask('苹果');
    await done(s);
    assert.equal(calls, before);
    fs.unlinkSync(file);
    s.configure(options);
    s.ask('automobile');
    state = await done(s);
    assert.equal(state.answers[0].evidence.length, 0);
  } finally {
    s.dispose();
    lib.close();
  }
});
test('cancelled batches persist completed vectors and resume after reopening without duplicate uploads', async () => {
  const lib = fixture();
  for (let i = 0; i < 18; i++)
    fs.writeFileSync(path.join(lib.root, `sources/${i}.txt`), '汽车资料 ' + i);
  let second = false;
  const s = new Intelligence(
    lib,
    () => chat,
    undefined,
    () => cfg,
    async (c, input, signal) => {
      if (input.length === 2) {
        second = true;
        return new Promise((_r, reject) =>
          signal!.addEventListener('abort', () => reject(Error('cancelled')), { once: true })
        );
      }
      return semantic(c, input);
    }
  );
  s.configure(options);
  s.buildVectors();
  for (let i = 0; i < 300 && !second; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(second);
  s.cancel();
  await done(s);
  assert.equal(s.vectorStatus().cached, 16);
  s.dispose();
  const root = lib.root;
  lib.close();
  const reopened = new Library(root);
  const sent: string[][] = [];
  const next = new Intelligence(
    reopened,
    () => chat,
    undefined,
    () => cfg,
    async (c, input) => {
      sent.push(input);
      return semantic(c, input);
    }
  );
  try {
    next.buildVectors();
    const state = await done(next);
    assert.equal(state.job?.status, 'completed');
    assert.equal(next.vectorStatus().cached, 18);
    assert.equal(sent.flat().length, 2);
    next.buildVectors();
    await done(next);
    assert.equal(sent.flat().length, 2);
  } finally {
    next.dispose();
    reopened.close();
  }
});
test('failed service falls back visibly, aborted query never falls back or persists an answer', async () => {
  const lib = fixture();
  fs.writeFileSync(path.join(lib.root, 'sources/随笔.txt'), '汽车采用电动机驱动。');
  let mode = 'build',
    queryStarted = false;
  const s = new Intelligence(
    lib,
    () => chat,
    async () => JSON.stringify({ answer: '原文 [1]', insufficient: false }),
    () => cfg,
    async (c, input, signal) => {
      if (mode === 'fail') throw Error('测试断网');
      if (mode === 'cancel') {
        queryStarted = true;
        return new Promise((_r, reject) =>
          signal!.addEventListener('abort', () => reject(Error('cancelled')), { once: true })
        );
      }
      return semantic(c, input);
    }
  );
  try {
    s.configure(options);
    s.buildVectors();
    await done(s);
    mode = 'fail';
    s.ask('汽车');
    let state = await done(s);
    assert.match(state.answers[0].warnings.join(''), /测试断网/);
    assert.equal(state.answers[0].retrieval?.used, 'keyword');
    mode = 'cancel';
    s.ask('汽车');
    for (let i = 0; i < 300 && !queryStarted; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(queryStarted);
    s.cancel();
    state = await done(s);
    assert.equal(state.job?.status, 'cancelled');
    assert.equal(state.answers.length, 0); // ask without conversation ID starts a separate conversation
  } finally {
    s.dispose();
    lib.close();
  }
});
test('index checks source snapshot before commit; dimension mismatch and corrupt cached vectors cannot be used', async () => {
  const lib = fixture(),
    p = 'sources/随笔.txt',
    file = path.join(lib.root, p);
  fs.writeFileSync(file, '汽车');
  const chunk = { path: p, hash: hash('汽车'), text: '汽车', title: '随笔', location: '1' };
  try {
    const changing = new VectorIndex(lib, async () => {
      fs.writeFileSync(file, '外部修改');
      return [[1, 0]];
    });
    await assert.rejects(
      () => changing.build([chunk], cfg, new AbortController().signal, () => {}),
      /资料发生变化/
    );
    assert.equal(changing.count(cfg), 0);
    fs.writeFileSync(file, '汽车');
    const index = new VectorIndex(lib, semantic);
    await index.build([chunk], cfg, new AbortController().signal, () => {});
    const wrong = new VectorIndex(lib, async () => [[1, 0, 0]]);
    await assert.rejects(
      () => wrong.search([chunk], 'automobile', cfg, 8, new AbortController().signal),
      /维度/
    );
    lib.db.prepare('UPDATE vector_chunks SET vector=?').run(Buffer.from([1, 2]));
    await assert.rejects(
      () => index.search([chunk], 'automobile', cfg, 8, new AbortController().signal),
      /缓存损坏/
    );
    index.clear();
    assert.equal(index.count(cfg), 0);
    assert.equal(fs.readFileSync(file, 'utf8'), '汽车');
  } finally {
    lib.close();
  }
});
test('unreadable source stays visible in index job warnings; evaluation snapshots change when corpus changes', async () => {
  const lib = fixture();
  fs.writeFileSync(path.join(lib.root, 'sources/损坏.docx'), 'not a docx');
  fs.writeFileSync(path.join(lib.root, 'sources/随笔.txt'), '汽车');
  const s = new Intelligence(
    lib,
    () => chat,
    undefined,
    () => cfg,
    semantic
  );
  try {
    s.configure(options);
    s.buildVectors();
    let state = await done(s);
    assert.equal(state.job?.status, 'completed');
    assert.match(state.job?.progress || '', /来源提示/);
    assert.ok(state.job?.warnings?.some((w) => w.includes('损坏.docx')));
    assert.equal(s.vectorStatus().cached, 1);
    s.saveCases([{ question: 'automobile', expectedPaths: ['sources/随笔.txt'] }]);
    s.evaluate('retrieval');
    state = await done(s);
    const before = state.reports[0].corpusHash;
    assert.ok(before);
    fs.writeFileSync(path.join(lib.root, 'sources/随笔.txt'), '汽车更新');
    s.evaluate('retrieval');
    state = await done(s);
    assert.notEqual(state.reports[0].corpusHash, before);
  } finally {
    s.dispose();
    lib.close();
  }
});
