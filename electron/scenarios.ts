import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { Intelligence } from './intelligence';
import { Library, hash } from './library';
import { completion, TaskRunner, type ModelConfig } from './model';
import type { Answer } from '../src/intelligence-types';
import { scenarioLimit, type ScenarioReport } from '../src/scenario-types';

const booking = 'sources/青梧书房借阅规则.md',
  noise = 'sources/AI 面试笔记.md';
const old = 'wiki/summaries/青梧书房.md';
const samples = {
  [booking]:
    '# 青梧书房借阅规则（虚构测试资料）\n\n青梧书房的普通读者每次最多借 7 本书，借期为 23 天。少儿读者每次最多借 3 本书，借期为 11 天。到期后请在服务台还书。',
  'sources/青梧书房活动.txt':
    '青梧书房的活动室最多可预约 9 人，每次 2 小时。活动室预约与借阅规则分开管理。',
  'sources/白榆书房借阅规则.txt':
    '白榆书房的普通读者每次最多借 5 本书，借期为 14 天。白榆书房与其他分馆的借阅规则不同。',
  [noise]:
    '# AI 面试笔记\n\n向量距离、模型安全、通道宽度是这份人工智能面试笔记的关键词。向量检索和关键词检索可以组合。',
  'raw/建筑规范归档.md':
    '# 虚构建筑资料目录\n\n安全出口、封闭楼梯间与疏散通道净宽的图纸归档在橙色文件夹。该目录只用于检索测试，不含规范条文或工程结论。',
  'raw/园艺记录.txt': '北窗的薄荷在春季换盆，标签编号为 LT-042。'
};
const building = 'raw/建筑规范归档.md';
const first = '青梧书房普通读者每次最多能借几本书，借期多久？';
const follow = '那少儿读者呢？';
const missing = '南极星邮局的无人机寄件收费是多少？';
const cases = [
  { name: '同名主题', question: first, expected: booking },
  {
    name: '相近词干扰',
    question: '青梧书房的活动室最多可以预约几人？',
    expected: 'sources/青梧书房活动.txt'
  },
  {
    name: '区分不同分馆',
    question: '白榆书房普通读者的借期多久？',
    expected: 'sources/白榆书房借阅规则.txt'
  },
  { name: '跨领域干扰', question: '帮我查一下疏散通道的净宽', expected: building, exclude: noise },
  {
    name: '口语检索',
    question: '查一下安全出口可以穿越封闭楼梯间吗',
    expected: building,
    exclude: noise
  },
  {
    name: '反向干扰',
    question: 'AI 面试中向量距离和向量检索怎么理解？',
    expected: noise,
    exclude: building
  },
  { name: '资料编号', question: 'LT-042', expected: 'raw/园艺记录.txt' },
  { name: '无匹配资料', question: missing, expected: '' }
];
const filename = (p: string) => path.posix.basename(p);
export function startReport(mode: ScenarioReport['mode'], model: string): ScenarioReport {
  return {
    mode,
    model,
    created: new Date().toISOString(),
    requests: 0,
    rows: [],
    status: 'running',
    progress: '准备独立测试库'
  };
}
function hasTerms(text: string, books: string, days: string) {
  const plain = text.replace(/\[\d+\]/g, '').replace(/[\s*_]/g, '');
  return (
    new RegExp('(?<![0-9])' + books + '本').test(plain) &&
    new RegExp('(?<![0-9])' + days + '天').test(plain)
  );
}
function checkAnswer(a: Answer, followUp: boolean) {
  const numbers = followUp ? ['3', '11'] : ['7', '23'];
  const expected = numbers[0] + ' 本、' + numbers[1] + ' 天';
  const correct = hasTerms(a.answer, numbers[0], numbers[1]);
  const cited = a.evidence.filter((e) => a.citations.includes(e.id));
  const source = cited.some((e) => e.path === booking && hasTerms(e.text, numbers[0], numbers[1]));
  const ok = correct && source && !a.refused && (!followUp || a.contextTurns === 1);
  const actual = [
    a.answer,
    '检索问题  ' + a.searchQuery,
    ...cited.map((e) => '[' + e.id + '] ' + e.path + ' · ' + e.location + '\n' + e.text)
  ].join('\n\n');
  return {
    status: ok ? ('pass' as const) : ('check' as const),
    detail:
      '预期 ' + expected + '，引用青梧借阅规则' + (source ? ' · 原文命中' : ' · 缺少对应引用'),
    actual
  };
}

