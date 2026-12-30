import { _electron as electron } from 'playwright';
import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

const project = process.cwd(),
  packaged = process.argv.includes('--packaged');
const work = path.resolve(project, '.test-build/work/providers-' + Date.now());
await fs.mkdir(work, { recursive: true });
await fs.mkdir('test-results', { recursive: true });
await build({
  entryPoints: ['src/model-providers.ts'],
  outfile: '.test-build/providers.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm'
});
const { modelProviders, completionEndpoint } = await import('../.test-build/providers.mjs');
const pkg = JSON.parse(await fs.readFile('package.json', 'utf8'));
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
  env: { ...process.env, LLMWIKI_USER_DATA: path.join(work, 'profile'), LLMWIKI_HEADLESS: '1' },
  timeout: 60000
});
const errors = [],
  checks = [];
try {
  const page = await application.firstWindow();
  page.setDefaultTimeout(20000);
  page.on('pageerror', (e) => errors.push(e.message));
  await application.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.showInactive();
  });
  await application.evaluate(() => {
    globalThis.providerRequests = [];
    globalThis.fetch = async (url, init) => {
      globalThis.providerRequests.push({
        url: String(url),
        authorization: init.headers.Authorization,
        body: JSON.parse(init.body)
      });
      return new Response(
        JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'OK' } }] }),
        { headers: { 'content-type': 'application/json' } }
      );
    };
  });
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('button', { name: '设置', exact: true })
    .click();
  const picker = page.getByRole('group', { name: '模型服务商' }),
    key = page.locator('input[type=password]'),
    consent = page.getByRole('checkbox', { name: /我了解/ });
  const address = page.getByPlaceholder('https://你的服务地址/v1'),
    model = page.getByPlaceholder('服务商提供的模型 ID');
  async function save(test = false) {
    const expected = {
      baseUrl: await address.inputValue(),
      model: await model.inputValue(),
      hasKey:
        !!(await key.inputValue()) || (await key.getAttribute('placeholder')).includes('已安全保存')
    };
    console.log('Save expectation', JSON.stringify(expected));
    await page
      .getByRole('button', { name: test ? '保存并测试连接' : '保存设置', exact: true })
      .click();
    await page.waitForFunction(
      async (expected) => {
        const s = (await window.wiki.invoke('boot')).settings;
        return (
          s.baseUrl === expected.baseUrl &&
          s.model === expected.model &&
          s.hasKey === expected.hasKey
        );
      },
      expected,
      { polling: 100 }
    );
    await page.waitForFunction(
      () =>
        !document.querySelector('.busy-overlay') &&
        document.querySelector('input[type=password]').value === ''
    );
  }
  for (const [i, p] of modelProviders.entries()) {
    console.log('Check preset ' + p.id);
    await key.fill('unsaved-key-must-not-follow');
    await picker.getByRole('button', { name: new RegExp('^' + p.name) }).click();
    assert.equal(await address.inputValue(), p.baseUrl);
    assert.equal(await model.inputValue(), p.model);
    assert.equal(await key.inputValue(), '');
    assert.equal(await consent.isChecked(), false);
    assert.ok(!(await key.getAttribute('placeholder')).includes('已安全保存'));
    await key.fill('fixture-provider-key-' + i);
    await consent.check();
    await save(true);
    const requests = await application.evaluate(() => globalThis.providerRequests);
    assert.equal(requests.length, i + 1);
    assert.equal(requests[i].url, completionEndpoint(p.baseUrl));
    assert.equal(requests[i].body.model, p.model);
    assert.equal(requests[i].authorization, 'Bearer fixture-provider-key-' + i);
    const settings = await page.evaluate(async () => (await window.wiki.invoke('boot')).settings);
    assert.equal(settings.hasKey, true);
  }
  checks.push('五家预设自动填充、各自密钥与正确请求地址/模型');
  const file = path.join(work, 'profile/settings.json');
  const before = await fs.readFile(file, 'utf8');
  const failedTest = page.getByRole('button', { name: '保存并测试连接', exact: true });
  await picker.getByRole('button', { name: /^DeepSeek/ }).click();
  await consent.check();
  await failedTest.click();
  await page.getByRole('alert').filter({ hasText: '请填写这家服务商的 API 密钥' }).waitFor();
  assert.equal(
    await application.evaluate(() => globalThis.providerRequests.length),
    modelProviders.length
  );
  await key.fill('fixture-rejected');
  await application.evaluate(() => {
    globalThis.normalFetch = globalThis.fetch;
    globalThis.attempts = 0;
  });
  for (const [status, hint] of [
    [401, '鉴权失败'],
    [404, '核对服务地址'],
    [429, '限流'],
    [500, '暂时不可用'],
    [0, '连接超时']
  ]) {
    await application.evaluate((_, status) => {
      globalThis.fetch = async () => {
        globalThis.attempts++;
        if (!status) throw Error('request timed out');
        return new Response('', { status });
      };
    }, status);
    await failedTest.click();
    const alert = page.getByRole('alert').filter({ hasText: hint });
    await page.locator('.model-test-error').waitFor();
    assert.ok(await alert.isVisible(), await page.locator('.model-test-error').innerText());
    assert.match(await alert.innerText(), /原配置保持不变/);
    assert.equal(await fs.readFile(file, 'utf8'), before);
    assert.ok(
      (await page.locator('.model-status').innerText()).includes(modelProviders.at(-1).model)
    );
  }
  assert.equal(await application.evaluate(() => globalThis.attempts), 5);
  await application.evaluate(() => {
    globalThis.fetch = globalThis.normalFetch;
  });
  await page.getByRole('button', { name: '撤销修改' }).click();
  assert.equal(await key.inputValue(), '');
  assert.equal(await model.inputValue(), modelProviders.at(-1).model);
  checks.push('缺密钥不请求，鉴权、地址、限流、服务异常和超时均保留原配置');
  const count = await application.evaluate(() => globalThis.providerRequests.length);
  await picker.getByRole('button', { name: /^DeepSeek/ }).click();
  assert.equal(await application.evaluate(() => globalThis.providerRequests.length), count);
  checks.push('切换预设不发请求');
  await consent.check();
  await save();
  assert.equal(
    (await page.evaluate(async () => (await window.wiki.invoke('boot')).settings)).hasKey,
    false
  );
  const noKey = JSON.parse(await fs.readFile(path.join(work, 'profile/settings.json'), 'utf8'));
  assert.equal(noKey.encryptedKey, undefined);
  checks.push('切换地址留空不会复用已保存密钥');
  await key.fill('fixture-reload-key');
  await save();
  console.log(
    'Before equivalent edit',
    await page.evaluate(async () => (await window.wiki.invoke('boot')).settings)
  );
  await address.fill(modelProviders[0].baseUrl + '/chat/completions/');
  console.log('Equivalent field state', await key.getAttribute('placeholder'));
  await save();
  assert.equal(
    (await page.evaluate(async () => (await window.wiki.invoke('boot')).settings)).hasKey,
    true
  );
  checks.push('同一接口的规范化地址保留密钥');
  await page.reload();
  await page.waitForFunction(
    () =>
      !document.querySelector('.busy-overlay') &&
      document.querySelector('.model-status')?.textContent.includes('deepseek-flash')
  );
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('button', { name: '设置', exact: true })
    .click();
  assert.equal(
    await picker.getByRole('button', { name: /^DeepSeek/ }).getAttribute('aria-pressed'),
    'true'
  );
  assert.ok((await key.getAttribute('placeholder')).includes('已安全保存'));
  const persisted = await fs.readFile(path.join(work, 'profile/settings.json'), 'utf8');
  assert.ok(!persisted.includes('fixture-'));
  assert.ok(JSON.parse(persisted).encryptedKey);
  checks.push('重新加载保持预设、密钥加密存储');
  await picker.getByRole('button', { name: /^自定义/ }).click();
  assert.equal(await address.inputValue(), '');
  assert.equal(await model.inputValue(), '');
  await address.fill('http://127.0.0.1:12345/v1');
  await model.fill('local-model');
  await consent.check();
  await save(true);
  assert.equal(
    (await application.evaluate(() => globalThis.providerRequests.at(-1))).authorization,
    undefined
  );
  checks.push('自定义本机免密服务仍可用');
  await picker.getByRole('button', { name: /^DeepSeek/ }).click();
  if (!packaged) {
    await application.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      w.showInactive();
    });
    await page.screenshot({ path: 'test-results/model-providers.png' });
  }
  assert.deepEqual(errors, []);
  await fs.writeFile(
    `test-results/providers-${packaged ? 'packaged' : 'ui'}-report.json`,
    JSON.stringify({ passed: true, checks, errors }, null, 2)
  );
  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  await application.close();
}
