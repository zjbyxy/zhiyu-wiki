import React, { useEffect, useState } from 'react';
import { emptyVision, type VisionSettings as Settings } from './vision-types';
import { sameModelService } from './model-providers';
const api = (m: string, a?: unknown) => window.wiki.invoke(m, a);
export function VisionSettings() {
  const [settings, setSettings] = useState<Settings>(emptyVision),
    [key, setKey] = useState(''),
    [busy, setBusy] = useState(false),
    [loaded, setLoaded] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  useEffect(() => {
    void api('vision.settings')
      .then((c) => {
        setSettings(c);
        setLoaded(true);
      })
      .catch((e) => setError(e.message));
  }, []);
  async function save(test: boolean) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      setSettings(await api('vision.save', { ...settings, key }));
      setKey('');
      if (test) {
        setSettings(await api('vision.test'));
        setMessage('图片接口验证成功；这不代表识别内容一定准确。');
      } else setMessage('已保存；测试图片连接后，可在资料预览中发起解读。');
    } catch (e: any) {
      setError(e.message);
      try {
        setSettings(await api('vision.settings'));
      } catch {}
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-card">
      <h3>图片与图表理解 · 视觉模型（可选）</h3>
      <p>
        在文档管理的资料预览中，选择图片、PDF 页或 Word
        内嵌图片，生成解读并人工确认后用于检索和整理。
      </p>
      {error && (
        <div role="alert" className="alert error">
          {error}
        </div>
      )}
      {message && <div className="alert success">{message}</div>}
      <fieldset disabled={busy || !loaded}>
        <legend>支持图片输入的 Chat Completions 服务</legend>
        <label className="field">
          视觉服务地址
          <input
            aria-label="视觉服务地址"
            value={settings.baseUrl}
            placeholder="https://你的视觉服务/v1"
            onChange={(e) => {
              const same = sameModelService(settings.baseUrl, e.target.value);
              if (!same) setKey('');
              setSettings({
                ...settings,
                baseUrl: e.target.value,
                hasKey: same && settings.hasKey,
                consent: same && settings.consent,
                testedAt: undefined
              });
            }}
          />
        </label>
        <div className="form-row">
          <label className="field">
            视觉模型名称
            <input
              aria-label="视觉模型名称"
              value={settings.model}
              onChange={(e) =>
                setSettings({ ...settings, model: e.target.value, testedAt: undefined })
              }
            />
          </label>
          <label className="field">
            视觉 API 密钥
            <input
              aria-label="视觉 API 密钥"
              type="password"
              autoComplete="off"
              value={key}
              placeholder={settings.hasKey ? '已保存，留空保留' : '本机免密服务可留空'}
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
        </div>
        <label className="consent">
          <input
            type="checkbox"
            checked={settings.consent}
            onChange={(e) => setSettings({ ...settings, consent: e.target.checked })}
          />
          <span>
            我了解：点击“生成图片解读”会将当前选中的图片或页面发送至此视觉服务。
            <small>
              导入与预览在本地完成。连接测试发送内置几何图形，不发送库内资料。密钥独立加密保存。
            </small>
          </span>
        </label>
        <div className="button-group">
          <button className="button" onClick={() => void save(false)}>
            保存视觉设置
          </button>
          <button className="button primary" onClick={() => void save(true)}>
            保存并测试视觉连接
          </button>
          {settings.hasKey && (
            <button
              className="button"
              onClick={() => {
                setBusy(true);
                void api('vision.clearKey')
                  .then((c) => {
                    setSettings(c);
                    setKey('');
                  })
                  .catch((e) => setError(e.message))
                  .finally(() => setBusy(false));
              }}
            >
              清除视觉密钥
            </button>
          )}
        </div>
      </fieldset>
      <p className="muted">
        {settings.testedAt
          ? '最近验证：' + new Date(settings.testedAt).toLocaleString('zh-CN')
          : '尚未验证图片接口'}
        。发送图片最长边缩至 1600
        像素；细小文字可能无法辨认，请核对原图。图片解读与用户修订保存在本库 .llmwiki/，请一起备份。
      </p>
    </section>
  );
}
