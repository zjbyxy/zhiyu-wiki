import { _electron as electron } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';

const pkg = JSON.parse(await fs.readFile('package.json', 'utf8')),
  packaged = process.argv.includes('--packaged');
await fs.mkdir('.test-build/work', { recursive: true });
const work = await fs.mkdtemp(path.resolve('.test-build/work/scene-ui-')),
  root = path.join(work, '验收独立库');
await fs.mkdir(root);
const app = await electron.launch({
  ...(packaged
    ? {
        executablePath: path.resolve(pkg.build.directories.output, 'win-unpacked/LLM Wiki.exe'),
        args: []
      }
    : { args: [process.cwd()] }),
  env: { ...process.env, LLMWIKI_USER_DATA: path.join(work, 'profile'), LLMWIKI_HEADLESS: '1' },
  timeout: 60000
});
const page = await app.firstWindow(),
  errors = [];
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
page.on('pageerror', (e) => errors.push(e.message));
page.setDefaultTimeout(15000);
const button = (name) => page.getByRole('button', { name, exact: true });
const sent = [];
const mock = http.createServer(async (req, res) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  sent.push(text);
  if (sent.length === 1) res.writeHead(429).end();
  // Hold the next request open until cancelled by the client.
});
try {
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  await button('评估与优化').click();
  await button('运行本地验收').click();
  await page.getByText('已完成 · 通过 8/8 项').waitFor();
  assert.equal(await button('使用模型验收').isDisabled(), true);
  assert.equal(sent.length, 0);
  await page.locator('.scenario-row summary').first().click();
  await page.locator('.scenario-row pre').first().waitFor();
  await page.evaluate(
    async (baseUrl) => {
      await window.wiki.invoke('settings.save', { baseUrl, model: 'mock', key: '', consent: true });
      // Existing configurations may have consent without a connection test timestamp.
    },
    'http://127.0.0.1:' + mock.address().port + '/v1'
  );
  await page.reload();
  await app.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, root);
  await button('创建新知识库').click();
  await page.getByRole('heading', { name: '从第一份资料开始' }).waitFor();
  await fs.writeFile(path.join(root, 'sources/青梧书房借阅规则.md'), '绝不能发送的内容 QW-PRIVATE');
  await button('评估与优化').click();
  await button('场景验收').click();
  await page.getByText('已完成 · 通过 8/8 项').waitFor();
  await page.getByText(/设置中无连接测试记录/).waitFor();
  await button('使用模型验收').click();
  await button('确认运行一次').click();
  await page.getByText(/模型服务限流/).waitFor();
  assert.equal(sent.length, 1);
  await button('使用模型验收').click();
  await button('确认运行一次').click();
  for (let i = 0; i < 150 && sent.length < 2; i++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(sent.length, 2);
  await button('取消验收').click();
  await page.getByText(/已取消 · 通过/).waitFor();
  assert.ok(sent[0].includes('青梧书房借阅规则.md'));
  assert.ok(!sent.join('').includes('QW-PRIVATE'));
  assert.deepEqual(errors, []);
  console.log(
    'PASS isolated local, mock rate limit, no retries, cancel and privacy',
    pkg.version,
    packaged
  );
} catch (e) {
  console.log(errors, (await page.locator('body').innerText()).slice(0, 540));
  throw e;
} finally {
  mock.closeAllConnections();
  mock.close();
  await app.close();
}
