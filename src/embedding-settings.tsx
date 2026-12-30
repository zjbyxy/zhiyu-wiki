import React, { useEffect, useState } from 'react';
import {
  emptyEmbedding,
  sameEmbeddingService,
  type VectorSummary,
  type EmbeddingSettings as Settings
} from './embedding-types';
import { useIntelligence, Job } from './intelligence-state';
const number = (value: number) => value.toLocaleString('zh-CN');
function Coverage({ stats }: { stats: VectorSummary }) {
  const { indexed, total, pending, characters, batches } = stats;
  const percent = total ? Math.floor((100 * indexed) / total) : 0;
  return (
    <div className="vector-summary" aria-label="向量覆盖情况">
      <div>
        <strong>
          {total
            ? '已覆盖 ' + number(indexed) + ' / ' + number(total) + ' 段'
            : '当前范围没有可检索的正文'}
        </strong>
        <small>{new Date(stats.checkedAt).toLocaleTimeString('zh-CN')} 核对</small>
      </div>
      <progress max={100} value={percent} aria-label="向量覆盖率" />
      <div className="vector-stats">
        <span>
          待发送内容<b>{number(pending)} 段</b>
        </span>
        <span>
          预计输入<b>{number(characters)} 字符</b>
        </span>
        <span>
          剩余请求<b>{number(batches)} 批</b>
        </span>
      </div>
      <small>
        {pending
          ? '已扣除重复内容。字符数含标题，实际费用按服务商计费规则计算。'
          : total
            ? '已覆盖全部可检索片段。'
            : '请检查检索范围和资料读取情况。'}
      </small>
    </div>
  );
}
const api = (m: string, a?: unknown) => window.wiki.invoke(m, a);
export function EmbeddingSettings({ root }: { root?: string }) {
  const { state, error, pending, action } = useIntelligence(root);
  const [settings, setSettings] = useState<Settings>(emptyEmbedding),
    [saved, setSaved] = useState<Settings>(emptyEmbedding),
    [key, setKey] = useState(''),
    [localError, setError] = useState(''),
    [message, setMessage] = useState(''),
    [working, setWorking] = useState(false),
    [cached, setCached] = useState(0),
    [loaded, setLoaded] = useState(false);
  const [stats, setStats] = useState<VectorSummary>();
  const [confirmClear, setConfirmClear] = useState(false);
  useEffect(() => {
    let active = true;
    void api('embedding.settings')
      .then((c) => {
        if (active) {
          setSettings(c);
          setSaved(c);
          setLoaded(true);
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!root) return;
    let active = true;
    const refresh = () =>
      void api('embedding.status')
        .then((c) => {
          if (active) {
            setCached(c.cached);
            setStats(c.summary);
          }
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    refresh();
    const timer = state?.job?.status === 'running' ? setInterval(refresh, 1200) : undefined;
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [
    root,
    saved,
    state?.job?.id,
    state?.job?.status,
    state?.options.wiki,
    state?.options.sources,
    state?.options.ocr
  ]);
  const busy = working || pending || state?.job?.status === 'running';
  const dirty =
    settings.baseUrl !== saved.baseUrl ||
    settings.model !== saved.model ||
    settings.consent !== saved.consent ||
    !!key;
  const canIndex = !!state && !busy && !dirty && !!saved.testedAt;
  const accept = (c: Settings) => {
    setStats(undefined);
    setConfirmClear(false);
    setSettings(c);
    setSaved(c);
    setKey('');
  };
  async function save(test = false) {
    setWorking(true);
    setError('');
    setMessage('');
    let didSave = false;
    try {
      accept(await api('embedding.save', { ...settings, key }));
      didSave = true;
      if (test) {
        const c = await api('embedding.test');
        accept(c);
        setMessage(`连接验证成功 · ${c.dimensions} 维`);
      } else setMessage('向量设置已保存；测试连接后可建立索引');
    } catch (e: any) {
      setError(e.message);
      if (didSave)
        try {
          accept(await api('embedding.settings'));
        } catch {}
    } finally {
      setWorking(false);
    }
  }
  function address(value: string, model = settings.model) {
    const same = sameEmbeddingService(settings.baseUrl, value);
    if (!same) setKey('');
    setSettings({
      ...settings,
      model,
      baseUrl: value,
      hasKey: saved.hasKey && sameEmbeddingService(saved.baseUrl, value),
      consent: same ? settings.consent : false
    });
  }
  return (
    <section className="settings-card embedding-settings">
      <h3>语义检索 · 向量模型（可选）</h3>
      <p>聊天模型与向量模型分别配置。未启用混合检索时，仍使用本地关键词检索。</p>
      {(error || localError) && (
        <div className="alert error" role="alert">
          {error || localError}
        </div>
      )}
      {message && <div className="alert success">{message}</div>}
      <fieldset disabled={busy || !loaded}>
        <legend>兼容 Embeddings 的服务</legend>
        <div className="button-group">
          <button
            className="button"
            onClick={() =>
              address('https://dashscope.aliyuncs.com/compatible-mode/v1', 'text-embedding-v4')
            }
          >
            阿里云百炼 · 北京
          </button>
          <button
            className="button"
            onClick={() => address('http://localhost:11434/v1', 'qwen3-embedding:0.6b')}
          >
            本机 Ollama
          </button>
        </div>
        <p className="muted">
          选择预设可填入地址和模型名，也可以手动修改。本机需先安装并启动对应模型。连接测试只发送测试短句。
        </p>
        <label className="field">
          向量服务地址
          <input
            aria-label="向量服务地址"
            value={settings.baseUrl}
            placeholder="https://你的向量服务/v1"
            onChange={(e) => address(e.target.value)}
          />
        </label>
        <div className="form-row">
          <label className="field">
            向量模型名称
            <input
              aria-label="向量模型名称"
              value={settings.model}
              placeholder="服务商提供的向量模型 ID"
              onChange={(e) => setSettings({ ...settings, model: e.target.value })}
            />
          </label>
          <label className="field">
            向量 API 密钥
            <input
              aria-label="向量 API 密钥"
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
            我了解：建立索引会将缺少向量的标题和正文发送至此向量服务。混合检索问答和评测会发送检索问题。
            <small>导入、打开知识库不会自动上传。向量保存在本库，密钥独立加密保存在本机。</small>
          </span>
        </label>
        <div className="button-group">
          <button className="button" onClick={() => void save()}>
            保存向量设置
          </button>
          <button className="button primary" onClick={() => void save(true)}>
            保存并测试向量连接
          </button>
          {saved.hasKey && (
            <button
              className="button"
              onClick={() => {
                setWorking(true);
                void api('embedding.clearKey')
                  .then(accept)
                  .catch((e) => setError(e.message))
                  .finally(() => setWorking(false));
              }}
            >
              清除向量密钥
            </button>
          )}
        </div>
      </fieldset>
      <h3>当前知识库的向量索引</h3>
      {root ? (
        <>
          <p>
            {dirty
              ? '请先保存向量设置并测试连接'
              : saved.testedAt
                ? '已验证 ' +
                  saved.dimensions +
                  ' 维 · 当前模型缓存 ' +
                  number(cached) +
                  ' 条（含历史内容）'
                : '先保存并测试向量模型连接'}
          </p>
          <p className="muted">
            已保存范围 ·{' '}
            {[state?.options.wiki && 'Wiki', state?.options.sources && '原始资料']
              .filter(Boolean)
              .join(' + ')}
            　{state?.options.engine === 'hybrid' ? '混合检索' : '关键词检索'}
          </p>
          {!dirty && stats && <Coverage stats={stats} />}
          <Job state={state} action={action} />
          <div className="button-group">
            <button
              className="button"
              disabled={!canIndex}
              onClick={() => {
                setMessage('');
                setConfirmClear(false);
                void action('embedding.inspect');
              }}
            >
              检查覆盖率
            </button>
            <button
              className="button primary"
              disabled={!canIndex}
              onClick={() => {
                setMessage('');
                setConfirmClear(false);
                void action('embedding.build');
              }}
            >
              建立 / 更新向量索引
            </button>
            <button
              className="button"
              disabled={busy || !state}
              onClick={() => setConfirmClear(true)}
            >
              清除本库向量缓存
            </button>
          </div>
          {confirmClear && (
            <div className="vector-summary">
              <p>将清除本库所有模型的向量缓存。Wiki 和原始资料保留，重建缓存可能再次产生费用。</p>
              <div className="button-group">
                <button className="button" disabled={busy} onClick={() => setConfirmClear(false)}>
                  取消清除
                </button>
                <button
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    void action('embedding.clear').then((r) => {
                      if (r) {
                        setCached(0);
                        setStats(undefined);
                        setConfirmClear(false);
                        setMessage('向量缓存已清除，原始资料和 Wiki 保留');
                      }
                    })
                  }
                >
                  确认清除
                </button>
              </div>
            </div>
          )}
          <p className="muted">
            检查覆盖率只在本机读取资料。更新时会发送缺少向量的标题和正文，可能产生费用。遇到短时限流，每批最多重试两次。中断后再次更新可复用已完成的批次。
          </p>
          {state?.options.engine !== 'hybrid' && (
            <p className="muted">建立完成后，在上方检索方式中选择“混合检索”并保存。</p>
          )}
        </>
      ) : (
        <p>打开知识库后可建立索引。</p>
      )}
    </section>
  );
}
