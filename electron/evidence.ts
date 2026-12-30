import { clauseLookup, clausePriority } from './clauses';
import { buildingTopic, scenarioRank } from './relevance';
import { cleanQuery, terms } from './retrieval';
import type { Corpus } from './passage-index';
import type { RetrievalChunk } from './vector-index';
import type { Evidence } from '../src/intelligence-types';
import { containsChoice, type Focus } from './clarification';

import { passageHints } from '../src/passage-hints';
import { diversify, passageFit, wantsOverview } from './overview';
import { scopeOfAnswer } from './answer-policy';
import { sectionLine } from './chunking';

function headingOnly(text: string) {
  const value = text.trim();
  return (
    /^#{1,6}\s+[^\n]+$/.test(value) ||
    /^第[一二三四五六七八九十百零〇\d]+[章节篇][^。！？\n]{0,70}$/.test(value) ||
    /^(?:目录|索引)(?:\s|$)/.test(value) ||
    (value.length <= 120 && /(?:详见|参见|见第|见表|\[\[|\.{4,}|…{2,})/.test(value))
  );
}

function references(text: string) {
  const result: string[] = [];
  for (const match of text.matchAll(
    /(?:详见|参见|见|依据|按|执行|依照|符合)\s*(?:第|表|图)?\s*(\d+(?:\.\d+){1,5}(?:-\d+)?)|\[\[([^\]\n#|]{2,100})(?:[|#][^\]\n]*)?\]\]/g
  )) {
    const target = match[1] || match[2].replace(/\.md$/i, '').trim();
    if (target && terms(target).length) result.push(target);
  }
  return result;
}

const compact = (s: string) => s.toLowerCase().replace(/\s+/g, '');
const position = (c: RetrievalChunk) => JSON.stringify([c.path, c.block, c.offset]);
const numeric = (s: string) => /^\d+(?:\.\d+)+(?:-\d+)?$/.test(s);
function targetMatches(row: RetrievalChunk, ref: string, from: Evidence) {
  if (headingOnly(row.text) || position(row) === position(from)) return false;
  if (numeric(ref)) {
    // A section number is only meaningful inside its source. Never join unrelated manuals by number.
    if (row.path !== from.path) return false;
    const number = ref.replaceAll('.', '\\.');
    return new RegExp(
      '(?:^|\\n)\\s*(?:#{1,6}\\s*)?(?:第|表|图)?\\s*' + number + '(?![\\d.-])'
    ).test(row.text);
  }
  return true;
}

function canContinue(row: Evidence, next: RetrievalChunk, forward: boolean) {
  if (next.location.includes('视觉模型解读') || row.location.includes('视觉模型解读')) return false;
  const a = forward ? row : next,
    b = forward ? next : row;
  if (/^#{1,6}\s/.test(b.text.trimStart()) || sectionLine.test(b.text.trimStart())) return false;
  if (a.block === b.block) return true;
  if (a.block == null || b.block !== a.block + 1) return false;
  if (/^(?:第 \d+ 页)/.test(a.location)) {
    const page = (c: RetrievalChunk) => Number(c.location.match(/^第 (\d+) 页/)?.[1]);
    return page(b) === page(a) + 1;
  }
  return /^段落|^表格/.test(a.location) && /^段落|^表格/.test(b.location);
}

// For a decision, look for distinct kinds of support instead of returning
// many near-duplicate restatements. Only promote passages tied to the query.
function supportFor(query: string, rows: { row: Evidence; score: number }[], limit: number) {
  if (limit < 4 || scopeOfAnswer(query) !== 'decision') return rows;
  const tokens = terms(query).filter(
    (t) =>
      t.length >= 2 && !/^(可以|能否|允许|是否|需要|应该|必须|使用|规定|要求|安全|禁止)$/.test(t)
  );
  if (!tokens.length) return rows;
  const top = rows.slice(0, Math.max(1, Math.floor(limit / 2)));
  const covered = new Set(top.flatMap((v) => passageHints(v.row.text)));
  const related = rows.slice(top.length).flatMap((v) => {
    const body = compact(v.row.text);
    if (
      headingOnly(v.row.text) ||
      tokens.filter((t) => body.includes(t)).length < Math.min(tokens.length, 2)
    )
      return [];
    const hints = passageHints(v.row.text);
    return hints.length ? [{ v, hints }] : [];
  });
  // Keep the strongest matches. Use the remaining slots for missing context
  // rather than more copies of the same rule. Ties retain retrieval order.
  while (top.length < limit) {
    let next: (typeof related)[number] | undefined,
      best = 0;
    for (const candidate of related) {
      const extra = candidate.hints.filter((h) => !covered.has(h)).length;
      if (extra > best) {
        next = candidate;
        best = extra;
      }
    }
    if (!next) break;
    top.push(next.v);
    for (const h of next.hints) covered.add(h);
  }
  return [...top, ...rows.filter((v) => !top.includes(v))];
}

export function selectEvidence(
  corpus: Corpus,
  query: string,
  candidates: Evidence[],
  topK: number,
  focus?: Focus,
  topic = buildingTopic(query),
  supplements: { row: Evidence; weight: number }[] = []
) {
  const clause = clauseLookup(query);
  if (clause) candidates = candidates.filter((c) => clause.classify(c));
  else if (topic) candidates = candidates.filter(topic.accepts);
  const conflicts = (row: RetrievalChunk) =>
    focus &&
    !containsChoice(row, focus.selected) &&
    focus.others.some((other) => containsChoice(row, other));
  const tokens = terms(query),
    phrase = compact(cleanQuery(query));
  const adjustment = topic && !clause ? scenarioRank(query) : undefined;
  const fit =
    !clause && !focus && !topic?.intent && wantsOverview(query) ? passageFit(query) : undefined;
  const pool = new Map<string, { row: Evidence; score: number }>();
  function add(row: Evidence, base: number) {
    const body = compact(row.text),
      location = compact(row.location);
    const coverage =
      tokens.filter((t) => body.includes(t) || location.includes(t)).length /
      Math.max(1, tokens.length);
    const pointer = headingOnly(row.text);
    const joint =
      !pointer && !clause && !row.origin
        ? topic?.intent?.score(body, compact(row.title + ' ' + row.location))
        : 0;
    // A short cross-reference can still be the only match containing
    // both the named entity and the requested property.
    const fullMatch =
      pointer &&
      !topic &&
      !clause &&
      tokens.length >= 3 &&
      coverage === 1 &&
      /详见|参见/.test(row.text) &&
      !references(row.text).length;
    const score =
      base +
      (pointer ? 0 : (fit?.(row) ?? 0)) +
      (fullMatch ? 1.15 : 0) +
      (joint ?? 0) +
      (adjustment?.(row) ?? 0) +
      (row.clauseMatch ? clausePriority[row.clauseMatch] * 5 : 0) +
      coverage * 1.35 +
      (phrase && body.includes(phrase) ? 0.55 : 0) -
      (pointer ? 1.65 : 0);
    const key = position(row);
    const old = pool.get(key);
    if (!old || old.score < score) pool.set(key, { row, score });
  }
  candidates.forEach((row, i) => add(row, 2.4 / (1 + i * 0.28)));
  for (const { row, weight } of supplements) {
    const original = pool.get(position(row));
    if (original?.row.matchedBy === 'keyword')
      original.row = { ...original.row, matchedBy: 'both' };
    add({ ...row, matchedBy: original?.row.matchedBy ?? 'semantic' }, weight);
  }
  const lookups = new Map<string, RetrievalChunk[]>();
  const matched = new Map<string, string>();
  for (const from of candidates.slice(0, 5)) {
    if (clause && from.clauseMatch === 'mention') continue;
    const lines = from.text
      .split('\n')
      .filter((l) => tokens.some((t) => l.toLowerCase().includes(t)));
    const refs = references(lines.join('\n'));
    if (!refs.length && from.text.length < 350) refs.push(...references(from.text));
    for (const ref of refs) {
      const source = numeric(ref) ? from.path : undefined;
      if (clause && !source) continue;
      const lookup = JSON.stringify([ref, source]);
      if (!lookups.has(lookup)) {
        if (lookups.size >= 3) break;
        lookups.set(lookup, corpus.reference(ref, source));
      }
      const hits = lookups
        .get(lookup)!
        .filter(
          (c) =>
            !conflicts(c) && (source || !topic || topic.accepts(c)) && targetMatches(c, ref, from)
        );
      for (const hit of hits.slice(0, 2)) {
        matched.set(position(hit), ref);
        add({ ...hit, id: 0, score: 0, origin: 'reference' }, headingOnly(from.text) ? 3.15 : 1.9);
      }
    }
  }

  const sorted = () => [...pool.values()].sort((a, b) => b.score - a.score);
  for (const { row, score } of sorted().slice(0, 3)) {
    if (row.clauseMatch === 'mention') continue;
    const text = row.text.trim();
    const heading = headingOnly(text);
    for (const forward of [true, false]) {
      const needsMore = forward
        ? heading ||
          /[：:，,、（(]$/.test(text) ||
          (!/[。；！？.!?]$/.test(text) && text.length >= 600)
        : (row.offset || 0) > 0 ||
          /^表格/.test(row.location) ||
          /^(?:其中|上述|其余|续表|注[：:])/.test(text);
      if (!needsMore) continue;
      const nearby = corpus.adjacent(row, forward);
      if (
        !nearby ||
        conflicts(nearby) ||
        !canContinue(row, nearby, forward) ||
        headingOnly(nearby.text)
      )
        continue;
      const key = position(nearby);
      if (!pool.has(key))
        pool.set(key, {
          row: { ...nearby, id: 0, score: 0, origin: 'neighbor' },
          score: score - (heading ? 0.12 : 0.45)
        });
    }
  }
  const evidence: Evidence[] = [];
  const seen = new Set<string>();
  const ordered = fit ? diversify(sorted()) : sorted();
  for (const { row, score } of clause ? ordered : supportFor(query, ordered, topK)) {
    const parent = row.location
      .split(' · ')
      .slice(1)
      .filter((part) => !part.startsWith('字符 '))
      .join('/');
    const key = compact(parent + '\n' + row.text);
    if (seen.has(key)) continue;
    seen.add(key);
    evidence.push({ ...row, score, id: evidence.length + 1 });
    if (evidence.length === topK) break;
  }
  const referencesUsed = evidence.flatMap((row) => matched.get(position(row)) || []);
  return {
    evidence,
    references: [...new Set(referencesUsed)],
    neighbors: evidence.filter((r) => r.origin === 'neighbor').length
  };
}
