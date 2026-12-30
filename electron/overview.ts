import type { Evidence } from '../src/intelligence-types';
import { scopeOfAnswer } from './answer-policy';
import { cleanQuery, terms } from './retrieval';
import { standards } from './clauses';

const navigation =
  /哪[篇份本类]|看哪|哪里开始|从哪|去哪|速查|导航|目录|索引|笔记|入门|总览|路线|综述|概览/;
const explain =
  /怎样|为啥|干嘛|咋|是啥|怎么回事|原理|思路|讲解|学习|流程|有什么用|做什么|什么是|是什么|如何|怎么/;
export function wantsOverview(query: string) {
  if (
    standards(query).length ||
    /原文|依据|条款|条号|第.{1,8}条|净[宽高]|多[宽远高]|多少|几米|必须|能否|可不可以|允许|是否|不得|限值/.test(
      query
    )
  )
    return false;
  if (navigation.test(query)) return true;
  const depth = scopeOfAnswer(query);
  return depth === 'explain' || (depth !== 'decision' && explain.test(query));
}

const fold = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const generic = new Set(
  '怎么 什么 如何 哪些 怎样 不能 例如 可以 现在 我们 这个 那个 一下 一起 到底 需要 自己 时候 从哪 哪里 哪种 哪份 哪篇 我想 有没有 有没有什么 没有 有没 这种 这些 工作 资料 问题 内容 笔记 一篇 帮我 知道 情况 开始 介绍 步骤 能够 工具 有什么 比较 方法 这样 做法 使用 还有 两个 应该 准备 想找 起来'.split(
    ' '
  )
);

// Restrict extra candidates to substantive passages that are close to the best
// semantic match AND have query-specific support. Do not fill a Wiki quota.
export function overviewMatches(query: string, rows: Evidence[], best: number, limit: number) {
  const tokens = terms(query).filter((t) => t.length > 1 && !generic.has(t));
  if (!tokens.length || !best || limit < 3) return [];
  const pages = new Map<string, { row: Evidence; weight: number }>();
  for (const row of rows) {
    if (row.score < best * 0.76 || row.score < 0.35) continue;
    if (/^wiki\/(?:index|log)\.md$/i.test(row.path) && !/总索引|维护日志|变更记录/.test(query))
      continue;
    const body = fold(
      row.text.replace(/^---\s*[\s\S]*?\n---\s*/, '').replace(/\[\[[^\]]+\]\]/g, '')
    );
    if (body.length < 22 || /^#{1,6}[^。！？\n]{0,64}$/.test(row.text.trim())) continue;
    const title = fold(row.title),
      section = fold(row.location);
    const inTitle = tokens.filter((t) => title.includes(t));
    const inBody = tokens.filter((t) => body.includes(t) || section.includes(t));
    if (!inTitle.length && !inBody.length) continue;
    const strength = row.score / best;
    if (!inTitle.length && inBody.length < 2 && strength < 0.9) continue;
    const weight = Math.min(
      2.2,
      1.55 +
        (strength - 0.8) * 2.5 +
        Math.min(0.4, inTitle.length * 0.2) +
        Math.min(0.3, inBody.length * 0.08)
    );
    const old = pages.get(row.path);
    if (!old || old.weight < weight) pages.set(row.path, { row, weight });
  }
  return [...pages.values()].sort((a, b) => b.weight - a.weight).slice(0, limit >= 6 ? 2 : 1);
}

// Use complete words for proximity. Adjacent Han bigrams in the FTS index
// are useful for recall but can span unrelated words in a spoken question.
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
export function passageFit(query: string) {
  const words = new Set<string>();
  for (const part of segmenter.segment(cleanQuery(query))) {
    if (part.isWordLike && part.segment.length > 1 && !generic.has(part.segment))
      words.add(part.segment);
    if (words.size === 12) break;
  }
  return (row: Evidence) => {
    const title = fold(row.title),
      body = fold(row.text.replace(/\n/g, '。'));
    const mentions = [...words].filter((t) => body.includes(t));
    let gain = 0;
    if (mentions.length > 1) {
      const close = body
        .split(/[。；！？\n]/)
        .some(
          (line) => mentions.filter((t) => line.includes(t)).length >= Math.min(3, mentions.length)
        );
      gain = Math.min(0.65, 0.18 * mentions.length) + (close ? 0.35 : 0);
    }
    if (mentions.some((term) => title.includes(term))) gain += 0.25;
    if (!/目录|索引|日志|变更/.test(query) && /^wiki\/(?:index|log)\.md$/i.test(row.path))
      gain -= 1.5;
    return gain;
  };
}

// A third excerpt from one document needs to beat a comparable independent
// source. Keep continuations with their parent and never drop the only source.
export function diversify(rows: { row: Evidence; score: number }[]) {
  const counts = new Map<string, number>();
  return rows
    .map((item) => {
      const { path, origin } = item.row;
      const earlier = counts.get(path) ?? 0;
      counts.set(path, earlier + 1);
      if (earlier < 2 || origin) return item;
      return { ...item, score: item.score - Math.min(1.2, (earlier - 1) * 0.45) };
    })
    .sort((a, b) => b.score - a.score);
}
