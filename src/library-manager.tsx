import React from 'react';

export function RecentLibraries({
  roots,
  current,
  onOpen,
  onForget
}: {
  roots: string[];
  current?: string;
  onOpen: (root: string) => void;
  onForget: (root: string) => void;
}) {
  return (
    <section className="recent">
      <div className="section-title">
        <h3>最近的知识库</h3>
        <span>移除入口会保留所有文件</span>
      </div>
      {roots.length ? (
        roots.map((root) => (
          <div className="recent-entry" key={root}>
            <button className="recent-open" title={root} onClick={() => onOpen(root)}>
              <span className="folder-box">▱</span>
              <span>
                <strong>
                  {root.split(/[\\/]/).pop()}
                  {root === current && <span className="pill">当前</span>}
                </strong>
                <small>{root}</small>
              </span>
              <span>›</span>
            </button>
            <button
              className="button small"
              aria-label={'从最近列表移除 ' + root}
              onClick={() => onForget(root)}
            >
              移除入口
            </button>
          </div>
        ))
      ) : (
        <div className="recent-empty">还没有最近使用的知识库。</div>
      )}
    </section>
  );
}
