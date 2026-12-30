import type { Extracted } from '../src/shared';

export function localDate(now = new Date()) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
}

// Only touch a top-level scalar in the generated front matter, never an
// existing file or an example embedded in Markdown.
export function stampDraft(text: string, date: string) {
  return text.replace(/^---\r?\n[\s\S]*?\n---(?=\r?\n|$)/, (header) =>
    header.replace(
      /^(updated:[ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^#\r\n"'|>]*?)([ \t]*(?:#[^\r\n]*)?)$/gm,
      (_, key, comment) => key + date + comment
    )
  );
}

// Record physical line numbers, including blank lines, before asking the model.
export function lineMap(source: Extracted) {
  if (!/\.(md|txt)$/i.test(source.path)) return;
  const rows: number[] = [];
  let last = 0;
  for (const block of source.blocks) {
    const { startLine, endLine } = block.locator ?? {};
    if (!startLine || !endLine) return;
    const lines = block.text.split(/\r?\n/);
    for (let i = 0; i < lines.length && startLine + i <= endLine; i++) {
      if (lines[i].trim()) rows.push(startLine + i);
    }
    last = endLine;
  }
  return { rows, last };
}

export function verifyDraftLines(
  text: string,
  source: string,
  info: ReturnType<typeof lineMap>,
  warnings: Set<string>
) {
  if (!info || !text.includes(source)) return text;
  const path = source.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    '(' +
      path +
      '(?:\\]\\])?)[ \\t]*[·：:，,][ \\t]*第[ \\t]*(\\d+)(?:[ \\t]*[-–—至~][ \\t]*(\\d+))?[ \\t]*行',
    'g'
  );
  return text.replace(pattern, (full, ref, from, to) => {
    const start = Number(from),
      end = Number(to ?? from);
    const { rows, last } = info;
    let lo = 0,
      hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rows[mid] < start) lo = mid + 1;
      else hi = mid;
    }
    if (start >= 1 && end <= last && lo < rows.length && rows[lo] <= end) return full;
    // No supported location. Preserve the file reference and flag for review.
    warnings.add('已移除空白或越界的行号，请复核原文位置：' + full);
    return ref;
  });
}
