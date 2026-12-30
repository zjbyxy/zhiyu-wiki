import { clauseLookup, clausePriority } from './clauses';
import { DatabaseSync } from 'node:sqlite';
import type { Evidence } from '../src/intelligence-types';
import type { RetrievalChunk } from './vector-index';

export const MAX_CHUNKS = 100000;

// Keep exact technical identifiers, plus adjacent Chinese characters for unknown terms.
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
function normalize(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/([\p{Script=Han}])[ \t]+(?=[\p{Script=Han}])/gu, '$1');
}
// Keep presentation instructions out of both the FTS query and the embedding.
// Strip only leading requests. Keep negations, identifiers and constraints in
// the rest of the question, including the actual search terms in a follow-up.
const requestPrefix =
  /^(?:分场景比较(?=[：:,，\s])|(?:分别列举|对比|比较)不同场景(?:下)?的|麻烦你?|请问(?:一下)?|请|能否|可以|能不能|能?帮我|能?给我|我?想(?:请教一下|咨询一下|问一下|问下|问问|知道|了解)|我想|能?帮忙|(?:查询|搜索|介绍|解释|找|搜|查)一下|查一查|查查看|查查|搜搜|查找|查下|查询|看看|说说|讲讲|告诉我)[，,：:\s]*/u;
export function lookupText(text: string) {
  const value = text.trim();
  let subject = value;
  while (requestPrefix.test(subject)) subject = subject.replace(requestPrefix, '');
  return subject || value;
}
export function cleanQuery(text: string) {
  return lookupText(normalize(text))
    .replace(
      /(?:能给我讲讲吗|是怎么回事|具体是啥|是啥意思|是啥|是干嘛的|是什么意思|讲了什么|是什么|是多少|有哪些|有什么|怎么做|吗|呢|呀|啊|[？?!！。])+$/u,
      ''
    )
    .trim();
}
function words(value: string, cache?: Map<string, string[]>) {
  const result: string[] = [];
  for (const word of normalize(value).match(/[\p{Script=Han}]+|[a-z0-9]+(?:[._-][a-z0-9]+)*/gu) ||
    []) {
    if (!/^\p{Script=Han}/u.test(word)) {
      const parts = word.split(/[._-]/);
      result.push(...parts);
      if (parts.length > 1) result.push(parts.join(''));
      continue;
    }
    const hit = cache?.get(word);
    if (hit) {
      for (const term of hit) result.push(term);
      continue;
    }
    const start = result.length;
    const chars = Array.from(word);
    if (chars.length === 1) result.push(word);
    for (let i = 1; i < chars.length; i++) result.push(chars[i - 1] + chars[i]);
    if (chars.length > 2)
      for (const part of segmenter.segment(word))
        if (part.segment.length > 2) result.push(part.segment);
    if (cache && chars.length <= 128) {
      if (cache.size >= 2048) cache.clear();
      cache.set(word, result.slice(start));
    }
  }
  return result;
}
const stop = new Set([
  '什么',
  '怎么',
  '如何',
  '多少',
  '一个',
  '这个',
  '哪些',
  '能否',
  '是否',
  '可以',
  '以及',
  '一下',
  '要求',
  'the',
  'is',
  'of',
  'and',
  'what',
  'how'
]);
export function terms(text: string) {
  const input = cleanQuery(text);
  const tokens = input
    .split(/(?:的|是|怎么|什么|如何|哪些|多少|以及|是否)/gu)
    .flatMap((part) => words(part));
  // The index may contain "GB50016" or "GB 50016". Search both spellings
  // without re-tokenizing existing documents or splitting arbitrary model IDs.
  for (const match of input.matchAll(/(?:^|[^a-z0-9])(gb|jgj)\s*(?:\/\s*t\s*)?(\d{2,6})(?!\d)/g)) {
    tokens.push(match[2], match[1] + match[2]);
  }
  const useful = tokens.filter(
    (t) => !stop.has(t) && (!/^\p{Script=Han}$/u.test(t) || input.length === 1)
  );
  return [...new Set(useful.length ? useful : words(input))].slice(0, 64);
}

