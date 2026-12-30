import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { zipSync, strToU8 } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { Library } from '../electron/library';
import { docxStructure } from '../electron/docx-structure';
import {
  visualAssets,
  visualData,
  visionTestImage,
  imageDimensions
} from '../electron/visual-assets';
import { VisionService, describeImage } from '../electron/vision';
import { readSource } from '../electron/source-cache';
import { TaskRunner } from '../electron/model';
import { ImportQueue } from '../electron/import-queue';
const cfg = {
  baseUrl: 'http://localhost:12345/v1',
  model: 'vision-fixture',
  key: '',
  consent: true
};
const png = () => Buffer.from(visionTestImage().split(',')[1], 'base64');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-visual-'));
async function done(service: { busy: boolean }) {
  for (let i = 0; i < 400; i++) {
    if (!service.busy) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw Error('timeout');
}
test('Word tables preserve cell values, spans and vertical merges; XML entities and large entries are rejected', async () => {
  const root = tmp(),
    file = path.join(root, '表格.docx');
  try {
    const xml =
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>库存</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>总计 20 kg</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p><w:r><w:t>10</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>';
    fs.writeFileSync(
      file,
      zipSync({ 'word/document.xml': strToU8(xml), 'word/media/diagram.png': png() })
    );
    const parsed = await docxStructure(file);
    assert.equal(parsed.blocks[0].text, '库存');
    assert.equal(parsed.blocks[1].table?.rows[0][0].colspan, 2);
    assert.equal(parsed.blocks[1].table?.rows[1][0].merge, 'continue');
    assert.match(parsed.blocks[1].text, /总计 20 kg/);
    assert.equal((await visualAssets(file))[0].id, 'word/media/diagram.png');
    assert.match((await visualData(file, 'word/media/diagram.png')).dataUrl, /^data:image\/jpeg/);
    await assert.rejects(visualData(file, '../diagram.png'));
    fs.writeFileSync(
      file,
      zipSync({
        'word/document.xml': strToU8('<!DOCTYPE x [<!ENTITY x SYSTEM "file:///secret">]>' + xml)
      })
    );
    await assert.rejects(docxStructure(file), /实体声明/);
    fs.writeFileSync(file, zipSync({ 'word/document.xml': new Uint8Array(21 * 1024 * 1024) }));
    await assert.rejects(docxStructure(file), /解压内容过大/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('PDF overlay matches page text and offset, changes only the rendered preview', async () => {
  const root = tmp(),
    file = path.join(root, 'test.pdf');
  try {
    const doc = await PDFDocument.create();
    doc.addPage([240, 120]).drawText('Cover', { x: 10, y: 50, size: 14 });
    doc.addPage([240, 120]).drawText('Original text', { x: 10, y: 50, size: 14 });
    const bytes = Buffer.from(await doc.save());
    fs.writeFileSync(file, bytes);
    const plain = await visualData(file, 'page:2');
    const show = (offset: number) =>
      visualData(file, 'page:2', undefined, { offset, text: 'text' });
    const matched = await show(9),
      stale = await show(0);
    assert.equal(matched.highlighted, true);
    assert.notEqual(matched.dataUrl, plain.dataUrl);
    assert.equal(stale.highlighted, false);
    assert.equal(stale.dataUrl, plain.dataUrl);
    assert.deepEqual(fs.readFileSync(file), bytes);
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});
test('PDF preview selects just the requested page; raster bounds and invalid page IDs are rejected', async () => {
  const root = tmp(),
    file = path.join(root, '图示.pdf');
  try {
    const pdf = await PDFDocument.create();
    pdf.addPage([240, 120]);
    pdf.addPage([120, 240]);
    fs.writeFileSync(file, await pdf.save());
    assert.equal((await visualAssets(file)).length, 2);
    const result = await visualData(file, 'page:2');
    assert.equal(result.location, 'PDF 第 2 页');
    const dim = imageDimensions(Buffer.from(result.dataUrl.split(',')[1], 'base64'));
    assert.ok(dim.height > dim.width);
    await assert.rejects(visualData(file, 'page:3'), /超出范围/);
    await assert.rejects(visualData(file, 'page:0'));
    assert.throws(() => imageDimensions(Buffer.from('invalid')));
    const oversized = png();
    oversized.writeUInt32BE(25000, 16);
    assert.throws(() => imageDimensions(oversized), /过大/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('image descriptions are excluded until confirmed, editable with revision checks, and invalidated by source edits', async () => {
  const root = tmp(),
    lib = new Library(root, true);
  let calls = 0;
  const svc = new VisionService(
    lib,
    () => cfg,
    async () => {
      calls++;
      return '流程图：红色方框 → 蓝色圆形。';
    }
  );
  try {
    fs.writeFileSync(path.join(root, 'sources/图.png'), png());
    const source = 'sources/图.png';
    assert.equal((await readSource(lib, source)).blocks.length, 0);
    assert.equal(calls, 0);
    const preview = await svc.preview(source, 'image');
    assert.equal(calls, 0);
    svc.generate(source, 'image', preview.sourceHash);
    await done(svc);
    assert.equal(svc.job?.status, 'completed');
    assert.equal((await readSource(lib, source)).blocks.length, 0);
    let note = svc.state(source).notes[0];
    assert.equal(note.accepted, false);
    note = svc.save(source, 'image', note.revision, note.text, true);
    const result = await readSource(lib, source);
    assert.equal(result.blocks[0].kind, 'image');
    assert.match(result.blocks[0].location, /用户已确认/);
    assert.ok(!result.warnings.join('').includes('尚未解读'));
    const snapshot = {
      sourceHashes: { [source]: lib.sourceHash(source) },
      visualHashes: { [source]: lib.visualHash(source) }
    };
    lib.verifySources(snapshot as any);
    assert.throws(() => svc.save(source, 'image', 'stale', 'edited', true), /已改变/);
    note = svc.save(source, 'image', note.revision, '人工核对：箭头从左到右', true);
    assert.throws(() => lib.verifySources(snapshot as any), /图片解读已发生变化/);
    assert.match((await readSource(lib, source)).blocks[0].text, /人工核对/);
    note = svc.save(source, 'image', note.revision, note.text, false);
    assert.equal((await readSource(lib, source)).blocks.length, 0);
    svc.save(source, 'image', note.revision, note.text, true);
    fs.appendFileSync(path.join(root, source), 'changed');
    assert.equal(svc.state(source).notes.length, 0);
    assert.equal((await readSource(lib, source)).blocks.length, 0);
    assert.throws(() => svc.generate(source, 'image', preview.sourceHash), /来源已改变/);
  } finally {
    svc.dispose();
    lib.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('cancel retains accepted notes; changed sources during generation reject output; interrupted jobs never auto-upload', async () => {
  const root = tmp(),
    lib = new Library(root, true);
  let mode = 'ok',
    release: () => void = () => {};
  const svc = new VisionService(
    lib,
    () => cfg,
    async (_c, _image, signal) => {
      if (mode === 'hold')
        await new Promise<void>((resolve, reject) => {
          release = resolve;
          signal?.addEventListener('abort', () => reject(Error('abort')), { once: true });
        });
      return '解读';
    }
  );
  try {
    const source = 'sources/a.png';
    fs.writeFileSync(path.join(root, source), png());
    const digest = lib.sourceHash(source);
    svc.generate(source, 'image', digest);
    await done(svc);
    let note = svc.state(source).notes[0];
    svc.save(source, 'image', note.revision, note.text, true);
    mode = 'hold';
    svc.generate(source, 'image', digest);
    await new Promise((r) => setTimeout(r, 50));
    svc.cancel();
    await done(svc);
    assert.equal(svc.job?.status, 'cancelled');
    assert.equal(svc.state(source).notes[0].accepted, true);
    svc.generate(source, 'image', digest);
    await new Promise((r) => setTimeout(r, 50));
    fs.appendFileSync(path.join(root, source), 'edit');
    release();
    await done(svc);
    assert.equal(svc.job?.status, 'failed');
    assert.equal(svc.state(source).notes.length, 0);
    lib.meta('visionJob', JSON.stringify({ status: 'running' }));
    const recovered = new VisionService(
      lib,
      () => cfg,
      async () => {
        throw Error('must not run');
      }
    );
    assert.equal(recovered.job?.status, 'failed');
    recovered.dispose();
  } finally {
    svc.dispose();
    lib.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('uninterpreted images import as pending and cannot reach an AI ingest call', async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, '库'));
  const lib = new Library(path.join(root, '库'), true);
  let calls = 0;
  try {
    const file = path.join(root, '图.png');
    fs.writeFileSync(file, png());
    const queue = new ImportQueue(
      lib,
      () => false,
      () => {}
    );
    const batch = await queue.plan([file]);
    queue.start(batch.id);
    await done(queue);
    const imported = queue.state()[0];
    assert.equal(imported.items[0].status, 'stored');
    assert.equal(imported.status, 'partial');
    const runner = new TaskRunner(
      lib,
      () => cfg,
      async () => {
        calls++;
        return '';
      }
    );
    const task = runner.enqueue(
      lib.info().sources.map((s) => s.path),
      'ingest'
    );
    await done(runner);
    assert.equal(lib.tasks().find((t) => t.id === task.id)?.status, 'failed');
    assert.equal(calls, 0);
  } finally {
    lib.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('vision HTTP adapter sends only the selected image, rejects malformed responses, truncation, auth failures and redirects', async () => {
  let mode = 'ok',
    body: any,
    count = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      count++;
      body = JSON.parse(raw);
      if (mode === 'auth') {
        res.writeHead(401);
        res.end('private');
      } else if (mode === 'redirect') {
        res.writeHead(302, { location: '/other' });
        res.end();
      } else
        res.end(
          JSON.stringify({
            choices: [
              {
                finish_reason: mode === 'length' ? 'length' : 'stop',
                message: {
                  content:
                    mode === 'bad'
                      ? 'nonsense'
                      : JSON.stringify({
                          description: '红方框和蓝圆形',
                          uncertainties: ['未标注比例']
                        })
                }
              }
            ]
          })
        );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const config = { ...cfg, baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1` };
  try {
    const data = visionTestImage();
    assert.match(await describeImage(config, data), /不确定项/);
    assert.equal(body.messages[1].content[1].image_url.url, data);
    assert.equal(body.messages[1].content.length, 2);
    for (const value of ['bad', 'length', 'auth', 'redirect']) {
      mode = value;
      await assert.rejects(describeImage(config, data));
    }
    const before = count;
    await assert.rejects(describeImage({ ...config, consent: false }, data));
    assert.equal(count, before);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
