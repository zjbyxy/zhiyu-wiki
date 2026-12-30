import React, { useEffect, useState } from 'react';
import { scenarioLimit, type ScenarioReport } from './scenario-types';
import './scenario.css';

const invoke = window.wiki.invoke;
const titles = { running: '验收中', complete: '已完成', failed: '运行失败', cancelled: '已取消' };
export function ScenarioPanel() {
  const [report, setReport] = useState<ScenarioReport>();
  const [target, setTarget] = useState('');
  const [pending, setPending] = useState(true),
    [confirm, setConfirm] = useState(false),
    [error, setError] = useState('');
  const running = report?.status === 'running';
  useEffect(() => {
    let live = true;
    Promise.all([invoke('boot'), invoke('scenario.state')])
      .then(([{ settings }, state]) => {
        if (!live) return;
        setReport(state);
        if (settings.baseUrl && settings.consent && settings.model)
          setTarget(
            settings.model +
              ' · ' +
              new URL(settings.baseUrl).host +
              (settings.testedAt ? '' : '（设置中无连接测试记录）')
          );
      })
      .catch((e) => setError(e.message))
      .finally(() => setPending(false));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (!running) return;
    let live = true,
      timer: number;
    async function refresh() {
      try {
        const state = await invoke('scenario.state');
        if (live) setReport(state);
      } catch (e) {
        if (live) setError((e as Error).message);
      }
      if (live) timer = window.setTimeout(refresh, 500);
    }
    timer = window.setTimeout(refresh, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [running]);
  async function run(mode: 'local' | 'model' | 'cancel') {
    setPending(true);
    setConfirm(false);
    setError('');
    try {
      if (mode === 'cancel') await invoke('scenario.cancel');
      else setReport(await invoke('scenario.start', { mode }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  const rows = report?.rows ?? [],
    passed = rows.filter((r) => r.status === 'pass').length;
  return (
    <section className="scenario">
      <div className="panel">
        <div className="scenario-head">
          <div>
            <h2>场景验收</h2>
            <span className="muted">仅使用临时库中的虚构样本，不读取当前库的资料。</span>
          </div>
          <div className="button-group">
            {running ? (
              <button className="button" disabled={pending} onClick={() => run('cancel')}>
                取消验收
              </button>
            ) : (
              <>
                <button className="button primary" disabled={pending} onClick={() => run('local')}>
                  运行本地验收
                </button>
                <button
                  className="button"
                  disabled={pending || !target}
                  onClick={() => setConfirm(true)}
                >
                  使用模型验收
                </button>
              </>
            )}
          </div>
        </div>
        <p>
          本地验收检查 8
          个关键词检索场景，完全离线。模型验收还会检查带出处回答、连续追问、无依据拒答和增量整理。
        </p>
        <div className="muted">
          {target || '请先保存模型配置并确认资料发送说明'} · 最多 {scenarioLimit}{' '}
          次请求，可能消耗服务额度。仅在本次启动期间保留最近一轮结果。
        </div>
        {confirm && (
          <div className="scenario-confirm">
            <p>
              将向 {target}{' '}
              发送内置样本、测试问题及本次生成的上下文。不会发送个人库内容。继续运行一次吗？
            </p>
            <div className="button-group">
              <button className="button primary" disabled={pending} onClick={() => run('model')}>
                确认运行一次
              </button>
              <button className="button" onClick={() => setConfirm(false)}>
                取消
              </button>
            </div>
          </div>
        )}
        {error && (
          <p role="alert" className="alert error">
            {error}
          </p>
        )}
      </div>
      {report && (
        <div className="panel" key={report.created}>
          <div className="scenario-head" role="status">
            <strong>
              {titles[report.status]} · 通过 {passed}/{report.mode === 'model' ? 12 : 8} 项
              {rows.length > passed ? ' · 待复核 ' + (rows.length - passed) + ' 项' : ''}
            </strong>
            <span className="muted">
              {new Date(report.created).toLocaleString()} · {report.model} · 请求 {report.requests}/
              {scenarioLimit}
            </span>
          </div>
          {report.status !== 'complete' && (
            <p className={report.status === 'failed' ? 'alert error' : 'muted'}>
              {report.progress}
            </p>
          )}
          <p className="muted">
            展开可查看实际结果和判断依据。自动检查只核对指定事实与来源，完整语义仍需人工复核。
          </p>
          {rows.map((row) => (
            <details key={row.name} className="scenario-row">
              <summary>
                <span className={row.status === 'pass' ? 'scenario-ok' : 'scenario-check'}>
                  {row.status === 'pass' ? '通过' : '待复核'}
                </span>
                <strong>{row.name}</strong>
                <span>{row.question}</span>
                <small>
                  {row.elapsed !== undefined ? (row.elapsed / 1000).toFixed(1) + ' 秒' : ''}
                </small>
              </summary>
              <p>{row.detail}</p>
              <pre>{row.actual}</pre>
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
