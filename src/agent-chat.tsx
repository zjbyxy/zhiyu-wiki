import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { mapCitations } from './answer-citations';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Answer, Evidence, AnswerStyle, Timings } from './intelligence-types';
import type { LibraryInfo } from './shared';
import { useIntelligence, Job, SourceWarnings } from './intelligence-state';
import { Glyph } from './reference-views';
import './intelligence.css';

const matchLabels = {
  numbered: '条号匹配',
  commentary: '相关解读',
  undated: '版本待核对',
  mention: '仅提及条号'
} as const;
const styles = { natural: '自然对话', concise: '简洁回答', professional: '专业严谨' } as const;
function savedStyle(): AnswerStyle {
  const style = localStorage.getItem('chat.style');
  return style === 'concise' || style === 'professional' ? style : 'natural';
}
const duration = (ms: number) => (ms < 1000 ? ms + ' 毫秒' : (ms / 1000).toFixed(2) + ' 秒');
function WaitTime() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="wait-time">{seconds ? seconds + ' 秒' : '刚刚'}</span>;
}

function TimingDetails({ times: t }: { times: Timings }) {
  const items: [string, number | undefined][] = [
    ['首段正文', t.first],
    ['总耗时', t.total],
    ['追问改写', t.rewrite],
    [t.warm ? '复用索引' : '准备索引', t.index],
    ['筛选证据', t.retrieve],
    ['关键词', t.keyword],
    ['语义匹配', t.semantic],
    ['生成及核对', t.generate]
  ];
  return (
    <>
      <div className="chat-timings">
        {items.map(([key, value]) =>
          value == null ? null : (
            <span key={key}>
              {key} <b>{duration(value)}</b>
            </span>
          )
        )}
      </div>
      <small>从收到问题开始计时。筛选证据包含关键词和语义匹配，部分步骤同时进行。</small>
    </>
  );
}