export function initializeSearch(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS passages(
    id INTEGER PRIMARY KEY,path TEXT NOT NULL,title TEXT NOT NULL,location TEXT NOT NULL,
    text TEXT NOT NULL,hash TEXT NOT NULL,block INTEGER,offset INTEGER);
    CREATE INDEX IF NOT EXISTS passages_by_path ON passages(path);
    CREATE INDEX IF NOT EXISTS passage_position ON passages(path,block,offset);
    CREATE VIRTUAL TABLE IF NOT EXISTS passage_search USING fts5(
      heading,body,content='',contentless_delete=1,detail=full);`);
}
export function writer(db: DatabaseSync) {
  const cache = new Map<string, string[]>();
  const insert = db.prepare(
    'INSERT INTO passages(path,title,location,text,hash,block,offset) VALUES(?,?,?,?,?,?,?)'
  );
  const index = db.prepare('INSERT INTO passage_search(rowid,heading,body) VALUES(?,?,?)');
  return (c: RetrievalChunk) => {
    const { lastInsertRowid } = insert.run(
      c.path,
      c.title,
      c.location,
      c.text,
      c.hash,
      c.block ?? null,
      c.offset ?? null
    );
    const parent = c.location
      .split(' · ')
      .slice(1)
      .filter((part) => !part.startsWith('字符 '))
      .join(' ');
    index.run(
      lastInsertRowid,
      words(c.title + ' ' + parent, cache).join(' '),
      words(c.text, cache).join(' ')
    );
  };
}
export const columns = 'p.path,p.title,p.location,p.text,p.hash,p.block,p.offset';
// A second, bounded FTS lookup keeps a passage with all requested concepts
// eligible even when very common words fill the original BM25 shortlist.
// The writer stores overlapping Han bigrams consecutively before longer words.
export function searchTogether(
  db: DatabaseSync,
  scope: string,
  groups: string[][],
  limit: number
): Evidence[] {
  if (!groups.length || groups.some((group) => !group.length)) return [];
  const match = groups
    .map(
      (group) =>
        '(' +
        group
          .map((word) => {
            if (!/^\p{Script=Han}{2,16}$/u.test(word)) throw Error('无效的联合检索词');
            const pairs = Array.from(word)
              .slice(1)
              .map((_, i) => word.slice(i, i + 2));
            return '"' + pairs.join(' ') + '"';
          })
          .join(' OR ') +
        ')'
    )
    .join(' AND ');
  return db
    .prepare(
      'SELECT ' +
        columns +
        ',0 AS id,-bm25(passage_search,1,2) AS score FROM passage_search ' +
        'JOIN passages p ON passage_search.rowid=p.id WHERE (' +
        scope +
        ') AND passage_search MATCH ? ' +
        'ORDER BY score DESC,p.id LIMIT ?'
    )
    .all(match, limit) as unknown as Evidence[];
}

// A standalone catalogue code needs both halves in the same identifier.
// Avoid treating "ZX-7429" as "ZX OR 7429", including in semantic results.
function codeParts(query: string) {
  const parts = /^([a-z]{2,10})[-_](\d{3,12})$/.exec(cleanQuery(query));
  return parts && !/^(gb|jgj)$/.test(parts[1]) ? parts : undefined;
}
export function identifierQuery(query: string) {
  const parts = codeParts(query);
  if (!parts) return;
  const exact = new RegExp('(?:^|[^a-z0-9])' + parts[1] + '[-_ ]?' + parts[2] + '(?![a-z0-9])');
  return (row: RetrievalChunk) =>
    exact.test(normalize(row.title + '\n' + row.location + '\n' + row.text));
}

export function search(
  db: DatabaseSync,
  scope: string,
  query: string,
  limit: number,
  required?: string
): Evidence[] {
  const clause = clauseLookup(query);
  if (clause) {
    // Look up the whole number *before* BM25 truncation. A long index page
    // full of common digits must not push the named article out of reach.
    const buckets: Evidence[][] = [[], [], [], [], []];
    const rows = db
      .prepare(`SELECT ${columns} FROM passage_search
      JOIN passages p ON passage_search.rowid=p.id
      WHERE (${scope}) AND passage_search MATCH ?`)
      .iterate(clause.phrase);
    for (const item of rows) {
      const row = item as unknown as RetrievalChunk;
      const kind = clause.classify(row);
      if (!kind) continue;
      const score = clausePriority[kind];
      if (buckets[score].length < limit)
        buckets[score].push({ ...row, id: 0, clauseMatch: kind, score });
      if (buckets[clausePriority.numbered].length >= limit) break;
    }
    return buckets
      .reverse()
      .flat()
      .slice(0, limit)
      .map((row, i) => ({ ...row, id: i + 1 }));
  }
  const tokens = terms(query);
  if (!tokens.length) return [];
  const phrase = cleanQuery(query);
  const single = Array.from(phrase).length === 1;
  const filter = single
    ? '(instr(lower(p.text),?) OR instr(lower(p.title),?))'
    : 'passage_search MATCH ?';
  const from = single
    ? 'passages p'
    : 'passage_search JOIN passages p ON passage_search.rowid=p.id';
  const score = single ? '1' : '-bm25(passage_search, 2.5, 1)';
  const code = codeParts(query);
  const args = single
    ? [phrase, phrase]
    : [
        code
          ? '"' + code[1] + ' ' + code[2] + '" OR "' + code[1] + code[2] + '"'
          : tokens.map((t) => '"' + t + '"').join(' OR ')
      ];
  // The synonym route already requires the replacement in the result.
  // Intersect its bigrams in FTS before ranking thousands of generic OR hits.
  if (!single && !code && required && /^\p{Script=Han}{2,16}$/u.test(required)) {
    const pairs = Array.from(required)
      .slice(1)
      .map((_, i) => required.slice(i, i + 2));
    args[0] = '("' + pairs.join(' ') + '") AND (' + args[0] + ')';
  }
  const rows = db
    .prepare(`SELECT ${columns},${score} AS score FROM ${from}
    WHERE (${scope}) AND ${filter} ORDER BY score DESC,p.id LIMIT ?`)
    .all(...args, Math.max(100, limit * 3)) as unknown as Evidence[];
  for (const row of rows) {
    const text = normalize(row.title + ' ' + row.text);
    const coverage = tokens.filter((t) => text.includes(t)).length / tokens.length;
    row.score *= (1 + coverage * 2) * (phrase && text.includes(phrase) ? 2 : 1);
  }
  const exact = identifierQuery(query);
  return (exact ? rows.filter(exact) : rows)
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, limit)
    .map((row, i) => ({ ...row, id: i + 1 }));
}

// Standalone small-corpus entry point uses the same ranking as the persisted index.
export function rankChunks(chunks: RetrievalChunk[], query: string, limit: number) {
  const db = new DatabaseSync(':memory:');
  try {
    initializeSearch(db);
    chunks.forEach(writer(db));
    return search(db, '1', query, limit);
  } finally {
    db.close();
  }
}
