import React, { useEffect, useRef, useState } from 'react';
import type { BackupProgress, BackupReport } from './backup-types';
import type { LibraryInfo } from './shared';
import { Glyph } from './reference-views';
import './backup.css';

type Props = {
  lib?: LibraryInfo;
  onOpen: (info: LibraryInfo) => void;
  run: <T>(label: string, fn: () => Promise<T>) => Promise<T | undefined>;
};
const operationNames = { create: '创建备份', verify: '校验备份', restore: '恢复备份' };
const api = window.wiki.invoke;
function Progress() {
  const ref = useRef<HTMLDialogElement>(null);
  const [progress, setProgress] = useState<BackupProgress>();
  const [cancel, setCancel] = useState(false);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const timer = setInterval(
      () =>
        void api('backup.progress')
          .then(setProgress)
          .catch(() => {}),
      350
    );
    return () => {
      clearInterval(timer);
      dialog.close();
    };
  }, []);
  return (
    <dialog ref={ref} className="backup-progress" onCancel={(e) => e.preventDefault()}>
      <h3>{cancel ? '正在取消…' : progress?.phase || '准备中…'}</h3>
      <progress max={progress?.total || 1} value={progress?.total ? progress.done : undefined} />
      <div>
        {progress?.total ? progress.done + ' / ' + progress.total + ' 项' : '请稍候'}
        <button
          className="button"
          disabled={cancel}
          onClick={() => {
            setCancel(true);
            void api('backup.cancel');
          }}
        >
          取消操作
        </button>
      </div>
    </dialog>
  );
}
export function BackupPanel({ lib, onOpen, run }: Props) {
  const [linked, setLinked] = useState(false),
    [working, setWorking] = useState(false);
  const [result, setResult] = useState<BackupReport>();
  async function start(operation: BackupReport['operation']) {
    setWorking(true);
    setResult(undefined);
    try {
      const report = await run(operationNames[operation], () =>
        api('backup.run', { operation, linked })
      );
      if (report) setResult(report);
    } finally {
      setWorking(false);
    }
  }
  return (
    <section className="settings-card backup-panel">
      <h3>备份与恢复</h3>
      <p>把备份文件夹整体复制到另一台电脑，即可恢复成独立知识库。全程在本机完成。</p>
      <section className="panel">
        <div className="backup-heading">
          <Glyph name="library" />
          <strong>{lib?.name || '尚未打开知识库'}</strong>
          {lib && (
            <span>
              {lib.pages.length} 个知识页 · {lib.sources.length} 份资料
            </span>
          )}
        </div>
        {lib ? (
          <small>{lib.root}</small>
        ) : (
          <small>先打开知识库即可创建备份。已有备份可以直接校验或恢复。</small>
        )}
        <p>
          包含
          wiki、sources、raw、AGENTS.md、对话、草稿、图片解读、评测、向量与撤销记录。搜索索引在恢复后重建。
        </p>
        <label>
          <input
            type="checkbox"
            checked={linked}
            disabled={!lib}
            onChange={(e) => setLinked(e.target.checked)}
          />
          同时复制链接指向的资料
        </label>
        <small>
          默认跳过目录链接和重新定位的库外文件。勾选后只复制文档管理能列出的支持格式，恢复为普通文件。
        </small>
        <div className="button-group">
          <button
            className="button primary"
            disabled={!lib || working}
            onClick={() => void start('create')}
          >
            创建备份
          </button>
          <span>选择存放位置后自动新建文件夹</span>
        </div>
      </section>
      <section className="panel">
        <div className="backup-heading">
          <Glyph name="sources" />
          <strong>已有备份</strong>
        </div>
        <p>请选择包含 manifest.json 的文件夹。恢复时自动校验文件，再新建独立目录，不覆盖已有库。</p>
        <div className="button-group">
          <button className="button" onClick={() => void start('verify')}>
            校验备份
          </button>
          <button className="button" onClick={() => void start('restore')}>
            恢复到新目录
          </button>
        </div>
      </section>
      {result && (
        <section className="panel backup-result" role="status">
          <div className="backup-heading">
            <strong>
              {result.operation === 'restore'
                ? '已恢复到新目录'
                : result.operation === 'verify'
                  ? '校验通过'
                  : '备份已创建'}
            </strong>
            <span>
              {new Date(result.created).toLocaleString('zh-CN')} · {result.files} 个文件 ·{' '}
              {(result.bytes / 1048576).toFixed(2)} MB
            </span>
          </div>
          <small>{result.folder}</small>
          <p>
            {result.counts.chat_conversations} 个对话 · {result.drafts} 份待审阅草稿 ·{' '}
            {result.counts.vision_notes} 条图片解读 · {result.counts.vector_chunks} 个向量
          </p>
          {!!result.skipped.length && (
            <details open>
              <summary>
                需核对 {result.skipped.length} 处链接 · 已额外复制 {result.included} 份资料
              </summary>
              <p>链接本身不会恢复。请另行备份未复制的文件，并在文档管理中重新定位。</p>
              <div>
                {result.skipped.map((p, i) => (
                  <small key={i}>{p}</small>
                ))}
              </div>
            </details>
          )}
          <div className="button-group">
            {result.operation === 'restore' && (
              <button
                className="button primary"
                onClick={() => void run('打开恢复库', async () => onOpen(await api('backup.open')))}
              >
                打开恢复的知识库
              </button>
            )}
            <button
              className="button"
              onClick={() => void run('定位文件夹', () => api('backup.reveal'))}
            >
              在文件管理器中显示
            </button>
          </div>
        </section>
      )}
      <p>
        备份未加密，可能包含对话引用的库外内容。请妥善保管，只恢复可信备份。模型密钥、设备配置、导入队列和其他根目录文件不随库迁移。请先保存编辑并完成导入。
      </p>
      {working && <Progress />}
    </section>
  );
}
