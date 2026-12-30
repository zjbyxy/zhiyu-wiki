import React, { useState } from 'react';
import { RecentLibraries } from './library-manager';
import { exampleTask } from './review-example';
import type { Boot, LibraryInfo, Settings, Task } from './shared';

const api = (method: string, args?: unknown) => window.wiki.invoke(method, args);

export const statusLabel: Record<string, string> = {
  queued: '排队中',
  parsing: '解析资料',
  generating: '正在整理',
  review: '待审阅',
  completed: '已保存',
  failed: '失败',
  cancelled: '已取消'
};
export const category: Record<string, string> = {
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
export function Icon({ name, size = 19 }: { name: string; size?: number }) {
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
export const LinkHandler = React.createContext<(url: string) => void>(() => {});
export const markdownComponents: import('react-markdown').Components = {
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

export function WelcomeView({
  boot,
  saved,
  choose,
  run,
  loaded,
  openReview,
  setSettingsTab,
  navigate,
  openRecent,
  forgetLibrary
}: {
  boot?: Boot;
  saved: Settings;
  choose: (create: boolean) => Promise<void>;
  run: <T>(label: string, fn: () => Promise<T>) => Promise<T | undefined>;
  loaded: (info: LibraryInfo) => void;
  openReview: (t: Task) => void;
  setSettingsTab: (tab: string) => void;
  navigate: (tab: string) => void;
  openRecent: (root: string) => void;
  forgetLibrary: (root: string) => Promise<void>;
}) {
  return (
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
  );
}

export function Empty({ title, text }: { title: string; text: string }) {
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
export function Relocate({ onSubmit }: { onSubmit: (p: string, folder: boolean) => void }) {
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
