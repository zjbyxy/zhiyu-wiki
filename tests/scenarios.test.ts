import test from 'node:test';
import assert from 'node:assert/strict';
import { startReport, runScenarios } from '../electron/scenarios';
import { localDate } from '../electron/draft-references';
import { retrievalTopic } from '../electron/relevance';

const config = {
  baseUrl: 'http://localhost:12345',
  model: 'mock',
  consent: true,
  key: 'not-in-prompt'
};
const source = 'sources/青梧书房借阅规则.md';
test('离线验收不发请求，双向拦截跨领域干扰，混合问题仍保留', async () => {
  const r = startReport('local', '');
  await runScenarios(r, undefined, new AbortController().signal, async () =>
    assert.fail('unexpected request')
  );
  assert.equal(r.status, 'complete');
  assert.equal(r.requests, 0);
  assert.equal(r.rows.length, 8);
  assert.deepEqual(
    r.rows.filter((row) => row.status !== 'pass'),
    []
  );
  assert.equal(retrievalTopic('怎样用 RAG 查公建的疏散距离？'), undefined);
});
test('模拟回答、追问、拒答及更新，报告只含虚构资料，禁止重试', async () => {
  const r = startReport('model', 'mock');
  let calls = 0;
  await runScenarios(
    r,
    config,
    new AbortController().signal,
    async (cfg, system, user, signal, _preview, attempts) => {
      calls++;
      assert.equal(attempts, 1);
      assert.equal(signal?.aborted, false);
      assert.ok(!user.includes(cfg.key));
      if (system.includes('检索问题改写器'))
        return JSON.stringify({ query: '青梧书房少儿读者每次最多能借几本书，借期多久？' });
      if (system.includes('只读知识库助手')) {
        const { question, evidence } = JSON.parse(user);
        const n = evidence.find((e: { path: string }) => e.path === source).id;
        return JSON.stringify({
          answer: (question.includes('少儿') ? '3 本，11 天' : '7 本，23 天') + ' [' + n + ']',
          insufficient: false
        });
      }
      if (system.includes('资料整理器')) return '普通读者 7 本 23 天、少儿 3 本 11 天';
      assert.ok(system.includes('Wiki 编辑器'));
      return JSON.stringify({
        pages: [
          {
            path: 'wiki/summaries/青梧书房.md',
            content: '# 青梧书房\n人工 QW-729\n普通读者 7 本 23 天、少儿 3 本 11 天',
            sources: [source],
            reason: '更新'
          }
        ]
      });
    }
  );
  assert.equal(calls, r.requests);
  assert.equal(calls, 5);
  assert.equal(r.rows.length, 12);
  assert.deepEqual(
    r.rows.filter((row) => row.status !== 'pass'),
    []
  );
  assert.ok(!JSON.stringify(r).includes(config.key));
});
test('不把错分馆的数字和丢失人工备注的草稿计为通过', async () => {
  const r = startReport('model', 'mock');
  await runScenarios(r, config, new AbortController().signal, async (_cfg, system, user) => {
    if (system.includes('检索问题改写器')) return '{"query":"青梧书房少儿读者的借阅规则"}';
    if (system.includes('只读知识库助手')) {
      const { evidence } = JSON.parse(user);
      return JSON.stringify({
        answer: '17 本，123 天 [' + evidence[0].id + ']',
        insufficient: false
      });
    }
    if (system.includes('资料整理器')) return '借阅规则';
    return JSON.stringify({
      pages: [
        {
          path: 'wiki/summaries/青梧书房.md',
          content:
            '---\nupdated: 2026-05-07\n---\n# 青梧书房\n7 本 23 天、3 本 11 天（' +
            source +
            ' · 第 2 行）',
          sources: [source],
          reason: '更新'
        }
      ]
    });
  });
  const draft = r.rows.at(-1)!;
  assert.ok(draft.actual.includes('updated: ' + localDate()));
  assert.ok(draft.actual.includes('已移除空白或越界的行号'));
  assert.ok(draft.actual.includes('11 天（' + source + '）'));
  assert.deepEqual(
    r.rows.filter((row) => row.status === 'check').map((row) => row.name),
    ['带出处回答', '连续追问', '增量整理']
  );
});
test('模型调用中取消，不再执行后续场景', async () => {
  const r = startReport('model', 'mock'),
    controller = new AbortController();
  await assert.rejects(
    runScenarios(r, config, controller.signal, async () => {
      controller.abort();
      throw new Error('cancelled');
    }),
    { name: 'AbortError' }
  );
  assert.equal(r.requests, 1);
  assert.equal(r.rows.length, 8);
  assert.notEqual(r.status, 'complete');
});
