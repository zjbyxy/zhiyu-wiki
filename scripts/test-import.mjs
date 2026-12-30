import { _electron as electron } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const pkg = JSON.parse(await fs.readFile('package.json', 'utf8')),
  packaged = process.argv.includes('--packaged');
await fs.mkdir('.test-build/work', { recursive: true });
await fs.mkdir('test-results', { recursive: true });
const work = await fs.mkdtemp(path.resolve('.test-build/work/import-ui-')),
  root = path.join(work, '新库'),
  input = path.join(work, '研究资料'),
  profile = path.join(work, 'profile');
await fs.mkdir(root);
await fs.mkdir(path.join(input, '子目录'), { recursive: true });
await fs.writeFile(
  path.join(input, '子目录', '笔记.txt'),
  '资料甲：导入后可以本地检索，AI 整理需要单独发起。'
);
await fs.writeFile(
  path.join(input, '重复.txt'),
  '资料甲：导入后可以本地检索，AI 整理需要单独发起。'
);
await fs.writeFile(path.join(input, '不支持.bin'), 'placeholder');
const launch = () =>
  electron.launch({
    ...(packaged
      ? {
          executablePath: path.resolve(pkg.build.directories.output, 'win-unpacked/LLM Wiki.exe'),
          args: []
        }
      : { args: [process.cwd()] }),
    env: { ...process.env, LLMWIKI_USER_DATA: profile, LLMWIKI_HEADLESS: '1' },
    timeout: 60000
  });
