import type { Evidence, SourceDifference } from '../src/intelligence-types';
import { terms } from './retrieval';

// A cue for comparison, not a ruling that two documents contradict one another.
// Require the same surrounding statement. Preserve units, qualifiers and context.
const quantity =
  /(\d+(?:\.\d+)?)\s*(个工作日|工作日|小时|分钟|个月|厘米|毫米|千米|平方米|千克|万元|天|日|年|次|条|份|件|人|米|元|秒|%|mm|cm|km|kg|mb|gb|m²|m)(?![a-z])/i;
const permission = /(不得|不允许|不可(?:以)?|禁止|严禁|允许|可以)(?=[\p{L}])/u;
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

export function sourceDifferences(query: string, rows: Evidence[]): SourceDifference[] {
  if (rows.length < 2) return [];
  const tokens = terms(query).filter(
    (t) => t.length >= 2 && !/^(资料|内容|规定|要求|可以|是否|如何|一般|多少)$/.test(t)
  );
  const seen = new Map<string, { value: string; id: number; quote: string }>();
  const pairs: SourceDifference[] = [];
  for (const row of rows) {
    for (const line of row.text.split(/[。！？；\n]+/)) {
      const quote = line.trim();
      if (quote.length > 180 || quote.length < 5) continue;
      const s = normalize(quote);
      if (!tokens.some((t) => s.includes(t))) continue;
      for (const kind of ['quantity', 'permission'] as const) {
        const m = (kind === 'quantity' ? quantity : permission).exec(s);
        if (!m || m.index < 2) continue;
        const key = s.slice(0, m.index) + '#' + s.slice(m.index + m[1].length);
        const value =
          kind === 'quantity' ? String(Number(m[1])) : /^(允许|可以)$/.test(m[1]) ? 'yes' : 'no';
        const old = seen.get(kind + key);
        if (!old) {
          seen.set(kind + key, { id: row.id, quote, value });
          continue;
        }
        if (
          old.id === row.id ||
          old.value === value ||
          pairs.some((p) => p.first === old.id && p.second === row.id)
        )
          continue;
        pairs.push({ kind, first: old.id, second: row.id, quotes: [old.quote, quote] });
        if (pairs.length === 3) return pairs;
      }
    }
  }
  return pairs;
}
