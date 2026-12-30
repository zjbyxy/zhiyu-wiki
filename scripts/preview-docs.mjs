// Capture only the isolated example. Never read a user profile or contact a provider.
import { _electron as electron } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const output = 'test-results/preview';
await fs.mkdir(output, { recursive: true });
await fs.mkdir('.test-build/work', { recursive: true });
const base = await fs.mkdtemp(path.resolve('.test-build/work/preview-'));
const root = path.join(base, '示例知识库');
await fs.mkdir(root);
const app = await electron.launch({
  timeout: 60000,
  args: [process.cwd()],
  env: { ...process.env, LLMWIKI_HEADLESS: '1', LLMWIKI_USER_DATA: path.join(base, 'profile') }
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  await app.evaluate(({ BrowserWindow, dialog }, root) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setContentSize(1380, 842);
    window.showInactive();
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    globalThis.fetch = async (_url, options) => {
      const { messages } = JSON.parse(options.body);
      const { evidence } = JSON.parse(messages[1].content);
      const index = evidence.findIndex((item) => item.path === 'wiki/concepts/可追溯知识.md');
      if (index < 0) throw Error('示例词条未进入证据集');
      const cite = ' [' + (index + 1) + ']';
      const answer =
        '**留下一条能回到原文的线索。** 下次读笔记时，沿着这条线索就能核对结论。' +
        cite +
        '\n\n- **记下文件**　保留来源文件的相对路径。' +
        cite +
        '\n- **标出位置**　PDF 标页码，文本记章节或行号。' +
        cite +
        '\n- **分清观点**　把引用、自己的解释和跨资料推论分开写。' +
        cite +
        '\n\n两份材料说法不同时，把各自的适用条件也记下来。' +
        cite;
      return Response.json({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: JSON.stringify({ answer, insufficient: false }) }
          }
        ]
      });
    };
  }, root);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const section = (name) =>
    page
      .getByRole('navigation', { name: '主导航' })
      .getByRole('button', { name, exact: true })
      .click();
  const capture = async (name) => {
    const area = page.locator('.workspace');
    const content = await area.innerText();
    assert.ok(
      !content.includes(base) && !content.includes(process.cwd()) && !/[A-Za-z]:[\\/]/.test(content)
    );
    await page.mouse.move(1, 1);
    console.log('Capture ' + name);
    await area.screenshot({ path: output + '/' + name + '.png', animations: 'disabled' });
  };
  console.log('Creating example');
  await button('用示例资料体验（无需密钥）').click();
  await page.getByRole('heading', { name: '从第一份资料开始' }).waitFor();
  await section('Wiki 知识库');
  await page.locator('.page-item').filter({ hasText: '可追溯知识' }).first().click();
  await page.locator('.reader h1').filter({ hasText: '可追溯知识' }).waitFor();
  await capture('wiki');
  console.log('Running example chat');
  await page.evaluate(() =>
    window.wiki.invoke('settings.save', {
      baseUrl: 'http://localhost:12345/v1',
      model: '演示模型',
      key: '',
      consent: true
    })
  );
  await section('Agent 智能问答');
  await page.getByLabel('流式回答').uncheck();
  await button('更新本地索引').click();
  await page.getByText(/本地索引 · 可检索/).waitFor();
  await page.getByLabel('问答输入').fill('怎样让自己的笔记变成可追溯知识？');
  await button('发送').click();
  await page.getByText('留下一条能回到原文的线索。', { exact: true }).waitFor();
  await page.getByRole('button', { name: /仅看引用 1/ }).click();
  await page.locator('.evidence-item').filter({ hasText: '可追溯知识' }).first().waitFor();
  await capture('chat');
  await section('整理与审阅');
  await button('体验审阅示例').click();
  await button('更新 1').waitFor();
  await capture('review');
  console.log('三幅示例截图已写入 ' + output + '，请人工检查后再替换公开图片。');
} finally {
  await app.close();
}
