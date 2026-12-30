import { UpdatePanel } from './setup';
import { VisionSettings } from './vision-settings';
import type { Evidence } from './intelligence-types';
import { SourcePreview } from './source-preview';
import { EmbeddingSettings } from './embedding-settings';
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { BackupPanel } from './backup-panel';
import { Review } from './review';
import { exampleTask, examplePages } from './review-example';
import type { Boot, Change, Extracted, LibraryInfo, Page, Settings, Task } from './shared';
import './reference.css';
import './onboarding.css';
import {
  GettingStarted,
  ModelCapabilities,
  connectionState,
  missingSetting,
  friendlyError
} from './getting-started';
import { ImportCenter } from './import-center';
import type { ImportBatch } from './import-types';
import { AgentChat, EvaluationCenter, IntelligenceSettings } from './intelligence-views';
import { RecentLibraries } from './library-manager';
import { ProviderPicker } from './provider-picker';
import { sameModelService, providerFor } from './model-providers';
import { Glyph, Stats, Panel, Dashboard, Documents, GraphView } from './reference-views';

const api = (method: string, args?: unknown) => window.wiki.invoke(method, args);
const statusLabel: Record<string, string> = {
  queued: '排队中',
  parsing: '解析资料',
  generating: '正在整理',
  review: '待审阅',
  completed: '已保存',
  failed: '失败',
  cancelled: '已取消'
};
const category: Record<string, string> = {
  concepts: '概念',
  entities: '实体',
  summaries: '精读摘要',
  syntheses: '专题'
};
const icons: Record<string, React.ReactNode> = {
  library: (
    <>
      <path d="M4 4h6v16H4zM14 4h6v16h-6zM7 8v7M17 8v7" />
    </>
  ),
  sources: (
    <>
      <path d="M3 7h7l2-3h9v16H3zM3 9h18" />
    </>
  ),
  tasks: (
    <>
      <path d="M7 4h10v3H7zM5 6H3v15h18V6h-2M7 12h10M7 16h6" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h16M4 17h16M9 4v6M15 14v6" />
    </>
  ),
  search: (
    <>
      <circle cx="10" cy="10" r="6" />
      <path d="m15 15 5 5" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  arrow: <path d="M5 12h14m-5-5 5 5-5 5" />,
  spark: (
    <>
      <path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5zM20 2v4M18 4h4" />
    </>
  ),
  file: (
    <>
      <path d="M5 3h9l5 5v13H5zM14 3v6h5M8 13h8M8 17h6" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v6l4 2" />
    </>
  ),
  link: (
    <>
      <path d="m9 15 6-6M8 10l-3 3a4 4 0 0 0 6 6l3-3M10 8l3-3a4 4 0 0 1 6 6l-3 3" />
    </>
  )
};
function Icon({ name, size = 19 }: { name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {icons[name] || icons.file}
    </svg>
  );
}
const LinkHandler = React.createContext<(url: string) => void>(() => {});
const markdownComponents: import('react-markdown').Components = {
  a: function MarkdownLink({ href, children }) {
    const open = React.useContext(LinkHandler);
    return (
      <a
        href="#"
        onClick={(e) => {
          e.preventDefault();
          if (href) open(href);
        }}
      >
        {children}
      </a>
    );
  },
  img: ({ alt }) => <span className="muted">［图片：{alt || '在原始文件中查看'}］</span>
};

function App() {
  const [boot, setBoot] = useState<Boot>();
  const [lib, setLib] = useState<LibraryInfo>();
  const [tab, setTab] = useState('home');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Page[] | null>(null);
  const [pagePath, setPagePath] = useState('wiki/index.md');
  const [editing, setEditing] = useState(false);
  const [edit, setEdit] = useState('');
  const [editHash, setEditHash] = useState('');
  const [importPlan, setImportPlan] = useState<ImportBatch>();
  const [citation, setCitation] = useState<Evidence>();
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState<Extracted>();
  const [reviewId, setReviewId] = useState('');
  const [changes, setChanges] = useState<Change[]>([]);
  const [reviewKey, setReviewKey] = useState(0);
  const [draftDirty, setDraftDirty] = useState(false);
  const [settings, setSettings] = useState<Settings>({
    baseUrl: '',
    model: '',
    hasKey: false,
    consent: false
  });
  const [key, setKey] = useState('');
  const [rules, setRules] = useState('');
  const [savedModelSettings, setSavedModelSettings] = useState<Settings>();
  const [returnTo, setReturnTo] = useState('');
  const [testError, setTestError] = useState('');
  const saved = savedModelSettings || settings;
  const status = connectionState(saved);
  const ready = status !== '待配置';
  const dirty =
    !!key ||
    settings.model !== saved.model ||
    settings.baseUrl !== saved.baseUrl ||
    settings.consent !== saved.consent;
  useEffect(() => setTestError(''), [settings, key]);
  function configure(from: string) {
    if (!safeLeave()) return;
    setReturnTo(from);
    setSettingsTab('model');
    setTab('settings');
    setError('');
  }
  async function ensureModel(from: string) {
    if (ready) return true;
    // Check the persisted configuration again before redirecting a pending action.
    const current: Settings | undefined = await run(
      '检查模型设置',
      async () => (await api('boot')).settings
    );
    if (!current) return false;
    if (connectionState(current) === '待配置') {
      configure(from);
      return false;
    }
    if (!dirty) acceptSettings(current);
    else setSavedModelSettings(current);
    return true;
  }
  function testAndSave() {
    setNotice('');
    setError('');
    setTestError('');
    const missing = missingSetting({ ...settings, hasKey: settings.hasKey || !!key.trim() });
    if (missing) {
      setTestError(missing);
      return;
    }
    void run('正在测试连接', async () => {
      try {
        const result = await api('settings.test', { ...settings, key });
        acceptSettings(result);
        setKey('');
        setNotice('连接成功，模型返回了有效文本');
      } catch (e: any) {
        setTestError(friendlyError(e.message) + ' 本次设置未保存，原配置保持不变。');
      }
    });
  }
  function acceptSettings(next: Settings) {
    setSettings(next);
    setSavedModelSettings(next);
  }
  function selectConnection(baseUrl: string, model = settings.model) {
    const changed = !sameModelService(settings.baseUrl, baseUrl);
    if (changed) setKey('');
    setSettings({
      ...settings,
      baseUrl,
      model,
      hasKey: !!savedModelSettings?.hasKey && sameModelService(savedModelSettings.baseUrl, baseUrl),
      consent: changed ? false : settings.consent
    });
  }
  const [revision, setRevision] = useState(-1);
  const [evaluationReportId, setEvaluationReportId] = useState('');
  const chatDrafts = React.useRef(new Map<string, string>());
  const [collapsed, setCollapsed] = useState(false),
    [settingsTab, setSettingsTab] = useState('model'),
    [askDraft, setAskDraft] = useState(''),
    [pageCategory, setPageCategory] = useState('all');
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        document.getElementById('global-search')?.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
  async function run<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(label);
    setError('');
    setNotice('');
    try {
      return await fn();
    } catch (e: any) {
      setError(friendlyError(e.message));
      return undefined;
    } finally {
      setBusy('');
    }
  }
  useEffect(() => {
    void run('启动中', async () => {
      const b = await api('boot');
      setBoot(b);
      acceptSettings(b.settings);
    });
  }, []);
  useEffect(() => {
    if (!lib || busy) return;
    let cancelled = false,
      polling = false;
    const root = lib.root;
    const timer = setInterval(() => {
      if (polling) return;
      polling = true;
      api('status')
        .then(async (s) => {
          if (cancelled) return;
          setLib((l) => (l?.root === root ? { ...l, tasks: s.tasks } : l));
          if (s.revision !== revision) {
            const info = await api('library.info');
            if (!cancelled && info.root === root) {
              setRevision(s.revision);
              setLib(info);
            }
          }
        })
        .catch((e: any) => {
          if (!cancelled) setError(e.message);
        })
        .finally(() => {
          polling = false;
        });
    }, 2000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [lib?.root, revision, busy]);
  useEffect(() => {
    if (!lib) return;
    let cancelled = false;
    const t = setTimeout(() => {
      api('library.search', { query })
        .then((r) => {
          if (!cancelled) setResults(query ? r : null);
        })
        .catch((e: any) => setError(e.message));
    }, 180);
    return () => {
      clearTimeout(t);
      cancelled = true;
    };
  }, [query, lib?.pages]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(t);
  }, [notice]);
  const page = lib?.pages.find((p) => p.path === pagePath);
  const demo = reviewId === exampleTask.id;
  const currentTask = demo ? exampleTask : lib?.tasks.find((t) => t.id === reviewId);
  function safeLeave() {
    if ((editing || draftDirty) && !window.confirm('当前有未保存的编辑，确定离开吗？'))
      return false;
    setEditing(false);
    setDraftDirty(false);
    return true;
  }
  function navigate(next: string) {
    if (safeLeave()) {
      setReturnTo('');
      setTab(next);
      setReviewId('');
      setEvaluationReportId('');
    }
  }
  function loaded(info: LibraryInfo) {
    if (info.root !== lib?.root) {
      setReturnTo('');
      setAskDraft('');
      chatDrafts.current.clear();
    }
    setLib(info);
    setRules(info.rules);
    setTab('home');
    setImportPlan(undefined);
    setPagePath('wiki/index.md');
    setSelected([]);
    setPreview(undefined);
    setQuery('');
    setReviewId('');
    setEditing(false);
    setRevision(-1);
    void api('boot').then(setBoot);
  }
  function cleared() {
    setReturnTo('');
    chatDrafts.current.clear();
    setLib(undefined);
    setImportPlan(undefined);
    setResults(null);
    setRules('');
    setTab('home');
    setPagePath('wiki/index.md');
    setSelected([]);
    setPreview(undefined);
    setQuery('');
    setReviewId('');
    setChanges([]);
    setEditing(false);
    setDraftDirty(false);
    setRevision(-1);
    setAskDraft('');
  }
  async function forgetLibrary(root: string) {
    await run('移除最近入口', async () => {
      const recent = await api('library.forget', { root });
      setBoot((b) => (b ? { ...b, recent } : b));
      setNotice('已从最近列表移除；知识库文件仍保留在原位置');
    });
  }
  async function closeCurrent() {
    if (!safeLeave()) return;
    await run('关闭知识库', async () => {
      await api('library.close');
      cleared();
      setNotice('知识库已关闭，文件保持不变');
    });
  }
  async function deleteCurrent() {
    if (!lib || !safeLeave()) return;
    const root = lib.root;
    await run('删除知识库', async () => {
      const result = await api('library.trash', { root });
      if (result.cancelled) return;
      if (result.trashed) {
        cleared();
        setBoot(await api('boot'));
        setNotice('知识库已移到系统回收站，可在那里恢复');
        if (result.warning) setError(result.warning);
      } else {
        if (result.info) loaded(result.info);
        else cleared();
        setError(result.error);
      }
    });
  }
  function openRecent(root: string) {
    if (!safeLeave()) return;
    void run('打开知识库', async () => loaded(await api('library.recent', { root })));
  }
  async function choose(create: boolean) {
    if (!safeLeave()) return;
    await run(create ? '创建知识库' : '打开知识库', async () => {
      const info = await api('library.choose', { create });
      if (info) loaded(info);
    });
  }
  function openPage(p: Page) {
    if (!safeLeave()) return;
    setPagePath(p.path);
    setTab('library');
  }
  function openReview(t: Task) {
    if (!safeLeave()) return;
    setReviewId(t.id);
    setChanges(structuredClone(t.changes));
    setReviewKey((k) => k + 1);
    setTab('tasks');
    setDraftDirty(false);
    setError('');
    setNotice('');
  }
  function updateChange(index: number, patch: Partial<Change>) {
    setChanges((c) => c.map((x, i) => (i === index ? { ...x, ...patch } : x)));
    if (!demo) setDraftDirty(true);
  }
  async function saveDraft() {
    if (demo) throw Error('示例不支持保存');
    const saved = await api('task.draft', {
      id: reviewId,
      changes: changes.map((c) => ({ path: c.path, after: c.after, accepted: c.accepted }))
    });
    setLib((l) => (l ? { ...l, tasks: l.tasks.map((t) => (t.id === reviewId ? saved : t)) } : l));
    setDraftDirty(false);
  }
  async function link(target: string) {
    if (/^(raw|sources)\//.test(target)) {
      await run('读取来源', async () => {
        setPreview(await api('source.preview', { path: target }));
        setTab('sources');
      });
      return;
    }
    const normalized = target.split('#')[0].replace(/\.md$/, '');
    const matches =
      lib?.pages.filter(
        (p) =>
          p.path.slice(0, -3) === normalized ||
          p.path.slice(5, -3) === normalized ||
          p.path.split('/').pop()?.slice(0, -3) === normalized
      ) || [];
    if (matches.length === 1) openPage(matches[0]);
    else if (matches.length > 1) {
      setQuery(normalized);
      setTab('library');
      setNotice('存在同名页面，请从搜索结果选择');
    } else setError('链接目标不存在：' + target);
  }
  function renderMarkdown(content: string, follow: (path: string) => void = link) {
    const body = content
      .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
      .replace(/\[\[([^\]\n]+)\]\]/g, (_, value: string) => {
        const [target, label] = value.split('|');
        return `[${label || target.split('/').pop()}](wiki:${encodeURIComponent(target)})`;
      });
    function open(href: string) {
      if (href.startsWith('wiki:')) {
        try {
          follow(decodeURIComponent(href.slice(5)));
        } catch {
          setError('双链地址格式无效');
        }
      } else if (href.startsWith('http'))
        void run('打开链接', () => api('link.external', { url: href }));
    }
    return (
      <LinkHandler.Provider value={open}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          urlTransform={(url) => (/^(wiki:|https?:|#)/.test(url) ? url : '')}
          components={markdownComponents}
        >
          {body}
        </ReactMarkdown>
      </LinkHandler.Provider>
    );
  }

  async function organize(kind: 'ingest' | 'synthesis') {
    if (!selected.length || !(await ensureModel('sources'))) return;
    await run(kind === 'ingest' ? '创建整理任务' : '创建专题任务', async () => {
      await api('task.start', { sources: selected, kind });
      if (kind === 'ingest') setSelected([]);
      setTab('tasks');
    });
  }
  const reviewCount = lib?.tasks.filter((t) => t.status === 'review').length || 0;
  const labels: Record<string, string> = {
    home: '知识工作台',
    agent: 'Agent 智能问答',
    sources: '文档管理',
    library: 'Wiki 知识库',
    graph: '知识图谱',
    evaluate: '评估与优化',
    tasks: reviewId ? '审阅修改' : '整理与审阅',
    settings: '设置'
  };
  const descriptions: Record<string, string> = {
    home: lib ? lib.name + ' · 从资料到知识，持续积累' : '创建或打开本地知识空间',
    agent: '本地检索、带引用回答与原文追溯',
    sources: '浏览原始资料和 Wiki 全文，选择资料发起整理。',
    library: '把零散资料整理成可读、可关联、可追溯的知识页面',
    graph: '由真实双链生长的关系网 · 拖动节点、滚轮缩放，单击查看关系，双击打开原文。',
    evaluate: '问答质量、知识库结构和检索效果',
    tasks: 'AI 提出修改，你决定哪些成为知识。',
    settings: '模型连接、知识库与本机数据设置'
  };
  const ask = (value: string) => {
    if (safeLeave()) {
      if (value.trim()) {
        if (
          askDraft.trim() &&
          value !== askDraft &&
          !window.confirm('已有未发送的问题，要改用这条问题吗？')
        )
          return;
        setAskDraft(value);
      }
      setTab('agent');
    }
  };
  return (
    <div className={'app-shell ' + (collapsed ? 'collapsed' : '')}>
      <div className="titlebar">
        <button className="brand" onClick={() => navigate('home')}>
          <img className="logo" src="./zhiyu.png" alt="" />
          <strong>知隅</strong>
          <span className="brand-en">LLM Wiki</span>
        </button>
        <form
          className="global-search"
          onSubmit={(e) => {
            e.preventDefault();
            if (lib) navigate('library');
            else setNotice('先创建或打开知识库，再进行全文搜索');
          }}
        >
          <Glyph name="search" size={15} />
          <input
            id="global-search"
            aria-label="全局搜索"
            placeholder="搜索 Wiki 标题、正文…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <kbd>Ctrl K</kbd>
        </form>
      </div>
      <aside className="sidebar">
        <button
          className="library-switch"
          title={lib?.root || '打开知识库'}
          onClick={() => void choose(false)}
        >
          <strong>
            <span className="green-dot" />
            {lib?.name || '打开知识库'}
          </strong>
          <small>{lib?.root || '选择你的本地知识空间'}</small>
          <small>
            {lib
              ? lib.pages.length + ' Wiki · ' + lib.sources.length + ' 份资料'
              : 'Markdown · 本地优先'}
          </small>
        </button>
        <nav aria-label="主导航">
          {[
            ['home', '知识工作台'],
            ['agent', 'Agent 智能问答'],
            ['section', '知识资产'],
            ['sources', '文档管理'],
            ['library', 'Wiki 知识库'],
            ['graph', '知识图谱'],
            ['tasks', '整理与审阅'],
            ['section2', '质量与配置'],
            ['evaluate', '评估与优化'],
            ['settings', '设置']
          ].map(([id, label]) =>
            id.startsWith('section') ? (
              <div className="nav-label" key={id}>
                {label}
              </div>
            ) : (
              <button
                key={id}
                aria-label={label}
                title={label}
                className={tab === id ? 'active' : ''}
                onClick={() => navigate(id)}
              >
                <Glyph name={id} />
                <span className="nav-text">{label}</span>
                {id === 'tasks' && reviewCount > 0 && <span className="count">{reviewCount}</span>}
                {id === 'library' && lib && <span className="count">{lib.pages.length}</span>}
              </button>
            )
          )}
        </nav>
        <div className="sidebar-bottom">
          <button
            className="model-status"
            title={'聊天模型 · ' + status}
            onClick={() => configure(tab === 'settings' ? '' : tab)}
          >
            <span className={status === '已验证' ? 'green-dot' : 'muted-dot'} />
            <span>
              {saved.model || '尚未配置模型'}
              {saved.model && status !== '已验证' ? ' · ' + status : ''}
            </span>
          </button>
          <button
            className="collapse-button"
            aria-label={collapsed ? '展开侧栏' : '收起侧栏'}
            onClick={() => setCollapsed(!collapsed)}
          >
            {collapsed ? '›' : '‹ 收起'}
          </button>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <div>
            <h1>
              {labels[tab]}
              {lib && tab === 'home' && <span className="status-badge completed">已打开</span>}
            </h1>
            <p>{descriptions[tab]}</p>
          </div>
          <div className="top-actions">
            {lib && ['home', 'sources'].includes(tab) && (
              <button
                className="button"
                onClick={() =>
                  void run('重新扫描', async () => setLib(await api('library.refresh')))
                }
              >
                ↻ 重新扫描
              </button>
            )}
            {tab === 'home' && lib && (
              <button className="button primary" onClick={() => ask('')}>
                ✧ 开始提问
              </button>
            )}
            {tab === 'sources' && lib && (
              <button
                className="button"
                onClick={() => void run('打开库目录', () => api('library.reveal'))}
              >
                打开库目录
              </button>
            )}
            {tab === 'settings' && <span className="pill">v{boot?.version}</span>}
          </div>
        </header>
        {error && (
          <div role="alert" className="alert error">
            <span>{error}</span>
            <button onClick={() => setError('')}>×</button>
          </div>
        )}
        {notice && (
          <div role="status" className="alert success">
            {notice}
          </div>
        )}
        {lib?.warnings.length ? (
          <div className="alert warning">
            <details>
              <summary>{lib.warnings.length} 项资料或恢复提示</summary>
              {lib.warnings.map((w, i) => (
                <p key={i}>{w}</p>
              ))}
              <button
                className="button"
                onClick={() =>
                  void run('检查恢复', async () => setLib(await api('library.recover')))
                }
              >
                重新检查恢复
              </button>
            </details>
          </div>
        ) : null}

        {tab === 'home' && !lib && (
          <main className="welcome">
            <div className="welcome-hero">
              <div className="eyebrow">
                知隅 <span> / </span> LLM WIKI
              </div>
              <h1>
                把读过的资料，
                <br />
                变成<span>自己的知识。</span>
              </h1>
              <p className="lead">
                本地保存，离线可读。连接模型后，问答能回到原文，笔记能整理成 Markdown。
              </p>
              <svg aria-hidden="true" className="welcome-tree" viewBox="0 0 250 194">
                <g stroke="#335064" strokeWidth="1.3" fill="none">
                  <path d="M29 48L100 84L74 22L165 45L213 23L202 97L232 139L171 170L118 105L38 151L29 48L74 22M29 48L11 102L38 151L83 181L171 170L202 97L165 45L100 84L11 102M118 105L83 181M118 105L232 139" />
                </g>
                {[
                  [29, 48],
                  [74, 22],
                  [165, 45],
                  [213, 23],
                  [202, 97],
                  [232, 139],
                  [171, 170],
                  [38, 151],
                  [11, 102],
                  [83, 181]
                ].map(([cx, cy], i) => (
                  <circle
                    key={i}
                    cx={cx}
                    cy={cy}
                    r={i % 3 === 0 ? 5 : 3}
                    fill={['#57c9b7', '#ff9b49', '#7393c0'][i % 3]}
                  />
                ))}
                <image href="./zhiyu.png" x="73" y="50" width="100" height="100" />
              </svg>
            </div>
            <div className="entry-options">
              <button onClick={() => void choose(true)} aria-label="创建新知识库">
                <Icon name="plus" />
                <strong>创建新知识库</strong>
                <small>选择空文件夹建库，再导入文件或整个资料夹。</small>
              </button>
              <button onClick={() => void choose(false)} aria-label="打开已有知识库">
                <Icon name="sources" />
                <strong>打开已有知识库</strong>
                <small>选择包含 wiki/ 的库根目录。客户端会在 .llmwiki/ 建立本地索引。</small>
              </button>
              <button
                aria-label="用示例资料体验（无需密钥）"
                onClick={() =>
                  void run('创建示例库', async () => {
                    const info = await api('library.example');
                    if (info) loaded(info);
                  })
                }
              >
                <Icon name="file" />
                <strong>用示例资料体验（无需密钥）</strong>
                <small>选一个空文件夹，体验阅读、搜索和双链。</small>
              </button>
            </div>
            <div className="welcome-actions">
              <button className="text-button" onClick={() => openReview(exampleTask)}>
                离线体验审阅
              </button>
              <button
                className="text-button"
                onClick={() => {
                  setSettingsTab('model');
                  navigate('settings');
                }}
              >
                {saved.model ? '模型设置' : '连接聊天模型'}
              </button>
              <button
                className="text-button"
                onClick={() => {
                  setSettingsTab('backup');
                  navigate('settings');
                }}
              >
                从备份恢复
              </button>
              <button
                className="text-button"
                onClick={() => {
                  setSettingsTab('about');
                  navigate('settings');
                }}
              >
                版本与更新
              </button>
            </div>
            <RecentLibraries
              roots={boot?.recent || []}
              onOpen={openRecent}
              onForget={(root) => void forgetLibrary(root)}
            />
          </main>
        )}

        {tab === 'home' && lib && (
          <GettingStarted
            lib={lib}
            settings={saved}
            go={(next) => (next === 'settings' ? configure('home') : navigate(next))}
          />
        )}
        {tab === 'home' && lib && (
          <Dashboard
            modelStatus={status}
            lib={lib}
            navigate={navigate}
            openPage={openPage}
            ask={ask}
            onReport={(id) => {
              if (safeLeave()) {
                setEvaluationReportId(id);
                setTab('evaluate');
                setReviewId('');
              }
            }}
          />
        )}
        {tab === 'agent' && (
          <AgentChat
            drafts={chatDrafts.current}
            key={lib?.root}
            lib={lib}
            model={ready ? saved.model : ''}
            configure={() => configure('agent')}
            ensureModel={() => ensureModel('agent')}
            draft={askDraft}
            setDraft={setAskDraft}
            onOpen={(p, source) => {
              if (!source || p.startsWith('wiki/')) void link(p);
              else
                void run('定位原文', async () => {
                  const doc = await api('source.preview', { path: p });
                  setCitation(source);
                  setPreview(doc);
                });
            }}
          />
        )}
        {tab === 'graph' && (
          <GraphView
            lib={lib}
            onOpen={openPage}
            onOpenSource={(s) => void run('打开原文', () => api('source.open', { path: s.path }))}
          />
        )}
        {tab === 'evaluate' && (
          <EvaluationCenter key={lib?.root} lib={lib} reportId={evaluationReportId} />
        )}
        {!lib && !demo && ['library', 'sources', 'tasks'].includes(tab) && (
          <div className="empty">
            <h2>先打开一个知识库</h2>
            <p>知识文件保存在你的本地文件夹中。</p>
            <div className="button-group">
              <button className="button primary" onClick={() => void choose(true)}>
                创建新知识库
              </button>
              <button className="button" onClick={() => void choose(false)}>
                打开已有知识库
              </button>
            </div>
          </div>
        )}
        {tab === 'library' && lib && (
          <div className="wiki-page">
            <Stats
              items={[
                ['知识页', lib.pages.length],
                ['来源资料', lib.sources.length],
                ['双链引用', lib.pages.reduce((n, p) => n + p.links.length, 0)],
                ['待审阅', reviewCount]
              ]}
            />
            <div className="library-layout">
              <aside className="page-list">
                <div className="panel-title">
                  <strong>全部页面</strong>
                  <span className="pill">{lib.pages.length}</span>
                </div>
                <label className="search-box">
                  <Icon name="search" size={17} />
                  <input
                    aria-label="搜索知识库"
                    placeholder="搜索标题与正文…"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  {query && <button onClick={() => setQuery('')}>×</button>}
                </label>
                <div className="category-filters">
                  {[
                    ['all', '全部'],
                    ['concepts', '概念'],
                    ['syntheses', '综述'],
                    ['summaries', '精读'],
                    ['entities', '实体']
                  ].map(([id, label]) => (
                    <button
                      key={id}
                      className={pageCategory === id ? 'active' : ''}
                      onClick={() => setPageCategory(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="page-items">
                  {query && <div className="nav-label">{results?.length || 0} 个搜索结果</div>}
                  {(results || lib.pages)
                    .filter((p) => pageCategory === 'all' || p.path.split('/')[1] === pageCategory)
                    .map((p) => (
                      <button
                        className={pagePath === p.path ? 'page-item selected' : 'page-item'}
                        key={p.path}
                        onClick={() => openPage(p)}
                      >
                        <Icon name="file" size={17} />
                        <span>
                          {p.title}
                          <small>
                            {category[p.path.split('/')[1]] || '总览'} · {p.path.split('/').pop()}
                          </small>
                        </span>
                      </button>
                    ))}
                  {results?.length === 0 && <div className="empty-small">没有找到相关页面</div>}
                </div>
                <button className="list-footer" onClick={() => void api('library.reveal')}>
                  <Icon name="sources" size={16} />
                  在文件夹中查看
                </button>
              </aside>
              <section className="reader">
                <div className="reader-toolbar">
                  <span className="mono muted">{page?.path || '选择页面'}</span>
                  {page && (
                    <div className="button-group">
                      {editing ? (
                        <>
                          <button className="button" onClick={() => setEditing(false)}>
                            取消编辑
                          </button>
                          <button
                            className="button primary"
                            onClick={() =>
                              void run('保存页面', async () => {
                                setLib(
                                  await api('page.save', {
                                    path: page.path,
                                    content: edit,
                                    baseHash: editHash
                                  })
                                );
                                setEditing(false);
                                setNotice('页面已保存，索引和日志已同步');
                              })
                            }
                          >
                            保存修改
                          </button>
                        </>
                      ) : (
                        <button
                          className="button"
                          disabled={
                            !/^wiki\/(concepts|entities|summaries|syntheses)\//.test(page.path)
                          }
                          onClick={() => {
                            setEdit(page.content);
                            setEditHash(page.hash);
                            setEditing(true);
                          }}
                        >
                          编辑页面
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {page ? (
                  editing ? (
                    <textarea
                      className="editor full"
                      aria-label="编辑页面正文"
                      value={edit}
                      onChange={(e) => setEdit(e.target.value)}
                      spellCheck={false}
                    />
                  ) : (
                    <div className="reader-scroll">
                      <article className="markdown">
                        <div className="document-kicker">
                          {category[page.path.split('/')[1]] || '知识库导航'}
                          <span>·</span>本地 Markdown
                        </div>
                        {renderMarkdown(page.content)}
                      </article>
                      <section className="article-evidence">
                        <h4>来源证据</h4>
                        <div className="evidence-cards">
                          {lib.sources
                            .filter((s) => page.content.includes(s.path))
                            .map((s) => (
                              <button
                                className="panel"
                                key={s.path}
                                onClick={() =>
                                  void run('读取来源', async () => {
                                    setPreview(await api('source.preview', { path: s.path }));
                                  })
                                }
                              >
                                <strong>{s.name}</strong>
                                <small>{s.path}</small>
                                <span>查看提取正文 ›</span>
                              </button>
                            ))}
                        </div>
                        {!lib.sources.some((s) => page.content.includes(s.path)) && (
                          <p className="muted">当前页面未匹配到库内资料路径。</p>
                        )}
                        <h4>相关页面</h4>
                        <div className="related-chips">
                          {page.links
                            .filter((l) => !/^(raw|sources)\//.test(l))
                            .map((l, i) => (
                              <button key={i} onClick={() => void link(l)}>
                                {l.split('/').pop()}
                              </button>
                            ))}
                        </div>
                        <small className="muted">
                          更新于 {new Date(page.updated).toLocaleString('zh-CN')}
                        </small>
                      </section>
                      <section className="backlinks">
                        <h4>
                          <Icon name="link" size={16} />
                          链接到这里
                        </h4>
                        {lib.pages
                          .filter(
                            (p) =>
                              p.path !== page.path &&
                              p.links.some((l) =>
                                [
                                  page.path.slice(0, -3),
                                  page.path.slice(5, -3),
                                  page.path.split('/').pop()?.slice(0, -3)
                                ].includes(l.replace(/\.md$/, ''))
                              )
                          )
                          .map((p) => (
                            <button key={p.path} onClick={() => openPage(p)}>
                              {p.title} ↗
                            </button>
                          ))}
                        <p className="muted">关联会随着资料整理逐渐积累。</p>
                      </section>
                    </div>
                  )
                ) : (
                  <Empty
                    title="从左侧选择一个页面"
                    text="所有知识以 Markdown 保存，双链让想法彼此连接。"
                  />
                )}
              </section>
            </div>
          </div>
        )}

        {tab === 'sources' && lib && (
          <main className="content-page documents-page">
            <div className="document-actions">
              <span className="muted">已选 {selected.length} 份原始资料</span>
              <button
                className="text-button"
                onClick={() => setSelected(lib.sources.map((s) => s.path))}
              >
                选择全部资料
              </button>
              {selected.length > 0 && (
                <button className="text-button" onClick={() => setSelected([])}>
                  清空选择
                </button>
              )}
              <button
                className="button"
                disabled={!selected.length}
                onClick={() => void organize('synthesis')}
              >
                生成专题
              </button>
              <button
                className="button primary"
                disabled={!selected.length}
                onClick={() => void organize('ingest')}
              >
                开始整理
              </button>
              <div className="spacer" />
              <button
                className="button"
                onClick={() =>
                  void run('添加文件夹', async () =>
                    setImportPlan((await api('source.plan', { folder: true })) || undefined)
                  )
                }
              >
                添加文件夹
              </button>
              <button
                className="button primary"
                onClick={() =>
                  void run('添加资料', async () =>
                    setImportPlan((await api('source.plan', { folder: false })) || undefined)
                  )
                }
              >
                ＋ 添加资料
              </button>
            </div>
            {selected.length > 0 && !ready && (
              <div className="selection-tip">
                尚未配置聊天模型，已选资料将保留。
                <button className="text-button" onClick={() => configure('sources')}>
                  去配置模型
                </button>
              </div>
            )}
            <ImportCenter
              key={lib.root}
              onAsk={() => navigate('agent')}
              onPreview={(path) =>
                void run('解析预览', async () => setPreview(await api('source.preview', { path })))
              }
              plan={importPlan}
              onClosePlan={() => setImportPlan(undefined)}
              onSelect={(paths) => {
                setSelected(paths);
                if (ready)
                  setNotice('已选择本批资料，点击开始整理后生成草稿，超过 20 份会自动分批。');
              }}
            />
            <Documents
              lib={lib}
              selected={selected}
              setSelected={setSelected}
              onPage={openPage}
              onPreview={(s) =>
                void run('解析预览', async () =>
                  setPreview(await api('source.preview', { path: s.path }))
                )
              }
              onOpen={(s) => void run('打开原文', () => api('source.open', { path: s.path }))}
            />
            <details className="relocate">
              <summary>资料链接失效？重新定位文件或文件夹</summary>
              <Relocate
                onSubmit={(p, folder) =>
                  void run('重新定位', async () =>
                    setLib(await api('source.relocate', { path: p, folder }))
                  )
                }
              />
            </details>
          </main>
        )}
        {tab === 'tasks' && lib && !reviewId && (
          <main className="content-page">
            <div className="page-heading">
              <div>
                <div className="eyebrow">FROM INFORMATION TO KNOWLEDGE</div>
                <h1>整理任务</h1>
                <p>AI 提出修改，你决定哪些成为知识。</p>
              </div>
              <div className="button-group">
                <button className="button" onClick={() => openReview(exampleTask)}>
                  体验审阅示例
                </button>
                <button className="button primary" onClick={() => navigate('sources')}>
                  <Icon name="plus" />
                  新建整理
                </button>
              </div>
            </div>
            <div className="task-tabs">
              <strong>
                全部任务 <span>{lib.tasks.length}</span>
              </strong>
              <span>待审阅 {reviewCount}</span>
            </div>
            {lib.tasks.length ? (
              lib.tasks.map((t) => (
                <div className="task-card" key={t.id}>
                  <span className={'task-symbol ' + (t.status === 'review' ? 'mint' : 'beige')}>
                    <Icon name={t.kind === 'synthesis' ? 'link' : 'spark'} size={23} />
                  </span>
                  <div className="task-detail">
                    <div>
                      <h3>
                        {t.kind === 'synthesis' ? '跨资料专题' : '资料整理'} · {t.sources.length}{' '}
                        份资料
                      </h3>
                      <span className={'status-badge ' + t.status}>{statusLabel[t.status]}</span>
                    </div>
                    <p>{t.sources.map((s) => s.split('/').pop()).join('、')}</p>
                    <small>{t.error || t.progress}</small>
                    {t.warnings.length > 0 && (
                      <details className="task-warnings">
                        <summary>{t.warnings.length} 项提示</summary>
                        {t.warnings.map((w, i) => (
                          <p key={i}>{w}</p>
                        ))}
                      </details>
                    )}
                    <div className="task-time">
                      <Icon name="clock" size={13} />
                      {new Date(t.created).toLocaleString('zh-CN')}
                    </div>
                  </div>
                  <div>
                    {t.status === 'review' ? (
                      <button className="button primary" onClick={() => openReview(t)}>
                        审阅 {t.changes.length} 处修改 <Icon name="arrow" size={16} />
                      </button>
                    ) : ['queued', 'parsing', 'generating'].includes(t.status) ? (
                      <button
                        className="button"
                        onClick={() => void run('取消任务', () => api('task.cancel', { id: t.id }))}
                      >
                        取消
                      </button>
                    ) : ['failed', 'cancelled'].includes(t.status) ? (
                      <button
                        className="button"
                        onClick={() => void run('重试任务', () => api('task.retry', { id: t.id }))}
                      >
                        重试
                      </button>
                    ) : (
                      <span className="muted">已同步到 Wiki</span>
                    )}
                  </div>
                </div>
              ))
            ) : (
              <Empty
                title="给资料一次整理的机会"
                text="前往资料中心选择文件，AI 将提炼摘要、整理词条，并等待你审阅。"
              />
            )}
            <section className="history">
              <div className="section-title">
                <h3>保存与撤销记录</h3>
                <span>每次修改都有迹可循</span>
              </div>
              {lib.transactions.length ? (
                lib.transactions.map((t) => (
                  <div className="history-row" key={t.id}>
                    <Icon name="clock" size={17} />
                    <div>
                      <strong>
                        {t.label.startsWith('整理任务 ') ? '资料整理已保存' : t.label}
                      </strong>
                      <small>
                        {new Date(t.date).toLocaleString('zh-CN')} · {t.paths.length} 个文件 ·{' '}
                        {t.status}
                      </small>
                    </div>
                    {t.status === 'committed' && (
                      <button
                        className="text-button"
                        onClick={() => {
                          if (window.confirm('撤销会恢复这次保存前的页面、索引和日志。确定撤销？'))
                            void run('撤销保存', async () => {
                              setLib(await api('transaction.undo', { id: t.id }));
                              setNotice('已恢复到本次保存前的状态');
                            });
                        }}
                      >
                        撤销本次保存
                      </button>
                    )}
                  </div>
                ))
              ) : (
                <p className="muted">保存页面后，变更记录会出现在这里。</p>
              )}
            </section>
          </main>
        )}

        {tab === 'tasks' && (lib || demo) && reviewId && currentTask && (
          <Review
            key={reviewKey}
            task={currentTask}
            pages={demo ? examplePages : lib!.pages}
            fromWelcome={!lib}
            changes={changes}
            demo={demo}
            dirty={draftDirty}
            busy={!!busy}
            update={updateChange}
            back={() => navigate(lib ? 'tasks' : 'home')}
            reset={() => openReview(exampleTask)}
            render={renderMarkdown}
            save={() =>
              void run('保存草稿', async () => {
                await saveDraft();
                setNotice('草稿已保存');
              })
            }
            commit={() =>
              void run('校验并保存', async () => {
                await saveDraft();
                const warnings = await api('task.validate', { id: reviewId });
                if (warnings.length) throw new Error(warnings.join('\n'));
                setLib(await api('task.commit', { id: reviewId }));
                setReviewId('');
                setNotice('已保存到 Wiki，索引和日志已同步');
              })
            }
            retry={() => {
              if (
                !window.confirm('将保留当前草稿，使用最新资料重新调用模型生成另一份草稿。继续吗？')
              )
                return;
              void run('重新生成', async () => {
                await saveDraft();
                await api('task.retry', { id: reviewId });
                setReviewId('');
                setNotice('已创建新的整理任务，原草稿已保留。');
              });
            }}
          />
        )}

        {tab === 'settings' && (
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
                      <strong>
                        {saved.model ? '已保存 · ' + saved.model : '尚未连接聊天模型'}
                      </strong>{' '}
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
                              void run('扫描知识库', async () =>
                                setLib(await api('library.refresh'))
                              )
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
                    手动下载安装更新。当前为未签名测试版，程序文件沿用 LLM
                    Wiki.exe，已有配置无需迁移。
                  </p>
                </section>
              )}
            </main>
          </div>
        )}

        {preview && (
          <SourcePreview
            key={preview.path}
            preview={preview}
            citation={citation}
            onClose={() => {
              setPreview(undefined);
              setCitation(undefined);
            }}
          />
        )}
      </div>
      {busy && (
        <div className="busy-overlay" role="status">
          <span className="spinner" />
          {busy}…
        </div>
      )}
    </div>
  );
}
function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon name="library" size={32} />
      </span>
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
}
function Relocate({ onSubmit }: { onSubmit: (p: string, folder: boolean) => void }) {
  const [p, setP] = useState('');
  const [folder, setFolder] = useState(false);
  return (
    <div className="relocate-form">
      <input
        aria-label="失效资料路径"
        placeholder="例如 raw/资料库 或 sources/文件.pdf"
        value={p}
        onChange={(e) => setP(e.target.value)}
      />
      <label>
        <input type="checkbox" checked={folder} onChange={(e) => setFolder(e.target.checked)} />
        文件夹
      </label>
      <button className="button" disabled={!p} onClick={() => onSubmit(p, folder)}>
        选择新位置
      </button>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
