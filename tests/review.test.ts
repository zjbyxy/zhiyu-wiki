import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectReview, pageSources } from '../src/review-model';
import { exampleTask, examplePages } from '../src/review-example';
import { linksOf, wikiTargets } from '../src/wiki-links';

test('逐页来源兼容旧草稿，只认任务中的完整路径', () => {
  const c = { ...exampleTask.changes[1] };
  const task = { ...exampleTask, sources: [...exampleTask.sources, 'raw/读书会记录.md'] };
  c.after = '[[raw/读书会记录.md]]\n' + c.after + '\n- [[sources/其他文件.md]]';
  delete c.sources;
  assert.deepEqual(pageSources(c, task), [task.sources[0]]);
  c.after = '[[raw/读书会记录.md]]';
  assert.deepEqual(pageSources(c, task), []);
  c.sources = ['untrusted.txt', task.sources[0], task.sources[0]];
  assert.deepEqual(pageSources(c, task), [task.sources[0]]);
  const check = inspectReview([c], examplePages, task)[0];
  assert.ok(check.notes.some((n) => n.includes('双链')));
});

test('排除新页面后指向依赖页，恢复或手改链接后清除阻塞，排除更新不伤原页', () => {
  const task = structuredClone(exampleTask),
    changes = task.changes;
  const inspect = () => inspectReview(changes, examplePages, task);
  changes[1].accepted = false;
  assert.equal(inspect()[0].issues[0].target, 1);
  changes[1].accepted = true;
  assert.equal(inspect()[0].issues.length, 0);
  changes[1].accepted = false;
  changes[0].after = changes[0].after.replace('concepts/卡片笔记', '卡片笔记法#标题|别名');
  assert.equal(inspect()[0].issues.length, 0);
  changes[1].accepted = true;
  changes[0].accepted = false;
  assert.equal(inspect()[1].issues.length, 0);
});

test('同名双链和完整路径按保存校验规则解析', () => {
  const resolve = wikiTargets(['wiki/concepts/术语.md', 'wiki/entities/术语.md']);
  assert.equal(resolve('术语').length, 2);
  for (const name of ['wiki/concepts/术语', 'concepts/术语.md', 'wiki/concepts/术语.md'])
    assert.deepEqual(resolve(name), ['wiki/concepts/术语.md']);
  assert.deepEqual(linksOf('[[术语#位置|别名]]和[[concepts/术语.md]]'), [
    '术语',
    'concepts/术语.md'
  ]);
});

test('近似、同名与观点差异仅提示核对，不合并也不修改草稿', () => {
  const before = structuredClone(exampleTask);
  const results = inspectReview(exampleTask.changes, examplePages, exampleTask);
  assert.equal(results[0].attention, true);
  assert.equal(results[1].peers[0].path, examplePages[1].path);
  assert.equal(results[1].peers[0].exact, false);
  assert.ok(results.every((x) => !x.issues.length));
  const same = inspectReview(
    exampleTask.changes,
    [...examplePages, { ...examplePages[0], path: 'wiki/entities/卡片笔记.md' }],
    exampleTask
  );
  assert.equal(same[1].peers[0].exact, true);
  assert.deepEqual(before, exampleTask);
});

test('生成后旧页被外部修改、移走、新页同路径被占用和空正文都暂停保存', () => {
  const modified = examplePages.map((p) => ({ ...p, hash: 'changed' }));
  const check = inspectReview(
    exampleTask.changes,
    [...modified, { ...modified[0], path: exampleTask.changes[1].path }],
    exampleTask
  );
  assert.ok(check[0].issues.length && check[1].issues.length);
  assert.ok(inspectReview(exampleTask.changes, [], exampleTask)[0].issues.length);
  const empty = { ...exampleTask.changes[2], after: '   ' };
  assert.match(inspectReview([empty], examplePages, exampleTask)[0].issues[0].message, /为空/);
});
