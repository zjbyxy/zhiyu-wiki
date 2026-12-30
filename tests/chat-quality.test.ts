import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { passageHints, answerEvidence } from '../src/passage-hints';
import { Library } from '../electron/library';
import { Intelligence } from '../electron/intelligence';
import { PassageIndex } from '../electron/passage-index';
import { selectEvidence } from '../electron/evidence';
import {
  answerGuidance,
  needsRewrite,
  scopeOfAnswer,
  sizeEvidence
} from '../electron/answer-policy';
import { defaultRetrieval } from '../src/intelligence-types';

const cfg = { model: 'fixture', baseUrl: 'http://localhost:1234/v1', key: '', consent: true };
const query = '访客账号可以导出归档记录吗？';
const result = JSON.stringify({ answer: '请联系管理员 [1]', insufficient: false });
const temporary = () => new Library(fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-quality-')), true);
async function until(ok: () => boolean) {
  for (let i = 0; i < 500 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(ok(), 'expected state not reached');
}
async function finish(s: Intelligence) {
  await until(() => !s.busy);
  assert.equal(s.job?.status, 'completed', s.job?.error);
  return s.state();
}

test('explicit questions avoid unnecessary requests, follow-ups and answer depth stay distinct', () => {
  for (const q of ['那第二种呢？', '它的好处', '再解释一下', '前者有什么限制？'])
    assert.equal(needsRewrite(q), true, q);
  assert.equal(needsRewrite(query), false);
  assert.equal(scopeOfAnswer(query), 'decision');
  assert.equal(scopeOfAnswer('向量检索和关键词检索的区别'), 'explain');
  assert.match(answerGuidance('natural', query, true), /可行替代做法/);
  assert.match(answerGuidance('professional', query, true), /不能把特定地区/);
  assert.match(answerGuidance('concise', '版本号', true), /一到三句/);
});
test('decision evidence retains direct restrictions, definitions and alternatives alongside high ranked hits', async (t) => {
  const lib = temporary();
  t.after(() => {
    lib.close();
    fs.rmSync(lib.root, { recursive: true, force: true });
  });
  const corpus = await new PassageIndex(lib).sync(
    { ...defaultRetrieval, wiki: false },
    new AbortController().signal,
    () => {}
  );
  const texts = [
    ...Array.from({ length: 8 }, (_, i) => '访客账号导出归档记录的操作说明第' + i + '页。'),
    '访客账号不得导出归档记录。',
    '访客账号是指供合作方查阅归档记录的账号。',
    '访客账号可通过管理员申请归档记录副本。'
  ];
  const rows = texts.map((text, i) => ({
    id: i + 1,
    path: 'sources/' + i + '.txt',
    title: '手册',
    text,
    location: '正文',
    hash: 'demo',
    score: 1 / (1 + i)
  }));
  const selected = selectEvidence(corpus, query, rows, 6).evidence;
  for (const text of texts.slice(-3))
    assert.ok(
      selected.some((e) => e.text === text),
      text
    );
  assert.equal(sizeEvidence(query, 'natural', selected).length, 6);
  assert.equal(sizeEvidence('版本号', 'natural', rows.slice(0, 8)).length, 4);
  assert.equal(sizeEvidence('版本号', 'concise', rows.slice(0, 8)).length, 3);
  assert.equal(sizeEvidence('版本号', 'concise', rows).length, rows.length);
});
test('local warmup sends nothing; fresh answers preserve timing, style and file changes', async (t) => {
  const lib = temporary(),
    calls: string[] = [];
  const file = path.join(lib.root, 'sources/手册.txt');
  fs.writeFileSync(file, '访客账号不得导出归档记录，请联系管理员。');
  const service = new Intelligence(
    lib,
    () => cfg,
    async (_cfg, system, _data, _signal, preview) => {
      calls.push(system);
      preview?.('请联系管理员');
      return result;
    }
  );
  t.after(() => {
    service.dispose();
    lib.close();
    fs.rmSync(lib.root, { recursive: true, force: true });
  });
  service.configure({ ...defaultRetrieval, wiki: false });
  service.startBackground();
  await until(() => !!lib.db.prepare('SELECT 1 FROM indexed_files').get());
  assert.equal(calls.length, 0);
  assert.throws(() => service.ask(query, undefined, true, 'unknown'), /未知回答风格/);
  service.ask(query);
  const state = await finish(service);
  assert.equal(state.answers[0].timings?.warm, true);
  assert.ok(state.answers[0].timings!.first! >= 0);
  assert.match(calls[0], /自然对话/);
  fs.writeFileSync(file, '访客账号导出归档记录需要新版管理员授权。');
  service.invalidate();
  service.ask(query, state.activeConversationId, false, 'professional');
  const second = (await finish(service)).answers[0];
  assert.equal(calls.length, 2);
  assert.equal(second.style, 'professional');
  assert.equal(second.timings?.first, undefined);
  assert.equal(second.timings?.rewrite, undefined);
  assert.match(second.evidence[0].text, /新版/);
});
test('keyword preview is replaced by final hybrid evidence before generation', async (t) => {
  const lib = temporary();
  fs.writeFileSync(
    path.join(lib.root, 'sources/手册.txt'),
    '访客账号不得导出归档记录，请联系管理员。'
  );
  let resume!: () => void,
    generated = 0;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const s = new Intelligence(
    lib,
    () => cfg,
    async () => {
      generated++;
      return result;
    },
    () => ({ ...cfg, dimensions: 2, testedAt: 'ok' }),
    async (_c, input) => {
      if (input[0] === query) await gate;
      return input.map(() => [1, 0]);
    }
  );
  t.after(() => {
    resume();
    s.dispose();
    lib.close();
    fs.rmSync(lib.root, { recursive: true, force: true });
  });
  s.configure({ ...defaultRetrieval, wiki: false, engine: 'hybrid' });
  s.buildVectors();
  await finish(s);
  s.ask(query);
  const preview = () => s.preview(s.job!.id, 0, false);
  await until(() => !!preview()?.provisional);
  assert.equal(preview()?.evidence?.[0].matchedBy, 'keyword');
  assert.equal(generated, 0);
  resume();
  const answer = (await finish(s)).answers[0];
  assert.equal(answer.evidence[0].matchedBy, 'both');
  assert.ok(answer.timings!.semantic! >= 0);
});

test('问法决定回答重点，直接回答和简单事实不注入查库提示', () => {
  for (const q of ['消防车道要留多宽？', '两个安全出口要隔多远？', '访客能导出记录吗？']) {
    assert.equal(scopeOfAnswer(q), 'decision', q);
  }
  assert.doesNotMatch(answerGuidance('natural', '推荐几个开发工具', true), /起止点/);
  const measured = answerGuidance('natural', '两个出口隔多远？', true);
  assert.match(measured, /起止点/);
  assert.match(measured, /上下限/);
  assert.match(measured, /冲突/);
  assert.match(answerGuidance('professional', '对比两种方案的适用条件', true), /相同维度/);
  assert.doesNotMatch(answerGuidance('concise', '项目代号', true), /hints|起止点/);
  assert.doesNotMatch(answerGuidance('natural', query, false), /hints|\[编号\]/);
  assert.deepEqual(passageHints('记录不可采用外发方式。'), ['限制用语']);
  assert.deepEqual(passageHints('记录仅当满足审批条件时可通过内网申请。'), [
    '条件或例外',
    '可选做法'
  ]);
});

test('候选较多时保留限值、条件和可选做法，提示不改变资料正文或快照', async (t) => {
  const lib = temporary();
  t.after(() => {
    lib.close();
    fs.rmSync(lib.root, { recursive: true, force: true });
  });
  const corpus = await new PassageIndex(lib).sync(
    defaultRetrieval,
    new AbortController().signal,
    () => {}
  );
  const texts = [
    ...Array.from({ length: 8 }, (_, i) => '访客账号导出归档记录说明第' + i + '页。'),
    '访客账号导出归档记录不得超过20条。',
    '访客账号导出归档记录仅当满足审批条件时可通过内网申请。',
    '无关项目不得超过30天，例外情况另行处理。'
  ];
  const rows = texts.map((text, i) => ({
    id: i + 1,
    path: 'sources/' + i + '.txt',
    title: '手册',
    text,
    location: '正文',
    hash: 'demo',
    score: 1 / (1 + i)
  }));
  const selected = selectEvidence(corpus, query, rows, 4).evidence;
  assert.equal(selected.length, 4);
  const limit = selected.find((e) => e.text === texts[8])!;
  assert.ok(limit);
  assert.ok(selected.some((e) => e.text === texts[9]));
  assert.ok(!selected.some((e) => e.text === texts[10]));
  assert.deepEqual(answerEvidence(limit, true).hints, ['限制用语', '数值范围']);
  assert.equal(answerEvidence(limit, true).text, texts[8]);
  assert.equal('hints' in answerEvidence(limit, false), false);
  assert.equal('hints' in limit, false);
});

test('带引用的部分回答和场景选项同时保存，继续追问重新检索且不重复调用', async (t) => {
  const lib = temporary(),
    calls: any[] = [];
  const body = '两种版本都必须登录后才能导出记录。个人版通过自助页面办理，团队版可通过管理员申请。';
  fs.writeFileSync(path.join(lib.root, 'sources/导出.txt'), body);
  const partial = '两种版本都需要先登录 [1]。你用的是哪种版本？';
  const service = new Intelligence(
    lib,
    () => cfg,
    async (_cfg, system, input, _signal, preview) => {
      calls.push({ system, ...JSON.parse(input) });
      if (calls.length > 1)
        return JSON.stringify({ answer: '可以联系管理员申请 [1]。', insufficient: false });
      preview?.(partial);
      return JSON.stringify({
        answer: partial,
        insufficient: true,
        choices: ['个人版', '团队版', '虚构的版本']
      });
    }
  );
  t.after(() => {
    service.dispose();
    lib.close();
    fs.rmSync(lib.root, { recursive: true, force: true });
  });
  service.ask('如何导出记录？', undefined, true);
  const state = await finish(service),
    first = state.answers[0];
  assert.equal(calls.length, 1);
  assert.equal(first.answer, partial);
  assert.deepEqual(first.citations, [1]);
  assert.deepEqual(first.choices, ['个人版', '团队版', '分场景比较']);
  assert.deepEqual(calls[0].evidence[0].hints, ['限制用语', '可选做法']);
  assert.equal(calls[0].evidence[0].text, first.evidence[0].text);
  assert.equal(first.evidence[0].text.trim(), body);
  service.ask('团队版', state.activeConversationId);
  const next = await finish(service);
  assert.equal(calls.length, 2);
  assert.match(calls[1].history[0].answer, /登录/);
  assert.doesNotMatch(calls[1].history[0].answer, /\[1\]/);
  assert.match(calls[1].searchQuery, /团队版.*导出/);
  assert.equal(next.answers[1].answer, partial);
  assert.equal(next.answers[0].choices, undefined);
});

import { sourceDifferences } from '../electron/evidence-checks';
import { citationIds, mapCitations } from '../src/answer-citations';

test('引用可分组并使用全角数字，代码、转义和链接不能冒充证据', () => {
  const literal = '行内 `[9]` 和 [8](https://example.org) 以及 \\[7]。\n```js\n[6]\n```';
  const text = '甲【１、２】乙[3, 4]丙［５］' + literal;
  assert.deepEqual(citationIds(text), [1, 2, 3, 4, 5]);
  assert.equal(
    mapCitations(text, (id) => '#' + id),
    '甲#1#2乙#3#4丙#5' + literal
  );
});
test('按提问目的解释，不给简单问题套用长篇模板', () => {
  assert.match(answerGuidance('natural', '怎么申请借阅？', true), /按先后/);
  assert.match(answerGuidance('natural', '为什么需要借阅证？', true), /直接原因/);
  assert.match(answerGuidance('natural', '借阅期限', true), /一小段/);
  assert.match(answerGuidance('natural', '能不能延期', true), /首句.*前提|前提.*首句/);
  assert.match(answerGuidance('natural', '借阅期限', true, '举个例子吧'), /不能虚构/);
  assert.doesNotMatch(answerGuidance('concise', '借阅期限', true, '展开讲讲！'), /一到三句|一小段/);
});
test('相近证据提示只对照同一说法，保留低分差异，不混淆对象、单位和条件', () => {
  const make = (text: string, id: number) => ({
    id,
    path: id + '.txt',
    hash: 'x',
    title: '测试',
    location: '第1段',
    text,
    score: id === 1 ? 100 : 1
  });
  const rows = [
    '书房借阅期限为14天。',
    '书房借阅期限为14.0天。',
    '书房借阅期限为30小时。',
    '儿童书房借阅期限为30天。',
    '书房借阅期限为30天。'
  ].map((text, i) => make(text, i + 1));
  assert.deepEqual(sourceDifferences('借阅期限', rows), [
    { first: 1, second: 5, quotes: ['书房借阅期限为14天', '书房借阅期限为30天'], kind: 'quantity' }
  ]);
  assert.equal(sizeEvidence('借阅期限', 'concise', rows).length, 5);
  assert.equal(sizeEvidence('借阅期限', 'concise', rows.slice(0, 4)).length, 3);
  const permissions = [make('访客可以导出清单', 1), make('访客不得导出清单', 2)];
  assert.equal(sourceDifferences('访客导出清单', permissions)[0]?.kind, 'permission');
  assert.deepEqual(sourceDifferences('借阅期限', permissions), []);
});
test('差异原文随资料更新，追问沿用主题且不额外改写，历史引用不串入本轮', async (t) => {
  const lib = temporary(),
    calls: { system: string; input: any }[] = [];
  const q = '青梨书房借阅期限是多少天？';
  const file = path.join(lib.root, 'sources/乙.txt');
  fs.writeFileSync(path.join(lib.root, 'sources/甲.txt'), '青梨书房借阅期限为14天。');
  fs.writeFileSync(file, '青梨书房借阅期限为30天。');
  const service = new Intelligence(
    lib,
    () => cfg,
    async (_cfg, system, data) => {
      calls.push({ system, input: JSON.parse(data) });
      return JSON.stringify(
        calls.length === 1
          ? { answer: '两份记录不同【１，２】。', insufficient: true }
          : { answer: '借阅期限为14天 [1]。', insufficient: false }
      );
    }
  );
  t.after(() => {
    service.dispose();
    lib.close();
    fs.rmSync(lib.root, { recursive: true, force: true });
  });
  service.configure({ ...defaultRetrieval, wiki: false });
  service.ask(q);
  const state = await finish(service),
    first = state.answers[0];
  assert.deepEqual(calls[0].input.reviewPairs, [[1, 2]]);
  assert.deepEqual(first.citations, [1, 2]);
  assert.equal(first.answer, '两份记录不同[1][2]。');
  assert.equal(first.differences?.length, 1);
  fs.writeFileSync(file, '青梨书房借阅期限为14天。更新后自助办理。');
  service.invalidate();
  for (const follow of ['展开讲讲！', '用一句话总结']) {
    service.ask(follow, state.activeConversationId, false, 'concise');
    const next = (await finish(service)).answers[0];
    assert.equal(next.searchQuery, q);
    assert.equal(next.differences, undefined);
    assert.equal(calls.at(-1)!.input.reviewPairs, undefined);
  }
  assert.equal(calls.length, 3);
  assert.equal(calls[1].input.history[0].answer, '两份记录不同。');
  assert.match(calls[1].system, /补充新的信息/);
  assert.match(calls[2].system, /用一句话说清/);
});
test('引用组中混入无效序号或只返回序号时不保存回答', async (t) => {
  const lib = temporary();
  fs.writeFileSync(path.join(lib.root, 'sources/测试.txt'), '访客账号不得导出归档记录。');
  let answer = '';
  const service = new Intelligence(
    lib,
    () => cfg,
    async () => JSON.stringify({ answer, insufficient: false })
  );
  t.after(() => {
    service.dispose();
    lib.close();
    fs.rmSync(lib.root, { recursive: true, force: true });
  });
  for (answer of ['不得导出 [1,99]。', '【１】。', '只展示代码 `[1]`']) {
    service.ask(query);
    await until(() => !service.busy);
    assert.equal(service.job?.status, 'failed', answer);
    assert.equal(service.state().answers.length, 0);
  }
});
