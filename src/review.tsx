import React, { useMemo, useState } from 'react';
import { diffLines } from 'diff';
import type { Task, Change, Page, Extracted } from './shared';
import { categories, Glyph } from './reference-views';
import { exampleSources } from './review-example';
import { inspectReview, pageName } from './review-model';
import { wikiTargets } from './wiki-links';
import './review.css';

type ReviewProps = {
  task: Task;
  pages: Page[];
  changes: Change[];
  demo: boolean;
  fromWelcome?: boolean;
  dirty: boolean;
  busy: boolean;
  update: (index: number, patch: Pick<Change, 'after'> | Pick<Change, 'accepted'>) => void;
  back: () => void;
  save: () => void;
  commit: () => void;
  retry: () => void;
  reset: () => void;
  render: (content: string, follow: (path: string) => void) => React.ReactNode;
};
type Context = { path: string; title: string; text?: string; source?: Extracted; warning?: string };
const modes = { diff: '修改差异', preview: '阅读预览', edit: '编辑草稿' };
const filters = { all: '全部', add: '新增', modify: '更新', check: '需核对', excluded: '已排除' };

function DiffPart({
  value,
  added,
  removed,
  count
}: {
  value: string;
  added?: boolean;
  removed?: boolean;
  count?: number;
}) {
  if (!added && !removed && count && count > 12) {
    const lines = value.split('\n');
    if (lines.at(-1) === '') lines.pop();
    const context = (rows: string[]) => (
      <pre className="unchanged">
        <span> </span>
        {rows.join('\n')}
      </pre>
    );
    return (
      <>
        {context(lines.slice(0, 2))}
        <details className="rv-fold">
          <summary>中间 {lines.length - 4} 行未修改</summary>
          {context(lines.slice(2, -2))}
        </details>
        {context(lines.slice(-2))}
      </>
    );
  }
  return (
    <pre className={added ? 'added' : removed ? 'removed' : 'unchanged'}>
      <span>{added ? '+' : removed ? '−' : ' '}</span>
      {value}
    </pre>
  );
}

function SourceText({ doc }: { doc: Extracted }) {
  const [q, setQ] = useState(''),
    [page, setPage] = useState(0);
  const matches = useMemo(
    () =>
      doc.blocks.filter((b) =>
        (b.location + ' ' + b.text).toLowerCase().includes(q.trim().toLowerCase())
      ),
    [doc, q]
  );
  return (
    <>
      <input
        type="search"
        aria-label="在原文中查找"
        placeholder="在原文中查找"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setPage(0);
        }}
      />
      <div className="rv-pager">
        <small>
          {matches.length} 段{matches.length > 10 ? ' · 第 ' + (page + 1) + ' 页' : ''}
        </small>
        {matches.length > 10 && (
          <>
            <button disabled={!page} onClick={() => setPage(page - 1)}>
              上一页
            </button>
            <button disabled={(page + 1) * 10 >= matches.length} onClick={() => setPage(page + 1)}>
              下一页
            </button>
          </>
        )}
      </div>
      {doc.warnings.map((w, i) => (
        <p key={i} className="rv-note">
          {w}
        </p>
      ))}
      {!matches.length && <p>{q ? '没有匹配的段落' : '当前资料没有可预览的正文。'}</p>}
      {matches.slice(page * 10, page * 10 + 10).map((b, i) => (
        <div className="rv-block" key={i}>
          <strong>
            {b.location}
            {b.kind === 'image' ? ' · 图片解读' : ''}
          </strong>
          <pre>{b.text}</pre>
        </div>
      ))}
    </>
  );
}

