import React, { useEffect, useState } from 'react';
import type { ImportBatch, ImportItem } from './import-types';
const api = (method: string, args?: unknown) => window.wiki.invoke(method, args);
const labels: Record<ImportItem['status'], string> = {
  stored: '已复制 · 待解读',
  ready: '待处理',
  copying: '复制中',
  parsing: '解析中',
  completed: '已解析 · 可检索',
  duplicate: '重复 · 未复制',
  skipped: '已跳过',
  failed: '失败 · 可重试'
};
type Props = {
  plan?: ImportBatch;
  onSelect: (paths: string[]) => void;
  onPreview: (path: string) => void;
  onAsk: () => void;
  onClosePlan: () => void;
};
const pending = (i: ImportItem) => ['ready', 'copying', 'parsing'].includes(i.status);
const attention = (i: ImportItem) =>
  ['stored', 'skipped', 'failed'].includes(i.status) || !!i.warnings?.length;
const filters: Record<string, (i: ImportItem) => boolean> = {
  全部: () => true,
  待处理: pending,
  已解析: (i) => i.status === 'completed',
  重复: (i) => i.status === 'duplicate',
  需关注: attention
};

export function ImportCenter({ plan, onSelect, onPreview, onAsk, onClosePlan }: Props) {
  const [batches, setBatches] = useState<ImportBatch[]>([]);
  const [active, setActive] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [revision, refreshQueue] = React.useReducer((n) => n + 1, 0);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState('全部');
  function choose(id: string) {
    setActive(id);
    setFilter('全部');
    setPage(0);
  }
  useEffect(() => {
    if (plan) choose(plan.id);
  }, [plan?.id]);
  useEffect(() => {
    let alive = true,
      timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const result: ImportBatch[] = await api('source.importState');
        if (!alive) return;
        setBatches(result);
        if (result.some((b) => b.status === 'running')) timer = setTimeout(refresh, 800);
      } catch (e: any) {
        if (alive) setError(e.message);
      }
    }
    if (!working) void refresh();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [plan?.id, working, revision]);
  const batch = batches.find((b) => b.id === (active || plan?.id)) || plan || batches[0];
  if (!batch)
    return (
      <p className="muted">
        {error ||
          '先添加文件或文件夹，确认预览后才会复制到 sources/。支持 Markdown、TXT、PDF、DOCX 和图片，导入不调用云端模型。'}
      </p>
    );
  async function act(method: string, args?: unknown) {
    setWorking(true);
    setError('');
    try {
      await api(method, args);
      setFilter('全部');
      setPage(0);
      onClosePlan();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setWorking(false);
      refreshQueue();
    }
  }
  const { items, status } = batch;
  const preview = status === 'preview';
  const running = batches.some((b) => b.status === 'running');
  const ready = items.filter((i) => i.status === 'ready').length;
  const failed = items.filter((i) => i.status === 'failed').length;
  const parsed = items.filter((i) => i.status === 'completed' && i.target);
  const concerns = items.filter(attention).length;
  const remaining = items.filter(pending).length;
  const shown = items.filter(filters[filter]);
  const totalPages = Math.max(1, Math.ceil(shown.length / 50)),
    current = Math.min(page, totalPages - 1);
  const options = batches.some((b) => b.id === batch.id) ? batches : [batch, ...batches];
  const summary = preview
    ? ready
      ? '确认后复制到 sources/，保留文件夹层级，原文件不变。'
      : '没有可新增的资料，请查看重复或跳过原因。'
    : status === 'running' || status === 'paused'
      ? batch.progress
      : parsed.length +
        ' 份已解析' +
        (concerns ? '，' + concerns + ' 项需关注。' : '。') +
        (parsed.length ? '可点文件名预览，或进入全库问答。' : '请核对下方逐文件结果。');
  return (
    <section className="import-center panel" aria-label="导入队列">
      <div className="section-title">
        <h3>{preview ? '确认导入资料' : '导入与解析'}</h3>
        <select aria-label="导入批次" value={batch.id} onChange={(e) => choose(e.target.value)}>
          {options.map((b) => (
            <option value={b.id} key={b.id}>
              {new Date(b.created).toLocaleString('zh-CN')} · {b.items.length} 项
            </option>
          ))}
        </select>
      </div>
      <p role="status">{summary}</p>
      {status === 'running' && (
        <progress
          aria-label="已处理文件"
          value={items.length - remaining}
          max={items.length || 1}
        />
      )}
      {error && (
        <div role="alert" className="alert error">
          {error}
        </div>
      )}
      <div className="button-group">
        {status === 'running' ? (
          <button
            disabled={working}
            className="button"
            onClick={() => void act('source.importPause')}
          >
            暂停导入
          </button>
        ) : (
          ready + failed > 0 && (
            <button
              disabled={working || running}
              className="button primary"
              onClick={() => void act('source.importStart', { id: batch.id })}
            >
              {preview ? '确认导入' : failed ? '继续并重试失败项' : '继续导入'}
            </button>
          )
        )}
        {parsed.length > 0 && (
          <>
            <button
              className="button"
              disabled={running}
              onClick={() => onSelect(parsed.map((i) => i.target!))}
            >
              选择本批已解析资料
            </button>
            <button className="button" disabled={running} onClick={onAsk}>
              去全库问答 →
            </button>
          </>
        )}
        <span className="muted">同内容同格式不重复复制，导入不会自动整理。</span>
      </div>
      <details open>
        <summary>逐文件结果与处理提示</summary>
        <div role="group" className="batch-filters" aria-label="筛选导入结果">
          {Object.entries(filters).map(([name, match]) => (
            <button
              key={name}
              aria-pressed={filter === name}
              onClick={() => {
                setFilter(name);
                setPage(0);
              }}
            >
              {name} {items.filter(match).length}
            </button>
          ))}
        </div>
        {filter === '需关注' && (
          <p className="muted">
            包含跳过、失败、待解读及有解析提示的项目，可能与已解析项重叠。扫描件可在设置中开启本地
            OCR 后重试。
          </p>
        )}
        <div key={batch.id + filter + current} className="import-items">
          {!shown.length && <p className="muted">本批没有匹配项。</p>}
          {shown.slice(current * 50, current * 50 + 50).map((i) => (
            <article className="import-item" key={i.id}>
              <div>
                {i.target && ['completed', 'stored', 'duplicate'].includes(i.status) ? (
                  <button
                    className="text-button"
                    disabled={running}
                    onClick={() => onPreview(i.target!)}
                  >
                    {i.relative}
                  </button>
                ) : (
                  <strong>{i.relative}</strong>
                )}
                <small>{i.target || (i.size / 1024).toFixed(1) + ' KB'}</small>
                {i.error && <small className="import-error">{i.error}</small>}
                {i.warnings?.map((w, n) => (
                  <small key={n}>{w}</small>
                ))}
              </div>
              <span
                className={
                  'status-badge ' +
                  (i.status === 'failed' ? 'failed' : i.status === 'completed' ? 'completed' : '')
                }
              >
                {labels[i.status]}
              </span>
            </article>
          ))}
        </div>
        {totalPages > 1 && (
          <div className="pagination">
            <span>
              第 {current + 1}/{totalPages} 页
            </span>
            <button className="button" disabled={!current} onClick={() => setPage(current - 1)}>
              前 50 项
            </button>
            <button
              className="button"
              disabled={current + 1 >= totalPages}
              onClick={() => setPage(current + 1)}
            >
              后 50 项
            </button>
          </div>
        )}
      </details>
    </section>
  );
}
