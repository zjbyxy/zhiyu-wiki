import { _electron as electron } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const work = path.resolve('.test-build/work/library-management-' + Date.now());
await fs.mkdir(work, { recursive: true });
const root = path.join(work, '临时测试库');
await fs.mkdir(root);
const packaged = process.argv.includes('--packaged');
const app = await electron.launch({
  ...(packaged
    ? {
        executablePath: path.resolve(
          JSON.parse(await fs.readFile('package.json', 'utf8')).build.directories.output +
            '/win-unpacked/LLM Wiki.exe'
        ),
        args: []
      }
    : { args: [process.cwd()] }),
  env: { ...process.env, LLMWIKI_USER_DATA: path.join(work, 'profile'), LLMWIKI_HEADLESS: '1' },
  timeout: 60000
});
try {
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await app.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, root);
  await page.getByRole('button', { name: '创建新知识库', exact: true }).click();
  await page.getByRole('heading', { name: '从第一份资料开始', exact: true }).waitFor();
  const before = await fs.readFile(path.join(root, 'wiki/index.md'), 'utf8');
  const external = path.join(work, 'external-source');
  await fs.mkdir(external);
  await fs.writeFile(path.join(external, 'keep.txt'), 'External source must remain');
  await fs.symlink(external, path.join(root, 'raw', 'linked-source'), 'junction');
  const nav = page.getByRole('navigation', { name: '主导航' });
  const settings = async () => {
    await nav.getByRole('button', { name: '设置', exact: true }).click();
    await page
      .locator('.settings-nav')
      .getByRole('button', { name: '知识库', exact: true })
      .click();
  };
  await settings();
  await page.getByRole('button', { name: '从最近列表移除', exact: true }).click();
  await page.getByText('已从最近列表移除；知识库文件仍保留在原位置', { exact: true }).waitFor();
  assert.equal(await fs.readFile(path.join(root, 'wiki/index.md'), 'utf8'), before);
  assert.deepEqual(await page.evaluate(() => window.wiki.invoke('boot').then((b) => b.recent)), []);
  assert.ok(await page.evaluate(() => window.wiki.invoke('library.info')));
  await page.getByRole('button', { name: '关闭知识库', exact: true }).click();
  await page.getByRole('button', { name: '打开已有知识库', exact: true }).waitFor();
  await page.getByRole('button', { name: '打开已有知识库', exact: true }).click();
  await settings();
  // Always default to cancel; an IPC caller cannot bypass the native confirmation.
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async (_win, options) => {
      if (options.defaultId !== 0 || options.cancelId !== 0)
        throw new Error('Unsafe confirmation defaults');
      return { response: 0, checkboxChecked: false };
    };
  });
  await page.getByRole('button', { name: '删除知识库…', exact: true }).click();
  await page.locator('.busy-overlay').waitFor({ state: 'hidden' });
  assert.equal(await fs.readFile(path.join(root, 'wiki/index.md'), 'utf8'), before);
  assert.equal(
    await page.evaluate(() =>
      window.wiki.invoke('library.trash', { root: 'C:\\' }).then(
        () => false,
        () => true
      )
    ),
    true
  );
  // A delayed native dialog must lock concurrent mutations.
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => {
      await new Promise((r) => setTimeout(r, 1000));
      return { response: 0, checkboxChecked: false };
    };
  });
  assert.equal(
    await page.evaluate(async (root) => {
      const deleting = window.wiki.invoke('library.trash', { root });
      await new Promise((r) => setTimeout(r, 100));
      const blocked = await window.wiki.invoke('library.close').then(
        () => false,
        () => true
      );
      await deleting;
      return blocked;
    }, root),
    true
  );
  // Simulated recycle failure must preserve files and reopen the library.
  await app.evaluate(({ dialog, shell }) => {
    globalThis.originalTrashItem = shell.trashItem;
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    shell.trashItem = async () => {
      throw new Error('simulated locked file');
    };
  });
  await page.getByRole('button', { name: '删除知识库…', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: '未执行永久删除' }).waitFor();
  assert.equal(await fs.readFile(path.join(root, 'wiki/index.md'), 'utf8'), before);
  assert.equal((await page.evaluate(() => window.wiki.invoke('library.info'))).root, root);
  await settings();
  if (!packaged)
    await page.screenshot({ path: 'test-results/library-management.png', timeout: 20000 });
  // Exercise the real OS recycle operation only on this isolated test library.
  await app.evaluate(({ shell }) => {
    shell.trashItem = globalThis.originalTrashItem;
  });
  await page.getByRole('button', { name: '删除知识库…', exact: true }).click();
  await page.getByText('知识库已移到系统回收站，可在那里恢复', { exact: true }).waitFor();
  await assert.rejects(fs.access(root));
  assert.equal(
    await fs.readFile(path.join(external, 'keep.txt'), 'utf8'),
    'External source must remain'
  );
  assert.deepEqual(await page.evaluate(() => window.wiki.invoke('boot').then((b) => b.recent)), []);
  assert.equal(
    await page.evaluate(() =>
      window.wiki.invoke('library.info').then(
        () => false,
        () => true
      )
    ),
    true
  );
  assert.deepEqual(errors, []);
  await fs.writeFile(
    'test-results/management' + (packaged ? '-packaged' : '') + '-report.json',
    JSON.stringify(
      {
        passed: true,
        packaged,
        scenarios: [
          'forget keeps files and current library',
          'close and reopen',
          'cancel is safe default',
          'reject wrong root',
          'lock mutations during confirmation',
          'recycle failure preserves and reopens',
          'real isolated folder moved to Windows recycle bin',
          'recent list cleared after successful recycle'
        ],
        rendererErrors: errors
      },
      null,
      2
    )
  );
  console.log('PASS: library management; only the isolated test library was recycled.');
} finally {
  await app.close();
}
