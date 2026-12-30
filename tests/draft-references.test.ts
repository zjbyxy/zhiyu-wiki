import test from 'node:test';
import assert from 'node:assert/strict';
import { lineMap, localDate, stampDraft, verifyDraftLines } from '../electron/draft-references';

test('生成日期使用本地日历，仅替换草稿头部顶层 updated', () => {
  const date = localDate(new Date(2026, 11, 19, 0, 1));
  assert.equal(date, '2026-12-19');
  const body =
    '---\r\nupdated: "2026-05-07" # 保留\r\nmeta:\r\n  updated: 2025-01-01\r\n---\r\n# 正文\r\nupdated: 其他';
  assert.equal(stampDraft(body, date), body.replace('"2026-05-07"', date));
  assert.equal(stampDraft('# 示例\n' + body, date), '# 示例\n' + body);
  assert.equal(stampDraft('---\nupdated: 2026-05-07\n---', date), '---\nupdated: 2026-12-19\n---');
});

test('原文第 2 行为空时仅保留来源并明确提示，保留有效单行和范围', () => {
  const source = 'sources/青梧书房借阅规则.md';
  const map = lineMap({
    path: source,
    warnings: [],
    blocks: [
      {
        text: '# 青梧书房\n\n普通读者 7 本，借期 23 天。\n',
        location: '第 1–3 行',
        locator: { startLine: 1, endLine: 3 }
      }
    ]
  });
  const issues = new Set<string>();
  const check = (s: string) => verifyDraftLines(s, source, map, issues);
  for (const item of ['第 3 行', '第 1–3 行', '第2至3行']) {
    const text = source + ' · ' + item;
    assert.equal(check(text), text);
  }
  assert.equal(issues.size, 0);
  assert.equal(check('（' + source + ' · 第 2 行）'), '（' + source + '）');
  assert.equal(check('[[' + source + ']]：第 4 行'), '[[' + source + ']]');
  assert.equal(check(source + ' · 第 0–2 行'), source);
  assert.equal(issues.size, 3);
  assert.equal(check('其他文件.md · 第 2 行'), '其他文件.md · 第 2 行');
});
