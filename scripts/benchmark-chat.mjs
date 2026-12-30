// Deterministic mixed library. No credentials, network or personal files.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
const outfile = path.resolve('.test-build/bench-chat.mjs');
await build({
  stdin: {
    contents:
      'export {Library} from "./electron/library";export {Intelligence} from "./electron/intelligence"',
    resolveDir: process.cwd()
  },
  platform: 'node',
  format: 'esm',
  packages: 'external',
  bundle: true,
  outfile
});
const { Library, Intelligence } = await import(pathToFileURL(outfile).href);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-wiki-chat-'));
const lib = new Library(root, true);
const ai = new Intelligence(
  lib,
  () => ({ consent: true, model: 'fixture' }),
  async () => JSON.stringify({ answer: '模拟 [1]', insufficient: false })
);
const median = (arr) => arr.sort((a, b) => a - b)[Math.floor(arr.length / 2)];
try {
  const themes = [
    '向量检索与关键词检索模型面试题',
    '阅览室资料借阅规则和开放时间',
    '园艺手册的盆栽管理与记录',
    '模拟疏散通道与安全出口的图纸目录'
  ];
  for (let i = 0; i < 1200; i++) {
    const body = Array.from(
      { length: 25 },
      (_, j) =>
        '# 记录 ' +
        i +
        '-' +
        j +
        '\n' +
        themes[i % 4] +
        '。' +
        '每周记录状态和整理归档。'.repeat(15)
    );
    fs.writeFileSync(path.join(root, 'sources', i + '.md'), body.join('\n'));
  }
  const fixtures = [
    [
      '青梧书房',
      '青梧书房阅览室的借阅规则和开放时间详见橙色登记卡。',
      '青梧书房阅览室的开放时间是什么？'
    ],
    ['青梧书房活动', '青梧书房预约音乐会在周五。', '青梧书房预约音乐会'],
    ['青梧书房系统', '向量检索模型使用蓝色索引。', '青梧书房系统的向量检索模型'],
    ['物料记录', '档案号 ZX-7429，借阅登记表。', 'ZX-7429'],
    ['建筑目录', '模拟建筑图纸标识为云桐，疏散通道净宽在归档第七册。', '云桐疏散通道净宽']
  ];
  for (const [name, text] of fixtures)
    fs.writeFileSync(path.join(root, 'sources', name + '.md'), text);
  ai.configure({
    mode: 'always',
    wiki: false,
    sources: true,
    topK: 6,
    ocr: false,
    engine: 'keyword'
  });
  ai.startBackground();
  ai.buildLocal();
  const finish = async () => {
    while (ai.busy) await new Promise((r) => setTimeout(r, 5));
    assert.equal(ai.job.status, 'completed', ai.job.error);
  };
  await finish();
  let hits = 0;
  for (const [name, , q] of fixtures) {
    const samples = [];
    let answer;
    for (let i = 0; i < 3; i++) {
      ai.ask(q);
      await finish();
      answer = ai.state().answers[0];
      samples.push(answer.timings.retrieve);
    }
    const top = answer.evidence[0]?.path;
    if (top === 'sources/' + name + '.md') hits++;
    console.log(
      q,
      'first ms',
      samples[0],
      'median ms',
      median(samples),
      'first',
      top,
      'passages',
      answer.evidence.length,
      'warm',
      answer.timings.warm
    );
  }
  const insert = lib.db.prepare('INSERT INTO intelligence_records VALUES(?,?,?,?)');
  const add = lib.db.prepare('INSERT INTO chat_conversations VALUES(?,?,?,?)');
  lib.db.exec('BEGIN');
  for (let i = 0; i < 80; i++) {
    const id = 'test-' + i;
    add.run(id, id, '', '');
    for (let j = 0; j < 5; j++)
      insert.run(
        id + '-' + j,
        'answer',
        JSON.stringify({ conversationId: id, answer: '历史资料'.repeat(1600) }),
        ''
      );
  }
  lib.db.exec('COMMIT');
  const times = Array.from({ length: 5 }, () => {
    const t = performance.now();
    ai.state();
    return Math.round(performance.now() - t);
  });
  console.log('state median ms', median(times), 'top1', hits + '/' + fixtures.length);
  if (process.argv.includes('--check')) assert.equal(hits, fixtures.length);
} finally {
  ai.dispose();
  lib.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
