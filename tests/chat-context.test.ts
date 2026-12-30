import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Library } from '../electron/library';
import { Intelligence } from '../electron/intelligence';
import { chatContext, contextLimits } from '../electron/chat-context';
import type { Answer } from '../src/intelligence-types';
import { defaultRetrieval } from '../src/intelligence-types';
const cfg = { baseUrl: 'http://localhost:1234/v1', model: 'fixture', key: '', consent: true };
function fixture() {
  const lib = new Library(fs.mkdtempSync(path.join(os.tmpdir(), 'llmwiki-conversation-')), true);
  fs.writeFileSync(
    path.join(lib.root, 'wiki/concepts/检索.md'),
    '# 检索方法\n关键词检索和向量检索。向量检索可以匹配近义表达。'
  );
  lib.refresh();
  return lib;
}
async function done(s: Intelligence) {
  for (let i = 0; i < 300 && s.busy; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.busy, false);
  return s.state();
}
test('follow-up resolves referents using only its conversation and retrieves fresh evidence', async () => {
  const lib = fixture(),
    calls: { system: string; data: any }[] = [];
  const service = new Intelligence(
    lib,
    () => cfg,
    async (_c, system, user) => {
      const data = JSON.parse(user);
      calls.push({ system, data });
      return system.includes('检索问题改写器')
        ? JSON.stringify({ query: '向量检索有什么缺点？' })
        : JSON.stringify({
            answer: data.history.length
              ? '向量检索需要建立向量索引 [1]。'
              : '第一种是关键词检索，第二种是向量检索 [1]。',
            insufficient: false
          });
    }
  );
  try {
    service.ask('检索方法有哪些');
    let state = await done(service);
    const id = state.activeConversationId!;
    fs.writeFileSync(
      path.join(lib.root, 'wiki/concepts/检索.md'),
      '# 检索方法\n向量检索需要建立向量索引，有额外计算成本。'
    );
    service.ask('第二种有什么缺点？', id);
    state = await done(service);
    assert.equal(state.job?.status, 'completed');
    assert.equal(state.answers.length, 2);
    assert.equal(state.answers[0].question, '第二种有什么缺点？');
    assert.equal(state.answers[0].searchQuery, '向量检索有什么缺点？');
    assert.equal(state.answers[0].contextTurns, 1);
    assert.equal(calls.length, 3);
    assert.match(calls[1].data.history[0].answer, /第二种是向量检索/);
    assert.doesNotMatch(calls[1].data.history[0].answer, /\[1\]/);
    assert.match(calls[2].data.evidence[0].text, /额外计算成本/);
    assert.match(calls[2].system, /事实只能根据本轮 evidence/);
    const fresh = service.newConversation();
    service.ask('检索方法', fresh);
    state = await done(service);
    assert.equal(calls.at(-1)!.data.history.length, 0);
    assert.equal(state.answers.length, 1);
    assert.equal(state.conversations.length, 2);
    service.openConversation(id);
    assert.equal(service.state().answers.length, 2);
    service.dispose();
    const reopened = new Intelligence(lib, () => cfg);
    assert.equal(reopened.state().activeConversationId, id);
    assert.equal(reopened.state().answers.length, 2);
    reopened.dispose();
  } finally {
    service.dispose();
    lib.close();
  }
});
test('legacy answers stay separate, survive migration and cannot leak across libraries', () => {
  const lib = fixture(),
    other = fixture();
  let service = new Intelligence(lib, () => cfg);
  service.dispose();
  for (const id of ['old-a', 'old-b'])
    lib.db.prepare('INSERT INTO intelligence_records VALUES(?,?,?,?)').run(
      id,
      'answer',
      JSON.stringify({
        id,
        question: id,
        answer: '旧回答',
        created: '2026-01-01',
        evidence: [],
        citations: [],
        warnings: [],
        model: 'old',
        grounded: false,
        refused: false
      }),
      '2026-01-01'
    );
  service = new Intelligence(lib, () => cfg);
  const isolated = new Intelligence(other, () => cfg);
  try {
    assert.equal(service.state().conversations.length, 2);
    service.openConversation('old-a');
    assert.equal(service.state().answers[0].id, 'old-a');
    assert.throws(() => isolated.openConversation('old-a'), /当前知识库/);
    assert.throws(() => isolated.ask('问题', 'old-a'), /当前知识库/);
    assert.equal(isolated.state().answers.length, 0);
  } finally {
    service.dispose();
    isolated.dispose();
    lib.close();
    other.close();
  }
});
test('context has bounded recent pairs, chronological order and no reused citations', () => {
  const turns = Array.from(
    { length: 9 },
    (_, i) =>
      ({ question: '问题' + i, answer: '回答' + i + ' [99] ' + '中'.repeat(4500) }) as Answer
  );
  const ctx = chatContext(turns);
  assert.ok(ctx.truncated);
  assert.ok(ctx.history.length <= 6);
  assert.ok(
    ctx.history.reduce((n, t) => n + t.answer.length + t.question.length, 0) <=
      contextLimits.characters
  );
  assert.equal(ctx.history.at(-1)!.question, '问题0');
  assert.doesNotMatch(JSON.stringify(ctx.history), /问题8|\[99\]/);
  const short = chatContext(turns.map((t) => ({ ...t, answer: '短回答' })));
  assert.equal(short.history.length, 6);
  assert.equal(short.history[0].question, '问题5');
});
test('bad rewrites and cancelled turns never enter context; empty evidence cannot reuse old answers', async () => {
  const lib = fixture();
  let mode = 'valid',
    entered: () => void = () => {};
  let onEnter = Promise.resolve();
  const service = new Intelligence(
    lib,
    () => cfg,
    async (_c, system, _u, signal) => {
      if (system.includes('检索问题改写器')) {
        if (mode === 'invalid') return 'bad json';
        if (mode === 'missing') return JSON.stringify({ query: 'zzzz_no_matching_terms' });
        if (mode === 'slow') {
          entered();
          return new Promise<string>((_, reject) =>
            signal!.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
          );
        }
        return JSON.stringify({ query: '向量检索' });
      }
      return JSON.stringify({ answer: '向量检索匹配近义表达 [1]', insufficient: false });
    }
  );
  try {
    service.ask('向量检索');
    let state = await done(service);
    const id = state.activeConversationId!;
    mode = 'invalid';
    service.ask('它呢', id);
    state = await done(service);
    assert.equal(state.job?.status, 'failed');
    assert.equal(state.answers.length, 1);
    mode = 'slow';
    onEnter = new Promise((r) => (entered = r));
    service.ask('继续', id);
    await onEnter;
    assert.throws(() => service.newConversation(), /等待/);
    assert.throws(() => service.openConversation(id), /等待/);
    service.cancel();
    state = await done(service);
    assert.equal(state.job?.status, 'cancelled');
    assert.equal(state.answers.length, 1);
    mode = 'missing';
    service.ask('不存在的问题', id);
    state = await done(service);
    assert.equal(state.answers[0].refused, true);
    assert.equal(state.answers[0].evidence.length, 0);
    assert.equal(state.answers[0].contextTurns, 1);
  } finally {
    service.dispose();
    lib.close();
  }
});
test('direct mode carries history without rewrite or evidence and evaluations remain single-turn', async () => {
  const lib = fixture(),
    calls: any[] = [];
  const service = new Intelligence(
    lib,
    () => cfg,
    async (_c, system, user) => {
      const data = JSON.parse(user);
      calls.push(data);
      assert.ok(!system.includes('检索问题改写器'));
      return JSON.stringify({
        answer: data.evidence.length ? '向量检索 [1]' : '模型直接回答',
        insufficient: false
      });
    }
  );
  try {
    service.configure({ ...defaultRetrieval, mode: 'never' });
    service.ask('第一个问题');
    let state = await done(service);
    const id = state.activeConversationId!;
    service.ask('继续说明', id);
    state = await done(service);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].history.length, 1);
    assert.equal(state.answers[0].grounded, false);
    service.saveCases([{ question: '向量检索', expectedPaths: ['wiki/concepts/检索.md'] }]);
    service.evaluate('quality');
    await done(service);
    assert.equal(calls.at(-1).history.length, 0);
    assert.equal(service.state().answers.length, 2);
  } finally {
    service.dispose();
    lib.close();
  }
});
test('failed conversation persistence rolls back its answer and can be retried', async () => {
  const lib = fixture(),
    service = new Intelligence(
      lib,
      () => cfg,
      async () => JSON.stringify({ answer: '向量检索匹配近义表达 [1]', insufficient: false })
    );
  try {
    const id = service.newConversation();
    lib.db.exec(
      "CREATE TRIGGER fail_chat_update BEFORE UPDATE ON chat_conversations BEGIN SELECT RAISE(ABORT,'simulated disk failure'); END;"
    );
    service.ask('向量检索', id);
    let state = await done(service);
    assert.equal(state.job?.status, 'failed');
    assert.equal(state.answers.length, 0);
    assert.equal(state.conversations[0].turns, 0);
    lib.db.exec('DROP TRIGGER fail_chat_update');
    service.ask('向量检索', id);
    state = await done(service);
    assert.equal(state.job?.status, 'completed');
    assert.equal(state.answers.length, 1);
  } finally {
    service.dispose();
    lib.close();
  }
});

