import { cleanQuery, terms } from './retrieval';
import type { Evidence } from '../src/intelligence-types';
import type { Corpus } from './passage-index';

const builtin = [
  ['检索增强生成', 'RAG', 'retrieval augmented generation'],
  ['嵌入模型', '向量模型', 'embedding model'],
  ['重排序', '重排模型', 'reranker'],
  ['大语言模型', 'LLM', 'large language model'],
  ['上下文窗口', '上下文长度', 'context window'],
  ['智能体', 'agent'],
  ['向量数据库', 'vector database'],
  ['光学字符识别', 'OCR'],
  ['向量检索', '向量搜索'],
  ['公共建筑', '公建'],
  ['净宽度', '净宽'],
  ['净高度', '净高'],
  ['最小值', '下限'],
  ['最大值', '上限']
];
const fold = (text: string) => text.normalize('NFKC').trim().toLowerCase();
export function dictionary(input: unknown) {
  if (input === undefined || input === '') return [];
  if (typeof input !== 'string' || input.length > 6000) throw Error('同义词表最多 6000 字');
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const [i, line] of input.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const values = line.split(/[=＝]/).map((value) => value.trim());
    if (
      values.length < 2 ||
      values.length > 5 ||
      values.some((v) => v.length < 2 || v.length > 48 || !terms(v).length)
    )
      throw Error('同义词表第 ' + (i + 1) + ' 行需用等号连接 2–5 个词，每个词 2–48 字');
    for (const value of values) {
      if (seen.has(fold(value))) throw Error('同义词重复：' + value);
      seen.add(fold(value));
    }
    groups.push(values);
  }
  return groups;
}
function locate(text: string, term: string) {
  const word = /[a-z0-9_]/;
  for (let pos = text.indexOf(term); pos >= 0; pos = text.indexOf(term, pos + 1)) {
    if (word.test(term[0]) && pos > 0 && word.test(text[pos - 1])) continue;
    if (word.test(term.at(-1)!) && word.test(text[pos + term.length] || '')) continue;
    return pos;
  }
  return -1;
}

// Keep the original question for the model. Only local FTS receives variants.
function alternates(question: string, custom?: string) {
  const text = cleanQuery(question),
    variants = new Map<string, string>();
  const user = dictionary(custom);
  const groups = [
    ...user,
    ...builtin.filter(
      (group) => !user.some((line) => line.some((v) => group.some((t) => fold(t) === fold(v))))
    )
  ];
  const used = new Set<number>();
  for (const group of groups) {
    for (const source of group.map(fold).sort((a, b) => b.length - a.length)) {
      const at = locate(text, source);
      if (at < 0 || used.has(at)) continue;
      used.add(at);
      for (const other of group) {
        if (fold(other) === source) continue;
        const alternate = text.slice(0, at) + other + text.slice(at + source.length);
        variants.set(alternate, fold(other));
        if (variants.size === 3) return variants;
      }
      break;
    }
  }
  return variants;
}

export function queryPlan(question: string, custom?: string) {
  return [...alternates(question, custom).keys()];
}

export function lexicalSearch(
  corpus: Corpus,
  query: string,
  limit: number,
  custom?: string,
  accept?: (row: Evidence) => boolean
) {
  const alternatives = alternates(query, custom),
    variants = [...alternatives.keys()];
  // Check topical fit before truncating or combining synonym matches.
  const rank = (q: string, required?: string) => {
    const hits = corpus.rank(q, accept ? limit * 2 : limit, required);
    return accept ? hits.filter(accept).slice(0, limit) : hits;
  };
  const original = rank(query);
  if (!variants.length) return { rows: original, variants };
  const hits = new Map<string, { row: Evidence; weight: number }>();
  for (const [i, q] of [query, ...variants].entries()) {
    const tokens = terms(q);
    const rows = i === 0 ? original : rank(q, alternatives.get(q));
    rows.forEach((row, rank) => {
      const key = JSON.stringify([row.path, row.block, row.offset]);
      const full = fold(row.title + ' ' + row.location + ' ' + row.text).replace(/\s+/g, ' ');
      // An OR over the expanded query can match just “model” or “generation”.
      if (i > 0 && locate(full, alternatives.get(q)!) < 0) return;
      const coverage = tokens.filter((t) => full.includes(t)).length / Math.max(1, tokens.length);
      const score = ((i === 0 ? 1 : 0.86) * (1 + coverage * 2)) / (1 + 0.15 * rank);
      const prev = hits.get(key);
      if (!prev || prev.weight < score) hits.set(key, { row, weight: score });
    });
  }
  const rows = [...hits.values()]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, limit)
    .map((h) => h.row);
  return { rows, variants };
}
