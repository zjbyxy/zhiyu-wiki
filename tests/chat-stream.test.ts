import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { AnswerPreview, readChatStream } from '../electron/chat-stream';
import { Library } from '../electron/library';
import { Intelligence } from '../electron/intelligence';
import { completion } from '../electron/model';
import { defaultRetrieval } from '../src/intelligence-types';

const signal = new AbortController().signal;
const event = (delta: object, finish_reason?: string) =>
  'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\r\n\r\n';
const chunk = (content: string) => event({ content });
function reader(text: string) {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
      controller.close();
    }
  }).getReader();
}

test('只预览顶层回答，按单个字符解码中文、转义和 Unicode 代理对', () => {
  const preview = new AnswerPreview(),
    out: string[] = [];
  const raw =
    '~~~json\n{"choices":[{"answer":"忽略"}],"insufficient":false,"answer":"正文\\n\\"引号\\"\\\\\\u4e2d\\ud83d\\ude00","other":"忽略"}';
  for (const ch of raw) preview.feed(ch, (piece) => out.push(piece));
  assert.equal(out.join(''), '正文\n"引号"\\中😀');
  assert.ok(out.includes('😀'));
});

test('SSE 字节拆包、注释、多行事件、结束标记与统计帧不会混入正文', async () => {
  const md = '**你好**\n\n中文 [1]。',
    json = JSON.stringify({ answer: md, insufficient: false });
  const raw =
    ': heartbeat\r\n\r\n' +
    event({ role: 'assistant', reasoning_content: '私密字段' }) +
    [...json].map((ch) => chunk(ch)).join('') +
    'data: {"choices":\ndata: []}\n\n' +
    event({}, 'stop') +
    'data: [DONE]\n\n';
  let shown = '';
  assert.equal(await readChatStream(reader(raw), signal, (piece) => (shown += piece)), json);
  assert.equal(shown, md);
  assert.equal(
    await readChatStream(reader(chunk(json) + event({}, 'stop')), signal, () => {}),
    json
  );
});

test('不接受断流、截断、空响应、错误帧或内容过滤', async () => {
  const prefix = chunk('{"answer":"未完成","insufficient":false}');
  for (const end of [
    '',
    event({}, 'length'),
    event({}, 'content_filter'),
    'data: {bad}\n\n',
    'data: {"error":{"message":"secret"}}\n\n'
  ]) {
    await assert.rejects(
      readChatStream(reader(prefix + end), signal, () => {}),
      (e) => e instanceof Error && !e.message.includes('secret')
    );
  }
  await assert.rejects(
    readChatStream(reader('data: [DONE]\n\n'), signal, () => {}),
    /正文/
  );
});

test('在无数据的流上停止生成会释放读取器', async () => {
  let cancelled = false;
  const stalled = new ReadableStream<Uint8Array>({
    cancel() {
      cancelled = true;
    }
  });
  const stop = new AbortController();
  const result = readChatStream(stalled.getReader(), stop.signal, () => {});
  stop.abort();
  await assert.rejects(result, { name: 'AbortError' });
  assert.equal(cancelled, true);
});

test('HTTP 在结束前交付首段，非流式 JSON 可兼容，普通请求不强制流式', async () => {
  const requests: boolean[] = [];
  let complete = () => {};
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    requests.push(JSON.parse(body).stream);
    if (requests.length === 1) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=UTF-8' });
      res.write(chunk('{"answer":"开头'));
      complete = () => res.end(chunk('结尾","insufficient":false}') + 'data: [DONE]\n\n');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({ choices: [{ message: { content: '完整响应' }, finish_reason: 'stop' }] })
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const cfg = {
    baseUrl: 'http://127.0.0.1:' + (server.address() as any).port + '/v1',
    model: 'test',
    key: '',
    consent: true
  };
  try {
    let shown = '';
    const result = await completion(cfg, 'system', 'user', AbortSignal.timeout(4000), (piece) => {
      shown += piece;
      if (shown === '开头') complete();
    });
    assert.equal(shown, '开头结尾');
    assert.equal(JSON.parse(result).answer, shown);
    assert.equal(await completion(cfg, 's', 'q', signal, () => {}), '完整响应');
    assert.equal(await completion(cfg, 's', 'q', signal), '完整响应');
    assert.deepEqual(requests, [true, true, false]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('流式草稿只在内存可见，取消、无效编号、原文改变均不写历史', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-stream-')),
    lib = new Library(root, true);
  const file = path.join(root, 'sources/测试.txt');
  fs.writeFileSync(file, '苹果种植方法');
  const cfg = { baseUrl: 'http://localhost:1234/v1', model: 'test', key: '', consent: true };
  let release = () => {},
    mode = 'cancel';
  const service = new Intelligence(
    lib,
    () => cfg,
    async (_c, _s, _q, abort, preview) => {
      preview?.('尚未完成');
      await new Promise<void>((resolve) => {
        release = resolve;
        abort?.addEventListener('abort', () => resolve(), { once: true });
      });
      return JSON.stringify({
        answer: mode === 'invalid' ? '错误 [9]' : '苹果 [1]',
        insufficient: false
      });
    }
  );
  t.after(() => {
    service.dispose();
    lib.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  service.configure({ ...defaultRetrieval, wiki: false });
  for (mode of ['cancel', 'invalid', 'edit', 'ok']) {
    const job = service.ask('苹果');
    for (let i = 0; i < 400 && !service.preview(job.id, 0, false)?.text; i++)
      await new Promise((r) => setTimeout(r, 5));
    assert.equal(service.preview(job.id, 0, false)?.text, '尚未完成');
    assert.ok(service.preview(job.id, 0, false)?.evidence?.length);
    assert.equal(service.preview(job.id, 2, true)?.text, '完成');
    assert.equal(service.preview(job.id, 2, true)?.evidence, undefined);
    assert.equal(service.preview('different', 0, false), null);
    assert.doesNotMatch(lib.meta('intelligenceJob'), /尚未完成/);
    assert.equal(service.state().answers.length, 0);
    if (mode === 'edit') fs.writeFileSync(file, '苹果采摘记录');
    if (mode === 'cancel') service.cancel();
    else release();
    for (let i = 0; i < 400 && service.busy; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(service.preview(job.id, 0, false), null);
    assert.equal(service.state().answers.length, mode === 'ok' ? 1 : 0);
    assert.equal(service.state().retryQuestion, mode === 'ok' ? undefined : '苹果');
    if (mode === 'invalid') assert.match(service.job!.error!, /不存在的证据编号/);
    if (mode === 'edit') assert.match(service.job!.error!, /来源发生变化/);
  }
});
