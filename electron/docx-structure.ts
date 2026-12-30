import fs from 'node:fs/promises';
import { unzipSync } from 'fflate';
import { DOMParser } from '@xmldom/xmldom';
import type { SourceBlock } from '../src/shared';
export async function docxEntries(file: string, images = false) {
  const bytes = await fs.readFile(file);
  if (bytes.length > 50 * 1024 * 1024) throw new Error('Word 文件超过 50 MB');
  let total = 0;
  return unzipSync(bytes, {
    filter: (entry) => {
      const wanted =
        entry.name === 'word/document.xml' ||
        (images && /^word\/media\/[^/]+\.(png|jpe?g)$/i.test(entry.name));
      if (!wanted) return false;
      total += entry.originalSize;
      if (entry.originalSize > 20 * 1024 * 1024 || total > 60 * 1024 * 1024)
        throw new Error('Word 解压内容过大，请拆分文件');
      return true;
    }
  });
}
export async function docxStructure(
  file: string
): Promise<{ blocks: SourceBlock[]; warnings: string[] }> {
  const entries = await docxEntries(file),
    xml = entries['word/document.xml'];
  if (!xml) throw new Error('Word 缺少主文档');
  const content = new TextDecoder().decode(xml);
  if (/<!DOCTYPE|<!ENTITY/i.test(content)) throw new Error('不支持含实体声明的 Word XML');
  const doc = new DOMParser({
    errorHandler: {
      warning: () => {},
      error: () => {
        throw new Error('Word XML 格式错误');
      },
      fatalError: () => {
        throw new Error('Word XML 格式错误');
      }
    }
  }).parseFromString(content, 'text/xml');
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const body = doc.getElementsByTagNameNS(ns, 'body')[0];
  if (!body) throw new Error('Word 正文为空');
  const blocks: SourceBlock[] = [],
    warnings = [
      'Word 保留正文、表格行列与合并标记；页眉、脚注、文本框、修订记录和原始排版未完整还原，请核对原文。'
    ];
  const children = (e: any, name?: string): any[] =>
    Array.from(e.childNodes).filter(
      (x: any) => x.nodeType === 1 && (!name || (x.namespaceURI === ns && x.localName === name))
    );
  const text = (e: any): string => {
    if (e.nodeType === 3) return '';
    if (e.namespaceURI === ns && e.localName === 't') return e.textContent || '';
    if (e.namespaceURI === ns && ['tab', 'br', 'cr'].includes(e.localName))
      return e.localName === 'tab' ? '\t' : '\n';
    return Array.from(e.childNodes || [])
      .map(text)
      .join('');
  };
  let paragraph = 0,
    table = 0,
    cells = 0;
  for (const child of children(body)) {
    if (child.namespaceURI !== ns) continue;
    if (child.localName === 'p') {
      const value = text(child).trim();
      paragraph++;
      if (value)
        blocks.push({
          kind: 'text',
          text: value,
          location: `段落 ${paragraph}`,
          locator: { paragraph }
        });
    } else if (child.localName === 'tbl') {
      table++;
      const rows = children(child, 'tr').map((tr) =>
        children(tr, 'tc').map((tc) => {
          if (++cells > 10000) throw new Error('Word 表格超过 10000 个单元格，请拆分文件');
          if (tc.getElementsByTagNameNS(ns, 'tbl').length)
            warnings.push(`表格 ${table} 含嵌套表格，内部结构按单元格文字提取，请核对原文`);
          const props = children(tc, 'tcPr')[0],
            span = props?.getElementsByTagNameNS(ns, 'gridSpan')[0],
            merge = props?.getElementsByTagNameNS(ns, 'vMerge')[0];
          const colspan = span ? Number(span.getAttributeNS(ns, 'val')) : 1;
          if (!Number.isInteger(colspan) || colspan < 1 || colspan > 100)
            throw new Error('Word 表格列跨度无效');
          return {
            text: children(tc)
              .filter((e) => e.localName !== 'tcPr')
              .map(text)
              .join('\n')
              .trim(),
            colspan,
            merge: merge
              ? ((merge.getAttributeNS(ns, 'val') === 'restart' ? 'start' : 'continue') as
                  | 'start'
                  | 'continue')
              : undefined
          };
        })
      );
      const value = rows
        .map((row, r) => {
          let col = 1;
          return (
            `第 ${r + 1} 行：` +
            row
              .map((cell) => {
                const label = `列 ${col}${cell.colspan > 1 ? '–' + (col + cell.colspan - 1) : ''}`;
                col += cell.colspan;
                return `${label}${cell.merge === 'start' ? '（纵向合并起点）' : cell.merge === 'continue' ? '（延续上方合并单元格）' : ''} = ${cell.text || '（空）'}`;
              })
              .join(' | ')
          );
        })
        .join('\n');
      if (rows.length)
        blocks.push({ kind: 'table', text: value, table: { rows }, location: `表格 ${table}` });
    } else if (child.localName !== 'sectPr')
      warnings.push(`Word 顶层 ${child.localName} 内容未单独解析，请核对原文`);
  }
  if (
    doc.getElementsByTagNameNS(ns, 'drawing').length ||
    doc.getElementsByTagNameNS(ns, 'pict').length
  )
    warnings.push('Word 含图片；图片含义未自动读取，可在预览中选择内嵌图片进行解读。');
  return { blocks, warnings: [...new Set(warnings)] };
}
