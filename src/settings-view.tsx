import React from 'react';
import { Icon } from './app-ui';
import { BackupPanel } from './backup-panel';
import { EmbeddingSettings } from './embedding-settings';
import { ModelCapabilities } from './getting-started';
import { IntelligenceSettings } from './intelligence-views';
import { RecentLibraries } from './library-manager';
import { providerFor } from './model-providers';
import { ProviderPicker } from './provider-picker';
import { Glyph } from './reference-views';
import { UpdatePanel } from './setup';
import type { Boot, LibraryInfo, Settings } from './shared';
import { VisionSettings } from './vision-settings';

const api = (method: string, args?: unknown) => window.wiki.invoke(method, args);

export function SettingsView({
  boot,
  lib,
  setLib,
  settingsTab,
  setSettingsTab,
  settings,
  setSettings,
  saved,
  savedModelSettings,
  status,
  dirty,
  ready,
  returnTo,
  askDraft,
  selected,
  labels,
  busy,
  keyValue: key,
  setKey,
  testError,
  setTestError,
  selectConnection,
  testAndSave,
  acceptSettings,
  run,
  setNotice,
  navigate,
  choose,
  closeCurrent,
  deleteCurrent,
  openRecent,
  forgetLibrary,
  rules,
  setRules,
  collapsed,
  setCollapsed,
  loaded
}: {
  boot?: Boot;
  lib?: LibraryInfo;
  setLib: React.Dispatch<React.SetStateAction<LibraryInfo | undefined>>;
  settingsTab: string;
  setSettingsTab: (tab: string) => void;
  settings: Settings;
  setSettings: React.Dispatch<React.SetStateAction<Settings>>;
  saved: Settings;
  savedModelSettings?: Settings;
  status: string;
  dirty: boolean;
  ready: boolean;
  returnTo: string;
  askDraft: string;
  selected: string[];
  labels: Record<string, string>;
  busy: string;
  keyValue: string;
  setKey: (value: string) => void;
  testError: string;
  setTestError: (value: string) => void;
  selectConnection: (baseUrl: string, model?: string) => void;
  testAndSave: () => void;
  acceptSettings: (next: Settings) => void;
  run: <T>(label: string, fn: () => Promise<T>) => Promise<T | undefined>;
  setNotice: (value: string) => void;
  navigate: (tab: string) => void;
  choose: (create: boolean) => Promise<void>;
  closeCurrent: () => Promise<void>;
  deleteCurrent: () => Promise<void>;
  openRecent: (root: string) => void;
  forgetLibrary: (root: string) => Promise<void>;
  rules: string;
  setRules: (value: string) => void;
  collapsed: boolean;
  setCollapsed: (value: boolean) => void;
  loaded: (info: LibraryInfo) => void;
}) {
  return (
    <div className="settings-layout">
      <aside className="settings-nav" aria-label="设置分类">
        {[
          ['model', '模型接入'],
          ['ocr', '扫描件 OCR'],
          ['retrieval', '检索策略'],
          ['vault', '知识库'],
          ['backup', '备份与恢复'],
          ['appearance', '外观'],
          ['security', '数据与安全'],
          ['about', '关于']
        ].map(([id, label]) => (
          <button
            className={settingsTab === id ? 'active' : ''}
            key={id}
            onClick={() => setSettingsTab(id)}
          >
            <Glyph
              name={
                id === 'model'
                  ? 'agent'
                  : id === 'vault'
                    ? 'library'
                    : id === 'retrieval'
                      ? 'search'
                      : 'settings'
              }
              size={16}
            />
            {label}
          </button>
        ))}
      </aside>
      <main className="settings-content">
        {settingsTab === 'model' && (
          <section className="settings-card">
            <div className="card-heading">
              <span className="step-icon mint">
                <Icon name="spark" />
              </span>
              <div>
                <h3>模型连接</h3>
                <p>兼容 Chat Completions 接口的云端或本机服务</p>
              </div>
            </div>
            <div className="model-setup-info">
              <div>
                <strong>{saved.model ? '已保存 · ' + saved.model : '尚未连接聊天模型'}</strong>{' '}
                <span className="pill">{status}</span>
                {dirty && <span className="pending-setting"> 有未保存的修改</span>}
              </div>
              {returnTo && (
                <div className="return-strip">
                  <span>
                    {returnTo === 'agent' && askDraft
                      ? '问题已保留，返回后手动发送。'
                      : returnTo === 'sources' && selected.length
                        ? '已保留 ' + selected.length + ' 份选择，返回后手动开始整理。'
                        : '可随时返回继续操作。'}
                  </span>
                  <button
                    className={'button small' + (ready ? ' primary' : '')}
                    disabled={!!busy}
                    onClick={() => navigate(returnTo)}
                  >
                    返回{returnTo === 'agent' ? '问答' : labels[returnTo]}
                  </button>
                </div>
              )}
            </div>
            <ProviderPicker
              disabled={!!busy}
              baseUrl={settings.baseUrl}
              model={settings.model}
              onSelect={selectConnection}
            />
            <label className="field">
              服务地址
              <input
                disabled={!!busy}
                placeholder="https://你的服务地址/v1"
                value={settings.baseUrl}
                onChange={(e) => selectConnection(e.target.value)}
              />
              <small>填写 API 基础地址，本机服务可使用 http://localhost。</small>
            </label>
            <div className="form-grid">
              <label className="field">
                模型名称
                <input
                  disabled={!!busy}
                  placeholder="服务商提供的模型 ID"
                  value={settings.model}
                  onChange={(e) => setSettings({ ...settings, model: e.target.value })}
                />
              </label>
              <label className="field">
                API 密钥
                <input
                  disabled={!!busy}
                  type="password"
                  autoComplete="off"
                  placeholder={
                    settings.hasKey
                      ? '已安全保存，留空保持原密钥'
                      : providerFor(settings.baseUrl, settings.model)
                        ? '填写 ' +
                          providerFor(settings.baseUrl, settings.model)!.name +
                          ' 的 API 密钥'
                        : '本机免密服务可留空'
                  }
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                />
              </label>
            </div>
            <label className="consent">
              <input
                disabled={!!busy}
                type="checkbox"
                checked={settings.consent}
                onChange={(e) => setSettings({ ...settings, consent: e.target.checked })}
              />
              <span>
                我了解：整理会发送所选正文、来源位置、库规则、页面目录、索引节选和相关词条。问答或模型评测会按需发送问题、有限前文、证据和回答。
                <small>阅读、搜索和编辑无需联网。密钥经系统加密，仅存于本机应用配置。</small>
              </span>
            </label>
            <p className="test-hint">
              仅测试聊天接口，发送一条测试消息。测试通过后才更新配置。选择「保存设置」可跳过测试。
            </p>
            {testError && (
              <div className="model-test-error" role="alert">
                {testError}
              </div>
            )}
            <div className="button-group model-actions">
              <button disabled={!!busy} className="button primary" onClick={testAndSave}>
                保存并测试连接
              </button>
              <button
                disabled={!!busy}
                className="button"
                onClick={() =>
                  void run('保存设置', async () => {
                    acceptSettings(await api('settings.save', { ...settings, key }));
                    setKey('');
                    setNotice('模型设置已保存');
                  })
                }
              >
                保存设置
              </button>
              {dirty && (
                <button
                  disabled={!!busy}
                  className="text-button"
                  onClick={() => {
                    setSettings(saved);
                    setKey('');
                    setTestError('');
                  }}
                >
                  撤销修改
                </button>
              )}
              {settings.hasKey && (
                <button
                  disabled={!!busy}
                  className="text-button"
                  onClick={() =>
                    void run('清除密钥', async () => {
                      acceptSettings(await api('settings.clearKey'));
                      setKey('');
                    })
                  }
                >
                  清除密钥
                </button>
              )}
            </div>
            <ModelCapabilities settings={savedModelSettings || settings} />
          </section>
        )}
        {settingsTab === 'ocr' && (
          <>
            <IntelligenceSettings key={lib?.root + 'ocr'} root={lib?.root} section="ocr" />
            <VisionSettings />
          </>
        )}
        {settingsTab === 'retrieval' && (
          <>
            <IntelligenceSettings
              key={lib?.root + 'retrieval'}
              root={lib?.root}
              section="retrieval"
            />
            <EmbeddingSettings key={lib?.root + 'embedding'} root={lib?.root} />
          </>
        )}
        {settingsTab === 'vault' && (
          <>
            <section className="settings-card">
              <h3>当前知识库</h3>
              <div className="path-box">
                {lib?.root || '尚未打开知识库'}
                <span className="pill">{lib ? '已打开' : '未连接'}</span>
              </div>
              <p>
                {lib
                  ? lib.pages.length + ' 个 Wiki 页面 · ' + lib.sources.length + ' 份资料'
                  : '打开已有 Markdown 知识库，或创建一个新库。'}
              </p>
              <div className="button-group">
                <button className="button primary" onClick={() => void choose(true)}>
                  新建知识库
                </button>
                <button className="button" onClick={() => void choose(false)}>
                  打开已有目录
                </button>
                {lib && (
                  <>
                    <button
                      className="button"
                      onClick={() =>
                        void run('扫描知识库', async () => setLib(await api('library.refresh')))
                      }
                    >
                      重新扫描
                    </button>
                    <button
                      className="button"
                      onClick={() => void run('打开目录', () => api('library.reveal'))}
                    >
                      打开文件夹
                    </button>
                  </>
                )}
              </div>
              {lib && (
                <div className="library-management">
                  <h3>管理当前知识库</h3>
                  <div className="button-group">
                    <button className="button" onClick={() => void closeCurrent()}>
                      关闭知识库
                    </button>
                    <button
                      className="button"
                      disabled={!boot?.recent.includes(lib.root)}
                      onClick={() => void forgetLibrary(lib.root)}
                    >
                      从最近列表移除
                    </button>
                    <button className="button danger" onClick={() => void deleteCurrent()}>
                      删除知识库…
                    </button>
                  </div>
                  <p>
                    关闭或移除入口不会删除文件。删除会将上方路径的整个文件夹移到系统回收站，操作前需要确认。
                  </p>
                </div>
              )}
              <RecentLibraries
                roots={boot?.recent || []}
                current={lib?.root}
                onOpen={openRecent}
                onForget={(root) => void forgetLibrary(root)}
              />
              <h3>目录约定</h3>
              <dl className="directory-rules">
                <dt>wiki/</dt>
                <dd>知识页面，审阅通过后保存；兼容 Markdown 与双链。</dd>
                <dt>raw/</dt>
                <dd>已有原始资料与目录链接，保持只读。</dd>
                <dt>sources/</dt>
                <dd>客户端导入资料的副本，不覆盖同名文件。</dd>
                <dt>.llmwiki/</dt>
                <dd>索引缓存、任务、草稿与恢复记录。</dd>
              </dl>
            </section>
            {lib && (
              <section className="settings-card">
                <div className="card-heading">
                  <span className="step-icon beige">
                    <Icon name="file" />
                  </span>
                  <div>
                    <h3>知识库整理规则</h3>
                    <p>仅作用于「{lib.name}」，不改变原始资料的只读边界</p>
                  </div>
                </div>
                <textarea
                  className="rules-input"
                  aria-label="整理规则"
                  value={rules}
                  onChange={(e) => setRules(e.target.value)}
                />
                <button
                  className="button"
                  onClick={() =>
                    void run('保存规则', async () => {
                      await api('library.rules', { rules });
                      setNotice('当前知识库的规则已保存');
                    })
                  }
                >
                  保存整理规则
                </button>
              </section>
            )}
          </>
        )}
        {settingsTab === 'appearance' && (
          <section className="settings-card">
            <h3>外观</h3>
            <div className="theme-sample">
              <span className="logo">W</span>
              <div>
                <strong>深色 · 暖橙</strong>
                <small>按照参考界面调整的桌面主题</small>
              </div>
              <span className="status-badge completed">当前主题</span>
            </div>
            <div className="setting-row">
              <div>
                <strong>收起主导航</strong>
                <small>保留图标，为内容提供更多空间。</small>
              </div>
              <input
                type="checkbox"
                role="switch"
                checked={collapsed}
                onChange={(e) => setCollapsed(e.target.checked)}
              />
            </div>
            <p className="muted">浅色主题与更多字号选项待后续扩展。</p>
          </section>
        )}
        {settingsTab === 'backup' && (
          <BackupPanel key={lib?.root} lib={lib} run={run} onOpen={loaded} />
        )}
        {settingsTab === 'security' && (
          <section className="settings-card">
            <h3>写入安全</h3>
            {[
              ['保存前冲突检测', '外部编辑发生变化时暂停保存，避免静默覆盖。'],
              ['恢复日志与撤销', '多文件保存记录事务；撤销前检查后续编辑。'],
              ['原始资料只读', '模型只提出变更草稿，不能执行命令或直接写文件。'],
              ['本机密钥保护', 'API 密钥使用系统保护加密，保存在应用配置中。']
            ].map(([title, desc]) => (
              <div className="setting-row" key={title}>
                <div>
                  <strong>{title}</strong>
                  <small>{desc}</small>
                </div>
                <span className="status-badge completed">已启用</span>
              </div>
            ))}
            <h3>本地数据</h3>
            <div className="path-box">
              {lib ? lib.root + ' / .llmwiki/' : '打开知识库后显示缓存与恢复记录目录'}
            </div>
            <p className="muted">
              搜索与解析缓存可重建；图片解读、对话、评测、任务草稿和恢复记录不能仅从 Markdown
              重建。请备份整个知识库及 .llmwiki/，外部链接资料另行备份。密钥不写入知识库。
            </p>
            <button
              className="button"
              onClick={() =>
                void run('导出诊断信息', async () => {
                  const saved = await api('diagnostics.export');
                  if (saved) setNotice('诊断信息已导出，不包含密钥、路径、正文和问答内容');
                })
              }
            >
              导出脱敏诊断信息
            </button>
            <h3>模型数据发送</h3>
            <p>
              发起整理、问答或模型评测时，相关资料、问题及回答才会发送到已配置服务。关键词检索评测与本地
              OCR
              不发送资料；建立向量索引会发送当前范围正文，混合检索及其评测会发送检索问题到独立配置的向量服务。图片解读仅发送预览中选中的图片或页面到独立视觉服务；需人工确认后用于检索。视觉连接测试发送内置几何图形，其他连接测试发送测试文本。
            </p>
          </section>
        )}
        {settingsTab === 'about' && (
          <section className="settings-card">
            <div className="theme-sample">
              <img className="logo" src="./zhiyu.png" alt="" />
              <div>
                <h2>知隅 · LLM Wiki</h2>
                <small>Windows 桌面客户端 · v{boot?.version} · MIT</small>
              </div>
            </div>
            <p>你的个人 Markdown 知识库。问答可以回到原文，AI 整理的草稿由你审阅后保存。</p>
            <p className="muted">
              文档、笔记和双链保存在你选择的本地目录中，Wiki 可用 Obsidian
              或文本编辑器打开。使用云端模型时，相关内容会发送到你选择的服务。
            </p>
            <UpdatePanel />
            <p className="settings-footnote">
              手动下载安装更新。当前为未签名测试版，程序文件沿用 LLM Wiki.exe，已有配置无需迁移。
            </p>
          </section>
        )}
      </main>
    </div>
  );
}
