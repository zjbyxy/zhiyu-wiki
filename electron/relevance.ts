import type { RetrievalChunk } from './vector-index';
import { buildingIntent, settings } from './building-intent';
import { standards } from './clauses';
import { dictionary } from './query-plan';
import { cleanQuery } from './retrieval';

const compact = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
// A comparison, a measurement or a shared word such as “安全” is not a subject.
// Only constrain clear building topics. Other queries retain semantic-only hits.
const building =
  /安全出口|疏散出口|疏散|避难|楼梯|梯间|梯段|梯跑|消防电梯|消防梯|电梯|防火门|防火窗|防火分区|防烟分区|耐火极限|防烟|排烟|消火栓|灭火器|消防车道|消防车通道|消防水池|建筑高度|建筑面积|建筑间距|防火间距|建筑防火|建筑设计|无障碍坡道|轮椅坡道|地下车库|建筑规范|建筑标准/g;
const technology =
  /(?:^|[^a-z0-9])(?:ai|llm|rag|agent|mcp|gpt|embedding|prompt|skill)s?(?![a-z0-9])|人工智能|大模型|语言模型|向量检索|智能体|提示词|机器学习|深度学习|面试题|模型训练/i;
const related = [
  ['楼梯', '梯间', '梯段', '梯跑'],
  ['消防电梯', '消防梯'],
  ['消防车道', '消防车通道'],
  ['安全出口', '疏散出口'],
  ['建筑防火', '防火', '消防'],
  ['建筑规范', '建筑标准', '建筑设计', '建筑防火', '民用建筑'],
  ['建筑间距', '防火间距'],
  ['无障碍坡道', '轮椅坡道']
];

export function buildingTopic(query: string, custom?: string) {
  const text = cleanQuery(query);
  if (technology.test(text)) return;
  const subject = compact(text);
  if (
    /防火墙/.test(subject) &&
    /端口|入站|出站|网络|流量|路由器|windows|linux|iptables/.test(subject)
  )
    return;
  const codes = standards(text).map((s) => s.id);
  const anchors = new Set(subject.match(building) || []);
  if (subject.includes('防火墙')) anchors.add('防火墙');
  if (!anchors.size && !codes.length) {
    if (!/规范|条文|标准|规定|要求|净宽|净高/.test(subject)) return;
    for (const word of subject.match(
      /住宅|公建|公共建筑|建筑|消防|防火|走道|车库|厂房|高层建筑/g
    ) || [])
      anchors.add(word);
  }
  if (!anchors.size && !codes.length) return;
  const primary = [...anchors];
  const intent = codes.length ? undefined : buildingIntent(subject);
  for (const group of [
    ...related,
    ['公建', '公共建筑'],
    ...dictionary(custom).map((group) => group.map(compact))
  ]) {
    if (
      group.some(
        (t) => primary.includes(t) || (subject.includes(t) && primary.some((a) => t.includes(a)))
      )
    ) {
      for (const term of group) anchors.add(term);
    }
  }
  const codePatterns = codes.map((id) => new RegExp('(?:^|[^0-9])' + id + '(?![0-9])'));
  const expanded = [...anchors];
  const matches = (value: string) =>
    codePatterns.length
      ? codePatterns.some((pattern) => pattern.test(value))
      : expanded.some((t) => value.includes(t));
  return {
    intent,
    terms: codes.length ? [...new Set(codes)] : primary,
    accepts(row: RetrievalChunk) {
      const body = compact(row.text),
        heading = compact(row.title + ' ' + row.location);
      if (intent?.conflicts(heading + ' ' + body)) return false;
      // Even a literal heading or a quoted standard number can be a sample prompt.
      if (
        technology.test(row.path + ' ' + row.title + ' ' + row.location) &&
        /示例提问|示例问题|提问示例|问题示例|问法示例|面试题|提示词示例/.test(heading + ' ' + body)
      )
        return false;
      if (matches(compact(row.title)) || matches(compact(row.location))) return true;
      if (!matches(body)) return false;
      // Interview notes often quote the user's example prompt verbatim.
      // A substantive section or an identified standard can still qualify.
      return (
        !technology.test(row.path + ' ' + row.title + ' ' + row.location) ||
        /(?:gb|jgj)(?:\/?t)?\d{2,6}|第\d+(?:\.\d+)+条/.test(body)
      );
    }
  };
}

// A technical question can share generic terms with an unrelated building
// catalogue. Do not narrow explicitly mixed queries or genuine technical notes.
export function retrievalTopic(query: string, custom?: string): ReturnType<typeof buildingTopic> {
  const text = cleanQuery(query);
  const tech = text.match(technology);
  if (!tech) return buildingTopic(query, custom);
  if (
    text.match(building) ||
    standards(text).length ||
    /建筑|公建|住宅|防火|条文|规范|消防/.test(text)
  )
    return;
  return {
    intent: undefined,
    terms: [tech[0].trim()],
    accepts(row: RetrievalChunk) {
      const section = row.title + ' ' + row.location + ' ' + row.text;
      return technology.test(section) || !section.match(building);
    }
  };
}

// Prefer co-occurrence of the requested setting and subject in the passage.
// This is a ranking signal only. General rules and exceptions remain eligible.
export function scenarioRank(query: string) {
  const text = compact(cleanQuery(query));
  const requested = settings.filter((group) => group.some((t) => text.includes(t)));
  const subjects = text.match(building) || [];
  const metric = text.match(/净宽|净高|宽度|距离|高度|面积/);
  return (row: RetrievalChunk) => {
    const body = compact(row.text),
      heading = compact(row.title + ' ' + row.location);
    let gain = 0;
    if (requested.length) {
      const covers = (s: string) => requested.some((group) => group.some((t) => s.includes(t)));
      if (covers(body)) gain += 1.35;
      else if (covers(heading)) gain += 0.7;
      else if (settings.some((group) => group.some((t) => body.includes(t)))) gain -= 0.65;
    }
    if (subjects.length && subjects.every((t) => body.includes(t))) gain += 0.55;
    if (metric && body.includes(metric[0])) gain += 0.45;
    if (!/目录|索引|清单/.test(text) && /目录|索引|清单|笔记总览|提问示例|问法示例/.test(heading))
      gain -= 1.5;
    if (
      /(?:^|\n)\s*(?:#{1,6}\s*)?(?:第\s*)?\d+(?:\.\d+){2,}(?!\d)[条\s]/m.test(row.text) &&
      /不应|应当|不得|严禁|应设置|应符合|应采用|不宜|不小于|不大于/.test(body)
    )
      gain += 0.4;
    return gain;
  };
}
