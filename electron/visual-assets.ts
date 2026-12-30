import fs from 'node:fs/promises';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { docxEntries } from './docx-structure';
import type { VisualAsset } from '../src/vision-types';
export const isImage = (p: string) => /\.(png|jpe?g)$/i.test(p);
export function imageDimensions(bytes: Uint8Array) {
  if (bytes.byteLength > 20 * 1024 * 1024) throw new Error('单张图片超过 20 MB');
  const b = Buffer.from(bytes);
  let width = 0,
    height = 0;
  if (b.length >= 24 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    width = b.readUInt32BE(16);
    height = b.readUInt32BE(20);
  } else if (b[0] === 255 && b[1] === 216) {
    let i = 2;
    while (i + 4 < b.length) {
      if (b[i++] !== 255) throw new Error('JPEG 标记无效');
      while (b[i] === 255) i++;
      const marker = b[i++];
      if (marker === 217 || marker === 218) break;
      const len = b.readUInt16BE(i);
      if (len < 2 || i + len > b.length) throw new Error('JPEG 段无效');
      if (
        [192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker) &&
        len >= 7
      ) {
        height = b.readUInt16BE(i + 3);
        width = b.readUInt16BE(i + 5);
        break;
      }
      i += len;
    }
  }
  if (!width || !height || width > 12000 || height > 12000 || width * height > 24000000)
    throw new Error('图片无效或过大：仅支持 PNG/JPEG，最多 2400 万像素、单边 12000 像素');
  return { width, height };
}
async function raster(bytes: Uint8Array) {
  if (bytes.byteLength > 20 * 1024 * 1024) throw new Error('单张图片超过 20 MB');
  imageDimensions(bytes);
  const img = await loadImage(Buffer.from(bytes));
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const canvas = createCanvas(
      Math.max(1, Math.round(img.width * scale)),
      Math.max(1, Math.round(img.height * scale))
    ),
    ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.9);
}
async function openPdf(file: string) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(await fs.readFile(file)), useSystemFonts: true });
  try {
    return { task, pdf: await task.promise };
  } catch (e) {
    await task.destroy();
    throw e;
  }
}
export async function visualAssets(file: string): Promise<VisualAsset[]> {
  if ((await fs.stat(file)).size > 50 * 1024 * 1024) throw new Error('资料超过 50 MB');
  if (isImage(file)) {
    imageDimensions(await fs.readFile(file));
    return [{ id: 'image', location: '图片原文' }];
  }
  if (path.extname(file).toLowerCase() === '.docx') {
    const files = await docxEntries(file, true);
    return Object.keys(files)
      .filter((n) => n.startsWith('word/media/'))
      .sort()
      .map((id) => ({ id, location: 'Word 内嵌图片 ' + path.posix.basename(id) }));
  }
  if (path.extname(file).toLowerCase() === '.pdf') {
    const { task, pdf } = await openPdf(file);
    try {
      if (pdf.numPages > 2000) throw new Error('PDF 超过 2000 页，请拆分后选择');
      return Array.from({ length: pdf.numPages }, (_, i) => ({
        id: 'page:' + (i + 1),
        location: `PDF 第 ${i + 1} 页`
      }));
    } finally {
      await task.destroy();
    }
  }
  return [];
}
export type PageMark = { offset: number; text: string };
export async function visualData(
  file: string,
  assetId: string,
  signal?: AbortSignal,
  mark?: PageMark
): Promise<{ dataUrl: string; location: string; highlighted?: boolean }> {
  signal?.throwIfAborted();
  if ((await fs.stat(file)).size > 50 * 1024 * 1024) throw new Error('资料超过 50 MB');
  if (isImage(file)) {
    if (assetId !== 'image') throw new Error('无效图片标识');
    return { dataUrl: await raster(await fs.readFile(file)), location: '图片原文' };
  }
  if (path.extname(file).toLowerCase() === '.docx') {
    if (!/^word\/media\/[^/]+\.(png|jpe?g)$/i.test(assetId)) throw new Error('无效 Word 图片标识');
    const files = await docxEntries(file, true);
    if (!files[assetId]) throw new Error('Word 图片不存在');
    return {
      dataUrl: await raster(files[assetId]),
      location: 'Word 内嵌图片 ' + path.posix.basename(assetId)
    };
  }
  if (path.extname(file).toLowerCase() !== '.pdf' || !/^page:[1-9]\d*$/.test(assetId))
    throw new Error('无效视觉资料或页码');
  const { task, pdf } = await openPdf(file);
  try {
    const n = Number(assetId.slice(5));
    if (n > pdf.numPages) throw new Error('PDF 页码超出范围');
    const page = await pdf.getPage(n),
      base = page.getViewport({ scale: 1 }),
      viewport = page.getViewport({ scale: Math.min(2, 1600 / Math.max(base.width, base.height)) });
    const canvas = createCanvas(
      Math.max(1, Math.ceil(viewport.width)),
      Math.max(1, Math.ceil(viewport.height))
    );
    const rendering = page.render({
        canvas: canvas as any,
        canvasContext: canvas.getContext('2d') as any,
        viewport
      }),
      cancel = () => rendering.cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      await rendering.promise;
      signal?.throwIfAborted();
      let highlighted = false;
      // Only the local preview gets a highlight. Match the exact text assembled by extract().
      if (
        mark &&
        Number.isSafeInteger(mark.offset) &&
        mark.offset >= 0 &&
        typeof mark.text === 'string' &&
        mark.text.length > 0 &&
        mark.text.length <= 1400
      ) {
        const { items } = await page.getTextContent();
        const full = items.map((x) => ('str' in x ? x.str + (x.hasEOL ? '\n' : ' ') : '')).join('');
        const start = full.length - full.trimStart().length + mark.offset;
        if (full.startsWith(mark.text, start)) {
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = 'rgba(255,188,32,0.38)';
          let cursor = 0;
          for (const item of items) {
            if (!('str' in item)) continue;
            const end = cursor + item.str.length;
            const [a, b, c, d, x, y] = item.transform;
            if (
              end > start &&
              cursor < start + mark.text.length &&
              item.str.trim() &&
              a > 0 &&
              d > 0 &&
              !b &&
              !c &&
              item.dir === 'ltr'
            ) {
              const [x1, y1] = viewport.convertToViewportPoint(x, y - item.height * 0.2);
              const [x2, y2] = viewport.convertToViewportPoint(
                x + item.width,
                y + item.height * 0.85
              );
              ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
              highlighted = true;
            }
            cursor = end + 1;
          }
        }
      }
      return {
        dataUrl: canvas.toDataURL('image/jpeg', 0.9),
        location: `PDF 第 ${n} 页`,
        highlighted
      };
    } finally {
      signal?.removeEventListener('abort', cancel);
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
}
export function visionTestImage() {
  const canvas = createCanvas(240, 120),
    ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 240, 120);
  ctx.fillStyle = '#e93838';
  ctx.fillRect(20, 20, 60, 60);
  ctx.fillStyle = '#2477dd';
  ctx.beginPath();
  ctx.arc(160, 50, 30, 0, Math.PI * 2);
  ctx.fill();
  return canvas.toDataURL('image/png');
}
