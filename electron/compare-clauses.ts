import type { Evidence } from '../src/intelligence-types';
import type { Corpus } from './passage-index';
import { containsChoice, type Focus } from './clarification';
import { comparisonPlan, sourceStandards, standards } from './clauses';

export type Comparison = NonNullable<ReturnType<typeof comparisonPlan>>;

// Take one passage from each requested clause before drawing a second one.
// Preserve distinct sources even when two editions use identical wording.
export async function compareEvidence(
  corpus: Corpus,
  plan: Comparison,
  topK: number,
  signal: AbortSignal,
  focus?: Focus
) {
  const groups: Evidence[][] = [];
  const editions = new Map<string, Set<string>>();
  for (const label of plan.labels) {
    signal.throwIfAborted();
    const rows = corpus
      .rank(label, Math.max(40, topK * 4))
      .filter((row) => !focus || containsChoice(row, focus.selected));
    const first = rows[0];
    if (!first) {
      groups.push([]);
      continue;
    }
    const hits = rows.filter((r) => r.clauseMatch === first.clauseMatch);
    const code = standards(label)[0];
    if (!code.year && first.clauseMatch === 'numbered') {
      const key = code.series + code.id;
      const years = editions.get(key) ?? new Set<string>();
      for (const row of hits)
        for (const source of sourceStandards(row)) years.add(source.year || '');
      editions.set(key, years);
    }
    // Avoid using an unrelated version as a second source. A mention is
    // useful as a link only, never as support for an actual comparison.
    groups.push(hits.slice(0, first.clauseMatch === 'numbered' ? topK : 1));
    await new Promise((resolve) => setImmediate(resolve));
  }
  signal.throwIfAborted();
  // A and B may each have exactly one hit, but in different editions.
  // Check across all clauses of the same standard before truncating to K.
  for (const [i, label] of plan.labels.entries()) {
    const code = standards(label)[0];
    if (
      !code.year &&
      (editions.get(code.series + code.id)?.size ?? 0) > 1 &&
      groups[i][0]?.clauseMatch === 'numbered'
    ) {
      groups[i] = [{ ...groups[i][0], clauseMatch: 'undated' }];
    }
  }
  const evidence: Evidence[] = [];
  for (let round = 0; evidence.length < topK; round++) {
    const before = evidence.length;
    for (const [i, group] of groups.entries()) {
      if (evidence.length === topK) break;
      const row = group[round];
      if (row) evidence.push({ ...row, clauseLabel: plan.labels[i], id: evidence.length + 1 });
    }
    if (before === evidence.length) break;
  }
  return evidence;
}

export function comparisonGap(plan: Comparison, evidence: Evidence[], cited?: number[]) {
  if (plan.issue) return plan.issue;
  const ambiguous = plan.labels.filter(
    (label) =>
      !standards(label)[0].year &&
      evidence.some((e) => e.clauseLabel === label && e.clauseMatch === 'undated')
  );
  if (ambiguous.length)
    return (
      '检索结果的版本不一致，暂未合并。请为 ' + ambiguous.join('、') + ' 指定完整的规范号和年份。'
    );
  const missing = plan.labels.filter(
    (label) => !evidence.some((e) => e.clauseLabel === label && e.clauseMatch === 'numbered')
  );
  if (missing.length)
    return (
      '还不能完整对照。' +
      missing.join('、') +
      ' 缺少可核对的编号正文，请检查版本、检索范围或资料提取情况。'
    );
  if (cited) {
    const omitted = plan.labels.filter(
      (label) => !evidence.some((e) => e.clauseLabel === label && cited.includes(e.id))
    );
    if (omitted.length)
      return (
        '本次生成的对照没有给出 ' + omitted.join('、') + ' 的对应引用，已保留检索到的段落供你核对。'
      );
  }
}
