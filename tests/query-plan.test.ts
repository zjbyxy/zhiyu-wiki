import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../electron/library';
import { PassageIndex } from '../electron/passage-index';
import { dictionary, lexicalSearch, queryPlan } from '../electron/query-plan';
import { selectEvidence } from '../electron/evidence';
import { defaultRetrieval } from '../src/intelligence-types';
import { passages } from '../electron/chunking';

const options = { ...defaultRetrieval, wiki: false, sources: true };
const signal = new AbortController().signal;
function fixture(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-questions-'));
  const library = new Library(root, true);
  t.after(() => {
    library.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const index = new PassageIndex(library);
  return {
    write: (name: string, text: string) =>
      fs.writeFileSync(path.join(root, 'sources', name + '.txt'), text),
    sync: (retry = false) => index.sync(options, signal, () => {}, retry)
  };
}

test('术语按库覆盖，限制查询数，保留领域词和英文单词边界', () => {
  assert.deepEqual(queryPlan('请问 RAG 是什么？', 'rag = 项目红黄绿'), ['项目红黄绿']);
  assert.deepEqual(queryPlan('RAG'), ['检索增强生成', 'retrieval augmented generation']);
  assert.deepEqual(queryPlan('dragging'), []);
  assert.ok(queryPlan('dragging rag').includes('dragging 检索增强生成'));
  assert.deepEqual(queryPlan('疏散通道净宽'), ['疏散通道净宽度']);
  assert.equal(queryPlan('RAG 和 LLM 的区别').length, 3);
  assert.throws(() => dictionary('ab=cd\nＡＢ=ef'), /重复/);
  assert.throws(() => dictionary('xx=??'), /第 1 行/);
  assert.throws(() => dictionary('abc'.repeat(2100)), /6000/);
});

test('章节标题可找回跨页正文，条款变更后清除旧上下文，小数保留在正文', async (t) => {
  const raw =
    '第二章 归档策略\n2.1.1 校验输入\n3.5 m 样例\n2.1.2 备份方法\n第三章 导出\n3.1.1 文件格式';
  const chunks = [
    ...passages('book', 'book', 'hash', [
      { text: raw, location: '第 1 页' },
      { text: '下一页的附注', location: '第 2 页' }
    ])
  ];
  assert.equal(chunks.length, 6);
  assert.ok(chunks[1].text.includes('3.5 m'));
  assert.match(chunks[2].location, /第二章 归档策略 \/ 2.1.2/);
  assert.match(chunks[5].location, /第三章 导出 \/ 3.1.1/);
  assert.doesNotMatch(chunks[5].location, /归档/);
  const { write, sync } = fixture(t);
  write('01', raw);
  const corpus = await sync();
  const results = selectEvidence(corpus, '归档策略', corpus.rank('归档策略', 40), 5);
  assert.match(results.evidence[0].text, /校验输入|备份方法/);
  assert.ok(!results.evidence.some((row) => row.text.includes('导出')));
});

test('Markdown 续表保留列名，表后的正文不带列名，引用能精确回到原行', () => {
  const raw =
    '## 采购\r\n项目清单\r\n| 名称 | 库存 |\r\n| --- | ---: |\r\n' +
    '| 资料 | 33 |\r\n'.repeat(300) +
    '\r\n附注。';
  const parts = [...passages('wiki/表.md', '表', 'abc', [{ text: raw, location: '原文' }])];
  assert.ok(parts.filter((c) => c.location.includes('表头')).length > 1);
  for (const row of parts) {
    assert.ok(raw.startsWith(row.text, row.offset));
    if (row.text.includes('资料')) assert.match(row.location, /名称 .*库存/);
    if (row.text.includes('附注')) assert.doesNotMatch(row.location, /表头/);
  }
});

test('本地重试恢复失败的资料，复用未修改的正常文件', async (t) => {
  const { write, sync } = fixture(t);
  write('ok', '正常资料');
  write('bad', '');
  const before = await sync();
  assert.equal(before.failed, 1);
  assert.match(before.warnings.join(''), /bad.txt/);
  write('bad', '修复成功');
  const after = await sync(true);
  assert.equal(after.failed, 0);
  assert.equal(after.reused, 1);
  assert.equal(after.rank('修复', 5)[0].path, 'sources/bad.txt');
});

test('扩展不引入仅命中英文短语中一个常用单词的资料', async (t) => {
  const { write, sync } = fixture(t);
  write('other', 'model train, generation and retrieval');
  write('partial', '形象生成与检索方式');
  const corpus = await sync();
  assert.deepEqual(lexicalSearch(corpus, 'RAG', 40).rows, []);
  assert.deepEqual(lexicalSearch(corpus, 'LLM', 40).rows, []);
});

test('固定问法对照：使用相同索引和证据排序，仅切换本地术语扩展', async (t) => {
  const { write, sync } = fixture(t);
  const samples = [
    ['RAG 是什么？', '检索增强生成的原理与应用。'],
    ['帮我查一下 LLM', '大语言模型的训练方式。'],
    ['OCR 是什么？', '光学字符识别用来提取文字。'],
    ['向量模型', '嵌入模型把文本表示为浮点数组。'],
    ['agent', '智能体使用工具。'],
    ['context window', '上下文窗口决定输入容量。'],
    ['北极星', 'Polaris project plan.'],
    ['请问数据库备份怎么做？', '数据库备份和恢复步骤。'],
    ['帮我查一下疏散通道的净宽', '疏散通道的净宽，示例材料甲。'],
    ['疏散走道净宽度', '疏散走道净宽度，示例材料乙。'],
    ['项目验收流程', '项目验收流程和负责人。'],
    ['TCP-123', 'TCP-123 连接配置。']
  ];
  samples.forEach(([, body], i) => write(String(i), body));
  const corpus = await sync();
  let baseline = 0,
    expanded = 0;
  const missed: string[] = [];
  for (const [i, [q]] of samples.entries()) {
    const first = (rows: ReturnType<typeof corpus.rank>) =>
      selectEvidence(corpus, q, rows, 5).evidence[0]?.path === 'sources/' + i + '.txt';
    if (first(corpus.rank(q, 40))) baseline++;
    if (first(lexicalSearch(corpus, q, 40, '北极星=Polaris').rows)) expanded++;
    else missed.push(q);
  }
  console.log('Top1 对照', baseline, expanded, '共', samples.length);
  assert.deepEqual(missed, []);
  assert.ok(expanded > baseline);
  assert.equal(lexicalSearch(corpus, '北极星', 40).rows.length, 0);
  assert.equal(lexicalSearch(corpus, '完全无关的问题', 40).rows.length, 0);
});
