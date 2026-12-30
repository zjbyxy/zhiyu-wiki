import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../electron/library';
import { Intelligence } from '../electron/intelligence';
import { defaultRetrieval } from '../src/intelligence-types';
import { clauseLookup, comparisonPlan } from '../electron/clauses';
import { buildingTopic } from '../electron/relevance';

const cfg = { baseUrl: 'http://localhost:12345/v1', model: 'fixture', key: '', consent: true };
const q = 'GB 99123-2022 第 7.1.4 条';
function fixture(t: test.TestContext, reply = '模拟正文 [1]') {
  const lib = new Library(fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-article-')), true);
  const write = (file: string, text: string) => fs.writeFileSync(path.join(lib.root, file), text);
  const calls: { system: string; data: any }[] = [];
  let vectorCalls = 0;
  const service = new Intelligence(
    lib,
    () => cfg,
    async (_cfg, system, input) => {
      calls.push({ system, data: JSON.parse(input) });
      return JSON.stringify({ answer: reply, insufficient: false });
    },
    () => ({ ...cfg, dimensions: 2, testedAt: 'ok' }),
    async (_cfg, input) => {
      vectorCalls++;
      return input.map(() => [1, 0]);
    }
  );
  const finish = async () => {
    for (let i = 0; i < 500 && service.busy; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(service.job?.status, 'completed', service.job?.error);
    return service.state();
  };
  const ask = async (query: string) => {
    service.ask(query);
    return (await finish()).answers[0];
  };
  t.after(() => {
    service.dispose();
    lib.close();
    fs.rmSync(lib.root, { recursive: true, force: true });
  });
  return { service, ask, finish, write, calls, vectorCalls: () => vectorCalls };
}

test('a standard and clause remain separate across whitespace, punctuation and full-width forms', () => {
  assert.deepEqual(buildingTopic('GB99123 7.1.4')?.terms, ['99123']);
  for (const question of [
    q,
    'GB99123 7.1.4',
    'GB 99123—2022 第７．１．４条',
    'JGJ/T 123 第7.1.4条'
  ]) {
    assert.equal(clauseLookup(question)?.number, '7.1.4', question);
  }
  for (const question of [
    'v7.1.4',
    'GB 99123 净宽 1.20m',
    'GB99123 7.1.4 与 7.1.5',
    'GB99123 和 JGJ123 的 7.1.4'
  ]) {
    assert.equal(clauseLookup(question), undefined, question);
  }
});
test('article lookup bypasses generic top-k, rejects other editions, numbers and series, stays offline for retrieval', async (t) => {
  const { write, service, finish, ask, calls, vectorCalls } = fixture(t);
  write(
    'sources/GB99123-2022.md',
    Array.from({ length: 270 }, (_, i) => '# 第 ' + i + ' 节\nGB 99123-2022 的 7 1 4 7 1 4。').join(
      '\n'
    ) + '\n### 7.1.40\n相似条号。\n### 7.1.4\n目标段落。'
  );
  write('sources/GB 99123-2011.txt', '7.1.4 旧版本。');
  write('sources/JGJ 99123-2022.txt', '7.1.4 不同系列。');
  write('sources/GB99123-2022 目录.md', '# 目录\n7.1.4 ........ 17');
  write('wiki/GB99123-2022.md', '7.1.4 范围之外。');
  service.configure({ ...defaultRetrieval, topK: 1, engine: 'hybrid', wiki: false });
  service.buildVectors();
  await finish();
  const before = vectorCalls();
  const answer = await ask(q);
  assert.equal(answer.retrieval?.clause, 'GB 99123-2022 第 7.1.4 条');
  assert.equal(answer.evidence[0].clauseMatch, 'numbered');
  assert.match(answer.evidence[0].text, /目标段落/);
  assert.equal(calls[0].data.evidence[0].clauseMatch, 'numbered');
  assert.deepEqual(answer.citations, [1]);
  service.saveCases([{ question: q, expectedPaths: ['sources/GB99123-2022.md'] }]);
  service.evaluate('retrieval');
  assert.equal((await finish()).reports[0].rows[0].reciprocalRank, 1);
  assert.equal(vectorCalls(), before);
  assert.equal(calls.length, 1);
});
test('a citation or a table of contents alone does not invoke the answer model', async (t) => {
  const { ask, write, calls } = fixture(t);
  write('sources/GB99123-2022.txt', '7.1.40 不是同一条。');
  const missing = await ask(q);
  assert.equal(missing.refused, true);
  assert.deepEqual(missing.evidence, []);
  write('sources/GB99123-2022 目录.md', '# 条文索引\n7.1.4 .... 31');
  write('sources/GB99123-2022 摘录.md', '### 7.1.4 只有标题');
  write('sources/笔记.md', '请查阅 GB 99123-2022 第 7.1.4 条。');
  const mention = await ask(q);
  assert.equal(mention.refused, true);
  assert.match(mention.answer, /提及/);
  assert.ok(
    mention.evidence.length > 0 && mention.evidence.every((e) => e.clauseMatch === 'mention')
  );
  assert.equal(calls.length, 0);
});
test('markup, dotted spaces, guide and unverified year retain their evidence labels', async (t) => {
  const { ask, write, calls } = fixture(t);
  write('sources/GB99123 实施指南.md', '## 7.1.4\n仅为模拟解读。');
  const guide = await ask('GB99123 7.1.4');
  assert.equal(guide.evidence[0].clauseMatch, 'commentary');
  assert.match(calls[0].system, /解读/);
  write('sources/GB99123.md', '第 7 . 1 . 4 条 版本未知。');
  const result = await ask(q);
  assert.equal(result.evidence[0].clauseMatch, 'undated');
});
test('in-domain ranking favors the stated setting and accepts the 公建 abbreviation', async (t) => {
  const { ask, write } = fixture(t);
  write('sources/疏散距离清单.md', '# 目录\n住宅的疏散距离，公建的疏散距离。');
  write('sources/甲.txt', '隧道疏散距离示例。');
  write('sources/乙.txt', '公共建筑的疏散距离测试内容。');
  const answer = await ask('帮我查一下公建的疏散距离');
  assert.equal(answer.evidence[0].path, 'sources/乙.txt');
  assert.ok(answer.retrieval?.variants?.some((v) => v.includes('公共建筑')));
});

test('同一规范多个条号、不同规范、同号不同年份按提问顺序对应', () => {
  assert.deepEqual(
    comparisonPlan('对比 GB 99123 第 2.1.1 条、第 ２．１．２ 条和 JGJ/T 345 第3.1.2条')?.labels,
    ['GB 99123 第 2.1.1 条', 'GB 99123 第 2.1.2 条', 'JGJ/T 345 第 3.1.2 条']
  );
  assert.deepEqual(comparisonPlan('GB 99123-2011 与 GB 99123-2022 的第 7.1.4 条')?.labels, [
    'GB 99123-2011 第 7.1.4 条',
    'GB 99123-2022 第 7.1.4 条'
  ]);
  assert.equal(comparisonPlan('对比住宅、公共建筑的设置'), undefined);
  assert.equal(comparisonPlan(q), undefined);
  assert.ok(comparisonPlan('GB 99123 与 JGJ 345 第 7.1.4 条')?.issue);
  assert.ok(comparisonPlan('GB 99123 第 7.1.4 条到第 7.1.9 条')?.issue);
});
test('跨规范对照优先为每条保留一个位置，混合检索与评测同样按编号定位', async (t) => {
  const { write, service, finish, ask, calls, vectorCalls } = fixture(t, '甲 [1]，乙 [2]。');
  write('sources/GB99123-2022.md', '### 7.1.4\n模拟段落甲。');
  write('sources/GB99123-2022 副本.md', '### 7.1.4\n模拟段落甲的副本。');
  write('sources/JGJ345.md', '### 3.1.2\n模拟段落乙。');
  write('sources/GB99123-2011.md', '### 7.1.4\n错误版本。');
  service.configure({ ...defaultRetrieval, engine: 'hybrid', topK: 2 });
  service.buildVectors();
  await finish();
  const before = vectorCalls();
  const question = q + ' 和 JGJ345 3.1.2 的区别';
  const answer = await ask(question);
  assert.equal(answer.refused, false);
  assert.deepEqual(answer.citations, [1, 2]);
  assert.deepEqual(
    answer.evidence.map((e) => e.clauseLabel),
    [q, 'JGJ 345 第 3.1.2 条']
  );
  assert.equal(calls.length, 1);
  assert.match(calls[0].data.evidence[0].text, /甲/);
  assert.match(calls[0].data.evidence[1].text, /乙/);
  assert.equal(calls[0].data.evidence[1].clauseLabel, 'JGJ 345 第 3.1.2 条');
  service.saveCases([{ question, expectedPaths: answer.evidence.map((e) => e.path) }]);
  service.evaluate('retrieval');
  const row = (await finish()).reports[0].rows[0];
  assert.equal(row.recall, 1);
  assert.deepEqual(row.retrieval?.targets, answer.retrieval?.targets);
  assert.equal(before, vectorCalls());
});
test('同条不同版即使文字相同也保留两处出处，跨年份不借用无年份文件', async (t) => {
  const { write, ask, calls } = fixture(t, '旧版 [1]，新版 [2]。');
  const prompt = '对比 GB 99123-2011 与 GB 99123-2022 的第 7.1.4 条';
  write('sources/GB99123.md', '### 7.1.4\n未注明版本。');
  write('sources/GB99123-2022.md', '### 7.1.4\n相同文本。');
  const partial = await ask(prompt);
  assert.equal(partial.refused, true);
  assert.equal(partial.evidence[0].clauseMatch, 'undated');
  assert.equal(calls.length, 0);
  write('sources/GB99123-2011.md', '### 7.1.4\n相同文本。');
  const full = await ask(prompt);
  assert.equal(full.refused, false);
  assert.deepEqual(
    full.evidence.map((e) => e.path),
    ['sources/GB99123-2011.md', 'sources/GB99123-2022.md']
  );
});
test('缺项、只提到条号、超出范围或 Top-K 不足时不发送不完整的对照', async (t) => {
  const { write, service, ask, calls } = fixture(t);
  write('sources/GB99123-2022.md', '### 7.1.4\n甲。');
  write('wiki/GB99123-2022.md', '### 7.1.5\n不在范围内。');
  service.configure({ ...defaultRetrieval, wiki: false });
  const prompt = q + ' 与 7.1.5';
  const missing = await ask(prompt);
  assert.equal(missing.refused, true);
  assert.match(missing.answer, /7\.1\.5/);
  assert.equal(missing.evidence.length, 1);
  assert.equal(missing.retrieval?.targets?.length, 2);
  write('sources/GB99123-2022 目录.md', '7.1.5 详见附录。');
  const mention = await ask(prompt);
  assert.equal(mention.evidence[1].clauseMatch, 'mention');
  assert.equal(mention.refused, true);
  service.configure({ ...defaultRetrieval, topK: 1 });
  assert.match((await ask(prompt)).answer, /Top-K/);
  assert.equal(calls.length, 0);
});
test('未指定年份且两条正文来自不同版本时先要求确认', async (t) => {
  const { write, ask, calls } = fixture(t, '第一条 [1]，第二条 [2]。');
  write('sources/GB99123-2011.md', '### 7.1.4\n旧版。');
  write('sources/GB99123-2022.md', '### 7.1.5\n新版。');
  const answer = await ask('对比 GB99123 第7.1.4条和7.1.5条');
  assert.match(answer.answer, /版本不一致/);
  assert.equal(answer.refused, true);
  assert.equal(calls.length, 0);
  assert.equal((await ask('对比 GB99123-2011 第7.1.4条和 GB99123-2022 第7.1.5条')).refused, false);
});

test('只引用一边的模型回答不能变成已核对的对照', async (t) => {
  const { write, ask, calls } = fixture(t);
  write('sources/GB99123-2022.md', '### 7.1.4\n甲。\n### 7.1.5\n乙。');
  const answer = await ask(q + ' 与第 7.1.5 条');
  assert.equal(calls.length, 1);
  assert.equal(answer.refused, true);
  assert.match(answer.answer, /7\.1\.5/);
  assert.doesNotMatch(answer.answer, /模拟正文/);
  assert.deepEqual(
    answer.evidence.map((e) => e.id),
    [1, 2]
  );
});