export function Review({
  task,
  pages,
  changes,
  demo,
  fromWelcome,
  dirty,
  busy,
  update,
  back,
  save,
  commit,
  retry,
  reset,
  render
}: ReviewProps) {
  const [index, setIndex] = useState(0),
    [mode, setMode] = useState<keyof typeof modes>('diff');
  const [filter, setFilter] = useState<keyof typeof filters>('all');
  const [context, setContext] = useState<Context>();
  const [loading, setLoading] = useState(false);
  const [rail, setRail] = useState(true);
  const checks = useMemo(() => inspectReview(changes, pages, task), [changes, pages, task.id]);
  const c = changes[index],
    check = checks[index];
  const parts = useMemo(
    () => (mode === 'diff' ? diffLines(c.before ?? '', c.after, { timeout: 100 }) : undefined),
    [mode, c.before, c.after]
  );
  const accepted = changes.filter((x) => x.accepted).length;
  const blocked = changes.findIndex((x, i) => x.accepted && checks[i].issues.length > 0);
  const tabs = {
    all: changes.map((_, i) => i),
    add: [] as number[],
    modify: [] as number[],
    check: [] as number[],
    excluded: [] as number[]
  };
  changes.forEach((x, i) => {
    tabs[x.before === null ? 'add' : 'modify'].push(i);
    if (!x.accepted) tabs.excluded.push(i);
    if (x.accepted && checks[i].attention) tabs.check.push(i);
  });
  function choose(i: number) {
    if (loading) return;
    setIndex(i);
    setContext(undefined);
    setMode('diff');
    setRail(true);
    if (!tabs[filter].includes(i) || !tabs[filter].includes(index)) setFilter('all');
  }
  function show(text: Context) {
    setContext(text);
    setRail(true);
  }
  async function read(path: string) {
    if (loading) return;
    setLoading(true);
    try {
      const doc: Extracted = demo
        ? exampleSources[path]
        : await window.wiki.invoke('source.preview', { path });
      const hash = task.sourceHashes?.[path];
      show({
        title: '来源原文',
        path,
        source: doc,
        warning:
          hash && doc.sourceHash && hash !== doc.sourceHash
            ? '原文已经变化，当前显示最新内容。请重新生成后再保存。'
            : undefined
      });
    } catch (e: any) {
      show({ title: '无法读取原文', path, warning: e.message });
    } finally {
      setLoading(false);
    }
  }
  const sources = check.sources.length ? check.sources : task.sources;
  function follow(path: string) {
    if (loading) return;
    const to = path.split('#')[0].trim();
    if (sources.includes(to)) {
      void read(to);
      return;
    }
    const targets = wikiTargets([
      ...new Set([...changes.map((x) => x.path), ...pages.map((x) => x.path)])
    ])(to);
    const i = changes.findIndex((x) => x.path === targets[0]);
    const old = pages.find((x) => x.path === targets[0]);
    if (targets.length !== 1)
      show({
        title: '核对链接',
        path,
        warning: targets.length
          ? '同名页面较多，请使用完整路径。'
          : '此链接未匹配到本页来源或 Wiki 页面。'
      });
    else if (i >= 0) choose(i);
    else if (old) show({ title: '库内页面', path: old.path, text: old.content });
  }
  const count = (key: 'added' | 'removed') =>
    parts?.reduce((n, p) => n + (p[key] ? (p.count ?? 0) : 0), 0);
  const locked = busy || loading;
  // A checkbox or edit can move the current page out of a filtered list.
  const visibleFilter = tabs[filter].includes(index) ? filter : 'all';
  return (
    <main className="rv-shell">
      <header className="rv-bar">
        <button disabled={locked} className="text-button" onClick={back}>
          ← {fromWelcome ? '返回欢迎页' : '返回任务列表'}
        </button>
        {demo ? (
          <strong className="rv-demo">示例 · 不写入知识库</strong>
        ) : (
          <span>
            {task.kind === 'ingest' ? '资料整理' : '跨资料专题'} · {task.sources.length} 份资料
          </span>
        )}
        <span className="spacer" />
        <span>
          已接受 <b>{accepted}</b> / {changes.length} 页
        </span>
        {demo ? (
          <button className="button" onClick={reset}>
            重置示例
          </button>
        ) : (
          <>
            <button className="button" disabled={locked} onClick={save}>
              保存草稿{dirty ? ' *' : ''}
            </button>
            <button
              className="button primary"
              disabled={locked || !accepted || blocked >= 0}
              onClick={commit}
            >
              确认保存到 Wiki
            </button>
          </>
        )}
      </header>
      {(blocked >= 0 || !accepted) && (
        <div className="rv-blocked" role="alert">
          {blocked >= 0 ? (
            <>
              {pageName(changes[blocked].path)} 有未解决的问题，暂时不能保存。
              <button onClick={() => choose(blocked)}>定位问题 →</button>
            </>
          ) : (
            '请至少接受一个页面。'
          )}
        </div>
      )}
      <div className={'rv-grid' + (rail ? '' : ' rv-wide')}>
        <aside className="rv-list">
          <div className="rv-filters">
            {(Object.keys(filters) as (keyof typeof filters)[]).map((k) => (
              <button
                key={k}
                aria-pressed={visibleFilter === k}
                disabled={!tabs[k].length || loading}
                onClick={() => {
                  choose(tabs[k][0]);
                  setFilter(k);
                }}
              >
                {filters[k]} {tabs[k].length}
              </button>
            ))}
          </div>
          <div className="rv-rows">
            {tabs[visibleFilter].map((i) => {
              const x = changes[i],
                hint = checks[i];
              return (
                <button
                  key={x.path}
                  disabled={loading}
                  title={x.path}
                  className="rv-row"
                  aria-current={i === index}
                  onClick={() => choose(i)}
                >
                  <span className="rv-name">{pageName(x.path)}</span>
                  <span>
                    <b className={x.before === null ? 'rv-add' : 'rv-update'}>
                      {x.before === null ? '新增' : '更新'}
                    </b>{' '}
                    · {categories[x.path.split('/')[1]]}
                    <em>
                      {!x.accepted
                        ? '已排除'
                        : hint.issues.length
                          ? '需修复'
                          : hint.attention
                            ? '需核对'
                            : '已接受'}
                    </em>
                  </span>
                </button>
              );
            })}
          </div>
          {!demo && (
            <button className="text-button rv-retry" disabled={locked} onClick={retry}>
              基于最新文件重新生成
            </button>
          )}
        </aside>
        <section className="rv-main">
          <div className="rv-title">
            <div>
              <h2>{pageName(c.path)}</h2>
              <small>{c.path}</small>
            </div>
            <label className="checkbox-label">
              <input
                type="checkbox"
                disabled={busy}
                checked={c.accepted}
                onChange={(e) => update(index, { accepted: e.target.checked })}
              />
              接受此页面
            </label>
          </div>
          <div className="rv-tools">
            <div className="segmented">
              {(Object.keys(modes) as (keyof typeof modes)[]).map((k) => (
                <button key={k} className={mode === k ? 'active' : ''} onClick={() => setMode(k)}>
                  {modes[k]}
                </button>
              ))}
            </div>
            {parts && (
              <span className="rv-lines" title="新增行 / 删除行">
                <b>+{count('added')}</b> −{count('removed')}
              </span>
            )}
            <button className="text-button" onClick={() => setRail(!rail)}>
              {rail ? '收起核对栏' : '展开核对栏'}
            </button>
          </div>
          {!c.accepted && (
            <div className="rv-omitted">
              已排除 · {c.before === null ? '不会创建此页面' : '原页面保持不变'}
            </div>
          )}
          <div className="rv-body" key={index + mode}>
            {mode === 'edit' ? (
              <textarea
                aria-label="草稿正文"
                className="editor full"
                disabled={busy}
                spellCheck={false}
                value={c.after}
                onChange={(e) => update(index, { after: e.target.value })}
              />
            ) : mode === 'preview' ? (
              <article className="markdown">{render(c.after, follow)}</article>
            ) : parts ? (
              <div className="diff">
                {parts.map((p, i) => (
                  <DiffPart key={i} {...p} />
                ))}
              </div>
            ) : (
              <div className="rv-compare">
                内容较长，显示完整版本。<h3>原页面</h3>
                <pre>{c.before}</pre>
                <h3>修改后</h3>
                <pre>{c.after}</pre>
              </div>
            )}
          </div>
        </section>
        {rail && (
          <aside className="rv-side" aria-label="核对栏" key={index + (context?.path ?? '')}>
            {context ? (
              <section>
                <button className="text-button" onClick={() => setContext(undefined)}>
                  ← 返回修改依据
                </button>
                <h3>{context.title}</h3>
                <small>{context.path}</small>
                {context.warning && <p className="rv-note">{context.warning}</p>}
                {context.source ? <SourceText doc={context.source} /> : <pre>{context.text}</pre>}
              </section>
            ) : (
              <>
                {c.accepted && check.issues.length > 0 && (
                  <section className="rv-errors">
                    <h3>保存前需修复</h3>
                    {check.issues.map((issue, i) => (
                      <p key={i}>
                        {issue.message}{' '}
                        {issue.target !== undefined && (
                          <button className="text-button" onClick={() => choose(issue.target!)}>
                            查看被排除页 →
                          </button>
                        )}
                      </p>
                    ))}
                  </section>
                )}
                <section>
                  <h3>
                    <Glyph name="agent" size={16} />
                    修改理由
                  </h3>
                  <p>{c.reason || '模型未提供说明'}</p>
                  {check.current && (
                    <button
                      className="text-button"
                      onClick={() =>
                        show({ title: '库内当前版本', path: c.path, text: check.current!.content })
                      }
                    >
                      对照库内版本 →
                    </button>
                  )}
                </section>
                <section>
                  <h3>
                    <Glyph name="sources" size={16} />
                    {check.sources.length ? '本页来源' : '本批资料'}{' '}
                    <span className="pill">{sources.length}</span>
                  </h3>
                  {sources.map((p) => (
                    <button
                      disabled={locked}
                      key={p}
                      className="rv-source"
                      onClick={() => void read(p)}
                    >
                      <strong>{p.split('/').at(-1)}</strong>
                      <small>{p}</small>
                      <span>核对原文 ›</span>
                    </button>
                  ))}
                  {loading && <p role="status">正在读取原文…</p>}
                </section>
                {(check.notes.length > 0 || check.peers.length > 0) && (
                  <section>
                    <h3>核对提示</h3>
                    {check.notes.map((n) => (
                      <p key={n} className="rv-note">
                        {n}
                      </p>
                    ))}
                    {check.peers.length > 0 && (
                      <>
                        <p>发现相近标题。若内容重复，可排除新页并调整相关双链。</p>
                        {check.peers.map((p) => (
                          <button
                            key={p.path}
                            className="rv-source"
                            onClick={() =>
                              show({
                                title: p.draft ? '本批草稿' : '库内相似页面',
                                path: p.path,
                                text: p.content
                              })
                            }
                          >
                            <strong>{p.title}</strong>
                            <small>{p.path}</small>
                            <span>
                              {p.exact ? '同名' : '标题相近'} · 对照{p.draft ? '草稿' : '旧页'} ›
                            </span>
                          </button>
                        ))}
                      </>
                    )}
                  </section>
                )}
                {task.warnings.length > 0 && (
                  <section>
                    <details>
                      <summary>生成时的提示 · {task.warnings.length}</summary>
                      {task.warnings.map((w, i) => (
                        <p key={i}>{w}</p>
                      ))}
                    </details>
                  </section>
                )}
              </>
            )}
          </aside>
        )}
      </div>
    </main>
  );
}
