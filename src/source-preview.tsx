import React, { useEffect, useRef, useState } from 'react';
import type { Evidence } from './intelligence-types';
import type { Extracted } from './shared';
import type { VisualAsset, VisionNote, VisionJob, VisionSettings } from './vision-types';
const api = (m: string, a?: unknown) => window.wiki.invoke(m, a);
export function SourcePreview({
  preview,
  onClose,
  citation
}: {
  preview: Extracted;
  citation?: Evidence;
  onClose: () => void;
}) {
  const [content, setContent] = useState(preview),
    [assets, setAssets] = useState<VisualAsset[]>([]),
    [asset, setAsset] = useState(''),
    [image, setImage] = useState<{ dataUrl: string; sourceHash: string; highlighted?: boolean }>(),
    [notes, setNotes] = useState<VisionNote[]>([]),
    [job, setJob] = useState<VisionJob>(),
    [settings, setSettings] = useState<VisionSettings>(),
    [text, setText] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const target = useRef<HTMLElement>(null),
    pdfImage = useRef<HTMLImageElement>(null);
  const block = citation?.block;
  const offset = citation?.offset ?? 0;
  const source = block != null ? content.blocks[block] : undefined;
  // An old citation must never highlight a different passage after an edit.
  const excerpt =
    source?.table && offset
      ? citation?.text.slice(source.text.split('\n', 1)[0].slice(0, 320).length + 1)
      : citation?.text;
  const match = !!(
    excerpt &&
    source &&
    content.sourceHash === citation?.hash &&
    source.text.startsWith(excerpt, offset)
  );
  const citedPage =
    match && /\.pdf$/i.test(preview.path)
      ? source?.locator?.page
        ? 'page:' + source.locator.page
        : source?.assetId
      : undefined;
  useEffect(() => {
    if (match && !citedPage) target.current?.scrollIntoView({ block: 'center' });
  }, [match, assets.length, citedPage]);
  const note = notes.find((n) => n.assetId === asset),
    seen = useRef('');
  const visual = /\.(pdf|docx|png|jpe?g)$/i.test(preview.path),
    running = job?.status === 'running',
    disabled = busy || running;
  useEffect(() => {
    let alive = true;
    const refresh = () =>
      api('vision.state', { path: preview.path })
        .then((s) => {
          if (alive) {
            setNotes(s.notes);
            setJob(s.job);
          }
        })
        .catch((e) => {
          if (alive) setError(e.message);
        });
    if (visual) {
      setBusy(true);
      void api('vision.settings')
        .then((c) => {
          if (alive) setSettings(c);
          return api('vision.assets', { path: preview.path });
        })
        .then(async (a) => {
          if (!alive) return;
          setAssets(a);
          if (citedPage) await choose(citedPage);
        })
        .catch((e) => {
          if (alive) setError(e.message);
        })
        .finally(() => {
          if (alive) setBusy(false);
        });
      void refresh();
    }
    const timer = visual ? setInterval(() => void refresh(), 1000) : undefined;
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [preview.path, visual]);
  useEffect(() => {
    const id = asset + ':' + (note?.revision || '');
    if (seen.current !== id) {
      seen.current = id;
      setText(note?.text || '');
    }
  }, [asset, note?.revision]);
  async function choose(value: string) {
    setAsset(value);
    setImage(undefined);
    setError('');
    if (!value) return;
    setBusy(true);
    try {
      const mark =
        citedPage === value && source?.kind !== 'image' ? { offset, text: excerpt } : undefined;
      const next = await api('vision.preview', { path: preview.path, assetId: value, mark });
      if (citedPage === value && next.sourceHash !== citation?.hash)
        throw Error('引用后原文发生变化，请重新提问');
      setImage(next);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function generate() {
    setBusy(true);
    setError('');
    try {
      setJob(
        await api('vision.generate', {
          path: preview.path,
          assetId: asset,
          sourceHash: image?.sourceHash
        })
      );
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function save(accepted: boolean) {
    if (!note) return;
    setBusy(true);
    setError('');
    try {
      const n = await api('vision.note.save', {
        path: preview.path,
        assetId: asset,
        revision: note.revision,
        text,
        accepted
      });
      setNotes((old) => old.map((x) => (x.assetId === asset ? n : x)));
      setContent(await api('source.preview', { path: preview.path }));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="modal-backdrop">
      <section className="preview-modal" role="dialog" aria-label="资料预览">
        <div className="modal-header">
          <div>
            <h3>正文提取预览</h3>
            <small>{preview.path}</small>
          </div>
          <button
            className="icon-button"
            aria-label="关闭资料预览"
            disabled={busy}
            title={running ? '关闭并取消图片解读' : '关闭'}
            onClick={() => {
              if (running)
                void api('vision.cancel')
                  .then(onClose)
                  .catch((e) => setError(e.message));
              else onClose();
            }}
          >
            ×
          </button>
        </div>
        <div className="modal-body">
          {error && (
            <div className="alert error" role="alert">
              {error}
            </div>
          )}
          {citation && !match && (
            <div className="alert warning">
              引用无法在当前内容中准确定位。资料可能已更新，请对照原回答的证据快照核实。
            </div>
          )}
          {content.warnings.map((w, i) => (
            <div className="alert warning" key={i}>
              {w}
            </div>
          ))}
          {visual && (
            <section className="visual-source">
              <h3>图片与图表解读</h3>
              <p>
                先选择要查看的图片或页面；仅在点击生成时发送当前图片。解读需人工确认，才参与检索与整理。
              </p>
              <label className="field">
                选择图片或页面
                <select
                  aria-label="选择图片或页面"
                  disabled={disabled}
                  value={asset}
                  onChange={(e) => void choose(e.target.value)}
                >
                  <option value="">
                    {assets.length ? '请选择（本地预览）' : '未找到可预览的图片'}
                  </option>
                  {assets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.location}
                    </option>
                  ))}
                </select>
              </label>
              {image && citedPage === asset && (
                <p className="muted">
                  {image.highlighted
                    ? '已标出引用所在的文字行'
                    : '已定位引用页，请对照提取文字核查'}{' '}
                  <button
                    className="button small"
                    onClick={() => target.current?.scrollIntoView({ block: 'center' })}
                  >
                    跳到引用文字
                  </button>
                </p>
              )}
              {image && (
                <img
                  ref={pdfImage}
                  onLoad={() => {
                    if (citedPage === asset) pdfImage.current?.scrollIntoView({ block: 'center' });
                  }}
                  className="source-image"
                  src={image.dataUrl}
                  alt={assets.find((a) => a.id === asset)?.location || '资料图片'}
                />
              )}
              {asset && (
                <>
                  <p className="muted">
                    {settings?.testedAt
                      ? '视觉模型：' + settings.model
                      : '请先在设置 → 扫描件 OCR 中配置并测试视觉模型。'}{' '}
                    原图保持只读。重新生成成功后将替换本图片已有解读，并需要重新确认。
                  </p>
                  <div className="button-group">
                    <button
                      className="button primary"
                      disabled={disabled || !image || !settings?.testedAt}
                      onClick={() => void generate()}
                    >
                      生成图片解读
                    </button>
                    {running && (
                      <button
                        className="button"
                        onClick={() => void api('vision.cancel').catch((e) => setError(e.message))}
                      >
                        取消图片解读
                      </button>
                    )}
                  </div>
                </>
              )}
              {job &&
                job.source === preview.path &&
                job.assetId === asset &&
                !(job.status === 'completed' && note?.accepted) && (
                  <p role="status">
                    {job.progress}
                    {job.error ? '：' + job.error : ''}
                  </p>
                )}
              {note && (
                <>
                  <h4>{note.accepted ? '已确认 · 用于检索' : '待确认的解读草稿'}</h4>
                  <p className="muted">
                    来源：{note.location} · 模型：{note.model}
                    。请对照图中的数字、单位与箭头，保留无法辨认的部分。
                  </p>
                  <textarea
                    className="vision-editor"
                    aria-label="图片解读草稿"
                    disabled={disabled}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                  />
                  <div className="button-group">
                    <button
                      className="button primary"
                      disabled={disabled || !text.trim()}
                      onClick={() => void save(true)}
                    >
                      确认并用于检索
                    </button>
                    <button
                      className="button"
                      disabled={disabled || !text.trim()}
                      onClick={() => void save(false)}
                    >
                      {note.accepted ? '从检索中排除' : '保存未确认草稿'}
                    </button>
                  </div>
                </>
              )}
            </section>
          )}
          {content.blocks.map((b, i) => (
            <section
              ref={match && block === i && b.table ? target : undefined}
              className={match && block === i ? 'source-block located-source' : 'source-block'}
              key={i}
            >
              <span>{b.location}</span>
              {b.table ? (
                <div className="source-table">
                  <table>
                    <tbody>
                      {b.table.rows.map((row, r) => (
                        <tr key={r}>
                          {row.map((cell, c) => (
                            <td key={c} colSpan={cell.colspan}>
                              {cell.text}
                              {cell.merge && (
                                <small>
                                  {cell.merge === 'start'
                                    ? '（纵向合并起点）'
                                    : '（延续上方单元格）'}
                                </small>
                              )}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <pre>
                  {match && block === i && citation ? (
                    <>
                      {b.text.slice(0, offset)}
                      <mark ref={target}>{citation.text}</mark>
                      {b.text.slice(offset + citation.text.length)}
                    </>
                  ) : (
                    b.text
                  )}
                </pre>
              )}
            </section>
          ))}
        </div>
      </section>
    </div>
  );
}