function ClauseList({ turn, open }: { turn: Answer; open: (path: string, e: Evidence) => void }) {
  const targets = turn.retrieval?.targets;
  if (!targets?.length) return null;
  const ready = targets.filter((t) =>
    turn.evidence.some((e) => e.clauseLabel === t && e.clauseMatch === 'numbered')
  ).length;
  return (
    <div className="clause-list" role="group" aria-label="条文对照">
      <div>
        <strong>条文对照</strong>
        <span>
          条号匹配 {ready} / {targets.length}
        </span>
      </div>
      {targets.map((label) => {
        const rows = turn.evidence.filter((e) => e.clauseLabel === label);
        const first = rows.find((e) => turn.citations.includes(e.id)) || rows[0];
        return (
          <div key={label}>
            <span>{label}</span>
            <span className={first?.clauseMatch === 'numbered' ? 'matched' : 'unconfirmed'}>
              {first?.clauseMatch ? matchLabels[first.clauseMatch] : '未找到'}
            </span>
            {first && (
              <button
                className="button small"
                title={first.title}
                aria-label={'查看 ' + label + ' 的原文'}
                onClick={() => open(first.path, first)}
              >
                原文 [{first.id}]
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function DifferenceCheck({
  turn,
  open
}: {
  turn: Answer;
  open: (path: string, e: Evidence) => void;
}) {
  if (!turn.differences?.length) return null;
  const omitted = turn.differences.some(
    (pair) => !turn.citations.includes(pair.first) || !turn.citations.includes(pair.second)
  );
  return (
    <details className="difference-check" open={omitted}>
      <summary>
        {omitted ? '回答未引用全部差异片段' : '原文表述有差异'} · 核对 {turn.differences.length} 组
      </summary>
      <p>以下片段的措辞相近，数值或许可用语不同。请确认适用对象、版本和条件。</p>
      {turn.differences.map(({ first, second, quotes }) => (
        <div className="difference-pair" key={first + '-' + second}>
          {[first, second].map((id, i) => {
            const row = turn.evidence.find((e) => e.id === id);
            if (!row) return null;
            return (
              <div key={id}>
                <strong>
                  [{id}] {row.title}
                </strong>
                <blockquote>{quotes[i]}</blockquote>
                <button
                  className="button small"
                  aria-label={'核对差异片段 ' + id}
                  onClick={() => open(row.path, row)}
                >
                  定位原文
                </button>
                <small>{row.location}</small>
              </div>
            );
          })}
        </div>
      ))}
    </details>
  );
}

function CitedPassages({
  turn,
  open
}: {
  turn: Answer;
  open: (path: string, e: Evidence) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!turn.grounded || !turn.citations.length || turn.retrieval?.targets?.length) return null;
  return (
    <details className="cited-passages" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>核对引用原文 · {turn.citations.length} 段</summary>
      {expanded && <small>以下为回答时的快照。点击“定位原文”核对当前文件。</small>}
      {expanded &&
        turn.citations.map((id) => {
          const row = turn.evidence.find((e) => e.id === id);
          if (!row) return null;
          return (
            <div className="cited-passage" key={id}>
              <div>
                <strong>
                  [{id}] {row.title}
                </strong>
                <button
                  className="button small"
                  aria-label={'定位引用 ' + id + ' 的原文'}
                  onClick={() => open(row.path, row)}
                >
                  定位原文
                </button>
              </div>
              <small>{row.location}</small>
              <blockquote>{row.text}</blockquote>
            </div>
          );
        })}
    </details>
  );
}

function CopyAnswer({ text }: { text: string }) {
  const [label, setLabel] = useState('复制回答');
  useEffect(() => {
    if (label === '复制回答') return;
    const timer = setTimeout(() => setLabel('复制回答'), 2000);
    return () => clearTimeout(timer);
  }, [label]);
  return (
    <button
      className="button small"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setLabel('已复制');
        } catch {
          setLabel('复制失败，请手动选择');
        }
      }}
    >
      {label}
    </button>
  );
}

const AnswerBody = React.memo(
  function AnswerBody({
    turn,
    number,
    select
  }: {
    turn: Answer;
    number: number;
    select: (id: string) => void;
  }) {
    return (
      <article className="markdown">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          urlTransform={(url) => (url.startsWith('#e-' + turn.id + '-') ? url : '')}
          components={{
            a: ({ href, children }) =>
              href ? (
                <button
                  className="citation-button"
                  aria-label={'查看第 ' + number + ' 轮引用 ' + String(children)}
                  onClick={() => {
                    select(turn.id);
                    requestAnimationFrame(() =>
                      document
                        .getElementById(href.slice(1))
                        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
                    );
                  }}
                >
                  {children}
                </button>
              ) : (
                <>{children}</>
              ),
            img: () => null
          }}
        >
          {mapCitations(turn.answer, (id) =>
            turn.citations.includes(id)
              ? '[' + id + '](#e-' + turn.id + '-' + id + ')'
              : '[' + id + ']'
          )}
        </ReactMarkdown>
      </article>
    );
  },
  (a, b) => a.turn.id === b.turn.id && a.number === b.number && a.select === b.select
);

export function AgentChat({
  lib,
  model,
  draft,
  setDraft,
  onOpen,
  drafts,
  ensureModel,
  configure
}: {
  ensureModel: () => Promise<boolean>;
  configure: () => void;
  drafts: Map<string, string>;
  lib?: LibraryInfo;
  model: string;
  draft: string;
  setDraft: (v: string) => void;
  onOpen: (p: string, source?: Evidence) => void;
}) {
  const { state, error, pending, action, live } = useIntelligence(lib?.root, true);
  const [selected, setSelected] = useState(''),
    [showEvidence, setShowEvidence] = useState(true),
    [sent, setSent] = useState('');
  const [posting, setPosting] = useState('');
  const [citedOnly, setCitedOnly] = useState(false);
  const [style, setStyle] = useState<AnswerStyle>(savedStyle);
  const [stream, setStream] = useState(() => localStorage.getItem('chat.stream') !== 'off');
  const [filter, setFilter] = useState(''),
    [away, setAway] = useState(false);
  const thread = useRef<HTMLDivElement>(null),
    input = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(true);
  const select = React.useCallback((id: string) => {
    setSelected(id);
    setShowEvidence(true);
  }, []);
  function latest() {
    follow.current = true;
    setAway(false);
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }
  const answers = state?.answers || [],
    turns = [...answers].reverse();
  const current = answers.find((a) => a.id === selected);
  const running = state?.job?.status === 'running',
    busy = running || pending;
  const activeId = state?.activeConversationId;
  const chatJob = state?.job?.kind === '问答' ? state.job : undefined;
  const generating = !!posting || chatJob?.status === 'running';
  const retryQuestion = state?.retryQuestion || sent;
  const unfinished =
    !!retryQuestion && (chatJob?.status === 'cancelled' || chatJob?.status === 'failed');
  const question = posting || live?.question || retryQuestion;
  const answer =
    current ||
    (live
      ? {
          id: live.jobId,
          question: live.question,
          evidence: live.evidence || [],
          citations: [] as number[]
        }
      : generating
        ? undefined
        : answers[0]);
  const hasFilter = !!answer?.citations.length && answer.citations.length < answer.evidence.length;
  useEffect(() => {
    setCitedOnly(false);
  }, [answer?.id]);
  const list =
    state?.conversations.filter((c) =>
      c.title.toLowerCase().includes(filter.trim().toLowerCase())
    ) || [];
  useLayoutEffect(() => {
    setSelected('');
    latest();
  }, [activeId]);
  useEffect(() => {
    if (live?.question) setSent(live.question);
  }, [live?.question]);
  useEffect(() => {
    if (state?.job?.kind === '问答' && state.job.status === 'completed' && state.job.resultId) {
      setSelected(state.job.resultId);
      setSent('');
    }
  }, [state?.job?.resultId]);
  useLayoutEffect(() => {
    if (follow.current) latest();
  }, [answers[0]?.id, live?.text, question, generating, showEvidence]);
  function fill(value: string) {
    setDraft(value);
    input.current?.focus();
  }
  useLayoutEffect(() => {
    const box = input.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = Math.min(155, Math.max(50, box.scrollHeight + 2)) + 'px';
  }, [draft]);
  async function submit(value = draft) {
    const question = value.trim();
    if (!question || busy || !state) return;
    if (!model && !(await ensureModel())) return;
    setPosting(question);
    setSelected('');
    latest();
    const result = await action('intelligence.ask', {
      question,
      conversationId: activeId,
      stream,
      style
    });
    setPosting('');
    if (result) {
      setSelected('');
      setSent(question);
      if (input.current?.value === draft) setDraft('');
      setFilter('');
      latest();
      input.current?.focus();
    }
  }
  async function switchConversation(id?: string) {
    const result = await action(
      id ? 'intelligence.conversation.open' : 'intelligence.conversation.new',
      id ? { id } : undefined
    );
    if (result && result !== activeId) {
      if (activeId) {
        if (draft) drafts.set(activeId, draft);
        else drafts.delete(activeId);
      }
      setSelected('');
      fill(drafts.get(result) || '');
      drafts.delete(result);
      setSent('');
      setFilter('');
    }
  }
  return (
    <div className={'agent-layout ' + (!showEvidence ? 'evidence-hidden' : '')}>
      <aside className="conversation-list">
        <div className="panel-title">
          <strong>最近对话</strong>
          <span>{state?.conversations.length || 0} 个</span>
        </div>
        <input
          className="conversation-search"
          type="search"
          placeholder="搜索对话标题"
          aria-label="搜索对话标题"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <div className="answer-history">
          {filter && !list.length && <p className="muted">没有匹配的对话</p>}
          {list.map((c) => (
            <button
              className={'page-item ' + (activeId === c.id ? 'selected' : '')}
              key={c.id}
              disabled={busy}
              onClick={() => void switchConversation(c.id)}
            >
              <span>
                {c.title}
                <small>
                  {c.turns} 轮 · {new Date(c.updated).toLocaleString('zh-CN')}
                </small>
              </span>
            </button>
          ))}
        </div>
        <div className="conversation-library panel">
          <small>当前知识空间</small>
          <h3>{lib?.name || '尚未打开知识库'}</h3>
          <small>对话分别保存，可随时继续。追问最多带入最近 6 轮；切换话题可新建对话。</small>
          {lib && (
            <button
              className="button small"
              title="按检索范围检查资料并更新本地全文索引，无需模型"
              disabled={busy || !state}
              onClick={() => void action('intelligence.index')}
            >
              更新本地索引
            </button>
          )}
        </div>
      </aside>
      <section className="chat-main">
        <div className="chat-tools">
          <select
            className="answer-style"
            aria-label="回答风格"
            value={style}
            disabled={busy}
            onChange={(e) => {
              setStyle(e.target.value as AnswerStyle);
              localStorage.setItem('chat.style', e.target.value);
            }}
          >
            {Object.entries(styles).map(([id, title]) => (
              <option key={id} value={id}>
                {title}
              </option>
            ))}
          </select>
          <label className="stream-toggle">
            <input
              type="checkbox"
              checked={stream}
              disabled={busy}
              onChange={(e) => {
                setStream(e.target.checked);
                localStorage.setItem('chat.stream', e.target.checked ? 'on' : 'off');
              }}
            />
            流式回答
          </label>
          {model ? (
            <span className="pill">{model}</span>
          ) : (
            <button className="text-button" onClick={configure}>
              配置聊天模型
            </button>
          )}
          <button className="button" onClick={() => setShowEvidence(!showEvidence)}>
            {showEvidence ? '隐藏' : '显示'}证据
          </button>
          <button
            className="button"
            disabled={!state || busy}
            onClick={() => void switchConversation()}
          >
            新对话
          </button>
        </div>
        {error && (
          <div className="alert error" role="alert">
            {error}
          </div>
        )}
        {!chatJob && <Job state={state} action={action} />}
        <div
          className="chat-scroll"
          ref={thread}
          onScroll={(e) => {
            const el = e.currentTarget;
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
            setAway(!follow.current);
          }}
        >
          {turns.length || generating || unfinished ? (
            <div className="conversation-thread">
              {turns.map((turn, i) => (
                <section
                  className={
                    'answer-body conversation-turn ' +
                    (answer?.id === turn.id ? 'selected-turn' : '')
                  }
                  key={turn.id}
                  aria-label={'第 ' + (i + 1) + ' 轮问答'}
                >
                  <div className="answer-meta">
                    <span>第 {i + 1} 轮</span>
                    <span>{new Date(turn.created).toLocaleString('zh-CN')}</span>
                  </div>
                  <h2>{turn.question}</h2>
                  <div className="answer-meta">
                    <span className="pill">
                      {turn.choices
                        ? turn.id === answers[0]?.id
                          ? '待补充条件'
                          : '澄清问题'
                        : turn.refused
                          ? turn.citations.length
                            ? '部分有依据'
                            : '依据不足'
                          : turn.grounded
                            ? '依据库内证据'
                            : '模型直接回答'}
                    </span>
                    {turn.style && <span>{styles[turn.style]}</span>}
                    {!!turn.citations.length && <span>{turn.citations.length} 条引用</span>}
                    {turn.timings && (
                      <span>
                        {turn.timings.first != null
                          ? '首段 ' + duration(turn.timings.first)
                          : '用时 ' + duration(turn.timings.total)}
                      </span>
                    )}
                  </div>
                  {turn.retrieval?.clause &&
                    !turn.refused &&
                    !turn.evidence.some((e) => e.clauseMatch === 'numbered') && (
                      <p className="clause-note">
                        {turn.evidence.some((e) => e.clauseMatch === 'undated')
                          ? '找到了对应条号，资料版本还需核对。'
                          : '本轮只定位到相关解读，请核对规范原文。'}
                      </p>
                    )}
                  <ClauseList turn={turn} open={onOpen} />
                  <DifferenceCheck turn={turn} open={onOpen} />
                  <AnswerBody turn={turn} number={i + 1} select={select} />
                  {turn.choices && (
                    <div className="clarify-options" aria-label="选择适用场景">
                      {turn.choices.map((choice) =>
                        turn.id === answers[0]?.id ? (
                          <button
                            type="button"
                            className="button"
                            key={choice}
                            disabled={busy || !!draft.trim() || state?.options.mode === 'never'}
                            onClick={() => void submit(choice)}
                          >
                            {choice}
                          </button>
                        ) : (
                          <span className="pill" key={choice}>
                            {choice}
                          </span>
                        )
                      )}
                    </div>
                  )}
                  <CitedPassages turn={turn} open={onOpen} />
                  <details className="answer-details">
                    <summary>查看回答详情</summary>
                    <p>
                      {turn.model} · 带入 {turn.contextTurns || 0} 轮前文
                      {turn.contextTruncated ? '（已节选）' : ''}
                    </p>
                    {turn.timings && <TimingDetails times={turn.timings} />}
                    {turn.searchQuery && turn.searchQuery !== turn.question && (
                      <details className="resolved-question">
                        <summary>本轮检索问题</summary>
                        <p>{turn.searchQuery}</p>
                      </details>
                    )}
                    {turn.retrieval?.clause && (
                      <p className="muted">本地条号定位 · {turn.retrieval.clause}</p>
                    )}
                    {!turn.retrieval?.clause &&
                      !turn.retrieval?.targets &&
                      !!turn.retrieval?.topic?.length && (
                        <p className="muted">检索主题 · {turn.retrieval.topic.join('、')}</p>
                      )}
                    {turn.retrieval?.jointTerms && (
                      <p className="muted">
                        联合检索 · {turn.retrieval.jointTerms.join(' ＋ ')} ·{' '}
                        {turn.retrieval.jointHits} 段候选
                      </p>
                    )}
                    {!!turn.retrieval?.variants?.length && (
                      <details className="resolved-question">
                        <summary>其他检索问法 · {turn.retrieval.variants.length}</summary>
                        {turn.retrieval.variants.map((v) => (
                          <p key={v}>{v}</p>
                        ))}
                      </details>
                    )}
                    {!!turn.retrieval?.references?.length && (
                      <p className="muted">补查原文 · {turn.retrieval.references.join('、')}</p>
                    )}
                    {turn.retrieval && (
                      <p className="muted">
                        本轮使用{turn.retrieval.used === 'hybrid' ? '混合检索' : '关键词检索'} ·
                        可检索 {turn.retrieval.total.toLocaleString()} 段
                        {!turn.retrieval.clause &&
                          !turn.retrieval.targets &&
                          turn.retrieval.requested === 'hybrid' && (
                            <>
                              {' '}
                              · 向量覆盖 {turn.retrieval.indexed}/{turn.retrieval.total} 段 ·
                              语义候选 {turn.retrieval.vectorCandidates}
                            </>
                          )}
                      </p>
                    )}
                  </details>
                  {!!turn.warnings.length && (
                    <SourceWarnings
                      items={turn.warnings}
                      disabled={busy}
                      retry={() => void action('intelligence.index', { retry: true })}
                    />
                  )}
                  <div className="turn-actions">
                    <CopyAnswer text={turn.answer} />
                    <button
                      className="button small"
                      onClick={() => {
                        setSelected(turn.id);
                        setShowEvidence(true);
                      }}
                    >
                      查看本轮证据
                    </button>
                    <button
                      className="button small"
                      disabled={busy}
                      onClick={() => fill(turn.question)}
                    >
                      再次提问
                    </button>
                  </div>
                  {turn === answers[0] &&
                    !busy &&
                    !unfinished &&
                    (!turn.refused || turn.citations.length > 0) &&
                    !turn.choices?.length &&
                    turn.grounded &&
                    state?.options.mode !== 'never' && (
                      <div className="chat-followups" role="group" aria-label="继续追问">
                        <span>接着问</span>
                        {['展开讲讲', '举个例子', '说得简单点'].map((text) => (
                          <button
                            key={text}
                            type="button"
                            disabled={!!draft.trim()}
                            title={
                              draft.trim()
                                ? '请先处理输入框中的草稿'
                                : '沿用这一问的检索主题，重新核对资料'
                            }
                            onClick={() => void submit(text)}
                          >
                            {text}
                          </button>
                        ))}
                      </div>
                    )}
                </section>
              ))}
            </div>
          ) : (
            <div className="chat-welcome">
              <span className="empty-icon">
                <Glyph name="agent" size={30} />
              </span>
              <h2>想从知识库中了解什么？</h2>
              <p>提出问题，也可以接着问“为什么”“第二种有什么缺点”。</p>
              <div className="prompt-grid">
                {(lib?.pages.filter((p) => !p.path.endsWith('/log.md')).slice(0, 4) || []).map(
                  (p) => (
                    <button
                      key={p.path}
                      disabled={busy}
                      onClick={() => setDraft(p.title + '讲了什么？')}
                    >
                      <strong>{p.title}</strong>
                      <small>围绕此页面提问</small>
                    </button>
                  )
                )}
              </div>
              <p>结合前文理解追问，再检索最新资料。历史回答不会替代本轮证据。</p>
            </div>
          )}
          {(generating || unfinished) && (
            <section className="answer-body conversation-turn live-turn" aria-label="当前提问">
              <div className="answer-meta">
                <span className="pill">第 {turns.length + 1} 轮</span>
                {generating && <WaitTime />}
                <span role="status">
                  {generating
                    ? posting
                      ? '正在提交问题'
                      : live?.text
                        ? '正在生成 · 引用待核对'
                        : live?.provisional
                          ? '已找到相关资料，正在补充语义匹配'
                          : chatJob?.progress
                    : chatJob?.status === 'failed'
                      ? '生成失败'
                      : '已停止'}
                </span>
                {generating && !!live?.evidence?.length && (
                  <button className="text-button" onClick={() => select('')}>
                    查看 {live.evidence.length} 段候选证据
                  </button>
                )}
              </div>
              <h2>{question}</h2>
              {generating && live?.searchQuery && live.searchQuery !== question && (
                <p className="search-context">本轮检索 · {live.searchQuery}</p>
              )}
              {generating && !live?.text && !!live?.evidence?.length && (
                <div className="evidence-preview">
                  <span>
                    {live.provisional ? '初步找到' : '已找到'}{' '}
                    {new Set(live.evidence.map((e) => e.path)).size} 份资料
                  </span>
                  <button type="button" onClick={() => select('')} title={live.evidence[0].path}>
                    {live.evidence[0].title} ›
                  </button>
                </div>
              )}
              {generating ? (
                <article className="markdown stream-output" aria-busy="true">
                  {live?.text ? (
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm]}
                      skipHtml
                      urlTransform={() => ''}
                      components={{ a: ({ children }) => <>{children}</>, img: () => null }}
                    >
                      {live.text}
                    </ReactMarkdown>
                  ) : (
                    <span className="chat-wait" aria-label="正在等待回答">
                      <i />
                      <i />
                      <i />
                    </span>
                  )}
                </article>
              ) : (
                <>
                  <p className="muted">{chatJob?.error} 本轮未保存，也不会带入后续对话。</p>
                  <div className="turn-actions">
                    <button
                      className="button small"
                      disabled={busy || !!draft.trim()}
                      onClick={() => void submit(retryQuestion)}
                    >
                      重试这一问
                    </button>
                    <button
                      className="button small"
                      disabled={busy}
                      onClick={() => fill(retryQuestion)}
                    >
                      重新填写这一问
                    </button>
                  </div>
                </>
              )}
            </section>
          )}
        </div>
        {away && (
          <div className="jump-row">
            <button className="button small" onClick={latest}>
              ↓ 回到最新
            </button>
          </div>
        )}
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <textarea
            ref={input}
            aria-label="问答输入"
            placeholder="输入问题或继续追问，Enter 发送，Shift + Enter 换行"
            value={draft}
            maxLength={2000}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (lib && draft.trim() && !busy) void submit();
              }
            }}
          />
          {generating ? (
            <button
              key="stop"
              type="button"
              className="button stop-chat"
              disabled={pending}
              onClick={() => void action('intelligence.cancel')}
            >
              停止生成
            </button>
          ) : (
            <button
              key="send"
              type="submit"
              className="button primary"
              disabled={!lib || !state || !draft.trim() || busy}
            >
              发送
            </button>
          )}
          <small>
            {!model && lib && <strong>尚未配置模型，发送前会先进入设置，问题将保留。 </strong>}
            {state?.options.mode === 'never'
              ? '不检索知识库'
              : '每轮重新检索 · Top-K ' + (state?.options.topK || 8)}{' '}
            ·
            发送本轮问题、有限的对话前文及命中片段至已配置服务。需要结合前文的追问可能多调用一次模型。
            {state?.options.engine === 'hybrid' &&
              state?.options.mode !== 'never' &&
              '混合检索另将检索问题发送至向量服务。'}
          </small>
        </form>
      </section>
      {showEvidence && (
        <aside className="evidence-rail">
          <div className="panel-title">
            <strong>证据工作区</strong>
            <span className="pill">
              {generating && !current
                ? (live?.evidence?.length || 0) + ' 段候选'
                : (answer?.citations.length || 0) + ' 条引用'}
            </span>
          </div>
          {live?.provisional && !current && (
            <p className="muted">关键词初选结果，最终引用可能变化</p>
          )}
          {answer && <p className="evidence-question">当前查看：{answer.question}</p>}
          {hasFilter && (
            <div className="segmented chat-evidence-filter">
              <button
                type="button"
                aria-pressed={!citedOnly}
                className={!citedOnly ? 'active' : ''}
                onClick={() => setCitedOnly(false)}
              >
                全部片段 {answer!.evidence.length}
              </button>
              <button
                type="button"
                aria-pressed={citedOnly}
                className={citedOnly ? 'active' : ''}
                onClick={() => setCitedOnly(true)}
              >
                仅看引用 {answer!.citations.length}
              </button>
            </div>
          )}
          {answer?.evidence
            .filter((e) => !hasFilter || !citedOnly || answer.citations.includes(e.id))
            .map((e) => (
              <section className="evidence-item" key={e.id} id={'e-' + answer.id + '-' + e.id}>
                <strong>
                  [{e.id}] {e.title}
                </strong>
                {e.clauseLabel && <small>{e.clauseLabel}</small>}
                {e.clauseMatch && <span className="pill">{matchLabels[e.clauseMatch]}</span>}
                <small>
                  {e.origin === 'neighbor'
                    ? '相邻正文 · '
                    : e.origin === 'reference'
                      ? '补查原文 · '
                      : e.matchedBy === 'both'
                        ? '关键词 + 语义 · '
                        : e.matchedBy === 'semantic'
                          ? '语义 · '
                          : e.matchedBy === 'keyword'
                            ? '关键词 · '
                            : ''}
                  {e.location}
                </small>
                <p>{e.text}</p>
                <small className="evidence-path">{e.path}</small>
                <button className="button small" onClick={() => onOpen(e.path, e)}>
                  查看原文 ›
                </button>
              </section>
            ))}
          {!answer?.evidence.length && (
            <div className="empty-small">
              {generating && !live?.evidence
                ? '正在准备本轮证据…'
                : '本轮未检索或未命中，没有可展示的证据。'}
            </div>
          )}
          <p className="muted">证据为该轮回答时的快照，重要结论请打开原文核对。</p>
        </aside>
      )}
    </div>
  );
}
