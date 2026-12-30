import React, { useState } from 'react';
import type { selectRelease, discoverChatModels } from '../electron/updates';
import './setup.css';

export function UpdatePanel() {
  const [beta, setBeta] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ReturnType<typeof selectRelease>>();
  async function check() {
    setBusy(true);
    setError('');
    setResult(undefined);
    try {
      setResult(await window.wiki.invoke('updates.check', { beta }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="setup-box">
      <h3>版本与更新</h3>
      <p>点击检查时才访问 GitHub 公开发布列表，不发送知识库、问题或密钥。不会自动下载或安装。</p>
      <div className="setup-row">
        <button className="button primary" disabled={busy} onClick={check}>
          {busy ? '正在检查…' : '检查更新'}
        </button>
        <label>
          <input
            type="checkbox"
            checked={beta}
            disabled={busy}
            onChange={(e) => {
              setBeta(e.target.checked);
              setError('');
              setResult(undefined);
            }}
          />{' '}
          包含测试版
        </label>
      </div>
      <div role="status">
        {result && (
          <p>
            {result.update ? (
              <>
                <strong>
                  发现 Windows {result.update.beta ? '测试版' : '新版'} v{result.update.version}
                </strong>
                <br />
                先备份知识库，再到发布页下载 {result.update.filename}
                ，核对校验值并退出当前客户端后安装。
              </>
            ) : result.latest ? (
              '没有找到比当前版本更新的 Windows 安装包。'
            ) : (
              '暂无符合条件的发布版本。'
            )}
          </p>
        )}
        {result?.sourceOnly && (
          <p>v{result.latest} 未提供 Windows x64 安装包。Source code 是源码，无法直接安装。</p>
        )}
        {error && <p>{error}</p>}
      </div>
      <button
        className="text-button"
        onClick={() =>
          window.wiki
            .invoke('updates.open')
            .catch(() => setError('无法打开浏览器，请访问 github.com/zjbyxy/zhiyu-wiki/releases'))
        }
      >
        打开 GitHub 发布页 ↗
      </button>
    </section>
  );
}

export function OllamaPicker({
  disabled,
  onSelect
}: {
  disabled: boolean;
  onSelect: (url: string, model: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [names, setNames] = useState<string[]>([]);
  async function scan() {
    setBusy(true);
    setMessage('');
    setNames([]);
    try {
      const result: Awaited<ReturnType<typeof discoverChatModels>> =
        await window.wiki.invoke('ollama.discover');
      setNames(result.models);
      setMessage(
        (result.models.length
          ? '选择一个模型填入下方表单，确认后保存并测试连接。'
          : '没找到可用的聊天模型。请先在 Ollama 下载聊天模型，向量模型无法单独回答问题。') +
          (result.skipped ? ' 有 ' + result.skipped + ' 个模型未确认能力，可手动填写。' : '')
      );
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="setup-box">
      <div className="setup-row">
        <strong>使用本机模型</strong>
        <button type="button" className="button small" disabled={busy || disabled} onClick={scan}>
          {busy ? '正在检测…' : '检测本机 Ollama'}
        </button>
      </div>
      <small>
        仅查询本机 11434 端口的模型信息，不下载模型。问答和整理只需聊天模型，向量检索可稍后配置。
      </small>
      <div role="status">{message && <p>{message}</p>}</div>
      {names.length > 0 && (
        <div className="setup-row">
          {names.map((name) => (
            <button
              key={name}
              type="button"
              className="button small"
              disabled={disabled}
              onClick={() => onSelect('http://127.0.0.1:11434/v1', name)}
            >
              {name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