test('快捷追问保留已选条件，仅调用回答模型，检索更新后的文件', async () => {
  const lib = fixture(),
    calls: any[] = [];
  const shop = path.join(lib.root, 'wiki/concepts/会员.md');
  fs.writeFileSync(shop, '# 会员申请\n团队版到南楼申请。个人版到前台申请。');
  fs.writeFileSync(
    path.join(lib.root, 'wiki/concepts/柜台.md'),
    '# 会员申请\n个人版在服务柜台登记。'
  );
  const service = new Intelligence(
    lib,
    () => cfg,
    async (_c, system, user) => {
      calls.push(JSON.parse(user));
      assert.ok(!system.includes('检索问题改写器'));
      return JSON.stringify(
        calls.length === 1
          ? { answer: '请选择版本。', insufficient: true, choices: ['个人版', '团队版'] }
          : { answer: '申请地点见 [1]。', insufficient: false }
      );
    }
  );
  try {
    service.startBackground();
    service.ask('会员申请在哪里办理？');
    const id = (await done(service)).activeConversationId;
    service.ask('团队版', id);
    const first = (await done(service)).answers[0];
    assert.equal(first.selection?.focus?.selected, '团队版');
    fs.writeFileSync(shop, '# 会员申请\n团队版到新北楼登记申请。');
    service.invalidate();
    service.ask('展开讲讲', id);
    const state = await done(service),
      last = state.answers[0];
    assert.equal(state.job?.status, 'completed', state.job?.error);
    assert.equal(calls.length, 3);
    assert.equal(last.searchQuery, first.searchQuery);
    assert.equal(last.timings?.rewrite, undefined);
    assert.equal(last.selection?.focus?.selected, '团队版');
    assert.match(calls[2].evidence[0].text, /新北楼/);
    assert.ok(!JSON.stringify(calls[2].evidence).includes('个人版'));
    assert.equal(service.state(true).conversations[0].turns, 3);
    assert.equal(service.state(true).answers.length, 3);
  } finally {
    service.dispose();
    lib.close();
    fs.rmSync(lib.root, { recursive: true, force: true });
  }
});
