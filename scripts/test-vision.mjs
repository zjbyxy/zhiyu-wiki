import { _electron as electron } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';
import { zipSync, strToU8 } from 'fflate';
const pkg = JSON.parse(await fs.readFile('package.json', 'utf8')),
  packaged = process.argv.includes('--packaged');
await fs.mkdir('.test-build/work', { recursive: true });
await fs.mkdir('test-results', { recursive: true });
const work = await fs.mkdtemp(path.resolve('.test-build/work/vision-ui-')),
  root = path.join(work, '图片测试库'),
  profile = path.join(work, 'profile');
await fs.mkdir(path.join(root, 'wiki'), { recursive: true });
await fs.mkdir(path.join(root, 'sources'));
await fs.writeFile(path.join(root, 'wiki/index.md'), '# 索引');
const canvas = createCanvas(600, 300),
  ctx = canvas.getContext('2d');
ctx.fillStyle = '#fff';
ctx.fillRect(0, 0, 600, 300);
ctx.fillStyle = '#ff7d26';
ctx.fillRect(60, 80, 130, 130);
ctx.fillStyle = '#42b9b0';
ctx.beginPath();
ctx.arc(440, 145, 65, 0, Math.PI * 2);
ctx.fill();
ctx.strokeStyle = '#333';
ctx.lineWidth = 4;
ctx.beginPath();
ctx.moveTo(200, 145);
ctx.lineTo(350, 145);
ctx.lineTo(330, 130);
ctx.moveTo(350, 145);
ctx.lineTo(330, 160);
ctx.stroke();
await fs.writeFile(path.join(root, 'sources/流程图.png'), canvas.toBuffer('image/png'));
const pdf = await PDFDocument.create();
pdf.addPage([240, 120]);
pdf.addPage([120, 240]);
await fs.writeFile(path.join(root, 'sources/两页.pdf'), await pdf.save());
await fs.writeFile(
  path.join(root, 'sources/表格.docx'),
  zipSync({
    'word/document.xml': strToU8(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p><w:r><w:t>物料</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>数量 kg</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>钢材</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>20</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'
    )
  })
);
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
  await app.evaluate(({ dialog, BrowserWindow }, root) => {
    if (!process.env.LLMWIKI_TEST_HIDE) BrowserWindow.getAllWindows()[0].show();
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    globalThis.visualCalls = [];
    globalThis.holdVision = false;
    globalThis.visionStarted = false;
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(init.body),
        visual = Array.isArray(body.messages?.[1]?.content);
      if (visual) {
        globalThis.visualCalls.push(body);
        if (globalThis.holdVision) {
          globalThis.visionStarted = true;
          await new Promise((_r, reject) =>
            init.signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true })
          );
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    description: '流程图：红色方框经过箭头连接蓝色圆形。',
                    uncertainties: ['没有标注比例。']
                  })
                }
              }
            ]
          })
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({ answer: '流程图从方框指向圆形 [1]', insufficient: false })
              }
            }
          ]
        })
      );
    };
  }, root);
  const invoke = (m, a) => page.evaluate(([m, a]) => window.wiki.invoke(m, a), [m, a]);
  const wait = async (method, args) => {
    for (let i = 0; i < 300; i++) {
      const s = await invoke(method, args);
      if (s.job?.status !== 'running') return s;
      await page.waitForTimeout(30);
    }
    throw Error('job timeout');
  };
  await page.getByRole('button', { name: '打开已有知识库', exact: true }).click();
  await page.getByRole('heading', { name: '从第一份资料开始' }).waitFor();
  const nav = page.getByRole('navigation', { name: '主导航' });
  await nav.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '扫描件 OCR', exact: true }).click();
  await page.getByLabel('视觉服务地址', { exact: true }).fill('http://localhost:12345/v1');
  await page.getByLabel('视觉模型名称', { exact: true }).fill('fixture-vision');
  await page.getByLabel('视觉 API 密钥', { exact: true }).fill('vision-fixture-private-key');
  await page.getByRole('checkbox', { name: /我了解：点击/ }).check();
  await page.getByRole('button', { name: '保存并测试视觉连接', exact: true }).click();
  await page.getByText('图片接口验证成功；这不代表识别内容一定准确。', { exact: true }).waitFor();
  const config = await fs.readFile(path.join(profile, 'settings.json'), 'utf8');
  assert.ok(!config.includes('vision-fixture-private-key'));
  assert.ok(JSON.parse(config).vision.encryptedKey);
  assert.equal((await invoke('boot')).settings.hasKey, false);
  if (!packaged) await page.screenshot({ path: 'test-results/vision-settings.png' });
  await nav.getByRole('button', { name: '文档管理', exact: true }).click();
  await page.locator('.source-name').filter({ hasText: '流程图.png' }).click();
  await page.getByRole('dialog', { name: '资料预览' }).waitFor();
  await page.getByLabel('选择图片或页面').selectOption('image');
  await page.locator('.source-image').waitFor();
  assert.equal((await app.evaluate(() => globalThis.visualCalls)).length, 1);
  assert.equal((await invoke('source.preview', { path: 'sources/流程图.png' })).blocks.length, 0);
  await page.getByRole('button', { name: '生成图片解读', exact: true }).click();
  await page.getByLabel('图片解读草稿').waitFor();
  assert.equal((await invoke('source.preview', { path: 'sources/流程图.png' })).blocks.length, 0);
  await page
    .getByLabel('图片解读草稿')
    .fill('流程图：橙色方框通过向右箭头连接青色圆形。人工核对。');
  await page.getByRole('button', { name: '确认并用于检索', exact: true }).click();
  await page.getByRole('heading', { name: '已确认 · 用于检索', exact: true }).waitFor();
  assert.match(
    (await invoke('source.preview', { path: 'sources/流程图.png' })).blocks[0].text,
    /人工核对/
  );
  if (!packaged) await page.screenshot({ path: 'test-results/vision-preview.png' });
  await page.getByRole('button', { name: '关闭资料预览' }).click();
  await invoke('settings.save', {
    baseUrl: 'http://localhost:12345/v1',
    model: 'fixture-chat',
    key: '',
    consent: true
  });
  let state = await invoke('intelligence.state');
  await invoke('intelligence.configure', {
    ...state.options,
    wiki: false,
    sources: true,
    mode: 'always'
  });
  await invoke('intelligence.ask', { question: '流程图' });
  state = await wait('intelligence.state');
  assert.equal(state.job.status, 'completed');
  assert.equal(state.answers[0].evidence[0].path, 'sources/流程图.png');
  assert.match(state.answers[0].evidence[0].location, /视觉模型解读/);
  assert.equal((await app.evaluate(() => globalThis.visualCalls)).length, 2);
  await page.locator('.source-name').filter({ hasText: '流程图.png' }).click();
  await page.getByLabel('选择图片或页面').selectOption('image');
  await page.getByRole('button', { name: '从检索中排除', exact: true }).click();
  await page.getByRole('heading', { name: '待确认的解读草稿', exact: true }).waitFor();
  assert.equal((await invoke('source.preview', { path: 'sources/流程图.png' })).blocks.length, 0);
  await app.evaluate(() => {
    globalThis.holdVision = true;
  });
  await page.getByRole('button', { name: '生成图片解读', exact: true }).click();
  for (let i = 0; i < 200 && !(await app.evaluate(() => globalThis.visionStarted)); i++)
    await page.waitForTimeout(20);
  assert.equal(await app.evaluate(() => globalThis.visionStarted), true);
  await assert.rejects(() => invoke('library.close'));
  await assert.rejects(() =>
    invoke('vision.save', {
      baseUrl: 'http://localhost:7777/v1',
      model: 'other',
      key: '',
      consent: true
    })
  );
  await page.getByRole('button', { name: '取消图片解读', exact: true }).click();
  await wait('vision.state', { path: 'sources/流程图.png' });
  await app.evaluate(() => {
    globalThis.visionStarted = false;
  });
  await page.getByRole('button', { name: '生成图片解读', exact: true }).click();
  await page.getByRole('button', { name: '取消图片解读', exact: true }).waitFor();
  await page.getByRole('button', { name: '关闭资料预览' }).click();
  assert.equal(
    (await wait('vision.state', { path: 'sources/流程图.png' })).job.status,
    'cancelled'
  );
  await app.evaluate(() => {
    globalThis.holdVision = false;
  });
  await page.locator('.source-name').filter({ hasText: '两页.pdf' }).click();
  await page.getByLabel('选择图片或页面').selectOption('page:2');
  await page.locator('.source-image').waitFor();
  assert.ok(
    await page.locator('.source-image').evaluate((img) => img.naturalHeight > img.naturalWidth)
  );
  await page.getByRole('button', { name: '生成图片解读', exact: true }).click();
  await page.getByLabel('图片解读草稿').waitFor();
  await page.getByRole('button', { name: '确认并用于检索', exact: true }).click();
  await page.getByRole('heading', { name: '已确认 · 用于检索', exact: true }).waitFor();
  const partial = await invoke('source.preview', { path: 'sources/两页.pdf' });
  assert.match(partial.blocks[0].location, /PDF 第 2 页/);
  assert.match(partial.warnings.join(''), /正文解析未完成/);
  await page.getByRole('button', { name: '关闭资料预览' }).click();
  await page.locator('.source-name').filter({ hasText: '表格.docx' }).click();
  await page.locator('.source-table').waitFor();
  assert.equal(await page.locator('.source-table td').count(), 4);
  assert.match(await page.locator('.source-table').innerText(), /钢材/);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1040, 720));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  if (!packaged) await page.screenshot({ path: 'test-results/vision-table-small.png' });
  await page.getByRole('button', { name: '关闭资料预览' }).click();
  await invoke('vision.save', {
    baseUrl: 'http://localhost:7777/v1',
    model: 'other',
    key: '',
    consent: false
  });
  const changed = await invoke('vision.settings');
  assert.equal(changed.hasKey, false);
  assert.equal(changed.testedAt, undefined);
  assert.deepEqual(errors, []);
  await fs.writeFile(
    `test-results/vision-${packaged ? 'packaged-' : ''}report.json`,
    JSON.stringify(
      {
        version: pkg.version,
        packaged,
        checks: [
          'separate encrypted vision key',
          'local preview without upload',
          'unconfirmed excluded',
          'edited confirmed caption in cited answers',
          'exclude caption',
          'cancel and busy guards',
          'PDF selected-page partial warning',
          'Word table rendering',
          '1040x720 layout',
          'credential destination binding'
        ],
        errors
      },
      null,
      2
    )
  );
  console.log('Vision UI checks passed');
} finally {
  await app.close();
}
