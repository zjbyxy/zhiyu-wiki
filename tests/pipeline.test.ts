import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { Document, Packer, Paragraph } from 'docx';
import { extract, chunksOf } from '../electron/extract';
import { Library } from '../electron/library';
import { completion, endpoint, TaskRunner } from '../electron/model';

test('four formats extract text with source positions; scanned PDF and broken DOCX fail', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formats-'));
  try {
    fs.writeFileSync(path.join(root, 'a.md'), '# 概念\n\n事实 A\n\n## 限制\n事实 B');
    fs.writeFileSync(path.join(root, 'a.txt'), '文本事实');
    const pdf = await PDFDocument.create();
    const page = pdf.addPage();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    page.drawText('Evidence with source location.', { font });
    fs.writeFileSync(path.join(root, 'a.pdf'), await pdf.save());
    fs.writeFileSync(
      path.join(root, 'a.docx'),
      await Packer.toBuffer(
        new Document({
          sections: [{ children: [new Paragraph('文档中的事实'), new Paragraph('第二段证据')] }]
        })
      )
    );
    for (const name of ['a.md', 'a.txt', 'a.pdf', 'a.docx']) {
      const result = await extract(path.join(root, name), 'sources/' + name);
      assert.ok(result.blocks.length);
      assert.ok(result.blocks.every((b) => b.text && b.location));
      assert.ok(chunksOf(result).every((c) => c.includes('sources/' + name)));
    }
    const empty = await PDFDocument.create();
    empty.addPage();
    fs.writeFileSync(path.join(root, 'scan.pdf'), await empty.save());
    await assert.rejects(extract(path.join(root, 'scan.pdf'), 'sources/scan.pdf'), /未读取页面/);
    fs.writeFileSync(path.join(root, 'broken.docx'), 'broken');
    await assert.rejects(extract(path.join(root, 'broken.docx'), 'sources/broken.docx'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('long text chunks cover every input character and carry locations', () => {
  const text = '长文'.repeat(18000);
  const chunks = chunksOf({
    path: 'sources/长文.md',
    blocks: [{ text, location: '第 1 行' }],
    warnings: []
  });
  assert.ok(chunks.length > 1);
  assert.equal(chunks.map((c) => c.replace(/\n\[来源 [^\]]+\]\n/g, '')).join(''), text);
  assert.ok(chunks.every((c) => c.length <= 12000));
});
const cfg = { baseUrl: 'http://127.0.0.1:1/v1', model: 'test', key: '', consent: true };
async function waitTask(lib: Library, id: string) {
  for (let i = 0; i < 200; i++) {
    const t = lib.tasks().find((t) => t.id === id)!;
    if (['review', 'failed', 'cancelled'].includes(t.status)) return t;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('task timeout');
}
test('ingest remains draft until approved and then updates wiki/index/log', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-')),
    lib = new Library(root, true);
  try {
    fs.writeFileSync(path.join(root, 'sources/test.md'), '# Test\nA fact.');
    const runner = new TaskRunner(
      lib,
      () => cfg,
      async (_c, system) =>
        system.includes('只输出 JSON')
          ? JSON.stringify({
              pages: [
                {
                  path: 'wiki/summaries/Test.md',
                  content: '# Test\nA fact.（第 1 行）',
                  reason: '精读',
                  sources: ['sources/test.md']
                },
                {
                  path: 'wiki/concepts/概念.md',
                  content: '# 概念\n[[summaries/Test]]',
                  reason: '提炼',
                  sources: ['sources/test.md']
                }
              ],
              warnings: []
            })
          : 'A fact. 来源 sources/test.md 第 1 行'
    );
    const t = await waitTask(lib, runner.enqueue(['sources/test.md'], 'ingest').id);
    assert.equal(t.status, 'review');
    assert.equal(lib.read('wiki/summaries/Test.md'), null);
    assert.equal(t.changes.length, 2);
    lib.commit(t.changes, 'test');
    assert.match(lib.read('wiki/summaries/Test.md')!, /来源/);
    assert.ok(lib.read('wiki/index.md')!.includes('Test'));
  } finally {
    lib.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('invalid output, source omission and path traversal never write a page', async () => {
  for (const output of [
    'not json',
    JSON.stringify({
      pages: [{ path: 'raw/evil.md', content: 'evil', sources: ['sources/a.md'] }]
    }),
    JSON.stringify({
      pages: [{ path: 'wiki/concepts/only.md', content: 'x', sources: ['sources/a.md'] }]
    })
  ]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'invalid-')),
      lib = new Library(root, true);
    try {
      fs.writeFileSync(path.join(root, 'sources/a.md'), 'hello');
      const runner = new TaskRunner(
        lib,
        () => cfg,
        async (_c, s) => (s.includes('只输出 JSON') ? output : 'notes')
      );
      const t = await waitTask(lib, runner.enqueue(['sources/a.md'], 'ingest').id);
      assert.equal(t.status, 'failed');
      assert.equal(lib.pages().length, 2);
    } finally {
      lib.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});
test('tasks are serial and cancellation leaves all wiki pages untouched', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cancel-')),
    lib = new Library(root, true);
  try {
    fs.writeFileSync(path.join(root, 'sources/a.md'), 'hello');
    let active = 0,
      max = 0;
    const runner = new TaskRunner(
      lib,
      () => cfg,
      async (_c, _s, _u, signal) => {
        active++;
        max = Math.max(max, active);
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, 100);
          signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(t);
              reject(new Error('cancel'));
            },
            { once: true }
          );
        }).finally(() => active--);
        return 'invalid';
      }
    );
    const a = runner.enqueue(['sources/a.md'], 'ingest'),
      b = runner.enqueue(['sources/a.md'], 'ingest');
    setTimeout(() => runner.cancel(a.id), 20);
    assert.equal((await waitTask(lib, a.id)).status, 'cancelled');
    await waitTask(lib, b.id);
    assert.equal(max, 1);
    assert.equal(lib.pages().length, 2);
  } finally {
    lib.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('HTTP adapter handles auth errors, rate limits, truncation, abort and compatible responses', async () => {
  let mode = 'ok',
    count = 0;
  const server = http.createServer((req, res) => {
    count++;
    if (mode === 'auth') {
      res.writeHead(401);
      res.end('secret detail');
    } else if (mode === 'rate' && count < 2) {
      res.writeHead(429);
      res.end();
    } else if (mode === 'abort') {
      setTimeout(() => res.end('{}'), 400);
    } else {
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [
            { finish_reason: mode === 'length' ? 'length' : 'stop', message: { content: 'OK' } }
          ]
        })
      );
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const config = { ...cfg, baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1` };
  try {
    assert.equal(await completion(config, 'test', 'test'), 'OK');
    mode = 'auth';
    await assert.rejects(completion(config, 'test', 'test'), /鉴权/);
    mode = 'length';
    await assert.rejects(completion(config, 'test', 'test'), /截断/);
    mode = 'rate';
    count = 0;
    assert.equal(await completion(config, 'test', 'test'), 'OK');
    assert.equal(count, 2);
    mode = 'abort';
    await assert.rejects(completion(config, 'test', 'test', AbortSignal.timeout(20)));
    assert.throws(() => endpoint('http://remote.example/v1'), /HTTPS/);
    assert.throws(() => endpoint('https://user:password@example.com/v1'));
    await assert.rejects(completion({ ...config, consent: false }, 'x', 'y'), /发送说明/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
