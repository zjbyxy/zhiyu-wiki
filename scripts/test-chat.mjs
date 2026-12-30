import { _electron as electron } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const project = process.cwd(),
  packaged = process.argv.includes('--packaged'),
  pkg = JSON.parse(await fs.readFile('package.json', 'utf8'));
await fs.mkdir(path.resolve('.test-build/work'), { recursive: true });
const work = await fs.mkdtemp(path.resolve('.test-build/work/chat-ui-')),
  root = path.join(work, '追问测试库');
await fs.mkdir(path.join(root, 'wiki/concepts'), { recursive: true });
await fs.mkdir('test-results', { recursive: true });
await fs.writeFile(path.join(root, 'wiki/index.md'), '# 索引\n[[concepts/检索方法]]');
const source = path.join(root, 'wiki/concepts/检索方法.md');
await fs.writeFile(
  source,
  '# 检索方法\n第一种是关键词检索，第二种是向量检索。向量检索匹配近义表达。'
);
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
try {
  const page = await application.firstWindow(),
    errors = [];
  page.setDefaultTimeout(20000);
  page.on('pageerror', (e) => errors.push(e.message));
  await application.evaluate(({ BrowserWindow, dialog }, root) => {
    BrowserWindow.getAllWindows()[0].show();
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    globalThis.calls = [];
    globalThis.slow = false;
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body),
        system = body.messages[0].content,
        data = JSON.parse(body.messages[1].content);
      globalThis.calls.push({ system, data, stream: body.stream });
      if (globalThis.controlled && body.stream && !system.includes('检索问题改写器')) {
        return new Response(
          new ReadableStream({
            start(stream) {
              const emit = (delta) =>
                stream.enqueue(
                  new TextEncoder().encode(
                    'data: ' + JSON.stringify({ choices: [{ index: 0, delta }] }) + '\r\n\r\n'
                  )
                );
              init.signal.addEventListener('abort', () => stream.error(init.signal.reason), {
                once: true
              });
              emit({ reasoning_content: '不要显示内部字段' });
              emit({ content: '{"answer":"**正在逐段显示**第一段' });
              globalThis.extendStream = () => emit({ content: '\\n\\n新段落内容'.repeat(20) });
              globalThis.finishStream = () => {
                emit({ content: '，完整回答 [1]。","insufficient":false}' });
                stream.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
                stream.close();
              };
            }
          }),
          { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } }
        );
      }
      if (globalThis.slow)
        await new Promise((resolve, reject) => {
          const t = setTimeout(resolve, 30000);
          init.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(t);
              reject(new Error('aborted'));
            },
            { once: true }
          );
        });
      const content = JSON.stringify(
        data.question === '如何导出记录？'
          ? {
              answer: '两种版本都要先登录 [1]。你用的是哪种版本？',
              insufficient: true,
              choices: ['个人版', '团队版']
            }
          : data.question === '青梨书房借阅期限是多少天？'
            ? { answer: '两份资料记录的借阅期限不同【１，２】。', insufficient: true }
            : data.question === '团队版'
              ? { answer: '团队版可以联系管理员申请 [1]。', insufficient: false }
              : data.evidence?.[0]?.path === 'sources/通行.md'
                ? { answer: '测试材料中使用的是“梯段的净宽度” [1]。', insufficient: false }
                : data.evidence?.[0]?.clauseLabel
                  ? { answer: '模拟甲 [1] 与模拟乙 [2]。', insufficient: false }
                  : system.includes('检索问题改写器')
                    ? { query: '向量检索的缺点是什么？' }
                    : {
                        answer: data.history.length
                          ? '向量检索需要建立向量索引，有额外计算成本 [1]。'
                          : '第一种是关键词检索，第二种是向量检索 [1]。',
                        insufficient: false
                      }
      );
      return new Response(
        JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }),
        { headers: { 'content-type': 'application/json' } }
      );
    };
  }, root);
  const invoke = (method, args) =>
    page.evaluate(([m, a]) => window.wiki.invoke(m, a), [method, args]);
  // The main process can finish before React replaces the streaming preview.
  // Wait for the saved turn itself before interacting with details or citations.
  const done = async (expectedQuestion) => {
    for (let i = 0; i < 300; i++) {
      const s = await invoke('intelligence.state');
      if (
        s.job?.status !== 'running' &&
        (!expectedQuestion ||
          s.job?.status !== 'completed' ||
          s.answers[0]?.question === expectedQuestion)
      ) {
        if (s.job?.status === 'completed' && s.answers.length) {
          await page
            .locator('.conversation-turn')
            .last()
            .getByRole('heading', { name: s.answers[0].question, exact: true, level: 2 })
            .waitFor();
        }
        return s;
      }
      await page.waitForTimeout(100);
    }
    throw new Error('Timed out waiting for chat completion');
  };
  await page.getByRole('button', { name: '打开已有知识库', exact: true }).click();
  await page.getByRole('heading', { name: '从第一份资料开始', exact: true }).waitFor();
  await invoke('settings.save', {
    baseUrl: 'http://localhost:12345/v1',
    model: 'fixture',
    key: '',
    consent: true
  });
  const nav = page.getByRole('navigation', { name: '主导航' });
  await nav.getByRole('button', { name: 'Agent 智能问答', exact: true }).click();
  const style = page.getByLabel('回答风格', { exact: true });
  assert.equal(await style.inputValue(), 'natural');
  await style.selectOption('professional');
  await page.getByRole('button', { name: '更新本地索引' }).click();
  await page.getByText(/本地索引 · 可检索/).waitFor();
  assert.equal((await application.evaluate(() => globalThis.calls)).length, 0);
  const send = async (q) => {
    await page.getByLabel('问答输入').fill(q);
    await page.getByRole('button', { name: '发送', exact: true }).click();
    return done(q);
  };
  let state = await send('检索方法有哪些？');
  assert.equal(state.job.status, 'completed');
  const id = state.activeConversationId;
  await page.locator('.conversation-turn').waitFor();
  assert.equal(await page.getByLabel('问答输入').inputValue(), '');
  await fs.writeFile(source, '# 检索方法\n向量检索需要建立向量索引，有额外计算成本。');
  state = await send('第二种有什么缺点？');
  assert.equal(state.job.status, 'completed');
  assert.equal(state.answers.length, 2);
  await page.getByRole('heading', { name: '第二种有什么缺点？', exact: true }).waitFor();
  assert.equal(await page.locator('.conversation-turn').count(), 2);
  const requests = await application.evaluate(() => globalThis.calls);
  assert.equal(requests.length, 3);
  assert.ok(requests[0].system.includes('专业严谨'));
  assert.equal(state.answers[0].style, 'professional');
  assert.ok(state.answers[0].timings.rewrite >= 0);
  assert.equal(requests[1].data.history.length, 1);
  assert.match(requests[2].data.evidence[0].text, /额外计算成本/);
  await page.locator('.conversation-turn').first().locator('.citation-button').click();
  await page.locator('.evidence-item').filter({ hasText: '匹配近义表达' }).waitFor();
  await page.locator('.conversation-turn').last().locator('.citation-button').click();
  await page.locator('.evidence-item').filter({ hasText: '额外计算成本' }).waitFor();
  await page.locator('.answer-details summary').filter({ hasText: '查看回答详情' }).last().click();
  await page.getByText('本轮检索问题', { exact: true }).click();
  await page.getByText('向量检索的缺点是什么？', { exact: true }).waitFor();
  await page.screenshot({
    path: 'test-results/chat-multiturn' + (packaged ? '-packaged' : '') + '.png'
  });
  await style.selectOption('concise');
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  await page.getByRole('heading', { name: '想从知识库中了解什么？' }).waitFor();
  state = await send('向量检索');
  assert.equal(state.answers.length, 1);
  assert.notEqual(state.activeConversationId, id);
  assert.equal(state.answers[0].contextTurns, 0);
  assert.equal(state.answers[0].style, 'concise');
  await style.selectOption('natural');
  await page.locator('.answer-history button').filter({ hasText: '检索方法有哪些？' }).click();
  await page.getByRole('heading', { name: '第二种有什么缺点？' }).waitFor();
  await application.evaluate(() => {
    globalThis.slow = true;
  });
  await page.getByLabel('问答输入').fill('再解释一下');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByRole('button', { name: '停止生成', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '新对话', exact: true }).isDisabled(), true);
  await page.getByRole('button', { name: '停止生成', exact: true }).click();
  state = await done();
  assert.equal(state.job.status, 'cancelled');
  assert.equal(state.answers.length, 2);
  await page.getByRole('button', { name: '重新填写这一问', exact: true }).click();
  assert.equal(await page.getByLabel('问答输入').inputValue(), '再解释一下');
  await invoke('library.close');
  await invoke('library.choose', { create: false });
  state = await invoke('intelligence.state');
  assert.equal(state.activeConversationId, id);
  assert.equal(state.answers.length, 2);
  await page.reload();
  await page.getByRole('button', { name: '打开已有知识库', exact: true }).click();
  await page.getByRole('heading', { name: '从第一份资料开始', exact: true }).waitFor();
  await nav.getByRole('button', { name: 'Agent 智能问答', exact: true }).click();
  await page.getByRole('heading', { name: '第二种有什么缺点？' }).waitFor();
  await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1040, 720)
  );
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByRole('button', { name: /仅看引用/ }).click();
  assert.equal(await page.locator('.evidence-item').count(), 1);
  await page.getByRole('button', { name: /全部片段/ }).click();
  assert.ok((await page.locator('.evidence-item').count()) > 1);
  await page.screenshot({
    path: 'test-results/chat-small' + (packaged ? '-packaged' : '') + '.png'
  });
  await fs.mkdir(path.join(root, 'sources'), { recursive: true });
  await fs.writeFile(
    path.join(root, 'sources/AI面试题.txt'),
    '分场景比较：帮我查一下通道安全设置，比较适用场景。示例问题：帮我查一下疏散通道的净宽。'
  );
  await fs.writeFile(
    path.join(root, 'sources/GB99123-2022.md'),
    '### 7.1.4\n模拟定位目标。\n### 7.1.40\n相邻测试。\n### 7.1.5\n第二条定位目标。'
  );
  await fs.writeFile(
    path.join(root, 'sources/情境.txt'),
    '办公楼疏散通道的净宽见模拟材料甲。隧道疏散通道的净宽见模拟材料乙。'
  );
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  await page.getByRole('heading', { name: '想从知识库中了解什么？' }).waitFor();
  await application.evaluate(() => {
    globalThis.slow = false;
    globalThis.calls = [];
  });
  state = await send('帮我查一下疏散通道的净宽');
  assert.equal(state.answers[0].choices.length, 3);
  await page.getByRole('button', { name: '办公楼', exact: true }).waitFor();
  assert.equal((await application.evaluate(() => globalThis.calls)).length, 0);
  await page.screenshot({ path: 'test-results/clarify.png' });
  await page.getByRole('button', { name: '办公楼', exact: true }).click();
  await page.getByRole('heading', { name: '办公楼', exact: true }).waitFor();
  state = await done();
  assert.match(state.answers[0].searchQuery, /办公楼.*疏散通道/);
  assert.equal((await application.evaluate(() => globalThis.calls)).length, 1);
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  await page.getByRole('heading', { name: '想从知识库中了解什么？' }).waitFor();
  state = await send('请问疏散通道的净宽');
  await page.getByRole('button', { name: '分场景比较', exact: true }).click();
  await page.getByRole('heading', { name: '分场景比较', exact: true }).waitFor();
  state = await done();
  assert.equal(state.answers[0].searchQuery, '疏散通道的净宽');
  assert.deepEqual(
    state.answers[0].evidence.map((e) => e.path),
    ['sources/情境.txt']
  );
  assert.equal(state.answers[0].choices, undefined);
  await page.locator('.answer-details>summary').last().click();
  await page.getByText('检索主题 · 疏散', { exact: true }).last().waitFor();
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  await page.getByRole('heading', { name: '想从知识库中了解什么？' }).waitFor();
  await application.evaluate(() => {
    globalThis.controlled = true;
    globalThis.calls = [];
  });
  await page.getByLabel('问答输入').fill('检索方法有哪些？');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.locator('.stream-output strong').filter({ hasText: '正在逐段显示' }).waitFor();
  assert.doesNotMatch(await page.locator('.live-turn').innerText(), /insufficient|answer|内部字段/);
  assert.equal((await invoke('intelligence.state')).answers.length, 0);
  assert.ok(await page.locator('.evidence-item').count());
  await page.screenshot({
    path: 'test-results/chat-stream' + (packaged ? '-packaged' : '') + '.png'
  });
  await application.evaluate(() => globalThis.extendStream());
  await page.waitForFunction(() => {
    const pane = document.querySelector('.chat-scroll');
    return pane.scrollTop > 50 && pane.scrollHeight - pane.scrollTop - pane.clientHeight < 5;
  });
  await page.locator('.chat-scroll').evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.getByRole('button', { name: /回到最新/ }).waitFor();
  await application.evaluate(() => globalThis.extendStream());
  await page.waitForFunction(() => document.querySelectorAll('.stream-output p').length > 35);
  assert.equal(await page.locator('.chat-scroll').evaluate((el) => el.scrollTop), 0);
  await page.getByRole('button', { name: /回到最新/ }).click();
  assert.ok(await page.locator('.chat-scroll').evaluate((el) => el.scrollTop > 50));
  await nav.getByRole('button', { name: '设置', exact: true }).click();
  await nav.getByRole('button', { name: 'Agent 智能问答', exact: true }).click();
  await page.locator('.stream-output strong').waitFor();
  await page.getByRole('button', { name: '停止生成', exact: true }).click();
  await page.getByRole('button', { name: '重试这一问', exact: true }).waitFor();
  assert.equal((await done()).answers.length, 0);
  await page.getByRole('button', { name: '重试这一问', exact: true }).click();
  await page.locator('.stream-output strong').waitFor();
  await page.getByLabel('问答输入').fill('下一问，不能丢失');
  await application.evaluate(() => globalThis.finishStream());
  await page.locator('.conversation-turn .citation-button').waitFor();
  assert.equal(await page.getByLabel('问答输入').inputValue(), '下一问，不能丢失');
  state = await done();
  assert.equal(state.answers.length, 1);
  assert.match(state.answers[0].answer, /完整回答/);
  assert.equal((await application.evaluate(() => globalThis.calls)).length, 2);
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.copied = text;
        }
      }
    })
  );
  await page.getByRole('button', { name: '复制回答' }).click();
  assert.equal(await page.evaluate(() => window.copied), state.answers[0].answer);
  await page.getByLabel('问答输入').fill('草稿保留');
  await page.getByLabel('搜索对话标题').fill('帮我查一下疏散通道');
  assert.equal(await page.locator('.answer-history button').count(), 1);
  await page.locator('.answer-history button').first().click();
  await page.getByRole('heading', { name: '办公楼', exact: true }).waitFor();
  // Two conversations have the same title. The streaming fixture has one turn.
  const withDraft = page
    .locator('.answer-history button')
    .filter({ hasText: '检索方法有哪些？' })
    .filter({ hasText: /1 轮/ });
  await withDraft.click();
  await page.locator('.conversation-turn .markdown').filter({ hasText: '完整回答' }).waitFor();
  assert.equal(
    (await invoke('intelligence.state')).activeConversationId,
    state.activeConversationId
  );
  assert.equal(await page.getByLabel('问答输入').inputValue(), '草稿保留');
  await page.getByLabel('流式回答', { exact: true }).uncheck();
  state = await send('第二种有什么缺点？');
  assert.equal(state.job.status, 'completed');
  assert.equal((await application.evaluate(() => globalThis.calls.at(-1))).stream, false);
  const count = await application.evaluate(() => globalThis.calls.length);
  state = await send('向量检索有哪些特点？');
  assert.equal(state.job.status, 'completed');
  assert.equal(await application.evaluate(() => globalThis.calls.length), count + 1);
  assert.equal(state.answers[0].timings.rewrite, undefined);
  assert.equal(state.answers[0].style, 'natural');
  assert.ok(
    await page
      .locator('.answer-details')
      .last()
      .evaluate((d) => !d.open)
  );
  await page.locator('.answer-details>summary').last().click();
  await page.locator('.chat-timings').last().waitFor();
  const followup = page.getByRole('button', { name: '展开讲讲', exact: true });
  await page.getByLabel('问答输入').fill('另一条草稿');
  assert.equal(await followup.isDisabled(), true);
  await page.getByLabel('问答输入').fill('');
  const beforeFollow = await application.evaluate(() => globalThis.calls.length);
  await followup.click();
  await page.getByRole('heading', { name: '展开讲讲', exact: true }).waitFor();
  state = await done();
  assert.equal(state.answers[0].searchQuery, '向量检索有哪些特点？');
  assert.equal(await application.evaluate(() => globalThis.calls.length), beforeFollow + 1);
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  await page.getByRole('heading', { name: '想从知识库中了解什么？' }).waitFor();
  state = await send('GB 99123-2022 第7.1.4条');
  assert.equal(state.answers[0].evidence[0].clauseMatch, 'numbered');
  await page.locator('.conversation-turn .citation-button').first().click();
  await page.getByText('条号匹配', { exact: true }).waitFor();
  await page.locator('.answer-details>summary').last().click();
  await page.getByText(/本地条号定位 · GB 99123-2022/).waitFor();
  await page
    .locator('.evidence-item')
    .first()
    .getByRole('button', { name: /查看原文/ })
    .click();
  await page.locator('.located-source').filter({ hasText: '模拟定位目标' }).waitFor();
  await page.getByRole('button', { name: '关闭资料预览', exact: true }).click();
  const originalCalls = await application.evaluate(() => globalThis.calls.length);
  state = await send('对比 GB 99123-2022 第7.1.4条和第7.1.6条');
  assert.equal(state.answers[0].refused, true);
  assert.equal(await application.evaluate(() => globalThis.calls.length), originalCalls);
  await page.locator('.clause-list').last().getByText('未找到', { exact: true }).waitFor();
  state = await send('对比 GB 99123-2022 第7.1.4条和第7.1.5条');
  assert.equal(state.answers[0].refused, false);
  await page.locator('.clause-list').last().getByText('条号匹配 2 / 2', { exact: true }).waitFor();
  await page.screenshot({
    path: 'test-results/compare-clauses' + (packaged ? '-packaged' : '') + '.png'
  });
  await page
    .getByRole('button', { name: '查看 GB 99123-2022 第 7.1.5 条 的原文', exact: true })
    .click();
  await page.locator('.located-source').filter({ hasText: '第二条定位目标' }).waitFor();
  await page.getByRole('button', { name: '关闭资料预览', exact: true }).click();
  await fs.writeFile(
    path.join(root, 'sources/通行.md'),
    '### 4.2.1\n办公建筑内梯段的净宽度见模拟材料。'
  );
  await fs.writeFile(path.join(root, 'sources/其他尺寸.txt'), '办公楼楼梯净高度见模拟材料。');
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  await page.getByRole('heading', { name: '想从知识库中了解什么？' }).waitFor();
  state = await send('办公楼的楼梯至少要留多宽？');
  assert.equal(state.answers[0].retrieval.jointHits, 1);
  assert.match(state.answers[0].answer, /梯段的净宽度/);
  assert.deepEqual(
    state.answers[0].evidence.map((e) => e.path),
    ['sources/通行.md']
  );
  await page.locator('.answer-details>summary').last().click();
  await page.getByText(/联合检索 · 楼梯.*净宽.*办公建筑/).waitFor();
  await page.screenshot({
    path: 'test-results/colloquial' + (packaged ? '-packaged' : '') + '.png'
  });
  await fs.writeFile(
    path.join(root, 'sources/导出手册.txt'),
    '导出记录前必须登录。个人版可通过自助页面办理，团队版可通过管理员申请。'
  );
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  await page.getByRole('heading', { name: '想从知识库中了解什么？' }).waitFor();
  state = await send('如何导出记录？');
  assert.deepEqual(state.answers[0].citations, [1]);
  assert.deepEqual(state.answers[0].choices, ['个人版', '团队版', '分场景比较']);
  const turn = page.locator('.conversation-turn').last();
  await turn.locator('.markdown').filter({ hasText: '两种版本都要先登录' }).waitFor();
  await turn.locator('.cited-passages>summary').click();
  await turn.locator('.cited-passage blockquote').filter({ hasText: '必须登录' }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({
    path: 'test-results/partial-answer' + (packaged ? '-packaged' : '') + '.png'
  });
  await turn.getByRole('button', { name: '定位引用 1 的原文', exact: true }).click();
  await page.locator('.located-source').filter({ hasText: '必须登录' }).waitFor();
  await page.getByRole('button', { name: '关闭资料预览', exact: true }).click();
  await turn.getByRole('button', { name: '团队版', exact: true }).click();
  await page.getByRole('heading', { name: '团队版', exact: true }).waitFor();
  state = await done();
  assert.match(state.answers[0].searchQuery, /团队版.*导出/);
  assert.equal(state.answers[0].choices, undefined);
  assert.match(state.answers[1].answer, /两种版本都要先登录/);
  await fs.writeFile(path.join(root, 'sources/借阅甲.txt'), '青梨书房借阅期限为14天。');
  await fs.writeFile(path.join(root, 'sources/借阅乙.txt'), '青梨书房借阅期限为30天。');
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  await page.getByRole('heading', { name: '想从知识库中了解什么？' }).waitFor();
  state = await send('青梨书房借阅期限是多少天？');
  assert.equal(state.job.status, 'completed', state.job.error);
  const checked = state.answers[0];
  assert.deepEqual(checked.citations, [1, 2]);
  assert.equal(checked.differences?.length, 1);
  await turn.getByText('部分有依据', { exact: true }).waitFor();
  const check = turn.locator('.difference-check');
  await check.locator('summary').click();
  assert.equal(await check.locator('blockquote').count(), 2);
  await page.screenshot({
    path: 'test-results/source-check' + (packaged ? '-packaged' : '') + '.png'
  });
  for (const id of [1, 2]) {
    await check.getByRole('button', { name: '核对差异片段 ' + id, exact: true }).click();
    await page
      .locator('.located-source')
      .filter({ hasText: checked.differences[0].quotes[id - 1] })
      .waitFor();
    await page.getByRole('button', { name: '关闭资料预览', exact: true }).click();
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  await fs.writeFile(
    'test-results/chat' + (packaged ? '-packaged' : '') + '-report.json',
    JSON.stringify(
      {
        passed: true,
        checks: [
          '分组引用、差异对照与双向原文定位',
          '引用筛选与恢复全部片段',
          '快捷追问跳过改写并保护草稿',
          '流式回答过程中编辑下一问',
          '保留已引用的回答、查看快照并继续选择场景',
          '口语尺寸联合检索和候选详情',
          '多条对照、缺项拦截和按条定位',
          '指定规范条号、编号标签和原文定位',
          '分场景比较仅检索原主题，排除面试示例',
          '三种回答风格',
          '跳过独立问题改写',
          '耗时详情',
          '流式显示、停止与重试',
          '暂停跟随、回到最新和切页恢复',
          '复制和草稿切换',
          '非流式兼容',
          '连续追问与改写检索',
          '新对话无历史串入',
          '旧轮与新轮引用分别定位',
          '取消不污染上下文，可重填',
          '切换与重新打开保持会话',
          '1040×720 布局',
          '本地场景澄清和点选后重新检索'
        ],
        rendererErrors: errors
      },
      null,
      2
    )
  );
  console.log('PASS multi-turn chat', packaged ? 'packaged' : 'development');
} catch (e) {
  const page = await application.firstWindow();
  await page.screenshot({ path: 'test-results/chat-failure.png' }).catch(() => {});
  await fs.writeFile('test-results/chat-failure.txt', await page.locator('body').innerText());
  throw e;
} finally {
  await application.close();
}
