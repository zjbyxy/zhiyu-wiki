import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../electron/library';
import { Intelligence } from '../electron/intelligence';
import { defaultRetrieval } from '../src/intelligence-types';
import { PassageIndex } from '../electron/passage-index';
import { selectEvidence } from '../electron/evidence';
import { supportedChoices } from '../electron/clarification';

const cfg = { baseUrl: 'http://localhost:1234/v1', model: 'fixture', key: '', consent: true };
test('模型建议只显示真实存在的选项，重开后已移除场景不再引用', async () => {
  const lib = fixture();
  let calls = 0;
  const model = async () => {
    calls++;
    return JSON.stringify({
      answer: '你指哪种版本？',
      insufficient: true,
      choices: ['个人版', '专业版', '不存在的版本']
    });
  };
  let service = new Intelligence(lib, () => cfg, model);
  try {
    write(lib, 'sources/价格.txt', '个人版续费方案甲。专业版续费方案乙。');
    service.ask('续费方案');
    const first = await wait(service);
    assert.deepEqual(first.answers[0].choices, ['个人版', '专业版', '分场景比较']);
    service.dispose();
    service = new Intelligence(lib, () => cfg, model);
    write(lib, 'sources/价格.txt', '仅专业版续费方案乙。');
    service.ask('个人版', first.activeConversationId);
    const latest = (await wait(service)).answers[0];
    assert.equal(latest.refused, true);
    assert.equal(latest.evidence.length, 0);
    assert.equal(calls, 1);
  } finally {
    service.dispose();
    lib.close();
  }
});
const fixture = () => new Library(fs.mkdtempSync(path.join(os.tmpdir(), 'answer-flow-')), true);
const write = (lib: Library, file: string, text: string) =>
  fs.writeFileSync(path.join(lib.root, file), text);
async function wait(service: Intelligence) {
  while (service.busy) await new Promise((r) => setTimeout(r, 5));
  assert.equal(service.job?.status, 'completed', service.job?.error);
  return service.state();
}
test('宽泛提问先澄清，指定场景时合并原问题并重新读取变更，明确比较无需追问', async () => {
  const lib = fixture(),
    calls: any[] = [];
  const service = new Intelligence(
    lib,
    () => cfg,
    async (_cfg, _system, input) => {
      calls.push(JSON.parse(input));
      return JSON.stringify({ answer: '模拟回答 [1]', insufficient: false });
    }
  );
  try {
    write(lib, 'sources/test.txt', '办公楼疏散通道的净宽见示例甲。\n隧道疏散通道的净宽见示例乙。');
    write(lib, 'sources/other.txt', '帮我查一下项目进展。');
    service.ask('帮我查一下疏散通道的净宽');
    let state = await wait(service);
    assert.deepEqual(state.answers[0].choices, ['办公楼', '隧道', '分场景比较']);
    assert.equal(calls.length, 0);
    write(lib, 'sources/test.txt', '办公楼疏散通道的净宽见修订稿。');
    service.ask('第一个', state.activeConversationId);
    state = await wait(service);
    assert.equal(calls.length, 1);
    assert.match(calls[0].history[0].answer, /办公楼、隧道/);
    assert.match(calls[0].searchQuery, /办公楼.*疏散通道的净宽/);
    assert.match(calls[0].evidence[0].text, /修订稿/);
    assert.equal(state.answers[0].choices, undefined);
    write(lib, 'sources/test.txt', '住宅疏散通道的净宽见示例甲。隧道疏散通道的净宽见示例乙。');
    service.ask('分别列举不同场景的疏散通道的净宽');
    assert.equal((await wait(service)).answers[0].choices, undefined);
    assert.equal(calls.length, 2);
  } finally {
    service.dispose();
    lib.close();
  }
});
test('按编号回查原文件，不混入同号的其他资料或范围外的 Wiki，评测同样使用补查', async () => {
  const lib = fixture();
  const service = new Intelligence(
    lib,
    () => cfg,
    async () => JSON.stringify({ answer: '原文 [1]', insufficient: false })
  );
  try {
    write(lib, 'sources/手册.md', '# 雨水排放\n详见第 2.3.4 条。\n# 技术说明\n2.3.4 采用方案甲。');
    write(lib, 'sources/另一份.md', '# 其他\n2.3.4 采用方案乙。');
    write(lib, 'wiki/手册.md', '# 雨水排放\n2.3.4 采用方案丙。');
    service.configure({ ...defaultRetrieval, wiki: false, topK: 2 });
    service.ask('雨水排放');
    const answer = (await wait(service)).answers[0];
    assert.deepEqual(answer.retrieval?.references, ['2.3.4']);
    assert.match(answer.evidence[0].text, /方案甲/);
    assert.deepEqual(
      answer.evidence.map((e) => e.id),
      [1, 2]
    );
    assert.ok(answer.evidence.every((e) => e.path === 'sources/手册.md'));
    service.saveCases([{ question: '雨水排放', expectedPaths: ['sources/手册.md'] }]);
    service.evaluate('retrieval');
    assert.deepEqual((await wait(service)).reports[0].rows[0].retrieval?.references, ['2.3.4']);
  } finally {
    service.dispose();
    lib.close();
  }
});
test('追踪 Wiki 双链、补全截断段落，不越过下一章节，合并重复候选', async () => {
  const lib = fixture();
  try {
    write(lib, 'wiki/index.md', '# 目录\n相关政策详见 [[concepts/返修]]');
    write(lib, 'wiki/concepts/返修.md', '# 返修\n请带上购买凭证。');
    write(lib, 'sources/记录.txt', '蓝牙连接' + '好'.repeat(1396) + '请长按配对键。');
    write(lib, 'sources/副本.txt', '蓝牙连接' + '好'.repeat(1396) + '请长按配对键。');
    write(
      lib,
      'sources/对照.md',
      '# 办公楼操作说明\n详见第 2.3.4 条。\n# 隧道\n2.3.4 此条仅供隧道使用。'
    );
    const corpus = await new PassageIndex(lib).sync(
      defaultRetrieval,
      new AbortController().signal,
      () => {}
    );
    const main = corpus.rank('办公楼', 10);
    const narrowed = selectEvidence(corpus, '办公楼', main, 4, {
      selected: '办公楼',
      others: ['隧道']
    });
    assert.equal(narrowed.evidence.length, 1);
    assert.doesNotMatch(narrowed.evidence[0].text, /隧道/);
    const fetch = (q: string) => selectEvidence(corpus, q, corpus.rank(q, 20), 4);
    assert.match(fetch('相关政策').evidence[0].text, /购买凭证/);
    const result = fetch('蓝牙连接');
    assert.equal(result.neighbors, 1);
    assert.equal(result.evidence.length, 2);
    assert.match(result.evidence[1].text, /配对键/);
    assert.deepEqual(
      supportedChoices('选哪一种', result.evidence, ['蓝牙连接', '蓝牙连接', '无关选项', '配对键']),
      ['蓝牙连接', '配对键']
    );
  } finally {
    lib.close();
  }
});
