import { ScenarioPanel } from './scenario-panel';
import React, { useEffect, useState } from 'react';
import type { LibraryInfo } from './shared';
import { defaultRetrieval, type EvalReport, type EvalRow } from './intelligence-types';
import { Stats, Panel, graphData } from './reference-views';
import './intelligence.css';
import { useIntelligence, Job } from './intelligence-state';
export { AgentChat } from './agent-chat';
const percent = (n: number | null | undefined) =>
  n === undefined || n === null ? '—' : Math.round(n * 100) + '%';
function average(rows: EvalRow[], select: (r: EvalRow) => number | null | undefined) {
  const values = rows.map(select).filter((v): v is number => v !== undefined && v !== null);
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined;
}
function Report({ report }: { report: EvalReport }) {
  return (
    <>
      <Stats
        items={[
          [`Recall@${report.topK}`, percent(average(report.rows, (r) => r.recall))],
          ['MRR', average(report.rows, (r) => r.reciprocalRank)?.toFixed(3) || '—'],
          ['命中率', percent(average(report.rows, (r) => (r.hit === null ? null : Number(r.hit))))],
          ['失败用例', report.rows.filter((r) => r.error).length],
          ['耗时', (report.elapsed / 1000).toFixed(1) + 's']
        ]}
      />
      {report.kind !== 'retrieval' && (
        <Stats
          items={[
            ['引用编号有效', percent(average(report.rows, (r) => r.citationValidity))],
            ['关键词覆盖', percent(average(report.rows, (r) => r.keywordCoverage))],
            [
              '拒答判断符合预期',
              percent(
                average(report.rows, (r) =>
                  r.refusalCorrect === undefined ? undefined : Number(r.refusalCorrect)
                )
              )
            ],
            [
              '忠于证据 · 模型评审',
              average(report.rows, (r) => r.judge?.faithfulness)?.toFixed(1) || '未测'
            ],
            [
              '问题覆盖 · 模型评审',
              average(report.rows, (r) => r.judge?.completeness)?.toFixed(1) || '未测'
            ]
          ]}
        />
      )}
      <p className="muted">
        {report.model} · {new Date(report.created).toLocaleString('zh-CN')} · {report.rows.length}{' '}
        个已处理用例{report.cancelled ? ' · 已取消，以下为部分结果' : ''}
        。无适用数据的指标显示“—”；有失败用例时不能据此宣布全部通过。
      </p>
      {report.rows.map((row, i) => (
        <details className="eval-result" key={i}>
          <summary>
            <strong>{row.question}</strong>
            <span className={'pill ' + (row.error ? 'error' : '')}>
              {row.error ? '失败' : row.hit === null ? '无期望来源' : row.hit ? '命中' : '未命中'}
            </span>
            <span>Recall {percent(row.recall)}</span>
          </summary>
          {row.error && <p className="alert error">{row.error}</p>}
          {row.retrieval && (
            <p>
              检索方式：{row.retrieval.used === 'hybrid' ? '混合检索' : '关键词检索'} · 当前向量覆盖{' '}
              {row.retrieval.indexed}/{row.retrieval.total} · 语义候选{' '}
              {row.retrieval.vectorCandidates}
            </p>
          )}
          <p>命中来源：{[...new Set(row.paths)].join('；') || '无'}</p>
          {row.answer && <pre>{row.answer.answer}</pre>}
          {row.judge && <p>模型评审：{row.judge.explanation}</p>}
          {row.warnings.length > 0 && (
            <details>
              <summary>{row.warnings.length} 项来源处理提示</summary>
              {row.warnings.map((w, j) => (
                <p key={j}>{w}</p>
              ))}
            </details>
          )}
        </details>
      ))}
    </>
  );
}
export function EvaluationCenter({ lib, reportId = '' }: { lib?: LibraryInfo; reportId?: string }) {
  const { state, error, pending, action } = useIntelligence(lib?.root),
    [kind, setKind] = useState('retrieval'),
    [cases, setCases] = useState(''),
    [editing, setEditing] = useState(false),
    [selected, setSelected] = useState('');
  const ready = !!state;
  useEffect(() => {
    if (reportId && state) {
      const target = state.reports.find((r) => r.id === reportId);
      if (target) {
        setKind(target.kind === 'retrieval' ? 'retrieval' : 'quality');
        setSelected(target.id);
      }
    }
  }, [reportId, ready]);
  const reports =
      state?.reports.filter((r) =>
        kind === 'retrieval' ? r.kind === 'retrieval' : r.kind !== 'retrieval'
      ) || [],
    report = reports.find((r) => r.id === selected) || reports[0],
    baseline = state?.reports.find((r) => r.id === state.baseline);
  const busy = pending || state?.job?.status === 'running';
  const comparable =
    report &&
    baseline &&
    report.kind === baseline.kind &&
    report.datasetHash === baseline.datasetHash &&
    report.topK === baseline.topK &&
    report.corpusHash === baseline.corpusHash &&
    report.options.wiki === baseline.options.wiki &&
    report.options.sources === baseline.options.sources &&
    report.options.ocr === baseline.options.ocr;
  if (!lib)
    return (
      <main className="content-page evaluation-page">
        <ScenarioPanel />
        <p className="muted">打开知识库后还可以评测自己的资料。</p>
      </main>
    );
  const graph = graphData(lib.pages);
  return (
    <main className="content-page evaluation-page">
      <div className="table-toolbar">
        <div className="segmented">
          {[
            ['quality', '问答质量'],
            ['health', '知识健康'],
            ['retrieval', '检索评测'],
            ['scenarios', '场景验收']
          ].map(([id, label]) => (
            <button key={id} className={kind === id ? 'active' : ''} onClick={() => setKind(id)}>
              {label}
            </button>
          ))}
        </div>
        <span className="muted">
          {kind === 'scenarios' ? '临时库 · 仅使用内置样本' : '使用同一组固定用例比较结果'}
        </span>
      </div>
      {error && (
        <div className="alert error" role="alert">
          {error}
        </div>
      )}
      <Job state={state} action={action} />
      {kind === 'scenarios' ? (
        <ScenarioPanel />
      ) : kind === 'health' ? (
        <Panel title="知识库结构检查">
          <Stats
            items={[
              ['Wiki 页面', lib.pages.length],
              ['孤立页面', graph.isolated.length],
              ['未解析 / 歧义双链', graph.unresolved],
              ['重复标题', lib.pages.length - new Set(lib.pages.map((p) => p.title)).size],
              ['缺少 YAML 属性', lib.pages.filter((p) => !p.content.startsWith('---')).length],
              ['读取 / 恢复提示', lib.warnings.length]
            ]}
          />
          <p>缺少属性的旧页面可以正常使用。结构计数不等于内容质量评分。</p>
          {lib.warnings.map((w, i) => (
            <p key={i}>{w}</p>
          ))}
        </Panel>
      ) : (
        <>
          <Panel
            title="评测用例"
            action={<span className="pill">{state?.cases.length || 0} 条</span>}
          >
            <p>
              {kind === 'retrieval'
                ? '关键词评测完全本地运行；混合检索评测会向向量服务发送每个检索问题，不调用聊天模型。'
                : '快速评估逐题调用模型回答；深度评估每题另加一次模型评审，将问题、证据和回答发送到已配置服务。'}
            </p>
            <div className="button-group">
              <button
                className="button"
                disabled={busy}
                onClick={() =>
                  void action('evaluation.generate').then((result) => {
                    if (result) {
                      setCases(JSON.stringify(result, null, 2));
                      setEditing(true);
                    }
                  })
                }
              >
                从标题生成用例
              </button>
              <button
                className="button"
                disabled={busy}
                onClick={() => {
                  setCases(JSON.stringify(state?.cases || [], null, 2));
                  setEditing(!editing);
                }}
              >
                编辑用例 JSON
              </button>
              {kind === 'retrieval' ? (
                <button
                  className="button primary"
                  disabled={busy || !state?.cases.length}
                  onClick={() => void action('evaluation.start', { kind: 'retrieval' })}
                >
                  开始检索评测
                </button>
              ) : (
                <>
                  <button
                    className="button"
                    disabled={busy || !state?.cases.length}
                    onClick={() => void action('evaluation.start', { kind: 'quality' })}
                  >
                    快速评估
                  </button>
                  <button
                    className="button primary"
                    disabled={busy || !state?.cases.length}
                    onClick={() => void action('evaluation.start', { kind: 'deep' })}
                  >
                    深度评估（模型评审）
                  </button>
                </>
              )}
            </div>
            <p className="muted">
              自动生成的是标题检索冒烟用例，请补充真实问题、expectedPaths、keywords，以及
              expectRefusal 拒答用例。最多 30 题。
            </p>
            {editing && (
              <>
                <textarea
                  className="eval-cases"
                  aria-label="评测用例 JSON"
                  spellCheck={false}
                  value={cases}
                  onChange={(e) => setCases(e.target.value)}
                />
                <button
                  className="button"
                  disabled={busy}
                  onClick={() => {
                    try {
                      const value = JSON.parse(cases);
                      void action('evaluation.cases', { cases: value }).then((r) => {
                        if (r) setEditing(false);
                      });
                    } catch {
                      void action('evaluation.cases', { cases: null });
                    }
                  }}
                >
                  保存用例
                </button>
              </>
            )}
          </Panel>
          <Panel
            title="评测报告"
            action={
              <select
                aria-label="选择评测报告"
                value={report?.id || ''}
                onChange={(e) => setSelected(e.target.value)}
              >
                <option value="" disabled>
                  选择报告
                </option>
                {reports.map((r) => (
                  <option value={r.id} key={r.id}>
                    {new Date(r.created).toLocaleString('zh-CN')} · {r.kind}
                  </option>
                ))}
              </select>
            }
          >
            {report ? (
              <>
                <Report report={report} />
                <div className="button-group">
                  <button
                    className="button"
                    disabled={busy || report.cancelled || report.rows.some((r) => r.error)}
                    onClick={() => void action('evaluation.baseline', { id: report.id })}
                  >
                    设为基线
                  </button>
                  <span className="muted">
                    {baseline
                      ? comparable
                        ? `与基线 Recall 变化：${((average(report.rows, (r) => r.recall) || 0) - (average(baseline.rows, (r) => r.recall) || 0)) * 100 >= 0 ? '+' : ''}${(((average(report.rows, (r) => r.recall) || 0) - (average(baseline.rows, (r) => r.recall) || 0)) * 100).toFixed(1)} 个百分点`
                        : '当前基线的用例、语料版本、评估类型或检索范围不同，不能直接比较'
                      : '尚未设置基线'}
                  </span>
                </div>
                <details>
                  <summary>完整报告 JSON</summary>
                  <textarea
                    readOnly
                    className="eval-cases"
                    aria-label="完整评测报告"
                    value={JSON.stringify(report, null, 2)}
                  />
                </details>
              </>
            ) : (
              <div className="empty-small">尚无评测结果。生成并核对用例后开始评测。</div>
            )}
          </Panel>
          <p className="muted">
            关键词覆盖不等于语义正确；引用编号有效不等于事实正确。模型评审可能有偏差，重要结论请人工核查。
          </p>
        </>
      )}
    </main>
  );
}
export function IntelligenceSettings({
  root,
  section
}: {
  root?: string;
  section: 'ocr' | 'retrieval';
}) {
  const { state, error, pending, action } = useIntelligence(root),
    [draft, setDraft] = useState({ ...defaultRetrieval }),
    [loaded, setLoaded] = useState(false),
    [probe, setProbe] = useState(''),
    [message, setMessage] = useState('');
  useEffect(() => {
    if (state && !loaded) {
      setDraft(state.options);
      setLoaded(true);
    }
  }, [state, loaded]);
  if (!root)
    return (
      <section className="settings-card">
        <h3>{section === 'ocr' ? '扫描件 OCR' : '检索策略'}</h3>
        <p>请先打开知识库，这些设置分别保存在各知识库中。</p>
      </section>
    );
  const busy = pending || state?.job?.status === 'running';
  return (
    <section className="settings-card">
      <h3>{section === 'ocr' ? '扫描件 OCR' : '检索策略'}</h3>
      {error && <div className="alert error">{error}</div>}
      {message && <div className="alert success">{message}</div>}
      {section === 'ocr' ? (
        <>
          <p>
            使用 Windows 本地 OCR，仅识别文字提取为空的 PDF
            页，不发送图片到模型服务。识别结果可用于预览、整理和检索。
          </p>
          <div className="setting-row">
            <div>
              <strong>启用本地扫描件识别</strong>
              <small>每份 PDF 最多 30 个扫描页；保留页码。识别失败不会标记为全部完成。</small>
            </div>
            <input
              aria-label="启用本地 OCR"
              type="checkbox"
              role="switch"
              checked={draft.ocr}
              disabled={busy}
              onChange={(e) => setDraft({ ...draft, ocr: e.target.checked })}
            />
          </div>
          <button
            className="button"
            disabled={busy}
            onClick={() =>
              void action('ocr.probe').then((r) => {
                if (r)
                  setProbe(
                    r.available
                      ? '可用语言：' + r.languages.join('、')
                      : '系统未安装 OCR 语言，请在 Windows 语言设置中安装。'
                  );
              })
            }
          >
            检测本机 OCR
          </button>
          <p>{probe}</p>
          <p className="muted">
            适合印刷体文字。表格、公式、复杂排版和低清扫描件需要人工核对；不识别图片文件，也不重新识别已有文本层。
          </p>
        </>
      ) : (
        <>
          <p>
            片段匹配在本机完成。问答会发送当前问题、有限的对话前文和 Top-K
            命中片段；追问理解也会调用模型。
          </p>
          {[
            ['always', '始终检索', '每次从选定范围检索；没有证据时明确拒答。'],
            ['auto', '保守自动', '当前与始终检索相同，优先确保回答可追溯。'],
            ['never', '从不检索', '把当前问题和有限前文发给模型；回答标记为未依据库内资料。']
          ].map(([id, title, desc]) => (
            <label className="strategy-option" key={id}>
              <input
                type="radio"
                name="retrieval-mode"
                checked={draft.mode === id}
                disabled={busy}
                onChange={() => setDraft({ ...draft, mode: id as typeof draft.mode })}
              />
              <span>
                <strong>{title}</strong>
                <small>{desc}</small>
              </span>
            </label>
          ))}
          <label className="field">
            注入上下文条数 Top-K：{draft.topK}
            <input
              type="range"
              min="1"
              max="20"
              disabled={busy}
              value={draft.topK}
              onChange={(e) => setDraft({ ...draft, topK: Number(e.target.value) })}
            />
          </label>
          <div className="button-group">
            <label>
              <input
                type="checkbox"
                checked={draft.wiki}
                disabled={busy}
                onChange={(e) => setDraft({ ...draft, wiki: e.target.checked })}
              />{' '}
              Wiki 词条
            </label>
            <label>
              <input
                type="checkbox"
                checked={draft.sources}
                disabled={busy}
                onChange={(e) => setDraft({ ...draft, sources: e.target.checked })}
              />{' '}
              原始资料
            </label>
          </div>
          <label className="field">
            本库同义词（可选）
            <textarea
              className="term-list"
              aria-label="本库同义词"
              rows={3}
              maxLength={6000}
              placeholder="项目代号 = 项目全称"
              value={draft.synonyms || ''}
              disabled={busy}
              onChange={(e) => setDraft({ ...draft, synonyms: e.target.value })}
            />
          </label>
          <p className="muted">
            每行一组，等号连接。内置
            RAG、智能体、净宽等常用表达，自定义分组优先。只扩展本地检索，原问题保持不变。
          </p>
          <label className="field">
            领域检索预设
            <select
              aria-label="领域检索预设"
              disabled={busy}
              value={draft.domain || 'auto'}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  domain: e.target.value as 'auto' | 'general' | 'standards'
                })
              }
            >
              <option value="auto">自动识别（默认）</option>
              <option value="general">通用知识库（无领域偏向）</option>
              <option value="standards">国家与行业标准（GB/JGJ 与建筑规范）</option>
            </select>
          </label>
          <p className="muted">
            通用知识库模式会关闭建筑词表、场景追问与国标条号特化拦截，适合任意个人笔记与研究资料。
          </p>
          <label className="field">
            检索方式
            <select
              aria-label="检索方式"
              disabled={busy}
              value={draft.engine || 'keyword'}
              onChange={(e) =>
                setDraft({ ...draft, engine: e.target.value as 'keyword' | 'hybrid' })
              }
            >
              <option value="keyword">关键词检索（本地）</option>
              <option value="hybrid">混合检索（关键词 + 语义）</option>
            </select>
          </label>
          <p className="muted">
            混合检索需要在下方配置向量模型并建立索引。失效或未索引内容仍参与关键词检索，向量服务不可用时显示回退原因。未读取的资料会明确提示。
          </p>
        </>
      )}
      <button
        className="button primary"
        disabled={busy || !loaded}
        onClick={() =>
          void action('intelligence.configure', draft).then((r) => {
            if (r) setMessage('当前知识库设置已保存');
          })
        }
      >
        保存{section === 'ocr' ? ' OCR' : '检索'}设置
      </button>
    </section>
  );
}
