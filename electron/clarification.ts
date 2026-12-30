import type { Answer, Evidence } from '../src/intelligence-types';
import { cleanQuery, lookupText } from './retrieval';

const comparing = /(对比|比较|列出|列举|各类|各种|不同|分别|全部|所有|汇总|一览|区别|分场景)/;
const compare = '分场景比较';
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
export const containsChoice = (e: Pick<Evidence, 'title' | 'location' | 'text'>, term: string) =>
  [e.title, e.location, e.text].some((s) => normalize(s).includes(normalize(term)));

export function supportedChoices(query: string, evidence: Evidence[], values: unknown) {
  if (!Array.isArray(values) || comparing.test(query)) return [];
  const result: string[] = [];
  for (const value of values.slice(0, 8)) {
    if (typeof value !== 'string') continue;
    const label = value.trim();
    if (!/^[\p{L}\p{N}][\p{L}\p{N} .·_-]{1,23}$/u.test(label)) continue;
    const term = normalize(label);
    if (normalize(query).includes(term) || !evidence.some((e) => containsChoice(e, label)))
      continue;
    if (label !== compare && !result.some((s) => normalize(s) === term)) result.push(label);
  }
  return result.length >= 2 ? result.slice(0, 4) : [];
}

// Only intercept unqualified lookups with multiple observed contexts.
// Other domains can request clarification through the structured model response.
export function localChoices(query: string, evidence: Evidence[]) {
  const request = cleanQuery(query)
    .replace(
      /(?:至少|最少|起码)?(?:应|得|要|需要)?(?:预留|留|做)?(?:多宽|几米宽|宽多少米)/g,
      '宽度'
    )
    .replace(
      /(?:至少|最少|起码)?(?:应|得|要|需要)?(?:预留|留|做)?(?:多高|几米高|高多少米)/g,
      '高度'
    )
    .replace(
      /(?:要求|规定|多少|最小|最低|一般|需要|为|是|的|应当|应|不小于|不低于|有没有|标准|要|有多)/g,
      ''
    )
    .trim();
  const match =
    /^(疏散通道|疏散走道|疏散楼梯|安全出口|车道|走廊|楼梯)(净宽度?|宽度|净高|高度|距离|尺寸)$/.exec(
      request
    );
  if (!match) return [];
  const dimensions =
    match[2] === '宽度'
      ? ['宽度', '净宽']
      : match[2] === '高度'
        ? ['高度', '净高']
        : [match[2].replace(/度$/, '')];
  const contexts = [
    '办公楼',
    '住宅',
    '学校',
    '医院',
    '商场',
    '电影院',
    '观众厅',
    '厂房',
    '仓库',
    '隧道',
    '地下车库',
    '停车场',
    '室外',
    '室内'
  ];
  const labels = new Set<string>();
  for (const row of evidence) {
    for (const line of row.text.split(/[。\n；]/)) {
      const sentence = normalize(line);
      if (!sentence.includes(match[1]) || !dimensions.some((d) => sentence.includes(d))) continue;
      const local = contexts.filter((c) => sentence.includes(c));
      const context = local.length
        ? local
        : contexts.filter((c) => (row.title + ' ' + row.location).includes(c));
      for (const c of context) labels.add(c);
    }
  }
  return supportedChoices(query, evidence, [...labels]);
}

export function clarification(labels: string[]) {
  return {
    choices: [...labels, compare],
    answer: '这几种情况的答案可能不同。你问的是哪一种？也可以选下面的对比，一起看差别。',
    refused: false
  };
}

export function resolveChoice(previous: Answer | undefined, question: string) {
  if (!previous) return;
  const choices = previous.choices || [];
  const ordinal = question.match(/^(?:我选|选)?第?([一二三四五1-5])(?:个|种|项)[。！]?$/);
  const index = ordinal && ('一二三四五'.indexOf(ordinal[1]) + 1 || Number(ordinal[1]));
  const selected =
    question.trim() === compare
      ? compare
      : index
        ? choices[index - 1]
        : choices.find((v) => normalize(v) === normalize(question));
  if (!selected) return;
  const original = previous.searchQuery || previous.question;
  // Comparison changes the response format, not the subject of the search.
  const combined =
    selected === compare ? lookupText(original) : selected + '，' + cleanQuery(original);
  if (combined.length > 2000) return;
  return {
    query: combined,
    compare: selected === compare,
    focus:
      selected === compare
        ? undefined
        : {
            selected,
            others: choices.filter((value) => value !== compare && value !== selected)
          }
  };
}
export type Focus = NonNullable<ReturnType<typeof resolveChoice>>['focus'];
