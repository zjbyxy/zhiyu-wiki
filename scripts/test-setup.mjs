import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

const pkg = JSON.parse(await fs.readFile('package.json', 'utf8'));
const base = path.resolve('.test-build/work');
await fs.mkdir(base, { recursive: true });
const stage = process.argv[2];
const split = ['--seed', '--verify'].includes(stage);
if (
  split &&
  (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted')
)
  throw Error('Disposable CI runner required');
const work = split
  ? path.join(base, 'installer-test')
  : await fs.mkdtemp(path.join(base, 'setup-'));
const vault = path.join(work, '示例 知识库');
const profile = split ? path.join(process.env.APPDATA, pkg.name) : path.join(work, 'profile');
const exe = split
  ? path.resolve(process.argv[3])
  : process.argv.includes('--packaged')
    ? path.resolve(pkg.build.directories.output, 'win-unpacked/LLM Wiki.exe')
    : undefined;
const previous = process.argv.includes('--previous')
  ? path.resolve('release-0.9.8/win-unpacked/LLM Wiki.exe')
  : undefined;
const fixture = 'upgrade-test-only';
async function run(executablePath, data, callback) {
  const app = await electron.launch({
    ...(executablePath ? { executablePath, args: [] } : { args: [process.cwd()] }),
    env: {
      ...process.env,
      LLMWIKI_USER_DATA: split && data === profile ? '' : data,
      LLMWIKI_HEADLESS: '1'
    },
    timeout: 60000
  });
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.setDefaultTimeout(12000);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
    await page.locator('.welcome').waitFor();
    await callback(app, page);
    assert.deepEqual(errors, []);
  } finally {
    await app.close();
  }
}
async function fingerprint() {
  const files = (await fs.readdir(vault, { recursive: true }))
    .filter((f) => f.endsWith('.md'))
    .sort();
  assert.ok(files.length >= 6);
  const hash = createHash('sha256');
  for (const file of files) hash.update(file).update(await fs.readFile(path.join(vault, file)));
  return hash.digest('hex');
}
if (stage !== '--verify') {
  if (split) await fs.mkdir(work);
  await fs.mkdir(vault);
  await run(previous || exe, profile, async (app, page) => {
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    }, vault);
    const version = await page.evaluate(async (key) => {
      const { version } = await window.wiki.invoke('boot');
      await window.wiki.invoke('library.example');
      await window.wiki.invoke('settings.save', {
        baseUrl: 'http://127.0.0.1:12345/v1',
        model: 'fixture',
        key,
        consent: true
      });
      return version;
    }, fixture);
    assert.equal(version, previous || split ? '0.9.8' : pkg.version);
    console.log('Seed profile created on', version);
  });
  assert.ok(!(await fs.readFile(path.join(profile, 'settings.json'), 'utf8')).includes(fixture));
  await fs.writeFile(path.join(work, 'digest'), await fingerprint());
}
if (stage !== '--seed') {
  await run(exe, profile, async (app, page) => {
    const boot = await page.evaluate(() => window.wiki.invoke('boot'));
    assert.equal(boot.version, pkg.version);
    assert.equal(boot.settings.hasKey, true);
    assert.equal(boot.settings.model, 'fixture');
    assert.ok(boot.recent.includes(vault));
    await app.evaluate((_, key) => {
      globalThis.fetch = async (url, init) => {
        globalThis.matched =
          url === 'http://127.0.0.1:12345/v1/chat/completions' &&
          init.headers.Authorization === 'Bearer ' + key;
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'OK' } }] });
      };
    }, fixture);
    await page.evaluate(async (root) => {
      await window.wiki.invoke('library.recent', { root });
      await window.wiki.invoke('settings.test');
    }, vault);
    assert.equal(await app.evaluate(() => globalThis.matched), true);
    assert.equal(await fingerprint(), await fs.readFile(path.join(work, 'digest'), 'utf8'));
    console.log('Recent vault, Markdown hashes and protected credential verified on', pkg.version);
  });
  await run(exe, path.join(work, 'empty'), async (app, page) => {
    await app.evaluate(({ BrowserWindow, shell }) => {
      BrowserWindow.getAllWindows()[0].setSize(1040, 720);
      shell.openExternal = async (url) => {
        globalThis.opened = url;
      };
      globalThis.calls = [];
      globalThis.fetch = async (url, init) => {
        globalThis.calls.push(String(url));
        if (String(url).endsWith('/api/tags'))
          return Response.json({ models: [{ name: 'embed' }, { name: 'example-chat' }] });
        if (String(url).endsWith('/api/show'))
          return Response.json({
            capabilities: [init.body.includes('embed') ? 'embedding' : 'completion']
          });
        if (String(url).startsWith('https://api.github.com/repos/zjbyxy/zhiyu-wiki/releases?'))
          return Response.json([
            { tag_name: 'v1.0.0', draft: false, prerelease: true, assets: [] }
          ]);
        throw Error('Unexpected request');
      };
    });
    const button = (name) => page.getByRole('button', { name, exact: true });
    await fs.mkdir('test-results', { recursive: true });
    await page.screenshot({ path: 'test-results/setup-welcome.png' });
    await button('离线体验审阅').click();
    await page.getByText('示例 · 不写入知识库').waitFor();
    await button('← 返回欢迎页').click();
    assert.deepEqual(
      await page.evaluate(async () => (await window.wiki.invoke('boot')).recent),
      []
    );
    await button('版本与更新').click();
    assert.deepEqual(await app.evaluate(() => globalThis.calls), []);
    await button('检查更新').click();
    await page.getByText(/未提供 Windows x64/).waitFor();
    await button('打开 GitHub 发布页 ↗').click();
    for (let i = 0; i < 40 && !(await app.evaluate(() => globalThis.opened)); i++)
      await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(
      await app.evaluate(() => globalThis.opened),
      'https://github.com/zjbyxy/zhiyu-wiki/releases'
    );
    await button('模型接入').click();
    await button('检测本机 Ollama').click();
    await button('example-chat').click();
    assert.equal(await page.getByPlaceholder('服务商提供的模型 ID').inputValue(), 'example-chat');
    assert.equal(
      await page.getByPlaceholder('https://你的服务地址/v1').inputValue(),
      'http://127.0.0.1:11434/v1'
    );
    assert.equal(await button('embed').count(), 0);
    assert.equal(await app.evaluate(() => globalThis.calls.length), 4);
    console.log('Offline tour, manual update, local chat model selection OK');
  });
}
