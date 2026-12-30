import fs from 'node:fs/promises';
import path from 'node:path';
import { docxStructure } from './docx-structure';
import { isImage, imageDimensions } from './visual-assets';
import type { Extracted, SourceBlock } from '../src/shared';
import { recognizePage } from './ocr';
export type ExtractOptions = {
  ocr?: boolean;
  signal?: AbortSignal;
  progress?: (text: string) => void;
};

export async function extract(
  file: string,
  relative: string,
  options: ExtractOptions = {}
): Promise<Extracted> {
  options.signal?.throwIfAborted();
  const stat = await fs.stat(file);
  if (stat.size > 50 * 1024 * 1024) throw new Error('单个资料超过 50 MB，请拆分后导入。');
  const ext = path.extname(file).toLowerCase();
  const blocks: SourceBlock[] = [],
    warnings: string[] = [];
  if (ext === '.pdf') {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loading = getDocument({
      data: new Uint8Array(await fs.readFile(file)),
      useSystemFonts: true
    });
    const pdf = await loading.promise;
    try {
      let scanned = 0;
      for (let n = 1; n <= pdf.numPages; n++) {
        options.signal?.throwIfAborted();
        options.progress?.(`读取 PDF 第 ${n}/${pdf.numPages} 页`);
        const page = await pdf.getPage(n),
          content = await page.getTextContent();
        let text = content.items
          .map((x) => ('str' in x ? x.str + (x.hasEOL ? '\n' : ' ') : ''))
          .join('')
          .trim();
        let usedOcr = false;
        if (!text && options.ocr) {
          if (++scanned > 30)
            throw new Error('单份 PDF 最多识别 30 个扫描页，请拆分资料；未标记完成');
          options.progress?.(`本地 OCR 第 ${n}/${pdf.numPages} 页`);
          text = (await recognizePage(page, options.signal)).trim();
          usedOcr = true;
        }
        if (text)
          blocks.push({
            text,
            kind: 'text',
            locator: { page: n },
            location: `第 ${n} 页${usedOcr ? '（本地 OCR，请核对原文）' : ''}`
          });
        else warnings.push(`第 ${n} 页未提取到文字，可能为扫描页或空白页`);
        page.cleanup();
      }
    } finally {
      await loading.destroy();
    }
    // A partial PDF must not become a silently "complete" ingestion.
    if (warnings.length)
      throw new Error(
        'PDF 存在未读取页面；请启用 OCR 或检查空白页后重试。' + warnings.slice(0, 8).join('；')
      );
    warnings.push('当前读取 PDF 文字，未理解图片与示意图；表格结构及图文混排请核对原文。');
  } else if (ext === '.docx') {
    const result = await docxStructure(file);
    blocks.push(...result.blocks);
    warnings.push(...result.warnings);
  } else if (isImage(file)) {
    imageDimensions(await fs.readFile(file));
    return {
      path: relative,
      blocks: [],
      warnings: ['图片已导入，尚未解读；在预览中生成图片解读并确认后，才可用于检索与整理。']
    };
  } else if (ext === '.md' || ext === '.txt') {
    const bytes = await fs.readFile(file);
    let content: string;
    if (bytes[0] === 0xff && bytes[1] === 0xfe) content = bytes.subarray(2).toString('utf16le');
    else {
      content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
    const lines = content.split(/\r?\n/);
    let start = 0,
      chunk = '';
    for (let i = 0; i < lines.length; i++) {
      if (/^#{1,6}\s/.test(lines[i]) && chunk.trim()) {
        blocks.push({
          text: chunk,
          kind: 'text',
          locator: { startLine: start + 1, endLine: i },
          location: `第 ${start + 1}–${i} 行`
        });
        start = i;
        chunk = '';
      }
      chunk += lines[i] + '\n';
    }
    if (chunk.trim())
      blocks.push({
        text: chunk,
        kind: 'text',
        locator: { startLine: start + 1, endLine: lines.length },
        location: `第 ${start + 1}–${lines.length} 行`
      });
  } else throw new Error('仅支持 Markdown、TXT、PDF、DOCX、PNG、JPEG');
  if (!blocks.length && ext !== '.docx') throw new Error('没有提取到正文。扫描件需要先进行 OCR。');
  return { path: relative, blocks, warnings };
}

export function chunksOf(source: Extracted, limit = 12000): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const block of source.blocks) {
    const header = `\n[来源 ${source.path} · ${block.location}]\n`;
    for (let i = 0; i < block.text.length; i += limit - header.length) {
      const text = header + block.text.slice(i, i + limit - header.length);
      if (current.length + text.length > limit) {
        chunks.push(current);
        current = '';
      }
      current += text;
    }
  }
  if (current) chunks.push(current);
  return chunks.filter(Boolean);
}
