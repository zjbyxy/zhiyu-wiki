import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Library } from '../electron/library';
import {
  Intelligence,
  rankChunks,
  retrievalMetrics,
  validateOptions
} from '../electron/intelligence';
import { defaultRetrieval } from '../src/intelligence-types';
const cfg = { baseUrl: 'http://localhost:1234/v1', model: 'fixture', key: '', consent: true };
function fixture() {
  const root = fs.mkdtempSync(path.resolve('.test-build/work/intelligence-'));
  const lib = new Library(root, true);
  fs.writeFileSync(
    path.join(root, 'wiki/concepts/苹果.md'),
    '# 苹果\n苹果是一种水果。红色苹果富含水分。'
  );
  fs.writeFileSync(path.join(root, 'sources/种植.txt'), '苹果种植需要充足阳光，来源果园观察。');
  lib.refresh();
  return lib;
}
async function wait(service: Intelligence) {
  for (let n = 0; n < 300 && service.busy; n++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(service.busy, false);
  return service.state();
}
test('Chinese short queries and English terms rank relevant evidence; retrieval metrics count unique expected documents', () => {
  const chunks = [
    { path: 'a', title: '苹果', text: '苹果是一种水果', location: '第1页', hash: '1' },
    { path: 'b', title: 'cars', text: 'electric vehicle', location: '第2页', hash: '2' }
  ];
  assert.equal(rankChunks(chunks, '苹', 3)[0].path, 'a');
  assert.equal(rankChunks(chunks, 'electric vehicle', 3)[0].path, 'b');
  assert.equal(rankChunks(chunks, 'quantum', 3).length, 0);
  assert.deepEqual(retrievalMetrics(['a', 'b'], ['x', 'a', 'a']), {
    recall: 0.5,
    reciprocalRank: 0.5,
    hit: true
  });
  assert.equal(retrievalMetrics([], []).recall, null);
  assert.throws(() => validateOptions({ ...defaultRetrieval, topK: 100 }));
  assert.throws(() => validateOptions({ ...defaultRetrieval, wiki: false, sources: false }));
});
test('grounded answers persist evidence, reuse source cache, refresh changed content, and refuse missing evidence without network', async () => {
  const lib = fixture();
  let calls = 0;
  const service = new Intelligence(
    lib,
    () => cfg,
    async () => {
      calls++;
      return JSON.stringify({ answer: '苹果是水果 [1]。', insufficient: false });
    }
  );
  try {
    service.ask('苹果是什么');
    let state = await wait(service);
    assert.equal(state.job?.status, 'completed');
    assert.equal(state.answers.length, 1);
    assert.ok(state.answers[0].evidence.some((e) => e.path === 'sources/种植.txt'));
    assert.equal(state.answers[0].citations[0], 1);
    assert.equal((lib.db.prepare('SELECT count(*) n FROM source_text').get() as any).n, 1);
    service.ask('zzzzzz_unknown');
    state = await wait(service);
    assert.equal(state.answers[0].refused, true);
    assert.equal(calls, 1);
    fs.writeFileSync(path.join(lib.root, 'sources/种植.txt'), '苹果的最新观察：紫色果实。');
    service.ask('苹果最新观察');
    state = await wait(service);
    assert.ok(state.answers[0].evidence.some((e) => e.text.includes('紫色')));
    assert.equal(
      fs.readFileSync(path.join(lib.root, 'wiki/concepts/苹果.md'), 'utf8'),
      '# 苹果\n苹果是一种水果。红色苹果富含水分。'
    );
  } finally {
    service.dispose();
    lib.close();
  }
});
test('invalid citation and external changes are rejected rather than recorded as trusted answers', async () => {
  const lib = fixture();
  let mode = 'invalid';
  const service = new Intelligence(
    lib,
    () => cfg,
    async () => {
      if (mode === 'changed')
        fs.writeFileSync(path.join(lib.root, 'wiki/concepts/苹果.md'), '# 苹果\n外部修改');
      return JSON.stringify({
        answer: mode === 'invalid' ? '答案 [999]' : '答案 [1]',
        insufficient: false
      });
    }
  );
  try {
    service.ask('苹果');
    let state = await wait(service);
    assert.equal(state.job?.status, 'failed');
    assert.equal(state.answers.length, 0);
    mode = 'changed';
    service.ask('苹果');
    state = await wait(service);
    assert.match(state.job?.error || '', /来源发生变化/);
    assert.equal(state.answers.length, 0);
  } finally {
    service.dispose();
    lib.close();
  }
});
test('local retrieval evaluations make no model calls; quality and deep assessments calculate real case results', async () => {
  const lib = fixture();
  let calls = 0;
  const service = new Intelligence(
    lib,
    () => cfg,
    async (_cfg, system) => {
      calls++;
      return system.includes('评审员')
        ? JSON.stringify({ faithfulness: 90, completeness: 80, explanation: '证据支持主要结论' })
        : JSON.stringify({ answer: '苹果是水果 [1]', insufficient: false });
    }
  );
  try {
    service.saveCases([
      { question: '苹果', expectedPaths: ['wiki/concepts/苹果.md'], keywords: ['水果'] },
      { question: 'zzzzz_unknown', expectedPaths: [], expectRefusal: true }
    ]);
    service.evaluate('retrieval');
    let state = await wait(service);
    assert.equal(calls, 0);
    assert.equal(state.reports[0].rows[0].recall, 1);
    assert.equal(state.reports[0].rows[1].recall, null);
    service.baseline(state.reports[0].id);
    service.evaluate('deep');
    state = await wait(service);
    assert.equal(state.job?.status, 'completed');
    assert.equal(calls, 3);
    assert.equal(state.reports[0].rows[0].keywordCoverage, 1);
    assert.equal(state.reports[0].rows[0].judge?.faithfulness, 90);
    assert.equal(state.reports[0].rows[1].refusalCorrect, true);
    assert.throws(
      () => service.saveCases([{ question: 'x', expectedPaths: ['../../private'] }]),
      /无效/
    );
  } finally {
    service.dispose();
    lib.close();
  }
});
test('cancellation, settings locks and interrupted-job recovery leave the library unchanged', async () => {
  const lib = fixture();
  const service = new Intelligence(
    lib,
    () => cfg,
    async (_c, _s, _u, signal) =>
      new Promise((_resolve, reject) =>
        signal!.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
      )
  );
  try {
    service.ask('苹果');
    assert.throws(() => service.configure(defaultRetrieval), /取消/);
    await new Promise((r) => setTimeout(r, 100));
    service.cancel();
    let state = await wait(service);
    assert.equal(state.job?.status, 'cancelled');
    assert.equal(state.answers.length, 0);
    service.dispose();
    lib.meta(
      'intelligenceJob',
      JSON.stringify({ id: 'old', kind: '问答', status: 'running', progress: '生成中' })
    );
    const restored = new Intelligence(lib, () => cfg);
    assert.equal(restored.job?.status, 'failed');
    restored.dispose();
  } finally {
    lib.close();
  }
});
test('a pinned baseline remains selectable after more than thirty later reports', () => {
  const lib = fixture(),
    service = new Intelligence(lib, () => cfg);
  try {
    for (let i = 0; i < 35; i++)
      lib.db
        .prepare('INSERT INTO intelligence_records VALUES(?,?,?,?)')
        .run(
          'report-' + i,
          'report',
          JSON.stringify({ id: 'report-' + i }),
          String(i).padStart(3, '0')
        );
    lib.meta('evalBaseline', 'report-0');
    const reports = service.state().reports;
    assert.equal(reports.length, 31);
    assert.ok(reports.some((r) => r.id === 'report-0'));
    assert.ok(reports.some((r) => r.id === 'report-34'));
    assert.ok(!reports.some((r) => r.id === 'report-1'));
  } finally {
    service.dispose();
    lib.close();
  }
});
