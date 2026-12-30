import { _electron as electron } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const pkg = JSON.parse(await fs.readFile('package.json', 'utf8')),
  packaged = process.argv.includes('--packaged');
await fs.mkdir('.test-build/work', { recursive: true });
await fs.mkdir('test-results', { recursive: true });
const work = await fs.mkdtemp(path.resolve('.test-build/work/embedding-ui-')),
  root = path.join(work, '语义测试库'),
  profile = path.join(work, 'profile');
await fs.mkdir(path.join(root, 'wiki'), { recursive: true });
await fs.mkdir(path.join(root, 'sources'));
await fs.writeFile(path.join(root, 'wiki/index.md'), '# 索引');
await fs.writeFile(path.join(root, 'sources/随笔.txt'), '汽车采用电动机驱动。');
const app = await electron.launch({
  ...(packaged
    ? {
        executablePath: path.resolve(pkg.build.directories.output, 'win-unpacked/LLM Wiki.exe'),
        args: []
      }
    : { args: [process.cwd()] }),
  env: { ...process.env, LLMWIKI_USER_DATA: profile, LLMWIKI_HEADLESS: '1' },
  timeout: 60000
});
try {
  const page = await app.firstWindow(),
    errors = [];
  page.setDefaultTimeout(20000);
  page.on('pageerror', (e) => errors.push(e.message));
  await app.evaluate(({ BrowserWindow, dialog }, root) => {
    if (!process.env.LLMWIKI_TEST_HIDE) BrowserWindow.getAllWindows()[0].show();
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    globalThis.embeddingCalls = [];
    globalThis.failVector = false;
    globalThis.holdVector = false;
    globalThis.queryStarted = false;
    globalThis.fetch = async (url, init) => {
      const b = JSON.parse(init.body);
      if (String(url).endsWith('/embeddings')) {
        globalThis.embeddingCalls.push(b.input);
        if (globalThis.failVector) return new Response('{}', { status: 503 });
        if (globalThis.holdVector) {
          globalThis.queryStarted = true;
          await new Promise((_r, reject) =>
            init.signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true })
          );
        }
        return new Response(
          JSON.stringify({
            data: b.input.map((s, index) => ({
              index,
              embedding: /汽车|automobile/.test(s) ? [1, 0] : [0, 1]
            }))
          })
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({ answer: '采用电动机驱动 [1]', insufficient: false })
              }
            }
          ]
        })
      );
    };
  }, root);
  const invoke = (m, a) => page.evaluate(([m, a]) => window.wiki.invoke(m, a), [m, a]);
  const done = async () => {
    for (let i = 0; i < 300; i++) {
      const s = await invoke('intelligence.state');
      if (s.job?.status !== 'running') return s;
      await page.waitForTimeout(50);
    }
    throw Error('job timed out');
  };
  await page.getByRole('button', { name: '打开已有知识库', exact: true }).click();
  await page.getByRole('heading', { name: '从第一份资料开始' }).waitFor();
  assert.equal((await app.evaluate(() => globalThis.embeddingCalls)).length, 0);
  const nav = page.getByRole('navigation', { name: '主导航' });
  await nav.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '检索策略', exact: true }).click();
  await page.getByLabel('向量服务地址', { exact: true }).fill('http://localhost:12345/v1');
  await page.getByLabel('向量模型名称', { exact: true }).fill('fixture-embedding');
  await page.getByLabel('向量 API 密钥', { exact: true }).fill('embedding-ui-private-key');
  await page.locator('.embedding-settings .consent input').check();
  await page.getByRole('button', { name: '保存并测试向量连接', exact: true }).click();
  await page.getByText('连接验证成功 · 2 维', { exact: true }).waitFor();
  let stored = await fs.readFile(path.join(profile, 'settings.json'), 'utf8');
  assert.ok(!stored.includes('embedding-ui-private-key'));
  assert.ok(JSON.parse(stored).embedding.encryptedKey);
  assert.equal((await invoke('embedding.settings')).hasKey, true);
  await page.getByLabel('Wiki 词条', { exact: true }).uncheck();
  await page.getByLabel('检索方式', { exact: true }).selectOption('hybrid');
  await page.getByRole('button', { name: '保存检索设置', exact: true }).click();
  await page.getByText('当前知识库设置已保存', { exact: true }).waitFor();
  const beforeCheck = (await app.evaluate(() => globalThis.embeddingCalls)).length;
  await page.getByRole('button', { name: '检查覆盖率', exact: true }).click();
  await page.getByText('已覆盖 0 / 1 段', { exact: true }).waitFor();
  assert.equal((await app.evaluate(() => globalThis.embeddingCalls)).length, beforeCheck);
  assert.equal((await invoke('embedding.status')).summary.pending, 1);
  await page.getByRole('button', { name: '清除本库向量缓存' }).click();
  await page.getByRole('button', { name: '取消清除' }).click();
  await page.getByRole('button', { name: '建立 / 更新向量索引', exact: true }).click();
  let state = await done();
  assert.equal(state.job.status, 'completed');
  assert.equal((await invoke('embedding.status')).cached, 1);
  await page.getByText('已覆盖 1 / 1 段', { exact: true }).waitFor();
  await page.locator('.embedding-settings .intelligence-job.completed').waitFor();
  await page.locator('.vector-summary').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/embedding-settings.png' });
  await invoke('settings.save', {
    baseUrl: 'http://localhost:12345/v1',
    model: 'fixture-chat',
    key: '',
    consent: true
  });
  await nav.getByRole('button', { name: 'Agent 智能问答', exact: true }).click();
  await page.getByLabel('问答输入').fill('automobile');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  state = await done();
  assert.equal(state.job.status, 'completed');
  assert.equal(state.answers[0].retrieval.used, 'hybrid');
  assert.equal(state.answers[0].evidence[0].path, 'sources/随笔.txt');
  assert.equal(state.answers[0].evidence[0].matchedBy, 'semantic');
  await page.getByText('查看回答详情', { exact: true }).last().click();
  await page.getByText(/本轮使用混合检索/).waitFor();
  if (!packaged) await page.screenshot({ path: 'test-results/embedding-answer.png' });
  const locate = page.locator('.evidence-item button').first();
  await locate.click();
  await page.locator('.located-source mark').filter({ hasText: '汽车采用电动机' }).waitFor();
  await page.getByLabel('关闭资料预览').click();
  await fs.writeFile(path.join(root, 'sources/随笔.txt'), '新版本');
  await locate.click();
  await page.getByText(/引用无法在当前内容中准确定位/).waitFor();
  await page.getByLabel('关闭资料预览').click();
  await fs.writeFile(path.join(root, 'sources/随笔.txt'), '汽车采用电动机驱动。');
  await invoke('evaluation.cases', {
    cases: [{ question: 'automobile', expectedPaths: ['sources/随笔.txt'] }]
  });
  await invoke('evaluation.start', { kind: 'retrieval' });
  state = await done();
  assert.equal(state.reports[0].rows[0].hit, true);
  assert.equal(state.reports[0].rows[0].retrieval.used, 'hybrid');
  await app.evaluate(() => {
    globalThis.failVector = true;
  });
  await invoke('intelligence.ask', { question: '汽车' });
  state = await done();
  assert.equal(state.answers[0].retrieval.used, 'keyword');
  assert.match(state.answers[0].warnings.join(''), /退回关键词/);
  await app.evaluate(() => {
    globalThis.failVector = false;
    globalThis.holdVector = true;
  });
  await invoke('intelligence.ask', { question: '汽车' });
  for (let i = 0; i < 200 && !(await app.evaluate(() => globalThis.queryStarted)); i++)
    await page.waitForTimeout(25);
  assert.equal(await app.evaluate(() => globalThis.queryStarted), true);
  await assert.rejects(() => invoke('library.close'));
  await assert.rejects(() =>
    invoke('embedding.save', {
      baseUrl: 'http://localhost:7777/v1',
      model: 'new',
      key: '',
      consent: true
    })
  );
  await invoke('intelligence.cancel');
  state = await done();
  assert.equal(state.job.status, 'cancelled');
  await app.evaluate(() => {
    globalThis.holdVector = false;
  });
  await invoke('library.close');
  await invoke('library.choose', { create: false });
  assert.equal((await invoke('embedding.status')).cached, 1);
  const callsBefore = (await app.evaluate(() => globalThis.embeddingCalls)).length;
  await invoke('embedding.build');
  await done();
  assert.equal((await app.evaluate(() => globalThis.embeddingCalls)).length, callsBefore);
  await invoke('embedding.save', {
    baseUrl: 'http://localhost:7777/v1',
    model: 'fixture-embedding',
    key: '',
    consent: false
  });
  const changed = await invoke('embedding.settings');
  assert.equal(changed.hasKey, false);
  assert.equal(changed.testedAt, undefined);
  assert.equal((await invoke('embedding.status')).cached, 0);
  await nav.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '检索策略', exact: true }).click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1040, 720));
  await page.getByLabel('向量服务地址', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  if (!packaged) {
    await page.locator('.embedding-settings').scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/embedding-small.png' });
  }
  const brokenFile = path.join(root, 'sources/空文件.txt');
  await fs.writeFile(brokenFile, '');
  const pdf = await PDFDocument.create();
  pdf.addPage([300, 160]).drawText('Cover', { x: 12, y: 72, size: 16 });
  pdf.addPage([300, 160]).drawText('Polaris project plan', { x: 12, y: 72, size: 16 });
  await fs.writeFile(path.join(root, 'sources/项目.pdf'), await pdf.save());
  await page.getByLabel('本库同义词', { exact: true }).fill('北极星 = Polaris');
  await page.getByLabel('检索方式', { exact: true }).selectOption('keyword');
  await page.getByRole('button', { name: '保存检索设置', exact: true }).click();
  await page.getByText('当前知识库设置已保存', { exact: true }).waitFor();
  await nav.getByRole('button', { name: 'Agent 智能问答', exact: true }).click();
  await page.getByLabel('问答输入').fill('北极星');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page
    .locator('.evidence-item')
    .filter({ hasText: 'Polaris' })
    .locator('button')
    .first()
    .click();
  await page.getByText(/已标出引用所在的文字行/).waitFor();
  assert.equal(await page.getByLabel('选择图片或页面', { exact: true }).inputValue(), 'page:2');
  await page.locator('.source-image').scrollIntoViewIfNeeded();
  if (!packaged) await page.screenshot({ path: 'test-results/citation-pdf.png' });
  await page.getByLabel('关闭资料预览').click();
  assert.equal((await app.evaluate(() => globalThis.embeddingCalls)).length, callsBefore);
  const turn = page.locator('.conversation-turn').last();
  await turn.getByText(/未读或部分读取/).click();
  await fs.writeFile(brokenFile, '已补全的资料');
  await turn.getByRole('button', { name: '重试当前范围的异常资料' }).click();
  await page
    .locator('.intelligence-job')
    .filter({ hasText: /本地索引.*更新 1 份/ })
    .waitFor();
  state = await done();
  assert.equal(state.job.status, 'completed');
  assert.equal(
    state.job.warnings.some((w) => w.includes('空文件.txt')),
    false
  );
  assert.ok(state.answers[0].warnings.some((w) => w.includes('空文件.txt')));
  assert.deepEqual(errors, []);
  await fs.writeFile(
    `test-results/embedding-${packaged ? 'packaged-' : ''}report.json`,
    JSON.stringify(
      {
        version: pkg.version,
        packaged,
        checks: [
          'offline coverage check',
          'incremental progress',
          'cancel clear',
          'semantic attribution',
          'separate encrypted key',
          'test dimensions',
          'explicit index build',
          'semantic paraphrase',
          'evaluation uses hybrid',
          'visible keyword fallback',
          'cancel and busy guards',
          'reopen/cache reuse',
          'service credential isolation',
          '1040x720 layout',
          'library aliases and PDF citation overlay',
          'retry preserves original snapshot'
        ],
        errors
      },
      null,
      2
    )
  );
  console.log('Embedding UI checks passed');
} finally {
  await app.close();
}
