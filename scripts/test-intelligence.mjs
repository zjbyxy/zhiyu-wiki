import { _electron as electron } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';
const project = process.cwd(),
  packaged = process.argv.includes('--packaged'),
  pkg = JSON.parse(await fs.readFile('package.json', 'utf8'));
await fs.mkdir(path.resolve('.test-build/work'), { recursive: true });
const work = await fs.mkdtemp(path.resolve('.test-build/work/intelligence-ui-')),
  root = path.join(work, '知识库'),
  profile = path.join(work, 'profile');
await fs.mkdir(path.join(root, 'wiki/concepts'), { recursive: true });
await fs.mkdir(path.join(root, 'sources'));
await fs.mkdir('test-results', { recursive: true });
await fs.writeFile(path.join(root, 'wiki/index.md'), '# 索引\n[[concepts/苹果种植]]');
await fs.writeFile(
  path.join(root, 'wiki/concepts/苹果种植.md'),
  '# 苹果种植\n苹果种植需要阳光和水分。\n来源 [[sources/观察.txt]]'
);
await fs.writeFile(path.join(root, 'sources/观察.txt'), '苹果在阳光充足的环境下生长良好。');
const canvas = createCanvas(1200, 500),
  ctx = canvas.getContext('2d');
ctx.fillStyle = 'white';
ctx.fillRect(0, 0, 1200, 500);
ctx.fillStyle = 'black';
ctx.font = '45px "Microsoft YaHei"';
ctx.fillText('苹果种植需要充足阳光。', 70, 120);
ctx.fillText('本地扫描识别测试 12345', 70, 230);
const pdf = await PDFDocument.create(),
  img = await pdf.embedPng(canvas.toBuffer('image/png')),
  pdfPage = pdf.addPage([600, 250]);
pdfPage.drawImage(img, { x: 0, y: 0, width: 600, height: 250 });
await fs.writeFile(path.join(root, 'sources/扫描.pdf'), await pdf.save());
const application = await electron.launch({
  ...(packaged
    ? {
        executablePath: path.join(
          project,
          pkg.build.directories.output,
          'win-unpacked/LLM Wiki.exe'
        ),
        args: []
      }
    : { args: [project] }),
  env: { ...process.env, LLMWIKI_USER_DATA: profile, LLMWIKI_HEADLESS: '1' },
  timeout: 60000
});
const errors = [],
  checks = [];
