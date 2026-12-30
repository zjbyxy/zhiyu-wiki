import test from 'node:test';
import assert from 'node:assert/strict';
import { diversify, overviewMatches, passageFit, wantsOverview } from '../electron/overview';
import type { Evidence } from '../src/intelligence-types';

const query = '怎样给果园的苹果和梨树安排冬季修剪？';
const note: Evidence = {
  id: 1,
  title: '果园修剪',
  location: '正文',
  path: 'wiki/concepts/果园.md',
  score: 0.78,
  text: '冬季修剪果园里的苹果和梨树要根据树龄及长势决定力度。',
  hash: 'demo'
};

test('概述补充排除精确查证、低相似度、空标题、链接清单和离题段落', () => {
  assert.ok(wantsOverview(query));
  for (const q of [
    '楼梯净宽是多少',
    '哪个笔记里有 GB 99123 第 2.1.1 条',
    '是否允许这样做',
    '查一下原文怎么写的'
  ])
    assert.ok(!wantsOverview(q), q);
  const select = (change: Partial<Evidence>) =>
    overviewMatches(query, [{ ...note, ...change }], 0.85, 8);
  assert.equal(select({}).length, 1);
  for (const change of [
    { score: 0.4 },
    { text: '# 果园' },
    { text: '[[果园]]\n[[冬季修剪]]' },
    { path: 'wiki/log.md' },
    { title: '图书馆', text: '城市中心的图书馆可以借阅图书，也可以预约活动室或归还期刊。' }
  ]) {
    assert.equal(select(change).length, 0);
  }
  assert.equal(overviewMatches(query, [note, { ...note, score: 0.7 }], 0.85, 8).length, 1);
});

test('同句命中优先，重复来源允许让位，只有单份来源时保留上下文', () => {
  const score = passageFit(query);
  assert.ok(score(note) > score({ ...note, text: '果园。苹果。梨树。冬季。修剪。' }));
  const rows = [3, 2, 1.5].map((score, i) => ({ score, row: { ...note, offset: i } }));
  const other = { score: 1.35, row: { ...note, path: 'sources/管理.md' } };
  assert.equal(diversify([...rows, other])[2].row.path, other.row.path);
  assert.equal(diversify(rows).length, 3);
});
