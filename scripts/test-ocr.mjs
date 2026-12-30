import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';
await fs.mkdir('.test-build/work', { recursive: true });
await build({
  entryPoints: ['electron/extract.ts'],
  outfile: '.test-build/extract-ocr.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external'
});
await fs.copyFile('electron/ocr.ps1', '.test-build/ocr.ps1');
const { extract } = await import('../.test-build/extract-ocr.mjs');
const dir = await fs.mkdtemp(path.resolve('.test-build/work/ocr-'));
const canvas = createCanvas(1400, 650),
  ctx = canvas.getContext('2d');
ctx.fillStyle = 'white';
ctx.fillRect(0, 0, 1400, 650);
ctx.fillStyle = 'black';
ctx.font = '48px "Microsoft YaHei"';
ctx.fillText('知识库扫描测试', 80, 120);
ctx.fillText('苹果种植需要充足阳光。', 80, 220);
ctx.font = '42px Arial';
ctx.fillText('LOCAL OCR TEST 12345', 80, 340);
const pdf = await PDFDocument.create(),
  image = await pdf.embedPng(canvas.toBuffer('image/png')),
  page = pdf.addPage([700, 325]);
page.drawImage(image, { x: 0, y: 0, width: 700, height: 325 });
const file = path.join(dir, '扫描样本.pdf');
await fs.writeFile(file, await pdf.save());
await assert.rejects(extract(file, 'sources/扫描样本.pdf'), /未读取页面/);
const result = await extract(file, 'sources/扫描样本.pdf', { ocr: true, progress: console.log });
assert.match(result.blocks[0].text, /12345/);
assert.match(result.blocks[0].text, /苹果/);
assert.match(result.blocks[0].location, /第 1 页.*OCR/);
const controller = new AbortController();
controller.abort();
await assert.rejects(
  extract(file, 'sources/扫描样本.pdf', { ocr: true, signal: controller.signal })
);
await fs.mkdir('test-results', { recursive: true });
await fs.writeFile(
  'test-results/ocr-report.json',
  JSON.stringify(
    {
      file,
      result,
      checks: ['无 OCR 扫描页失败', '本地中英文 OCR 保留页码', '已取消任务拒绝解析']
    },
    null,
    2
  )
);
console.log(JSON.stringify(result, null, 2));
