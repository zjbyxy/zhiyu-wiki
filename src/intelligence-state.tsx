import React, { useEffect, useRef, useState } from 'react';
import type { IntelligenceState, LiveTurn } from './intelligence-types';
const api = (method: string, args?: unknown) => window.wiki.invoke(method, args);
export function useIntelligence(root?: string, watchChat = false) {
  const [preview, setPreview] = useState<LiveTurn>();
  const [state, setState] = useState<IntelligenceState>(),
    [error, setError] = useState(''),
    [pending, setPending] = useState(false);
  const sequence = useRef(0),
    acting = useRef(false);
  const refresh = async () => {
    if (root) {
      const token = ++sequence.current;
      const next = await api('intelligence.state', { chatOnly: watchChat });
      if (token === sequence.current) setState(next);
    }
  };
  const watching =
    watchChat && state?.job?.kind === '问答' && state.job.status === 'running'
      ? state.job.id
      : undefined;
  const watchingRef = useRef(watching);
  watchingRef.current = watching;
  // Chat actions refresh on completion. Only unrelated running jobs need
  // polling here; live answers use the incremental preview channel below.
  const idleChat = useRef(false);
  idleChat.current = watchChat && !!state && state.job?.status !== 'running';
  useEffect(() => {
    let active = true;
    idleChat.current = false;
    setState(undefined);
    setError('');
    const poll = () => {
      if (root && !idleChat.current && !acting.current && !watchingRef.current)
        void refresh().catch((e) => {
          if (active) setError(e.message);
        });
    };
    poll();
    const timer = setInterval(poll, 1000);
    return () => {
      active = false;
      sequence.current++;
      clearInterval(timer);
    };
  }, [root]);
  // While a reply is in flight, request only the new text and the first
  // evidence snapshot. A completed job goes back to the validated state.
  useEffect(() => {
    setPreview(undefined);
    if (!watching || !root) return;
    let active = true,
      timer: ReturnType<typeof setTimeout> | undefined;
    let live: LiveTurn | undefined;
    const read = async () => {
      try {
        const delta = await api('intelligence.preview', {
          jobId: watching,
          offset: live?.text.length || 0,
          hasEvidence: live?.evidenceRevision ?? 0
        });
        if (!active) return;
        if (!delta) {
          if (!acting.current) await refresh();
        } else {
          if (!live || delta.text || delta.evidence) {
            live = {
              ...delta,
              text: (live?.text || '') + delta.text,
              evidence: delta.evidence ?? live?.evidence
            };
            setPreview(live);
          }
          setState((old) =>
            old?.job?.id === watching && old.job.progress !== delta.progress
              ? { ...old, job: { ...old.job, progress: delta.progress } }
              : old
          );
        }
      } catch (e: any) {
        if (active) setError(e.message);
      }
      if (active) timer = setTimeout(read, 90);
    };
    void read();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [watching, root]);
  async function action(method: string, args?: unknown) {
    if (acting.current) return;
    acting.current = true;
    sequence.current++;
    setPending(true);
    setError('');
    try {
      const result = await api(method, args);
      await refresh();
      return result;
    } catch (e: any) {
      setError(e.message);
    } finally {
      acting.current = false;
      setPending(false);
    }
  }
  return { state, error, pending, action, live: preview?.jobId === watching ? preview : undefined };
}
export function SourceWarnings({
  items,
  retry,
  disabled
}: {
  items: string[];
  retry?: () => void;
  disabled?: boolean;
}) {
  const groups = new Map<string, string[]>();
  for (const message of items) {
    const label = /未纳入检索|无法读取|不可读|链接失效|未读取页面|正文解析未完成/.test(message)
      ? '未读或部分读取'
      : /尚未解读|含图片|未单独解析/.test(message)
        ? '待核对图文'
        : /当前读取 PDF 文字|包含已确认的视觉/.test(message)
          ? '格式说明'
          : '其他提示';
    const list = groups.get(label) || [];
    list.push(message);
    groups.set(label, list);
  }
  return (
    <div className="source-warnings">
      {Array.from(groups, ([label, list]) => (
        <details key={label}>
          <summary>
            {label} · {list.length} 条
          </summary>
          {label === '未读或部分读取' && (
            <p>请检查原文件和链接。扫描件可在设置中启用本地 OCR，再更新本地索引。</p>
          )}
          {label === '待核对图文' && <p>在文档管理中打开资料预览，核对图片解读后再确认使用。</p>}
          {label === '未读或部分读取' && retry && (
            <button className="button small" disabled={disabled} onClick={retry}>
              重试当前范围的异常资料
            </button>
          )}
          <div>
            {list.map((w, i) => (
              <p key={i}>{w}</p>
            ))}
          </div>
        </details>
      ))}
    </div>
  );
}
export function Job({
  state,
  action
}: {
  state?: IntelligenceState;
  action: (m: string, a?: unknown) => Promise<any>;
}) {
  const job = state?.job;
  if (!job) return null;
  return (
    <div className={'intelligence-job ' + job.status} role="status">
      <div>
        {job.kind} · {job.progress}
        {job.error && '：' + job.error}
        {!!job.warnings?.length && (
          <SourceWarnings
            items={job.warnings}
            retry={() => void action('intelligence.index', { retry: true })}
            disabled={job.status === 'running'}
          />
        )}
      </div>
      {job.status === 'running' && (
        <button className="button" onClick={() => void action('intelligence.cancel')}>
          取消任务
        </button>
      )}
    </div>
  );
}
