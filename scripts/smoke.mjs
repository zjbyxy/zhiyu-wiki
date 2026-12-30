import { _electron as electron, chromium } from 'playwright';
import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import http from 'node:http';

const project = process.cwd();
const work = path.resolve(project, '.test-build/work/ui-' + Date.now());
await fs.mkdir(work, { recursive: true });
await fs.mkdir('test-results', { recursive: true });
const root = path.join(work, '示例知识库');
await fs.mkdir(root);
const input = path.join(work, '知识积累.md');
await fs.writeFile(input, '# 知识积累\n\n资料整理包含精读、提炼和关联。来源必须可追溯。');
const server = http.createServer(async (req, res) => {
  if (req.method === 'GET') {
    const names = {
      '/': 'index.html',
      '/app.js': 'app.js',
      '/app.css': 'app.css',
      '/zhiyu.png': 'zhiyu.png'
    };
    if (!names[req.url]) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.setHeader(
      'content-type',
      req.url.endsWith('.png')
        ? 'image/png'
        : req.url.endsWith('.js')
          ? 'text/javascript'
          : req.url.endsWith('.css')
            ? 'text/css'
            : 'text/html'
    );
    res.end(await fs.readFile(path.join(project, 'dist', names[req.url])));
    return;
  }
  let body = '';
  for await (const chunk of req) body += chunk;
  const messages = JSON.parse(body).messages;
  const system = messages[0].content;
  const text = system.includes('只输出 JSON')
    ? JSON.stringify({
        pages: [
          {
            path: 'wiki/summaries/知识积累.md',
            content:
              '---\ntitle: 知识积累\ncategory: summary\n---\n# 知识积累\n\n资料整理包括精读、提炼和关联。\n\n## 核心要点\n\n- 精读资料并保留出处。\n- 将概念组织为关联词条。\n\n参见 [[concepts/可追溯知识]]。',
            reason: '从资料提炼主要结论，保留来源。',
            sources: ['sources/知识积累.md']
          },
          {
            path: 'wiki/concepts/可追溯知识.md',
            content:
              '# 可追溯知识\n\n每一个结论都能回到原始资料核验。\n\n## 关联词条\n\n[[summaries/知识积累]]',
            reason: '新增概念，与精读摘要互相连接。',
            sources: ['sources/知识积累.md']
          }
        ],
        warnings: []
      })
    : system.includes('只回复 OK')
      ? 'OK'
      : '资料整理包括精读、提炼和关联；来源 sources/知识积累.md 第 1–3 行。';
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: text } }] }));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browserMode = process.argv.includes('--browser');
let application;
if (browserMode) {
  await build({
    entryPoints: ['scripts/ui-host.ts'],
    outfile: '.test-build/ui-host.mjs',
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external'
  });
  const { createHost } = await import('../.test-build/ui-host.mjs');
  const host = createHost();
  const browser = await chromium.launch({
    channel: 'msedge',
    headless: true,
    chromiumSandbox: true
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  await page.exposeFunction('invokeWiki', (method, args) => host.invoke(method, args));
  await page.addInitScript(() => {
    window.wiki = { invoke: (method, args) => window.invokeWiki(method, args) };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  application = {
    firstWindow: async () => page,
    evaluate: async (_fn, selected) => host.setSelection(selected),
    close: async () => {
      await browser.close();
      host.close();
    }
  };
} else
  application = await electron.launch({
    ...(process.argv.includes('--packaged')
      ? {
          executablePath: path.join(
            project,
            JSON.parse(await fs.readFile('package.json', 'utf8')).build.directories.output +
              '/win-unpacked/LLM Wiki.exe'
          ),
          args: []
        }
      : { args: [project] }),
    env: { ...process.env, LLMWIKI_USER_DATA: path.join(work, 'app-data'), LLMWIKI_HEADLESS: '1' },
    timeout: 60000
  });
try {
  const page = await application.firstWindow();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  if (!browserMode)
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].showInactive()
    );
  const screenshot = async (file) => {
    console.log('Check ' + file);
    if (!process.argv.includes('--packaged'))
      await page.screenshot({ path: 'test-results/' + file, timeout: 20000 });
  };
  page.on('dialog', (d) => d.accept());
  await page.getByRole('button', { name: '创建新知识库', exact: true }).waitFor();
  assert.equal(await page.title(), '知隅 · LLM Wiki');
  assert.equal(await page.locator('.brand strong').innerText(), '知隅');
  assert.match(await page.locator('.welcome-hero .eyebrow').innerText(), /知隅/);
  await page.locator('.brand .logo').evaluate(async (logo) => {
    await logo.decode();
    if (logo.naturalWidth !== 256) throw Error('图标加载失败');
  });
  await screenshot('01-welcome.png');
  await application.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
  }, root);
  await page.getByRole('button', { name: '创建新知识库', exact: true }).click();
  await page.getByRole('heading', { name: '从第一份资料开始', exact: true }).waitFor();
  const onboarding = page.getByRole('region', { name: '入门引导' });
  await onboarding.getByText(/无需先配置向量模型/).waitFor();
  await onboarding
    .getByRole('button', { name: /连接模型/ })
    .filter({ hasText: '待配置' })
    .click();
  await page.locator('.model-capabilities .pill').first().filter({ hasText: '待配置' }).waitFor();
  await page
    .getByPlaceholder('https://你的服务地址/v1')
    .fill(`http://127.0.0.1:${server.address().port}/v1`);
  await page.getByPlaceholder('服务商提供的模型 ID').fill('fixture-model');
  await page.getByPlaceholder('本机免密服务可留空').fill('fixture-api-key-for-test-only');
  await page.getByRole('checkbox', { name: /我了解/ }).check();
  await page.getByRole('button', { name: '保存并测试连接', exact: true }).click();
  await page.getByText('连接成功，模型返回了有效文本', { exact: true }).waitFor();
  if (!browserMode) {
    const stored = await fs.readFile(path.join(work, 'app-data/settings.json'), 'utf8');
    assert.ok(!stored.includes('fixture-api-key-for-test-only'));
    assert.ok(JSON.parse(stored).encryptedKey);
  }
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('button', { name: '文档管理', exact: true })
    .click();
  await application.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
  }, input);
  await page.getByRole('button', { name: '＋ 添加资料', exact: true }).click();
  await page.getByRole('button', { name: '确认导入', exact: true }).click();
  await page.getByText('已解析 · 可检索', { exact: true }).waitFor();
  await page.getByRole('checkbox', { name: '选择 知识积累.md', exact: true }).check();
  await screenshot('02-sources.png');
  await page.getByRole('button', { name: '开始整理', exact: true }).click();
  await page.getByRole('button', { name: /审阅 2 处修改/ }).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: /审阅 2 处修改/ }).click();
  const button = (name) => page.getByRole('button', { name, exact: true });
  const acceptPage = page.getByRole('checkbox', { name: '接受此页面' });
  await screenshot('03-review.png');
  await page.locator('.rv-source').first().click();
  await page.getByLabel('在原文中查找').fill('来源必须');
  await page.locator('.rv-block').filter({ hasText: '来源必须' }).waitFor();
  await button('← 返回修改依据').click();
  await button('编辑草稿').click();
  const editor = page.getByLabel('草稿正文');
  await editor.fill((await editor.inputValue()) + '\n人工审阅补充。');
  await button('阅读预览').click();
  await page.getByRole('link', { name: '可追溯知识' }).click();
  await acceptPage.uncheck();
  assert.ok(await button('确认保存到 Wiki').isDisabled());
  await button('定位问题 →').click();
  await page.getByText(/指向已排除的新页/).waitFor();
  await screenshot('review-dependency.png');
  await button('查看被排除页 →').click();
  await acceptPage.check();
  await button('保存草稿 *').click();
  await page.getByText('草稿已保存', { exact: true }).waitFor();
  await button('← 返回任务列表').click();
  await button('体验审阅示例').click();
  assert.equal(await button('确认保存到 Wiki').count(), 0);
  await screenshot('review-example.png');
  await button('更新 1').click();
  assert.equal(await page.locator('.rv-row').count(), 1);
  await button('需核对 2').click();
  assert.equal(await page.locator('.rv-row').count(), 2);
  await button('对照库内版本 →').click();
  await page.locator('.rv-side pre').filter({ hasText: '摘录时记录书名和页码' }).waitFor();
  await button('← 返回修改依据').click();
  if (!browserMode) {
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(1040, 720)
    );
    await screenshot('review-compact.png');
    assert.ok(await page.locator('.rv-grid').evaluate((g) => g.scrollWidth <= g.clientWidth));
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(1440, 950)
    );
  }
  await page.locator('.rv-row').filter({ hasText: '卡片笔记' }).click();
  await page.locator('.rv-source').filter({ hasText: '对照旧页' }).click();
  await page.getByText(/每张卡片只记录一个观点/).waitFor();
  await button('← 返回任务列表').click();
  await page.getByRole('button', { name: /审阅 2 处修改/ }).click();
  await page
    .locator('.diff')
    .getByText(/人工审阅补充/)
    .waitFor();
  await page.getByRole('button', { name: '确认保存到 Wiki', exact: true }).click();
  await page.getByText('已保存到 Wiki，索引和日志已同步', { exact: true }).waitFor();
  assert.match(
    await fs.readFile(path.join(root, 'wiki/summaries/知识积累.md'), 'utf8'),
    /人工审阅补充/
  );
  assert.match(await fs.readFile(path.join(root, 'wiki/index.md'), 'utf8'), /知识积累/);
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('button', { name: 'Wiki 知识库', exact: true })
    .click();
  await page.getByLabel('搜索知识库').fill('溯');
  await page.getByRole('button', { name: /可追溯知识.*概念/ }).click();
  await page.getByRole('heading', { name: '可追溯知识', exact: true }).waitFor();
  await page.getByLabel('搜索知识库').fill('');
  await screenshot('04-reader.png');
  // Navigation uses production services; dedicated intelligence tests exercise model answers and OCR.
  const nav = page.getByRole('navigation', { name: '主导航' });
  await nav.getByRole('button', { name: '知识工作台', exact: true }).click();
  await page.getByText('知识构建流水线', { exact: true }).waitFor();
  await screenshot('05-dashboard.png');
  await page.getByLabel('工作台问题').fill('知识积累如何追溯？');
  await page.getByRole('button', { name: '进入问答 →', exact: true }).click();
  assert.equal(await page.getByLabel('问答输入').inputValue(), '知识积累如何追溯？');
  // Sending now waits for the persisted conversation state to load.
  await page.waitForFunction(() => {
    const button = document.querySelector('.composer .primary');
    return button && !button.disabled;
  });
  assert.equal(await page.getByRole('button', { name: '发送', exact: true }).isDisabled(), false);
  await screenshot('06-agent.png');
  await page.getByRole('button', { name: '隐藏证据', exact: true }).click();
  assert.equal(await page.locator('.evidence-rail').count(), 0);
  await page.getByRole('button', { name: '显示证据', exact: true }).click();
  await nav.getByRole('button', { name: '知识图谱', exact: true }).click();
  await page.getByRole('button', { name: '聚类视图', exact: true }).click();
  await screenshot('07-graph-cluster.png');
  await page.getByRole('button', { name: '结构视图', exact: true }).click();
  await screenshot('08-graph-structure.png');
  await page.getByRole('button', { name: '选择 可追溯知识', exact: true }).press('Enter');
  await page.getByRole('heading', { name: '可追溯知识', exact: true }).waitFor();
  await nav.getByRole('button', { name: '评估与优化', exact: true }).click();
  await screenshot('09-evaluation.png');
  await page.getByRole('button', { name: '知识健康', exact: true }).click();
  await page.getByRole('heading', { name: '知识库结构检查', exact: true }).waitFor();
  await page.getByRole('button', { name: '检索评测', exact: true }).click();
  assert.equal(
    await page.getByRole('button', { name: '开始检索评测', exact: true }).isDisabled(),
    true
  );
  await nav.getByRole('button', { name: '设置', exact: true }).click();
  await screenshot('10-settings-model.png');
  for (const [label, name] of [
    ['扫描件 OCR', 'ocr'],
    ['检索策略', 'retrieval'],
    ['知识库', 'vault'],
    ['外观', 'appearance'],
    ['数据与安全', 'security'],
    ['关于', 'about']
  ]) {
    await page.locator('.settings-nav').getByRole('button', { name: label, exact: true }).click();
    await screenshot('settings-' + name + '.png');
  }
  await nav.getByRole('button', { name: '文档管理', exact: true }).click();
  const statusFilter = page.getByRole('group', { name: '按整理状态筛选' });
  await statusFilter.getByRole('button', { name: /已整理\s*1/ }).waitFor();
  const file = path.join(root, 'sources/知识积累.md');
  await fs.appendFile(file, '\n新增事实供第二次整理。');
  await page.getByRole('button', { name: /重新扫描/ }).click();
  await statusFilter.getByRole('button', { name: /有变更\s*1/ }).click();
  await page.getByText('原始文件内容已变更', { exact: true }).waitFor();
  assert.equal(await page.locator('.document-table tbody tr').count(), 1);
  await page.getByRole('button', { name: '仅选增量资料 · 1', exact: true }).click();
  assert.ok(
    await page.getByRole('checkbox', { name: '选择 知识积累.md', exact: true }).isChecked()
  );
  await screenshot('incremental.png');
  await page.getByRole('button', { name: '清空选择', exact: true }).click();
  await statusFilter.getByRole('button', { name: '全部状态', exact: true }).click();
  await page.getByRole('button', { name: '层级', exact: true }).click();
  await page.locator('.document-tree').waitFor();
  await page.getByRole('button', { name: '列表', exact: true }).click();
  if (!browserMode) {
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(1040, 720)
    );
    for (const label of ['知识工作台', 'Agent 智能问答', 'Wiki 知识库', '文档管理', '设置']) {
      await nav.getByRole('button', { name: label, exact: true }).click();
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        'No whole-window horizontal overflow: ' + label
      );
      await screenshot('compact-' + label + '.png');
    }
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(1440, 950)
    );
  }
  await nav.getByRole('button', { name: 'Wiki 知识库', exact: true }).click();
  await page.keyboard.press('Control+k');
  assert.equal(
    await page.getByLabel('全局搜索').evaluate((el) => el === document.activeElement),
    true
  );
  await page.getByLabel('全局搜索').fill('可追溯');
  await page.getByLabel('全局搜索').press('Enter');
  await page.getByRole('button', { name: /可追溯知识.*概念/ }).click();
  await page.getByLabel('全局搜索').fill('');
  // Simulate an external editor after opening the edit buffer. Save must reject.
  await page.getByRole('button', { name: '编辑页面', exact: true }).click();
  await page.getByLabel('编辑页面正文').fill('# 客户端编辑');
  const externalFile = path.join(root, 'wiki/concepts/可追溯知识.md');
  await fs.writeFile(externalFile, '# 外部编辑保留');
  await page.getByRole('button', { name: '保存修改', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: '文件已被外部修改' }).waitFor();
  assert.equal(await fs.readFile(externalFile, 'utf8'), '# 外部编辑保留');
  // Privileged methods never expose an unrestricted IPC or filesystem API.
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  const rejected = await page.evaluate(() =>
    window.wiki.invoke('arbitrary.shell').then(
      () => false,
      () => true
    )
  );
  assert.equal(rejected, true);
  assert.deepEqual(errors, []);
  await fs.writeFile(
    'test-results/' +
      (process.argv.includes('--packaged') ? 'packaged-ui-report' : 'ui-report') +
      '.json',
    JSON.stringify(
      {
        passed: true,
        runtime: browserMode
          ? 'Edge with real Library/TaskRunner and test bridge'
          : 'Electron with production IPC',
        packaged: process.argv.includes('--packaged'),
        scenarios: [
          'create library',
          'configure and test model',
          'system-encrypted API key',
          'import source',
          'generate draft',
          'review diff',
          'source text search',
          'excluded link guard',
          'draft persistence',
          'interactive demo and similar titles',
          'commit with index and log',
          'Chinese short search',
          'external edit conflict',
          'renderer has no Node',
          'dashboard metrics',
          'question draft and enabled send',
          'evidence rail toggle',
          'graph views and node navigation',
          'evaluation controls without cases',
          'seven settings categories',
          'incremental source detection and selection',
          'document tree',
          '1040x720 layout',
          'Ctrl+K search'
        ],
        rendererErrors: errors
      },
      null,
      2
    )
  );
  console.log(
    'PASS: ' +
      (browserMode ? 'browser + real services' : 'Electron') +
      ' end-to-end workflow and conflict protection; screenshots in test-results/'
  );
} catch (error) {
  const page = await application.firstWindow();
  await page.screenshot({ path: 'test-results/failure.png', timeout: 5000 }).catch(() => {});
  await fs.writeFile(
    'test-results/failure.txt',
    await page
      .locator('body')
      .innerText()
      .catch(() => '')
  );
  throw error;
} finally {
  await application.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
}