// No active library, configuration paths or renderer-provided text enter this runner.
export async function runScenarios(
  report: ScenarioReport,
  config: ModelConfig | undefined,
  signal: AbortSignal,
  send = completion
) {
  const real = report.mode === 'model';
  signal.throwIfAborted();
  const call: typeof completion = async (cfg, system, user, requestSignal, preview) => {
    signal.throwIfAborted();
    if (!real || !config || report.requests >= scenarioLimit) throw Error('已达到本轮请求上限');
    report.requests++;
    return send(
      cfg,
      system,
      user,
      requestSignal ? AbortSignal.any([signal, requestSignal]) : signal,
      preview,
      1
    );
  };
  const cfg = () => config ?? { baseUrl: '', key: '', consent: false, model: '' };
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'llmwiki-scenario-'));
  let lib: Library | undefined, ai: Intelligence | undefined;
  try {
    const test = (lib = new Library(folder, true));
    for (const [p, text] of Object.entries(samples))
      await fs.writeFile(path.join(folder, p), text, { flag: 'wx' });
    const service = (ai = new Intelligence(test, cfg, call));
    async function done() {
      while (service.busy) {
        if (signal.aborted) service.cancel();
        await wait(15);
      }
      signal.throwIfAborted();
      const state = service.state();
      if (state.job?.status !== 'completed') throw Error(state.job?.error || '问答或评测未完成');
      return state;
    }
    signal.throwIfAborted();
    report.progress = '在混合主题资料中检索';
    service.saveCases(
      cases.map((c) => ({
        question: c.question,
        expectedPaths: c.expected ? [c.expected] : [],
        expectRefusal: !c.expected
      }))
    );
    service.evaluate('retrieval');
    const result = (await done()).reports[0];
    for (const [i, c] of cases.entries()) {
      const row = result.rows[i],
        paths = [...new Set(row.paths)];
      const ok = c.expected
        ? paths[0] === c.expected && (!c.exclude || !paths.includes(c.exclude))
        : !paths.length;
      const detail = c.expected
        ? '首条应为 ' + filename(c.expected) + (c.exclude ? '，排除 ' + filename(c.exclude) : '')
        : '不应返回候选资料';
      report.rows.push({
        name: c.name,
        question: c.question,
        status: ok ? 'pass' : 'check',
        detail,
        actual: paths.join('\n') || '没有检索结果'
      });
    }
    if (real) {
      if (!config?.consent || !config.model) throw Error('请先配置模型服务并确认资料发送说明');
      let previous: Answer | undefined;
      for (const [i, q] of [first, follow, missing].entries()) {
        const name = ['带出处回答', '连续追问', '无依据拒答'][i];
        report.progress = name;
        const start = Date.now(),
          sent = report.requests;
        if (i === 1 && !previous) throw Error('首轮没有生成回答，无法核对追问');
        service.ask(q, i === 1 ? previous!.conversationId : undefined, false);
        const answer = (await done()).answers[0];
        previous = answer;
        const check =
          i === 2
            ? {
                status: answer.refused ? ('pass' as const) : ('check' as const),
                detail:
                  (report.requests === sent ? '本地拦截，未请求模型' : answer.model) +
                  ' · 资料不足应明确拒答',
                actual: answer.answer
              }
            : checkAnswer(answer, i === 1);
        report.rows.push({ ...check, name, question: q, elapsed: Date.now() - start });
      }
      signal.throwIfAborted();
      report.progress = '提取要点并更新已有摘要';
      const start = Date.now();
      const before =
        '# 青梧书房借阅规则\n\n人工备注：复核标识 QW-729，更新时保留。\n\n## 本次整理来源\n- [[' +
        booking +
        ']]\n';
      const seed = {
        path: old,
        before: null,
        baseHash: hash(null),
        after: before,
        accepted: true,
        sources: [booking],
        reason: '测试原有摘要'
      };
      const transactionId = test.commit([seed], '测试摘要');
      test.putTask({
        id: 'previous',
        kind: 'ingest',
        created: '',
        sources: [booking],
        status: 'completed',
        changes: [seed],
        progress: '',
        warnings: [],
        transactionId
      });
      const runner = new TaskRunner(test, cfg, call);
      const task = runner.enqueue([booking], 'ingest');
      while (runner.busy) {
        if (signal.aborted) runner.cancel(task.id);
        await wait(15);
      }
      signal.throwIfAborted();
      const generated = test.tasks().find((t) => t.id === task.id)!;
      if (generated.status !== 'review') throw Error(generated.error || '未生成草稿');
      const change = generated.changes.find((c) => c.path === old);
      const errors = test.brokenLinks(generated.changes);
      const issues = generated.warnings.filter((w) => w.includes('已移除空白或越界的行号'));
      const checks = [
        [!!change, '沿用旧摘要'],
        [change?.after.includes('QW-729'), '保留人工标识'],
        [
          change?.sources?.includes(booking) && change.after.includes('[[' + booking + ']]'),
          '保留原文链接'
        ],
        [
          change && hasTerms(change.after, '7', '23') && hasTerms(change.after, '3', '11'),
          '包含两组借阅数量和天数'
        ],
        [!issues.length, '未发现空白或越界行号'],
        [!errors.length, '双链有效'],
        [test.read(old) === before, '审阅前未覆盖旧页']
      ] as const;
      report.rows.push({
        name: '增量整理',
        question: '补充借阅规则，保留人工备注',
        elapsed: Date.now() - start,
        status: checks.every(([ok]) => ok) ? 'pass' : 'check',
        detail: checks.map(([ok, label]) => (ok ? '✓ ' : '× ') + label).join(' · '),
        actual: [...issues, ...errors, ...generated.changes.map((c) => c.path + '\n' + c.after)]
          .join('\n\n')
          .slice(0, 12000)
      });
    }
    report.status = 'complete';
    report.progress = '已完成';
  } finally {
    ai?.dispose();
    lib?.close();
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}
