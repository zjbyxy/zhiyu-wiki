import { _electron as electron } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

const project = process.cwd(),
  packaged = process.argv.includes('--packaged');
const work = path.resolve(project, '.test-build/work/graph-' + Date.now()),
  root = path.join(work, '动态图谱测试库');
const groups = ['concepts', 'syntheses', 'entities', 'summaries'];
const titles = [
  '大模型基础',
  '知识库架构',
  'Agent 核心原理',
  '检索增强生成',
  '上下文工程',
  '图谱检索',
  '工具调用',
  '来源追溯',
  '知识整理',
  '文档解析',
  '推理部署',
  '模型评估',
  '长期记忆',
  '提示词设计',
  '知识索引',
  '主题综述',
  '语义检索',
  '工作流程',
  '孤立词条'
];
const files = titles.map((title, i) => `wiki/${groups[i % 4]}/${title}.md`);
const originals = new Map();
for (let i = 0; i < files.length; i++) {
  const links =
    i === 18
      ? []
      : [files[(i + 1) % 18], files[(i + 4) % 18], ...(i === 0 ? ['sources/原始笔记.txt'] : [])];
  const content = `# ${titles[i]}\n\n这是本地交互测试资料。\n\n${links.map((f) => `[[${f}]]`).join('\n')}`;
  await fs.mkdir(path.dirname(path.join(root, files[i])), { recursive: true });
  await fs.writeFile(path.join(root, files[i]), content);
  originals.set(files[i], content);
}
await fs.mkdir(path.join(root, 'sources'));
await fs.writeFile(path.join(root, 'sources/原始笔记.txt'), '本地原始资料');
await fs.mkdir('test-results', { recursive: true });
const application = await electron.launch({
  ...(packaged
    ? {
        executablePath: path.join(
          project,
          JSON.parse(await fs.readFile('package.json', 'utf8')).build.directories.output +
            '/win-unpacked/LLM Wiki.exe'
        ),
        args: []
      }
    : { args: [project] }),
  env: { ...process.env, LLMWIKI_USER_DATA: path.join(work, 'profile'), LLMWIKI_HEADLESS: '1' },
  timeout: 60000
});
const checks = [],
  errors = [];
try {
  const page = await application.firstWindow();
  page.setDefaultTimeout(20000);
  page.on('pageerror', (e) => errors.push(e.message));
  await application.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.show();
    w.focus();
  });
  await application.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, root);
  await page.getByRole('button', { name: '打开已有知识库', exact: true }).click();
  const nav = page.getByRole('navigation', { name: '主导航' });
  await nav.getByRole('button', { name: '知识图谱', exact: true }).click();
  const nodes = page.locator('.living-node'),
    svg = page.locator('.living-canvas'),
    world = page.locator('.graph-world');
  await nodes.first().waitFor();
  assert.equal(await nodes.count(), 19);
  const node = page.locator('[data-node-id="' + files[0] + '"]');
  const transforms = () => nodes.evaluateAll((els) => els.map((e) => e.getAttribute('transform')));
  const start = await transforms();
  await page.waitForTimeout(700);
  assert.notDeepEqual(await transforms(), start);
  checks.push('节点持续轻微运动');
  await page.getByRole('button', { name: '暂停律动', exact: true }).click();
  await page.getByRole('button', { name: '继续律动', exact: true }).waitFor();
  const stopped = await transforms();
  await page.evaluate(() => window.wiki.invoke('library.refresh'));
  await page.waitForTimeout(2600); // Cross the renderer's two-second revision poll.
  assert.deepEqual(await transforms(), stopped);
  checks.push('暂停后刷新知识库仍保留节点位置');
  const body = node.locator('.node-body'),
    box = await body.boundingBox(),
    old = await node.getAttribute('transform');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 90, box.y + box.height / 2 + 55, { steps: 12 });
  await page.mouse.up();
  assert.notEqual(await node.getAttribute('transform'), old);
  assert.equal(await page.locator('.graph-inspector').count(), 0);
  checks.push('拖动节点不误触阅读');
  await page.getByRole('button', { name: '继续律动', exact: true }).click();
  const afterDrag = await transforms();
  await page.waitForTimeout(500);
  assert.notDeepEqual(await transforms(), afterDrag);
  await page.getByRole('button', { name: '暂停律动', exact: true }).click();
  const camera = await world.getAttribute('transform'),
    area = await svg.boundingBox();
  await page.mouse.move(area.x + 15, area.y + 30);
  await page.mouse.down();
  await page.mouse.move(area.x + 85, area.y + 65, { steps: 8 });
  await page.mouse.up();
  assert.notEqual(await world.getAttribute('transform'), camera);
  checks.push('空白拖动平移');
  const beforeZoom = await world.getAttribute('transform');
  await page.mouse.wheel(0, -150);
  await page.waitForTimeout(150);
  assert.notEqual(await world.getAttribute('transform'), beforeZoom);
  checks.push('滚轮缩放');
  await page.getByRole('button', { name: '重置视图', exact: true }).click();
  await page.getByRole('switch', { name: /显示孤立节点/ }).uncheck();
  assert.equal(await nodes.count(), 18);
  await page.getByRole('switch', { name: /显示孤立节点/ }).check();
  checks.push('孤立节点过滤');
  await page.getByLabel('筛选图谱').fill('大模型基础');
  await page.getByLabel('筛选图谱').press('Enter');
  await page.getByRole('region', { name: '节点详情' }).waitFor();
  assert.equal(await node.getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: '关闭节点详情', exact: true }).click();
  await page.getByRole('button', { name: '重置视图', exact: true }).click();
  checks.push('搜索聚焦与节点详情');
  await page.getByRole('button', { name: '含原始资料', exact: true }).click();
  assert.equal(await nodes.count(), 20);
  await page.getByRole('button', { name: '仅 Wiki', exact: true }).click();
  checks.push('真实来源节点');
  await page.mouse.move(10, 10);
  if (!packaged) await page.screenshot({ path: 'test-results/living-graph-structure.png' });
  await page.getByRole('button', { name: '聚类视图', exact: true }).click();
  assert.ok((await page.locator('.cluster-backdrop').count()) > 1);
  if (!packaged) await page.screenshot({ path: 'test-results/living-graph-cluster.png' });
  await page.getByRole('button', { name: '结构视图', exact: true }).click();
  await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1040, 720)
  );
  await page.waitForTimeout(200);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  assert.ok((await svg.boundingBox()).height > 200);
  if (!packaged) await page.screenshot({ path: 'test-results/living-graph-compact.png' });
  checks.push('小窗口布局');
  // Use the visible circle center for a real double-click, including after resizing.
  const target = await body.boundingBox();
  await page.mouse.dblclick(target.x + target.width / 2, target.y + target.height / 2);
  await page.getByRole('heading', { name: titles[0], exact: true }).waitFor();
  checks.push('双击打开知识页');
  for (const [file, content] of originals)
    assert.equal(await fs.readFile(path.join(root, file), 'utf8'), content);
  assert.deepEqual(errors, []);
  checks.push('知识文件未修改、无渲染异常');
  await fs.writeFile(
    `test-results/graph-${packaged ? 'packaged' : 'ui'}-report.json`,
    JSON.stringify({ passed: true, checks, errors }, null, 2)
  );
  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  await application.close();
}
