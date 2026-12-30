import type { RetrievalChunk } from './vector-index';
import type { Evidence } from '../src/intelligence-types';

// Never remove the whitespace between a standard ID and a following article.
const normalize = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[－—–]/g, '-');
const codePattern =
  /(?:^|[^a-z0-9])(gb|jgj)\s*(\/\s*t)?\s*(\d{2,6})(?!\d)(?:\s*-\s*((?:19|20)\d{2})(?!\d))?/g;
const numberPattern = /(?<![\d.])(\d{1,3}(?:[ \t]*\.[ \t]*\d{1,3}){2,5})(?!\d|\.\d)/g;
const parseCode = (m: RegExpMatchArray) => ({
  series: m[1] + (m[2] ? '/t' : ''),
  id: m[3],
  year: m[4]
});
const codeLabel = (code: ReturnType<typeof parseCode>) =>
  code.series.toUpperCase() + ' ' + code.id + (code.year ? '-' + code.year : '');
export function standards(value: string) {
  return [...normalize(value).matchAll(codePattern)].map(parseCode);
}

// A shared code can own several articles. Never take the Cartesian product
// of two lists or silently turn a range into a comparison of its endpoints.
export function comparisonPlan(
  query: string,
  limit = 20
): { labels: string[]; issue?: string } | undefined {
  const text = normalize(query);
  const codes = [...text.matchAll(codePattern)];
  const numbers = [...text.matchAll(numberPattern)];
  if (!codes.length || !numbers.length || (codes.length === 1 && numbers.length === 1)) return;
  const unclear = {
    labels: [],
    issue: '请把规范号和对应的条号写在一起，例如“GB 99123 第 2.1.1 条与 GB 99124 第 3.1.2 条”。'
  };
  const labels = new Set<string>();
  let owner = -1;
  for (const [i, article] of numbers.entries()) {
    const last = numbers[i - 1];
    if (
      last &&
      /^\s*条?\s*(?:至|到|[-~])\s*第?\s*$/.test(
        text.slice(last.index + last[0].length, article.index)
      )
    ) {
      return { labels: [], issue: '暂不自动展开连续条号。请逐条列出要对照的条号。' };
    }
    const prior = owner;
    while (owner + 1 < codes.length && codes[owner + 1].index < article.index) owner++;
    if (owner < 0) return unclear;
    const number = article[1].replace(/\s/g, '');
    if (owner > prior + 1) {
      const shared = codes.slice(prior + 1, owner + 1).map(parseCode);
      const editions = shared.every(
        (c) => c.series === shared[0].series && c.id === shared[0].id && c.year
      );
      if (
        numbers.length !== 1 ||
        (!editions && !/各自|分别|均|同一条|相同条|两部规范的/.test(text))
      )
        return unclear;
      for (const code of shared) labels.add(codeLabel(code) + ' 第 ' + number + ' 条');
    } else labels.add(codeLabel(parseCode(codes[owner])) + ' 第 ' + number + ' 条');
  }
  if (owner !== codes.length - 1) return unclear;
  if (labels.size > limit)
    return {
      labels: [],
      issue:
        '本次列出了 ' +
        labels.size +
        ' 条，超过当前的 ' +
        limit +
        ' 段证据上限。请分批提问或在检索策略中调高 Top-K。'
    };
  return { labels: [...labels] };
}

export function sourceStandards(row: Pick<RetrievalChunk, 'title' | 'path'>) {
  const declared = standards(row.title + ' ' + row.path.split('/').pop());
  return declared.length ? declared : standards(row.path);
}

export function clauseLookup(query: string) {
  const codes = standards(query);
  if (codes.length !== 1) return;
  // A decimal measurement, a release version, or a list of articles is not
  // a request to restrict the whole search to one clause.
  const matches = [...normalize(query).matchAll(numberPattern)];
  if (matches.length !== 1) return;
  const code = codes[0],
    number = matches[0][1].replace(/\s/g, '');
  const digits = number.split('.');
  const dotted = digits.join('[ \\t]*\\.[ \\t]*');
  const exact = dotted + '(?!\\d|[.-]\\d)';
  const mention = new RegExp('(?<![\\d.])' + exact);
  const line = new RegExp(
    '^[ \\t]*(?:#{1,6}[ \\t]*)?(?:\\*\\*)?(?:第[ \\t]*)?' +
      exact +
      '(?:[ \\t]*条)?(?:\\*\\*)?[ \\t]*',
    'm'
  );
  const same = (other: typeof code) =>
    other.series === code.series &&
    other.id === code.id &&
    (!code.year || !other.year || other.year === code.year);
  const label = codeLabel(code) + ' 第 ' + number + ' 条';
  function classify(row: RetrievalChunk): Evidence['clauseMatch'] {
    const body = normalize(row.text),
      section = normalize(row.location.split(' · ').slice(1).join(' '));
    if (!mention.test(body) && !mention.test(section)) return;
    const name = row.title + ' ' + row.path.split('/').pop();
    const owners = sourceStandards(row);
    const sources = owners.length ? owners : standards(section + '\n' + body);
    if (!sources.some(same)) return;
    // A mention in another document is useful for navigation, not proof that
    // the requested text is present in this edition.
    if (!owners.length || sources.some((s) => !same(s))) return 'mention';
    const marker = line.exec(body);
    const tail = marker
      ? body
          .slice(marker.index + marker[0].length)
          .split(/\n\s*(?:#{1,6}\s*)?\d+(?:\.\d+){2,}/, 1)[0]
          .trim()
      : '';
    const justHeading =
      marker?.[0].includes('#') && !body.slice(marker.index).trim().includes('\n');
    if (
      !marker ||
      !tail ||
      justHeading ||
      /^(?:[.…·]{2,}|\d+$|详见|参见|见第|见表|\[\[)/.test(tail) ||
      /条文索引|目录|清单/.test(section + ' ' + name) ||
      /[.…·]{3,}\s*\d+\s*$/.test(tail)
    )
      return 'mention';
    if (
      /指南|解读|说明|图集|图示|释义|示例|笔记|速查|解答/.test(name + ' ' + section) ||
      row.path.startsWith('wiki/') ||
      (marker.index > 0 && !!body.slice(0, marker.index).trim())
    )
      return 'commentary';
    if (code.year && !sources.some((s) => s.year === code.year)) return 'undated';
    return 'numbered';
  }
  // FTS5 stores numeric components consecutively. No migration is needed.
  return { number, label, phrase: '"' + digits.join(' ') + '"', classify };
}
export const clausePriority = { numbered: 4, undated: 3, commentary: 2, mention: 1 };
