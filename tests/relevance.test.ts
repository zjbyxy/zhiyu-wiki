import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { PassageIndex } from '../electron/passage-index';
import { Library } from '../electron/library';
import { Intelligence } from '../electron/intelligence';
import { defaultRetrieval } from '../src/intelligence-types';
import { terms, lookupText } from '../electron/retrieval';
import { buildingTopic } from '../electron/relevance';

const config = { baseUrl: 'http://localhost:12345/v1', model: 'fixture', key: '', consent: true };
const question = '帮我查一下公建的疏散距离';
const subject = '公建的疏散距离';
const noise = '分场景比较：帮我查一下最近的工具。AI 面试题，如何比较适用场景？向量距离、安全设置。';
const reply = JSON.stringify({ answer: '仅测试片段 [1]', insufficient: false });

function fixture(t: test.TestContext) {
  const lib = new Library(fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-relevance-')), true);
  const write = (file: string, body: string) => {
    const target = path.join(lib.root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
  };
  t.after(() => {
    lib.close();
    fs.rmSync(lib.root, { recursive: true, force: true });
  });
  return { lib, write };
}
async function finish(service: Intelligence) {
  for (let i = 0; i < 300 && service.busy; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(service.job?.status, 'completed', service.job?.error);
  return service.state();
}

test('comparison wrappers never become search terms, including old stored queries', () => {
  for (const query of [
    '分场景比较：' + question,
    '分场景比较: ' + question,
    '请分别列举不同场景的' + subject
  ]) {
    assert.equal(lookupText(query), subject);
    assert.deepEqual(terms(query), terms(subject));
  }
  assert.ok(terms('场景比较算法').includes('场景'));
  assert.equal(lookupText('查一下 TCP-123'), 'TCP-123');
  assert.equal(buildingTopic('如何配置 Windows 防火墙端口规则'), undefined);
});

test('the comparison button keeps the question, avoids a clarification loop and excludes interview examples', async (t) => {
  const { lib, write } = fixture(t);
  write('raw/面试题/工具.md', noise + '\n示例提问：' + question + '？');
  write('sources/无关.txt', noise);
  write('sources/手册.txt', '公共建筑的疏散距离分为甲区域和乙区域。');
  const requests: any[] = [];
  const s = new Intelligence(
    lib,
    () => config,
    async (_cfg, system, data) => {
      requests.push({ system, ...JSON.parse(data) });
      return requests.length === 1
        ? JSON.stringify({ answer: '需要确认', insufficient: true, choices: ['甲区域', '乙区域'] })
        : reply;
    }
  );
  try {
    s.ask(question);
    const first = await finish(s);
    assert.deepEqual(first.answers[0].choices, ['甲区域', '乙区域', '分场景比较']);
    s.ask('分场景比较', first.activeConversationId);
    const compared = (await finish(s)).answers[0];
    assert.equal(compared.searchQuery, subject);
    assert.equal(compared.choices, undefined);
    assert.deepEqual(compared.retrieval?.topic, ['疏散']);
    assert.equal(requests.length, 2);
    assert.match(requests[1].system, /分场景对比/);
    for (const req of requests)
      assert.deepEqual(
        req.evidence.map((r: any) => r.path),
        ['sources/手册.txt']
      );
    assert.deepEqual(compared.citations, [1]);
  } finally {
    s.dispose();
  }
});

test('neither preview, fusion, linked pages nor retrieval evaluation reintroduce out-of-topic hits', async (t) => {
  const { lib, write } = fixture(t);
  write('wiki/concepts/入口.md', '# 疏散距离\n疏散距离资料见 [[concepts/技术面试]]。');
  write('wiki/concepts/技术面试.md', '# 面试题\n' + noise);
  write('sources/陌生文件.txt', noise);
  write('sources/普通资料.txt', '公建的疏散距离测试数据。');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let wait = false;
  const queries: string[] = [];
  const s = new Intelligence(
    lib,
    () => config,
    async () => reply,
    () => ({ ...config, dimensions: 2, testedAt: 'ok' }),
    async (_cfg, input) => {
      if (wait) {
        queries.push(...input);
        await gate;
      }
      // Adversarial vectors make every document an equally good match.
      return input.map(() => [1, 0]);
    }
  );
  try {
    s.configure({ ...defaultRetrieval, engine: 'hybrid' });
    s.buildVectors();
    await finish(s);
    wait = true;
    s.ask('分场景比较：' + question);
    const preview = () => s.preview(s.job!.id, 0, false);
    for (let i = 0; i < 300 && !preview()?.provisional; i++)
      await new Promise((r) => setTimeout(r, 10));
    const paths = ['sources/普通资料.txt', 'wiki/concepts/入口.md'];
    assert.equal(preview()?.provisional, true);
    assert.deepEqual(
      preview()
        ?.evidence?.map((e) => e.path)
        .sort(),
      paths
    );
    release();
    const answer = (await finish(s)).answers[0];
    assert.deepEqual(queries, [subject]);
    assert.deepEqual(answer.evidence.map((e) => e.path).sort(), paths);
    assert.equal(answer.retrieval?.used, 'hybrid');
    assert.ok(answer.evidence.every((e) => e.matchedBy === 'both'));
    s.saveCases([{ question, expectedPaths: paths }]);
    s.evaluate('retrieval');
    assert.deepEqual((await finish(s)).reports[0].rows[0].paths.sort(), paths);
  } finally {
    release();
    s.dispose();
  }
});

test('unsupported questions do not fill Top-K with incidental hits; AI and mixed searches still work', async (t) => {
  const { lib, write } = fixture(t);
  write('sources/面试题.txt', noise + ' RAG 检索流程。');
  const s = new Intelligence(
    lib,
    () => config,
    async () => reply
  );
  try {
    for (const q of [
      question,
      '查一下安全出口可以穿越封闭楼梯间吗',
      '住宅楼梯应该如何设置',
      '消防电梯设置情况'
    ]) {
      s.ask(q);
      const answer = (await finish(s)).answers[0];
      assert.equal(answer.refused, true, q);
      assert.equal(answer.evidence.length, 0, q);
    }
    write('sources/乙.txt', '公共建筑的疏散距离测试片段。');
    s.ask('AI 面试题有哪些？');
    assert.equal((await finish(s)).answers[0].evidence[0].path, 'sources/面试题.txt');
    s.ask('怎样用 RAG 查公建的疏散距离？');
    assert.deepEqual((await finish(s)).answers[0].evidence.map((e) => e.path).sort(), [
      'sources/乙.txt',
      'sources/面试题.txt'
    ]);
  } finally {
    s.dispose();
  }
});

test('document headings, codes, custom synonyms and same-document references remain usable', async (t) => {
  const { lib, write } = fixture(t);
  const row = {
    title: '普通文件',
    path: 'sources/test.md',
    hash: 'test',
    location: '第 6 页 · 疏散距离',
    text: '甲类测试。'
  };
  assert.ok(buildingTopic(question)?.accepts(row));
  assert.ok(buildingTopic('GB 55037-2022 第 7.1.4 条')?.accepts({ ...row, title: 'GB55037-2022' }));
  assert.equal(
    buildingTopic('GB 55037-2022 第 7.1.4 条')?.accepts({
      ...row,
      title: 'GB55038-2022',
      text: '7.1.4 测试'
    }),
    false
  );
  assert.ok(buildingTopic('安全出口', '安全出口=甲类测试')?.accepts(row));
  write('sources/GB 55037-2022.md', '测试条文甲。');
  write('sources/GB55038-2022.md', '测试条文乙。');
  write('sources/手册.md', '# 疏散距离\n详见第 2.3.4 条。\n# 其他\n2.3.4 示例正文。');
  const s = new Intelligence(
    lib,
    () => config,
    async () => reply
  );
  try {
    s.ask(question);
    const answer = (await finish(s)).answers[0];
    assert.deepEqual(answer.retrieval?.references, ['2.3.4']);
    assert.match(answer.evidence[0].text, /示例正文/);
    s.ask('GB55037');
    assert.deepEqual(
      (await finish(s)).answers[0].evidence.map((e) => e.path),
      ['sources/GB 55037-2022.md']
    );
    s.ask('GB 55038');
    assert.deepEqual(
      (await finish(s)).answers[0].evidence.map((e) => e.path),
      ['sources/GB55038-2022.md']
    );
  } finally {
    s.dispose();
  }
});

test('口语改写在本地联合检索，旧检索被重复提问挤掉的正文仍能召回', async (t) => {
  const { lib, write } = fixture(t);
  const q = '请问办公楼的楼梯至少要留多宽？';
  write(
    'raw/AI面试题/模拟.md',
    Array.from(
      { length: 280 },
      (_, i) => '### 示例提问 ' + i + '\n' + q + ' GB99123 第7.1.4条。'
    ).join('\n')
  );
  write('sources/正文.md', '### 7.1.4\n办公建筑内的梯段净宽度见测试甲。');
  write('sources/错项.txt', '办公楼的楼梯净高度见测试乙。');
  const corpus = await new PassageIndex(lib).sync(
    defaultRetrieval,
    new AbortController().signal,
    () => {}
  );
  assert.ok(!corpus.rank(q, 80).some((e) => e.path === 'sources/正文.md'));
  const calls: any[] = [];
  const s = new Intelligence(
    lib,
    () => config,
    async (_cfg, _system, data) => {
      calls.push(JSON.parse(data));
      return reply;
    }
  );
  try {
    s.ask(q);
    const answer = (await finish(s)).answers[0];
    assert.equal(answer.retrieval?.jointHits, 1);
    assert.deepEqual(
      answer.evidence.map((e) => e.path),
      ['sources/正文.md']
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].question, q);
    assert.equal(calls[0].searchQuery, q);
    s.saveCases([{ question: q, expectedPaths: ['sources/正文.md'] }]);
    s.evaluate('retrieval');
    assert.equal((await finish(s)).reports[0].rows[0].recall, 1);
    assert.equal(calls.length, 1);
  } finally {
    s.dispose();
  }
});

test('按语义区分距离、宽度、高度、数量和通行关系，保留用户措辞', async (t) => {
  const { lib, write } = fixture(t);
  const samples = [
    ['两个安全出口至少要隔多远', '安全出口之间的距离见甲。'],
    ['消防车通道一般得留几米宽', '消防车道的净宽度见乙。'],
    ['消防车道要留多高', '消防车道的净高度见丙。'],
    ['住宅要设几个安全出口', '住宅的安全出口数量见丁。'],
    ['安全出口能穿过封闭楼梯间吗', '封闭楼梯间与安全出口的关系见戊。']
  ];
  samples.forEach(([, body], i) => write('sources/' + i + '.txt', body));
  const s = new Intelligence(
    lib,
    () => config,
    async () => reply
  );
  try {
    for (const [i, [q]] of samples.entries()) {
      s.ask(q);
      const answer = (await finish(s)).answers[0];
      assert.ok(answer.retrieval?.jointHits, q);
      assert.equal(answer.evidence[0]?.path, 'sources/' + i + '.txt', q);
      assert.equal(answer.searchQuery, q);
    }
    assert.equal(buildingTopic('用 RAG 查消防车道要留多宽'), undefined);
    assert.equal(buildingTopic('GB99123 消防车道要留多宽')?.intent, undefined);
    assert.equal(buildingTopic('网络带宽要多宽'), undefined);
  } finally {
    s.dispose();
  }
});

test('宽度口语问法能触发场景选择，范围切换和混合检索不会放回错误尺寸和面试示例', async (t) => {
  const { lib, write } = fixture(t);
  write('sources/情境.txt', '办公楼疏散通道的净宽见甲。隧道疏散通道的净宽度见乙。');
  write('wiki/AI面试题.md', '# 疏散通道要留多宽\n示例问题。GB99123 第7.1.4条。');
  write('wiki/错误尺寸.md', '# 疏散通道\n疏散通道的净高度见丙。');
  const calls: string[] = [];
  const s = new Intelligence(
    lib,
    () => config,
    async (_cfg, _system, data) => {
      calls.push(data);
      return reply;
    },
    () => ({ ...config, dimensions: 2, testedAt: 'ok' }),
    async (_cfg, input) => input.map(() => [1, 0])
  );
  try {
    s.configure({ ...defaultRetrieval, engine: 'hybrid' });
    s.buildVectors();
    await finish(s);
    const q = '疏散通道至少要留多宽？';
    s.ask(q);
    const state = await finish(s),
      answer = state.answers[0];
    assert.deepEqual(answer.choices, ['办公楼', '隧道', '分场景比较']);
    assert.deepEqual(
      answer.evidence.map((e) => e.path),
      ['sources/情境.txt']
    );
    assert.equal(calls.length, 0);
    s.ask('隧道', state.activeConversationId);
    assert.equal((await finish(s)).answers[0].refused, false);
    assert.equal(calls.length, 1);
    s.configure({ ...defaultRetrieval, sources: false });
    s.ask(q);
    assert.equal((await finish(s)).answers[0].refused, true);
    assert.equal(calls.length, 1);
  } finally {
    s.dispose();
  }
});

test('口语提问剥离请求词且保留否定、条件和档案编号', () => {
  for (const prefix of [
    '麻烦你帮我看看',
    '我想请教一下，',
    '能不能帮我找一下',
    '请问一下，能给我讲讲'
  ]) {
    assert.equal(lookupText(prefix + '访客不能导出的记录有哪些？'), '访客不能导出的记录有哪些？');
  }
  assert.deepEqual(terms('帮忙查查青梧是啥意思？'), terms('青梧'));
  assert.equal(lookupText('想咨询一下，ZX-7429'), 'ZX-7429');
  assert.equal(lookupText('查询'), '查询');
});

test('概述检索在原文拥挤时补回相关 Wiki，不新增向量请求，不越过检索范围', async (t) => {
  const { lib, write } = fixture(t);
  const target = 'wiki/concepts/蓝莓管理.md';
  write(
    target,
    '# 蓝莓管理\n蓝莓种植应结合光照和水分管理，春季可以记录温度、土壤酸度并观察植株生长。'
  );
  write(
    'wiki/concepts/诗歌.md',
    '# 诗歌\n古典诗词常用意象和对仗表达情绪，学习时可对照不同体裁的区别。'
  );
  for (let i = 0; i < 50; i++)
    write(
      'sources/记录' + i + '.txt',
      '蓝莓 种植 水分 光照 管理 流程 养护 日常 记录 实验样本' + i + '。'
    );
  const calls: string[] = [];
  const service = new Intelligence(
    lib,
    () => config,
    async () => reply,
    () => ({ ...config, testedAt: 'ok', dimensions: 2 }),
    async (_, input) => {
      calls.push(...input);
      return input.map((v) => (v.includes('蓝莓管理') ? [0.88, 0.47] : [1, 0]));
    }
  );
  try {
    service.configure({ ...defaultRetrieval, engine: 'hybrid', topK: 8 });
    service.buildVectors();
    await finish(service);
    calls.length = 0;
    const question = '我想问一下，蓝莓日常养护怎么安排，种植时光照和水分怎么管理？';
    service.saveCases([{ question, expectedPaths: [target] }]);
    const run = async () => {
      service.evaluate('retrieval');
      return (await finish(service)).reports[0].rows[0];
    };
    const row = await run();
    assert.equal(row.retrieval?.used, 'hybrid');
    assert.deepEqual(calls, [lookupText(question)]);
    assert.ok(row.paths.includes(target));
    assert.ok(row.paths.some((p) => p.startsWith('sources/')));
    assert.ok(!row.paths.includes('wiki/concepts/诗歌.md'));
    service.configure({ ...defaultRetrieval, wiki: false, engine: 'hybrid', topK: 8 });
    assert.ok((await run()).paths.every((p) => p.startsWith('sources/')));
  } finally {
    service.dispose();
  }
});
