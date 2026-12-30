import type { SourceBlock } from '../src/shared';
import type { RetrievalChunk } from './vector-index';

// Require a clause number or an explicit 条. Decimal measurements start lines too.
export const sectionLine =
  /^[ \t]*(?:第[一二三四五六七八九十百零〇\d]+[章节篇]|(?:第\s*)?\d+(?:(?:\.\d+){2,5}(?:[ \t]*条)?|(?:\.\d+)?[ \t]*条)(?=[ \t]|$))/;
const nextSection = new RegExp('\\n' + sectionLine.source.slice(1), 'm');

// Table headers travel as location metadata. The excerpt stays byte-for-byte
// traceable in the original Markdown, including rows on a continuation chunk.
function* markdownTables(raw: string) {
  if (!raw.includes('|') || !raw.includes('---')) return;
  let previous = '',
    from = 0,
    table: { from: number; header: string } | undefined;
  for (const line of raw.matchAll(/[^\n]*\n|[^\n]+$/g)) {
    const value = line[0].trim();
    if (table && !value.includes('|')) {
      yield { ...table, end: line.index };
      table = undefined;
    }
    if (
      !table &&
      previous.includes('|') &&
      value.includes('|') &&
      value
        .replace(/^\||\|$/g, '')
        .split('|')
        .every((cell) => /^:?-{3,}:?$/.test(cell.trim()))
    ) {
      table = { from, header: previous.slice(0, 160) };
    }
    previous = value;
    from = line.index;
  }
  if (table) yield { ...table, end: raw.length };
}

// Offsets refer to the unmodified extraction, including CRLF and table row labels.
export function* passages(
  path: string,
  title: string,
  digest: string,
  blocks: SourceBlock[]
): Generator<RetrievalChunk> {
  const headings: string[] = [];
  let chapter = '',
    clause = '';
  for (const [block, b] of blocks.entries()) {
    const raw = b.text;
    const header = b.table ? raw.split('\n', 1)[0].slice(0, 320) : '';
    const tables = markdownTables(!b.table && /\.md$/i.test(path) ? raw : '');
    let table = tables.next().value;
    let offset = 0;
    while (offset < raw.length) {
      if (table && offset >= table.end) table = tables.next().value;
      const inside = table && offset >= table.from;
      const end = table ? (inside ? table.end : table.from) : raw.length;
      const first = !inside && raw.slice(offset, offset + 200).match(/^(#{1,6})[ \t]+([^\r\n]+)/);
      if (first) {
        headings.length = first[1].length - 1;
        headings.push(first[2].trim());
        chapter = '';
        clause = '';
      }
      const marked =
        !inside &&
        !b.table &&
        b.kind !== 'image' &&
        raw.slice(offset, offset + 160).match(sectionLine);
      if (marked) {
        if (/[章节篇]/.test(marked[0])) {
          chapter = raw
            .slice(offset, offset + 80)
            .split(/\r?\n/, 1)[0]
            .trim();
          clause = '';
        } else clause = marked[0].trim();
      }
      const prefix = offset && header ? header + '\n' : '';
      const capacity = 1400 - prefix.length;
      const window = raw.slice(offset, Math.min(offset + capacity, end));
      let heading = inside ? -1 : window.search(/\n(?=#{1,6}[ \t])/);
      if (!inside && !b.table && b.kind !== 'image') {
        const boundary = window.search(nextSection);
        if (boundary >= 0 && (heading < 0 || boundary < heading)) heading = boundary;
      }
      let size = window.length;
      if (heading >= 0) size = heading + 1;
      else if (offset + size < end) {
        // Prefer a complete clause, then paragraph, then row, then sentence.
        for (const rule of [/\n(?=\d+(?:\.\d+){1,5}\s)/g, /\n(?=\r?\n)/g, /\n/g, /[。！？；]/g]) {
          let end = 0;
          for (const m of window.matchAll(rule)) end = m.index + 1;
          if (end > capacity * 0.45) {
            size = end;
            break;
          }
        }
        if (/[\uD800-\uDBFF]/.test(window[size - 1])) size--;
      }
      const text = window.slice(0, size);
      const section =
        b.kind === 'image'
          ? ''
          : [...headings, chapter, clause].filter(Boolean).join(' / ').slice(-180);
      if (text.trim())
        yield {
          path,
          title,
          hash: digest,
          block,
          offset,
          text: prefix + text,
          location: [
            b.location,
            section,
            inside && table ? '表头 ' + table.header : '',
            offset || size < raw.length ? '字符 ' + (offset + 1) + '–' + (offset + size) : ''
          ]
            .filter(Boolean)
            .join(' · ')
        };
      offset += size;
    }
  }
}
