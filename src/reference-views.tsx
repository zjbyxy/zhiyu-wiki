import React, { useEffect, useMemo, useState } from 'react';
import type { LibraryInfo, Page, Source } from './shared';
import type { EvalReport } from './intelligence-types';
import { ingestProgress, incrementalPaths, progressLabels, type Progress } from './ingest-progress';
import { graphData } from './graph-model';
export { graphData } from './graph-model';
export { LivingGraphView as GraphView } from './living-graph';

export const categories: Record<string, string> = {
  concepts: '概念',
  entities: '实体',
  summaries: '精读',
  syntheses: '综述'
};
export function Glyph({ name, size = 18 }: { name: string; size?: number }) {
  const paths: Record<string, React.ReactNode> = {
    home: (
      <>
        <rect x="3" y="3" width="7" height="7" rx="1" />
        <rect x="14" y="3" width="7" height="7" rx="1" />
        <rect x="3" y="14" width="7" height="7" rx="1" />
        <rect x="14" y="14" width="7" height="7" rx="1" />
      </>
    ),
    agent: <path d="m12 2 3 7 7 3-7 3-3 7-3-7-7-3 7-3z" />,
    sources: (
      <>
        <path d="M5 3h9l5 5v13H5zM14 3v6h5M8 13h8M8 17h6" />
      </>
    ),
    library: (
      <>
        <path d="M12 5v16M12 5C8 2 4 3 2 4v15c4-1 7 0 10 2 3-2 6-3 10-2V4c-4-2-7-1-10 1" />
      </>
    ),
    graph: (
      <>
        <circle cx="6" cy="12" r="3" />
        <circle cx="18" cy="5" r="3" />
        <circle cx="18" cy="19" r="3" />
        <path d="m9 10 6-4M9 14l6 4" />
      </>
    ),
    evaluate: <path d="M4 3v18h17M8 16v-5M13 16V6M18 16v-8" />,
    settings: (
      <>
        <path d="M3 7h18M3 17h18M8 3v8M16 13v8" />
      </>
    ),
    tasks: (
      <>
        <rect x="4" y="4" width="16" height="17" rx="2" />
        <path d="M9 2h6v5H9zM8 12h8M8 16h5" />
      </>
    ),
    search: (
      <>
        <circle cx="10" cy="10" r="6" />
        <path d="m15 15 6 6" />
      </>
    )
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name] || paths.sources}
    </svg>
  );
}
export function Stats({ items }: { items: [string, React.ReactNode, string?][] }) {
  return (
    <div className="stats-row">
      {items.map(([label, value, detail], i) => (
        <div className={'stat-card accent-' + (i % 4)} key={label}>
          <span>{label}</span>
          <strong>{value}</strong>
          {detail && <small>{detail}</small>}
        </div>
      ))}
    </div>
  );
}
export function Panel({
  title,
  action,
  children,
  className = ''
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={'panel ' + className}>
      <div className="panel-title">
        <h3>{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

const suggestions = [
  '这份知识库有哪些核心概念？',
  '梳理一个主题的资料与来源',
  '两篇资料的观点有哪些不同？',
  '从已有词条继续深入阅读'
];

export function Dashboard({
  lib,
  navigate,
  openPage,
  ask,
  onReport,
  modelStatus
}: {
  modelStatus: string;
  lib: LibraryInfo;
  navigate: (s: string) => void;
  openPage: (p: Page) => void;
  ask: (s: string) => void;
  onReport: (id: string) => void;
}) {
  const [question, setQuestion] = useState('');
  const graph = useMemo(() => graphData(lib.pages), [lib.pages]);
  const [report, setReport] = useState<EvalReport>();
  const [reportError, setReportError] = useState('');
  useEffect(() => {
    let active = true;
    setReport(undefined);
    setReportError('');
    void window.wiki
      .invoke('intelligence.state')
      .then((s) => {
        if (active) setReport(s.reports[0]);
      })
      .catch(() => {
        if (active) setReportError('评测记录读取失败，请进入评估中心查看。');
      });
    return () => {
      active = false;
    };
  }, [lib.root]);
  const checked = report?.rows.filter((r) => r.hit !== null) || [];
  const hits = checked.filter((r) => r.hit).length;
  const failures = report?.rows.filter((r) => r.error).length || 0;
  const misses = checked.length - hits;
  const reportKind = report
    ? { retrieval: '检索评测', quality: '快速问答评估', deep: '深度问答评估' }[report.kind]
    : '';
  const pending = lib.tasks.filter((t) => t.status === 'review').length;
  const completed = lib.sources.filter((s) => s.ingest?.status === 'current').length;
  const recent = [...lib.pages].sort((a, b) => b.updated - a.updated).slice(0, 5);
  return (
    <main className="content-page dashboard">
      <section className="question-banner panel">
        <h3>
          <Glyph name="agent" />
          今天想从知识库里找点什么？{' '}
          <span className="pill">
            {modelStatus === '待配置' ? '可先写问题，配置后再发送' : '可追溯问答'}
          </span>
        </h3>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            ask(question);
          }}
        >
          <input
            aria-label="工作台问题"
            placeholder="输入问题，从资料中查找答案…"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <button className="button primary">进入问答 →</button>
        </form>
        <div className="suggestions">
          <span>试试</span>
          {suggestions.slice(0, 3).map((s) => (
            <button key={s} onClick={() => ask(s)}>
              {s}
            </button>
          ))}
        </div>
      </section>
      <Stats
        items={[
          [
            '知识库文档',
            lib.sources.length + lib.pages.length,
            `Wiki ${lib.pages.length} · 原始资料 ${lib.sources.length}`
          ],
          ['Wiki 双链', graph.edges.length, '已解析到唯一 Wiki 页面的引用'],
          ['待审阅任务', pending, '审阅后保存为正式知识'],
          ['知识健康度', '—', '尚未进行质量评估']
        ]}
      />
      <Panel
        title="知识构建流水线"
        action={
          <span className="pill">
            {lib.tasks.filter((t) => ['queued', 'parsing', 'generating'].includes(t.status)).length}{' '}
            个任务进行中
          </span>
        }
      >
        <p className="muted">资料 → 摘要与词条 → 关联 → 搜索 → 问答</p>
        <div className="pipeline">
          {[
            ['文档解析', lib.sources.length + ' 份', '支持 MD / TXT / PDF / DOCX', 'sources'],
            ['词条整理', completed + ' 份已整理', 'AI 草稿需经人工审阅', 'tasks'],
            ['关联与链接', graph.edges.length + ' 条', '从现有双链解析关联', 'graph'],
            ['全文搜索', lib.pages.length + ' 页', '本地 Wiki 全文检索', 'library'],
            [
              '问答服务',
              modelStatus,
              modelStatus === '待配置' ? '配置模型后可提问' : '点击引用核对原文',
              'agent'
            ]
          ].map(([title, value, detail, to], i) => (
            <button key={title} onClick={() => navigate(to)}>
              <small>0{i + 1}</small>
              <span className="pipeline-icon">
                <Glyph name={to} />
              </span>
              <h4>{title}</h4>
              <strong>{value}</strong>
              <small>{detail}</small>
            </button>
          ))}
        </div>
      </Panel>
      <div className="dashboard-grid">
        <Panel
          title="最近文档"
          action={
            <button className="text-button" onClick={() => navigate('sources')}>
              查看全部 ›
            </button>
          }
        >
          {recent.map((p) => (
            <button className="compact-row" key={p.path} onClick={() => openPage(p)}>
              <span>
                {p.title}
                <small>{p.path}</small>
              </span>
              <span className="format-badge">MD</span>
            </button>
          ))}
        </Panel>
        <Panel
          title="最近评测"
          className="recent-evaluation"
          action={
            <span className="pill">
              {report
                ? report.cancelled
                  ? '部分结果'
                  : failures
                    ? '有执行失败'
                    : misses
                      ? '有未命中'
                      : '已有报告'
                : reportError
                  ? '读取失败'
                  : '暂无记录'}
            </span>
          }
        >
          {report ? (
            <>
              <p className="recent-evaluation-type">{reportKind}</p>
              <div className="recent-evaluation-metrics">
                <div>
                  <span>已处理用例</span>
                  <strong>
                    {report.rows.length}
                    <small> 条</small>
                  </strong>
                </div>
                <div>
                  <span>检索命中</span>
                  <strong>
                    {checked.length ? Math.round((hits / checked.length) * 100) + '%' : '未测'}
                  </strong>
                  <small>
                    {checked.length
                      ? `${hits} / ${checked.length} 条有期望来源的用例`
                      : '没有适用的来源用例'}
                  </small>
                </div>
                <div className={misses ? 'needs-attention' : ''}>
                  <span>未命中用例</span>
                  <strong>
                    {misses}
                    <small> 条</small>
                  </strong>
                </div>
                <div className={failures ? 'needs-attention' : ''}>
                  <span>执行失败</span>
                  <strong>
                    {failures}
                    <small> 条</small>
                  </strong>
                </div>
              </div>
              <p className="recent-evaluation-time">
                评测时间{' '}
                <time dateTime={report.created}>
                  {new Date(report.created).toLocaleString('zh-CN')}
                </time>
              </p>
              <p className="recent-evaluation-note">
                {report.cancelled
                  ? '本次已取消，仅展示已处理用例。'
                  : '仅反映这组测试用例，不代表整体问答质量。'}
              </p>
              <button className="text-button" onClick={() => onReport(report.id)}>
                查看本次报告与问题 ›
              </button>
            </>
          ) : (
            <>
              <p className="recent-evaluation-empty">
                {reportError || '还没有评测记录。准备测试问题后，可以检查检索命中和回答中的问题。'}
              </p>
              <button className="text-button" onClick={() => navigate('evaluate')}>
                去运行评测 ›
              </button>
            </>
          )}
        </Panel>
        <Panel title="知识图谱预览" action={<span className="pill">{lib.pages.length} 节点</span>}>
          <GraphCanvas pages={lib.pages} compact onOpen={openPage} />
          <button className="text-button" onClick={() => navigate('graph')}>
            查看全部关系 ›
          </button>
        </Panel>
        <Panel title="最近变更">
          {lib.transactions.slice(0, 4).map((t) => (
            <div className="compact-row" key={t.id}>
              <span>
                {t.label.startsWith('整理任务') ? '资料整理保存' : t.label}
                <small>{new Date(t.date).toLocaleString('zh-CN')}</small>
              </span>
              <span className="pill">{t.paths.length} 文件</span>
            </div>
          ))}
          {!lib.transactions.length && <p className="muted">保存页面后，变更记录会出现在这里。</p>}
          <button className="text-button" onClick={() => navigate('tasks')}>
            查看保存与撤销记录 ›
          </button>
        </Panel>
        <Panel title="文件结构概览">
          {[
            ['孤立页面', graph.isolated.length],
            ['未解析 / 歧义双链', graph.unresolved],
            ['资料或恢复提示', lib.warnings.length]
          ].map(([label, count]) => (
            <div className="compact-row" key={label}>
              <span>{label}</span>
              <strong>{count}</strong>
            </div>
          ))}
          <p className="muted">这些计数描述当前文件结构，不代表内容质量评分。</p>
        </Panel>
        <Panel title="输出与服务">
          {[
            ['sources', '文档管理', '浏览资料与原文'],
            ['library', 'Wiki 知识库', '阅读、编辑与双向链接'],
            ['tasks', '整理与审阅', '草稿、差异和保存记录']
          ].map(([id, label, desc]) => (
            <button className="compact-row" key={id} onClick={() => navigate(id)}>
              <Glyph name={id} />
              <span>
                {label}
                <small>{desc}</small>
              </span>
              <span>›</span>
            </button>
          ))}
        </Panel>
      </div>
    </main>
  );
}

function ProgressBadge({ source, state }: { source: Source; state: Progress }) {
  const info = source.ingest;
  const reason =
    state === 'active'
      ? '已在整理队列中'
      : state === 'review'
        ? '这份资料已有草稿，请到整理与审阅查看'
        : state === 'vision'
          ? '请先确认当前图片的解读'
          : source.size > 50 * 1024 * 1024
            ? '文件超过 50 MB，请拆分后整理'
            : source.error || info?.reason || '尚无已保存的摘要记录';
  const title = reason + (info ? ' · 上次保存 ' + new Date(info.date).toLocaleString('zh-CN') : '');
  return (
    <span
      title={title}
      className={
        'status-badge ' +
        (state === 'current' ? 'completed' : state === 'unknown' ? 'failed' : state)
      }
    >
      {progressLabels[state]}
    </span>
  );
}

export function Documents({
  lib,
  selected,
  setSelected,
  onPreview,
  onOpen,
  onPage
}: {
  lib: LibraryInfo;
  selected: string[];
  setSelected: (s: string[]) => void;
  onPreview: (s: Source) => void;
  onOpen: (s: Source) => void;
  onPage: (p: Page) => void;
}) {
  const [q, setQ] = useState(''),
    [scope, setScope] = useState('all'),
    [format, setFormat] = useState('all'),
    [view, setView] = useState('list'),
    [page, setPage] = useState(0);
  const [filter, setFilter] = useState<Progress | ''>('');
  const states = ingestProgress(lib);
  const completed = lib.sources.filter((s) => s.ingest?.status === 'current').length;
  const matched = [
    ...lib.sources.map((s) => ({
      path: s.path,
      title: s.name,
      source: s,
      page: undefined as Page | undefined,
      size: s.size
    })),
    ...lib.pages.map((p) => ({
      path: p.path,
      title: p.title,
      source: undefined as Source | undefined,
      page: p,
      size: new TextEncoder().encode(p.content).length
    }))
  ].filter(
    (r) =>
      (scope === 'all' || (scope === 'wiki' ? !!r.page : !!r.source)) &&
      (format === 'all' || r.path.toLowerCase().endsWith('.' + format)) &&
      (r.title + ' ' + r.path).toLowerCase().includes(q.toLowerCase())
  );
  const counts = new Map<Progress, number>();
  for (const r of matched)
    if (r.source) {
      const key = states.get(r.path)!;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  const rows =
    filter && scope !== 'wiki' ? matched.filter((r) => states.get(r.path) === filter) : matched;
  const ready = incrementalPaths(
    rows.flatMap((r) => (r.source ? [r.source] : [])),
    states
  );
  const maxPage = Math.max(0, Math.ceil(rows.length / 20) - 1),
    current = Math.min(page, maxPage),
    visible = rows.slice(current * 20, current * 20 + 20),
    selectable = visible.filter((r) => r.source).map((r) => r.path);
  const changeFilter = (fn: () => void) => {
    fn();
    setPage(0);
  };
  return (
    <>
      <Stats
        items={[
          ['全部文档', lib.sources.length + lib.pages.length],
          ['原始资料', lib.sources.length],
          ['已整理资料', completed],
          ['Wiki 知识页', lib.pages.length],
          ['待审阅任务', lib.tasks.filter((t) => t.status === 'review').length]
        ]}
      />
      <div className="table-toolbar">
        <label className="search-box">
          <Glyph name="search" />
          <input
            aria-label="筛选资料"
            placeholder="搜索资料名称、路径或标题"
            value={q}
            onChange={(e) => changeFilter(() => setQ(e.target.value))}
          />
        </label>
        <div className="segmented">
          {[
            ['all', '全部'],
            ['source', '原始资料'],
            ['wiki', 'Wiki']
          ].map(([id, title]) => (
            <button
              key={id}
              className={scope === id ? 'active' : ''}
              onClick={() => changeFilter(() => setScope(id))}
            >
              {title}
            </button>
          ))}
        </div>
        <select
          aria-label="文件格式"
          value={format}
          onChange={(e) => changeFilter(() => setFormat(e.target.value))}
        >
          <option value="all">全部格式</option>
          {['md', 'txt', 'pdf', 'docx', 'png', 'jpg', 'jpeg'].map((f) => (
            <option key={f} value={f}>
              {f.toUpperCase()}
            </option>
          ))}
        </select>
        <div className="spacer" />
        <div className="segmented">
          {[
            ['list', '列表'],
            ['tree', '层级']
          ].map(([id, title]) => (
            <button key={id} className={view === id ? 'active' : ''} onClick={() => setView(id)}>
              {title}
            </button>
          ))}
        </div>
      </div>
      {scope !== 'wiki' && (
        <div className="ingest-toolbar">
          <div className="ingest-filters" role="group" aria-label="按整理状态筛选">
            <button aria-pressed={!filter} onClick={() => changeFilter(() => setFilter(''))}>
              全部状态
            </button>
            {(Object.keys(progressLabels) as Progress[]).map((key) => {
              const count = counts.get(key) ?? 0;
              if (!count && key !== filter && !['pending', 'changed', 'current'].includes(key))
                return null;
              return (
                <button
                  key={key}
                  aria-pressed={filter === key}
                  onClick={() => changeFilter(() => setFilter(key))}
                >
                  {progressLabels[key]} <b>{count}</b>
                </button>
              );
            })}
          </div>
          <button
            className="button small"
            disabled={!ready.length}
            title="替换当前选择，仅选中筛选结果中待整理或有变更的资料，不会立即调用模型"
            onClick={() => setSelected(ready.slice(0, 2000))}
          >
            {ready.length > 2000 ? '仅选前 2000 份增量资料' : '仅选增量资料 · ' + ready.length}
          </button>
          <small>
            增量包括待整理和有变更的资料。点击“重新扫描”核对外部修改。按当前筛选跨页选择，会替换已有勾选。
          </small>
        </div>
      )}
      {view === 'list' ? (
        <div className="document-table">
          <table>
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label="选择本页原始资料"
                    checked={selectable.length > 0 && selectable.every((p) => selected.includes(p))}
                    disabled={!selectable.length}
                    onChange={(e) =>
                      setSelected(
                        e.target.checked
                          ? [...new Set([...selected, ...selectable])]
                          : selected.filter((p) => !selectable.includes(p))
                      )
                    }
                  />
                </th>
                <th>资料</th>
                <th>类型</th>
                <th>分类</th>
                <th>大小</th>
                <th>状态</th>
                <th>更新时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <tr key={r.path}>
                  <td>
                    {r.source && (
                      <input
                        type="checkbox"
                        aria-label={'选择 ' + r.source.name}
                        checked={selected.includes(r.path)}
                        onChange={(e) =>
                          setSelected(
                            e.target.checked
                              ? [...selected, r.path]
                              : selected.filter((p) => p !== r.path)
                          )
                        }
                      />
                    )}
                  </td>
                  <td>
                    <button
                      className="source-name"
                      onClick={() => (r.page ? onPage(r.page) : onPreview(r.source!))}
                    >
                      <span>
                        <strong>{r.title}</strong>
                        <small>{r.path}</small>
                        {r.source?.ingest?.status === 'changed' && (
                          <small className="ingest-reason">{r.source.ingest.reason}</small>
                        )}
                      </span>
                    </button>
                  </td>
                  <td>
                    <span className="format-badge">{r.path.split('.').pop()?.toUpperCase()}</span>
                  </td>
                  <td>
                    {r.page ? categories[r.path.split('/')[1]] || 'Wiki' : r.path.split('/')[0]}
                  </td>
                  <td className="mono">
                    {r.size < 1024 ? r.size + ' B' : (r.size / 1024).toFixed(1) + ' KB'}
                  </td>
                  <td>
                    {r.source ? (
                      <ProgressBadge source={r.source} state={states.get(r.path)!} />
                    ) : (
                      <span className="status-badge completed">已保存</span>
                    )}
                  </td>
                  <td>{r.page ? new Date(r.page.updated).toLocaleDateString('zh-CN') : '—'}</td>
                  <td>
                    <button
                      className="button small"
                      onClick={() => (r.page ? onPage(r.page) : onOpen(r.source!))}
                    >
                      {r.page ? '阅读' : '原文'} ›
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && (
            <div className="empty-small">没有匹配的文档；可添加资料或调整筛选条件。</div>
          )}
        </div>
      ) : (
        <div className="document-tree panel">
          {[...new Set(rows.map((r) => r.path.slice(0, r.path.lastIndexOf('/'))))]
            .sort()
            .map((dir) => (
              <details key={dir} open>
                <summary>
                  {dir}{' '}
                  <span className="pill">
                    {rows.filter((r) => r.path.slice(0, r.path.lastIndexOf('/')) === dir).length}
                  </span>
                </summary>
                {rows
                  .filter((r) => r.path.slice(0, r.path.lastIndexOf('/')) === dir)
                  .map((r) => (
                    <button
                      className="compact-row"
                      key={r.path}
                      onClick={() => (r.page ? onPage(r.page) : onPreview(r.source!))}
                    >
                      <Glyph name={r.page ? 'library' : 'sources'} />
                      {r.title}
                      {r.source && <ProgressBadge source={r.source} state={states.get(r.path)!} />}
                    </button>
                  ))}
              </details>
            ))}
        </div>
      )}
      {view === 'list' && (
        <div className="pagination">
          <span>
            第 {current + 1} / {maxPage + 1} 页 · 共 {rows.length} 份文档
          </span>
          <div className="button-group">
            <button
              className="button"
              disabled={current === 0}
              onClick={() => setPage(current - 1)}
            >
              上一页
            </button>
            <button
              className="button"
              disabled={current === maxPage}
              onClick={() => setPage(current + 1)}
            >
              下一页
            </button>
          </div>
        </div>
      )}
    </>
  );
}

const colors = ['#ff7d26', '#a58af9', '#42b9b0', '#679bea', '#efbf56'];
const graphGroups = ['concepts', 'entities', 'summaries', 'syntheses', 'navigation'];
const groupOf = (p: Page) =>
  graphGroups.includes(p.path.split('/')[1]) ? p.path.split('/')[1] : 'navigation';
export function GraphCanvas({
  pages,
  compact = false,
  cluster = false,
  onOpen
}: {
  pages: Page[];
  compact?: boolean;
  cluster?: boolean;
  onOpen: (p: Page) => void;
}) {
  const data = useMemo(() => graphData(pages), [pages]);
  const nodes = pages.slice(0, compact ? 24 : 80),
    groups = graphGroups.filter((g) => nodes.some((p) => groupOf(p) === g));
  const positions = new Map(
    nodes.map((p, i) => {
      const g = groups.indexOf(groupOf(p)),
        peers = nodes.filter((n) => groupOf(n) === groupOf(p)),
        j = peers.indexOf(p),
        angle = 2 * Math.PI * (cluster ? j / peers.length : i / nodes.length);
      return [
        p.path,
        {
          x: cluster
            ? 180 + (g % 3) * 310 + Math.cos(angle) * 90
            : 500 + Math.cos(angle) * (compact ? 190 : 275),
          y: cluster
            ? 150 + Math.floor(g / 3) * 280 + Math.sin(angle) * 80
            : 300 + Math.sin(angle) * (compact ? 190 : 225),
          color: colors[graphGroups.indexOf(groupOf(p))]
        }
      ];
    })
  );
  return (
    <svg
      className={compact ? 'graph-svg compact' : 'graph-svg'}
      viewBox="0 0 1000 600"
      role="img"
      aria-label="现有 Wiki 双链关系预览"
    >
      {cluster &&
        groups.map((g, i) => (
          <g key={g}>
            <circle
              cx={180 + (i % 3) * 310}
              cy={150 + Math.floor(i / 3) * 280}
              r="125"
              fill={colors[graphGroups.indexOf(g)]}
              fillOpacity=".035"
              stroke={colors[graphGroups.indexOf(g)]}
              strokeOpacity=".3"
              strokeDasharray="5 6"
            />
            <text
              x={180 + (i % 3) * 310}
              y={150 + Math.floor(i / 3) * 280}
              textAnchor="middle"
              fill="#8e9aaf"
              fontSize="13"
            >
              {categories[g] || 'Wiki 导航'}
            </text>
          </g>
        ))}
      {data.edges.map((e, i) => {
        const a = positions.get(e.from),
          b = positions.get(e.to);
        return a && b ? (
          <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#53647c" strokeOpacity=".35" />
        ) : null;
      })}
      {nodes.map((p) => {
        const n = positions.get(p.path)!;
        return (
          <g
            key={p.path}
            className="graph-node"
            role="button"
            tabIndex={0}
            aria-label={'打开 ' + p.title}
            onClick={() => onOpen(p)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onOpen(p);
              }
            }}
          >
            <title>{p.title}</title>
            <circle
              cx={n.x}
              cy={n.y}
              r={compact ? 10 : 8}
              fill={n.color}
              stroke={n.color}
              fillOpacity=".8"
            />
            {!compact && (
              <text x={n.x} y={n.y + 24} textAnchor="middle" fill="#b7c4d8" fontSize="12">
                {p.title.length > 14 ? p.title.slice(0, 14) + '…' : p.title}
              </text>
            )}
          </g>
        );
      })}
      {!nodes.length && (
        <text x="500" y="300" textAnchor="middle" fill="#8e9aaf">
          暂无可展示的 Wiki 页面
        </text>
      )}
    </svg>
  );
}