let app = await launch();
const errors = [];
async function pageOf() {
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
  page.setDefaultTimeout(25000);
  page.on('pageerror', (e) => errors.push(e.message));
  return page;
}
try {
  let page = await pageOf();
  await app.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, root);
  await page.getByRole('button', { name: '创建新知识库', exact: true }).click();
  await page.getByRole('heading', { name: '从第一份资料开始' }).waitFor();
  assert.match(await page.locator('.setup-steps [aria-current=step]').innerText(), /添加资料/);
  assert.doesNotMatch(await page.locator('.pipeline').innerText(), /已接入/);
  if (!packaged) await page.screenshot({ path: 'test-results/import-guide.png' });
  const nav = () => page.getByRole('navigation', { name: '主导航' });
  await nav().getByRole('button', { name: '文档管理', exact: true }).click();
  await app.evaluate(async ({ dialog }, input) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] });
    const fs = process.getBuiltinModule('fs/promises'),
      link = fs.link;
    globalThis.linkStarted = false;
    fs.link = async (...args) => {
      const result = await link(...args);
      await new Promise((r) => {
        globalThis.releaseLink = r;
        globalThis.linkStarted = true;
      });
      return result;
    };
  }, input);
  await page.getByRole('button', { name: '添加文件夹', exact: true }).click();
  await page.getByRole('heading', { name: '确认导入资料' }).waitFor();
  assert.equal((await fs.readdir(path.join(root, 'sources'))).length, 0);
  await page.getByRole('button', { name: '确认导入', exact: true }).click();
  await page.waitForFunction(async () => {
    const b = await window.wiki.invoke('source.importState');
    return b[0]?.items.some((i) => i.status === 'copying');
  });
  await app.evaluate(async () => {
    for (let i = 0; i < 500 && !globalThis.linkStarted; i++)
      await new Promise((r) => setTimeout(r, 10));
    if (!globalThis.linkStarted) throw Error('copy barrier not reached');
  });
  const locked = await page.evaluate(async () => {
    try {
      await window.wiki.invoke('library.close');
      return false;
    } catch {
      return true;
    }
  });
  assert.ok(locked);
  await page.getByRole('button', { name: '暂停导入', exact: true }).click();
  await app.evaluate(() => globalThis.releaseLink());
  await page.getByRole('button', { name: '继续导入', exact: true }).waitFor();
  assert.match(await page.locator('[aria-label="导入队列"]').innerText(), /已暂停/);
  await app.close();
  app = await launch();
  page = await pageOf();
  await page.evaluate((root) => window.wiki.invoke('library.recent', { root }), root);
  await page.reload();
  // Opening through the welcome recent entry restores renderer state as well.
  await page.getByRole('button', { name: /新库/ }).first().click();
  await page.getByRole('heading', { name: '从第一份资料开始' }).waitFor();
  await nav().getByRole('button', { name: '文档管理', exact: true }).click();
  await page.getByRole('button', { name: '继续导入', exact: true }).click();
  await page.getByText('已解析 · 可检索', { exact: true }).waitFor();
  const state = await page.evaluate(() => window.wiki.invoke('source.importState'));
  assert.equal(state[0].status, 'partial');
  assert.equal(state[0].items.filter((i) => i.status === 'completed').length, 1);
  assert.equal(state[0].items.filter((i) => i.status === 'duplicate').length, 1);
  const imported = state[0].items.find((i) => i.status === 'completed');
  assert.ok(imported.target.startsWith('sources/研究资料/'));
  assert.equal((await page.evaluate(() => window.wiki.invoke('library.info'))).sources.length, 1);
  const queue = page.getByRole('region', { name: '导入队列' });
  for (const [name, label] of [
    ['重复 1', '重复 · 未复制'],
    ['需关注 1', '已跳过'],
    ['已解析 1', '已解析 · 可检索']
  ]) {
    await queue.getByRole('button', { name, exact: true }).click();
    assert.equal(await queue.locator('.import-item').count(), 1);
    assert.equal(await queue.locator('.status-badge').innerText(), label);
  }
  await queue.locator('.import-item button').click();
  await page.getByRole('dialog', { name: '资料预览' }).waitFor();
  await page.getByRole('button', { name: '关闭资料预览' }).click();
  await queue.getByRole('button', { name: '全部 3', exact: true }).click();
  await page.getByRole('button', { name: '选择本批已解析资料', exact: true }).click();
  await page.getByText('已选 1 份原始资料', { exact: true }).waitFor();
  await page.getByRole('button', { name: '开始整理', exact: true }).click();
  await page.getByRole('button', { name: '返回文档管理', exact: true }).click();
  await page.getByText('已选 1 份原始资料', { exact: true }).waitFor();
  assert.equal((await page.evaluate(() => window.wiki.invoke('library.info'))).tasks.length, 0);
  const extraction = await page.evaluate(
    (p) => window.wiki.invoke('source.preview', { path: p }),
    imported.target
  );
  assert.equal(extraction.schemaVersion, 2);
  assert.equal(extraction.blocks[0].kind, 'text');
  if (!packaged) await page.screenshot({ path: 'test-results/import-results.png' });
  await nav().getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('heading', { name: '基础使用与增强能力' }).waitFor();
  const capabilities = page.locator('.model-capabilities');
  const reranking = capabilities.locator('.setting-row').filter({ hasText: '证据重排' });
  assert.equal(await reranking.locator('.pill').innerText(), '本地规则');
  assert.match(await reranking.innerText(), /未接入独立的重排模型/);
  assert.equal(
    await capabilities
      .locator('.setting-row')
      .filter({ hasText: '多轮对话' })
      .locator('.pill')
      .innerText(),
    '待配置'
  );
  await page.getByRole('button', { name: '数据与安全', exact: true }).click();
  const diagnostics = path.join(work, 'diagnostics.json');
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
  }, diagnostics);
  await page.getByRole('button', { name: '导出脱敏诊断信息', exact: true }).click();
  await page.getByText(/诊断信息已导出/).waitFor();
  const data = await fs.readFile(diagnostics, 'utf8');
  assert.ok(
    !data.includes(root) &&
      !data.includes('笔记') &&
      !data.includes('资料甲') &&
      !data.includes('encryptedKey')
  );
  assert.equal(JSON.parse(data).version, pkg.version);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1040, 720));
  await nav().getByRole('button', { name: '知识工作台', exact: true }).click();
  await page.getByRole('heading', { name: '从第一份资料开始' }).waitFor();
  assert.ok(
    await page
      .getByRole('region', { name: '入门引导' })
      .getByRole('button', { name: /添加资料/ })
      .isVisible()
  );
  if (!packaged) await page.screenshot({ path: 'test-results/import-small.png' });
  await page.getByRole('button', { name: /带着问题阅读/ }).click();
  const question = '这份资料讲了什么？';
  await page.getByLabel('问答输入').fill(question);
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByRole('button', { name: '返回问答' }).waitFor();
  await app.evaluate(() => {
    globalThis.sent = [];
    globalThis.fetch = async (url, init) => {
      globalThis.sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
    };
  });
  const test = page.getByRole('button', { name: '保存并测试连接', exact: true });
  await test.click();
  await page.getByRole('alert').filter({ hasText: '请选择服务商' }).waitFor();
  await page.getByPlaceholder('https://你的服务地址/v1').fill('http://localhost:12345/v1');
  await page.getByPlaceholder('服务商提供的模型 ID').fill('demo-model');
  await page.getByRole('checkbox', { name: /我了解/ }).check();
  await test.click();
  await page.getByText('连接成功，模型返回了有效文本', { exact: true }).waitFor();
  await page.getByRole('button', { name: '返回问答' }).click();
  assert.equal(await page.getByLabel('问答输入').inputValue(), question);
  const calls = await app.evaluate(() => globalThis.sent);
  assert.equal(calls.length, 1);
  assert.match(JSON.stringify(calls), /连接测试/);
  assert.ok(!JSON.stringify(calls).includes(question) && !JSON.stringify(calls).includes('资料甲'));
  const example = path.join(work, '公共示例');
  await fs.mkdir(example);
  await page.evaluate(() => window.wiki.invoke('library.close'));
  await page.reload();
  await app.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, example);
  await page.getByRole('button', { name: '用示例资料体验（无需密钥）', exact: true }).click();
  await page.getByRole('heading', { name: '从第一份资料开始' }).waitFor();
  const exampleInfo = await page.evaluate(() => window.wiki.invoke('library.info'));
  assert.ok(exampleInfo.pages.length > 2 && exampleInfo.sources.length > 0);
  assert.deepEqual(errors, []);
  await fs.writeFile(
    `test-results/import-${packaged ? 'packaged-' : ''}report.json`,
    JSON.stringify(
      {
        version: pkg.version,
        packaged,
        checks: [
          'onboarding',
          'preview without copies',
          'pause guard',
          'reopen/resume',
          'folder hierarchy',
          'dedup',
          'result filters and preview',
          'return to selection and draft without sending',
          'parsed cache',
          'capability limits',
          'private diagnostics',
          'small window',
          'offline example library'
        ],
        errors
      },
      null,
      2
    )
  );
  console.log('Import UI checks passed');
} finally {
  await app.close();
}
