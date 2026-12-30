import { _electron as electron } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const pkg = JSON.parse(await fs.readFile('package.json', 'utf8')),
  packaged = process.argv.includes('--packaged');
await fs.mkdir('.test-build/work', { recursive: true });
await fs.mkdir('test-results', { recursive: true });
const work = await fs.mkdtemp(path.resolve('.test-build/work/backup-ui-')),
  root = path.join(work, '原知识库'),
  dest = path.join(work, '迁移');
await fs.mkdir(root);
await fs.mkdir(dest);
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
page.setDefaultTimeout(30000);
const button = (name) => page.getByRole('button', { name, exact: true });
const pick = (...paths) =>
  app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.shift()] });
    dialog.showMessageBox = async () => ({ response: 1 });
  }, paths);
try {
  await pick(root);
  await button('创建新知识库').click();
  await page.getByRole('heading', { name: '从第一份资料开始' }).waitFor();
  await fs.writeFile(path.join(root, 'sources/中文资料.txt'), '复制前的资料');
  await button('设置').click();
  await button('备份与恢复').click();
  await pick(dest);
  await button('创建备份').click();
  await page.getByText('备份已创建', { exact: true }).waitFor();
  const backup = path.join(dest, (await fs.readdir(dest))[0]);
  await fs.writeFile(path.join(root, 'sources/中文资料.txt'), '新的资料');
  await pick(backup);
  await button('校验备份').click();
  await page.getByText('校验通过', { exact: true }).waitFor();
  await page.reload();
  await button('从备份恢复').click();
  await pick(backup, dest);
  await button('恢复到新目录').click();
  await page.getByText('已恢复到新目录', { exact: true }).waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1040, 720));
  const result = page.locator('.backup-result');
  await result.scrollIntoViewIfNeeded();
  // Hidden packaged windows may not paint the first frame after resize.
  await page.waitForFunction(() => window.innerWidth === 1040 && window.innerHeight === 720);
  const capture = async () =>
    page.screenshot({
      timeout: 10000,
      path: 'test-results/backup' + (packaged ? '-packaged' : '') + '.png'
    });
  try {
    await capture();
  } catch (e) {
    if (e.name !== 'TimeoutError') throw e;
    await capture();
  }

  assert.ok(
    await page.locator('.settings-content').evaluate((el) => el.scrollWidth <= el.clientWidth)
  );
  await button('打开恢复的知识库').click();
  await page.getByRole('heading', { name: '从第一份资料开始' }).waitFor();
  const info = await page.evaluate(() => window.wiki.invoke('library.info'));
  assert.notEqual(info.root, root);
  assert.equal(
    await fs.readFile(path.join(info.root, 'sources/中文资料.txt'), 'utf8'),
    '复制前的资料'
  );
  assert.equal(await fs.readFile(path.join(root, 'sources/中文资料.txt'), 'utf8'), '新的资料');
  assert.deepEqual(errors, []);
  console.log(
    'PASS backup, verify, restore through welcome, open and compare libraries',
    pkg.version,
    packaged
  );
} catch (e) {
  await page.screenshot({ path: 'test-results/backup-error.png' });
  console.log(errors);
  throw e;
} finally {
  await app.close();
}