try {
  const page = await application.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => errors.push(e.message));
  await application.evaluate(({ BrowserWindow, dialog }, root) => {
    BrowserWindow.getAllWindows()[0].show();
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    globalThis.modelCalls = 0;
    globalThis.testMode = 'valid';
    globalThis.fetch = async (_url, init) => {
      globalThis.modelCalls++;
      const body = JSON.parse(init.body),
        system = body.messages[0].content;
      if (globalThis.testMode === 'slow')
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 30000);
          init.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(new Error('aborted'));
            },
            { once: true }
          );
        });
      const content = system.includes('评审员')
        ? JSON.stringify({
            faithfulness: 93,
            completeness: 88,
            explanation: '测试证据包含阳光与水分。'
          })
        : system.includes('只回复 OK')
          ? 'OK'
          : JSON.stringify({
              answer:
                globalThis.testMode === 'invalid'
                  ? '错误引用 [999]'
                  : '苹果种植需要阳光和水分 [1]。',
              insufficient: false
            });
      return new Response(
        JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }),
        { headers: { 'content-type': 'application/json' } }
      );
    };
  }, root);
  await page.getByRole('button', { name: '打开已有知识库', exact: true }).click();
  await page.getByRole('heading', { name: '从第一份资料开始', exact: true }).waitFor();
  const invoke = (method, args) =>
    page.evaluate(([m, a]) => window.wiki.invoke(m, a), [method, args]);
  await invoke('settings.save', {
    baseUrl: 'http://localhost:12345/v1',
    model: 'fixture-model',
    key: '',
    consent: true
  });
  const nav = page.getByRole('navigation', { name: '主导航' });
  await nav.getByRole('button', { name: '设置', exact: true }).click();
  await page
    .locator('.settings-nav')
    .getByRole('button', { name: '扫描件 OCR', exact: true })
    .click();
  await page.getByRole('button', { name: '检测本机 OCR', exact: true }).click();
  await page.getByText(/可用语言：/).waitFor();
  await page.getByRole('switch', { name: '启用本地 OCR' }).check();
  await page.getByRole('button', { name: '保存 OCR设置', exact: true }).click();
  await page.waitForFunction(
    async () => (await window.wiki.invoke('intelligence.state')).options.ocr,
    {},
    { polling: 100 }
  );
  const extracted = await invoke('source.preview', { path: 'sources/扫描.pdf' });
  assert.match(extracted.blocks[0].text, /苹果/);
  assert.match(extracted.blocks[0].location, /OCR/);
  checks.push('Windows OCR 实际扫描 PDF，中文及页码保留');
  await nav.getByRole('button', { name: 'Agent 智能问答', exact: true }).click();
  await page.getByLabel('问答输入').fill('苹果种植需要什么');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  async function done() {
    for (let i = 0; i < 600; i++) {
      const state = await invoke('intelligence.state');
      if (state.job && state.job.status !== 'running') return state;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('Job timeout');
  }
  let state = await done();
  console.log('Q&A job', state.job);
  assert.equal(state.job.status, 'completed', JSON.stringify(state.job));
  assert.ok(state.answers[0].evidence.some((e) => e.path === 'sources/扫描.pdf'));
  await page.locator('.answer-body h2').waitFor();
  await page.locator('.citation-button').first().click();
  await page.locator('.evidence-item').first().waitFor();
  await page.screenshot({
    path: 'test-results/intelligence-chat' + (packaged ? '-packaged' : '') + '.png'
  });
  checks.push('真实 IPC 问答、来源引用、扫描页检索及证据侧栏');
  await page
    .locator('.evidence-item')
    .filter({ hasText: 'sources/扫描.pdf' })
    .getByRole('button', { name: '查看原文 ›' })
    .click();
  await page.getByRole('heading', { name: '正文提取预览', exact: true }).waitFor();
  await page.locator('.preview-modal .icon-button').click();
  await nav.getByRole('button', { name: '评估与优化', exact: true }).click();
  await page.getByRole('button', { name: '从标题生成用例', exact: true }).click();
  await page.getByLabel('评测用例 JSON').waitFor();
  await page.getByRole('button', { name: '保存用例', exact: true }).click();
  const count = await application.evaluate(() => globalThis.modelCalls);
  await page.getByRole('button', { name: '开始检索评测', exact: true }).click();
  state = await done();
  assert.equal(state.reports[0].rows[0].recall, 1);
  assert.equal(await application.evaluate(() => globalThis.modelCalls), count);
  checks.push('检索评测不调用模型，Recall/MRR 基于真实命中');
  await page.getByRole('button', { name: '设为基线', exact: true }).click();
  await page.getByRole('button', { name: '问答质量', exact: true }).click();
  await page.getByRole('button', { name: '深度评估（模型评审）', exact: true }).click();
  state = await done();
  assert.equal(state.reports[0].kind, 'deep');
  assert.equal(state.reports[0].rows[0].judge.faithfulness, 93);
  await page.getByText('93.0', { exact: true }).waitFor();
  await page.screenshot({
    path: 'test-results/intelligence-evaluation' + (packaged ? '-packaged' : '') + '.png'
  });
  checks.push('深度评估真实运行回答及模型评审，报告与基线持久保存');
  await application.evaluate(() => {
    globalThis.testMode = 'invalid';
  });
  await invoke('intelligence.ask', { question: '苹果种植' });
  state = await done();
  assert.equal(state.job.status, 'failed');
  assert.match(state.job.error, /不存在的证据/);
  await application.evaluate(() => {
    globalThis.testMode = 'slow';
  });
  await invoke('intelligence.ask', { question: '苹果种植' });
  await assert.rejects(
    invoke('settings.save', {
      baseUrl: 'http://localhost:222/v1',
      model: 'other',
      key: '',
      consent: true
    }),
    /任务正在运行/
  );
  await assert.rejects(invoke('library.close'), /任务仍在运行/);
  await invoke('intelligence.cancel');
  state = await done();
  assert.equal(state.job.status, 'cancelled');
  checks.push('错误引用被拒绝；取消和运行中切库/切模型保护');
  await page.reload();
  await page.getByRole('button', { name: '打开已有知识库', exact: true }).click();
  await page.getByRole('heading', { name: '从第一份资料开始', exact: true }).waitFor();
  state = await invoke('intelligence.state');
  assert.equal(
    state.conversations.reduce((n, c) => n + c.turns, 0),
    1
  );
  assert.equal(state.reports.length, 2);
  assert.equal(state.options.ocr, true);
  await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1040, 720)
  );
  for (const name of ['Agent 智能问答', '评估与优化', '设置']) {
    await nav.getByRole('button', { name, exact: true }).click();
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'No overflow ' + name
    );
  }
  checks.push('重新打开保留记录和设置；1040×720 无窗口横向溢出');
  assert.deepEqual(errors, []);
  await fs.writeFile(
    'test-results/intelligence' + (packaged ? '-packaged' : '') + '-report.json',
    JSON.stringify({ passed: true, checks, rendererErrors: errors }, null, 2)
  );
  console.log('PASS', checks);
} catch (error) {
  const page = await application.firstWindow();
  await page.screenshot({ path: 'test-results/intelligence-failure.png' }).catch(() => {});
  await fs.writeFile(
    'test-results/intelligence-failure.txt',
    await page.locator('body').innerText()
  );
  throw error;
} finally {
  await application.close();
}
