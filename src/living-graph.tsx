import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { LibraryInfo, Page, Source } from './shared';
import { buildGraph, graphPalette, visibleGraph, type GraphNode } from './graph-model';
import { fitCamera, LivingGraph, zoomAt, type Camera, type Particle } from './graph-physics';
import './living-graph.css';

type Drag = {
  pointer: number;
  startX: number;
  startY: number;
  camera: Camera;
  node?: Particle;
  offsetX: number;
  offsetY: number;
  moved: boolean;
};
const EMPTY_PAGES: Page[] = [],
  EMPTY_SOURCES: Source[] = [];
export function LivingGraphView({
  lib,
  onOpen,
  onOpenSource
}: {
  lib?: LibraryInfo;
  onOpen: (p: Page) => void;
  onOpenSource?: (s: Source) => void;
}) {
  const [cluster, setCluster] = useState(false),
    [includeSources, setIncludeSources] = useState(false),
    [isolated, setIsolated] = useState(true);
  const [query, setQuery] = useState(''),
    [selected, setSelected] = useState(''),
    [hovered, setHovered] = useState(''),
    [reset, setReset] = useState(0);
  const [playing, setPlaying] = useState(
    () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  const pages = lib?.pages || EMPTY_PAGES,
    sources = lib?.sources || EMPTY_SOURCES;
  const model = useMemo(
    () => buildGraph(pages, sources, includeSources),
    [pages, sources, includeSources]
  );
  const visible = useMemo(() => visibleGraph(model, isolated), [model, isolated]);
  // A library refresh returns new page objects, even when the visible layout is unchanged.
  // Keep only layout data in the simulation so polling cannot move paused or dragged nodes.
  const layout = useMemo(
    () =>
      JSON.stringify({
        nodes: visible.nodes.map(({ id, title, group, degree }) => ({ id, title, group, degree })),
        edges: visible.edges,
        unresolved: 0
      }),
    [visible]
  );
  const simulation = useMemo(() => {
    const s = new LivingGraph(JSON.parse(layout), cluster);
    s.settle();
    return s;
  }, [layout, cluster, reset, lib?.root]);
  const viewport = useRef<HTMLDivElement>(null),
    svg = useRef<SVGSVGElement>(null),
    world = useRef<SVGGElement>(null);
  const nodeElements = useRef(new Map<string, SVGGElement>()),
    edgeElements = useRef(new Map<number, SVGLineElement>());
  const camera = useRef<Camera>({ x: 400, y: 260, k: 1 }),
    drag = useRef<Drag | null>(null),
    suppressOpen = useRef(false);
  const [size, setSize] = useState({ width: 800, height: 520 }),
    [zoom, setZoom] = useState(100);
  const active = visible.nodes.find((n) => n.id === selected),
    emphasis = hovered || selected;
  const adjacent = useMemo(
    () =>
      new Set(
        visible.edges.flatMap((e) =>
          e.from === emphasis ? [e.to] : e.to === emphasis ? [e.from] : []
        )
      ),
    [visible, emphasis]
  );
  const matches = useMemo(
    () =>
      new Set(
        visible.nodes
          .filter((n) => (n.title + ' ' + n.id).toLowerCase().includes(query.trim().toLowerCase()))
          .map((n) => n.id)
      ),
    [visible, query]
  );
  const groups = [...new Set(visible.nodes.map((n) => n.group))];

  function applyCamera(next: Camera) {
    camera.current = next;
    world.current?.setAttribute('transform', `translate(${next.x} ${next.y}) scale(${next.k})`);
    setZoom(Math.round(next.k * 100));
  }
  function draw() {
    for (const n of simulation.nodes) {
      const el = nodeElements.current.get(n.id);
      el?.setAttribute('transform', `translate(${n.x.toFixed(2)} ${n.y.toFixed(2)})`);
    }
    simulation.springs.forEach(({ a, b }, i) => {
      const el = edgeElements.current.get(i);
      if (el) {
        el.setAttribute('x1', String(a.x));
        el.setAttribute('y1', String(a.y));
        el.setAttribute('x2', String(b.x));
        el.setAttribute('y2', String(b.y));
      }
    });
  }
  function fit() {
    const bounds = cluster
      ? simulation.nodes.flatMap((n) => [
          { x: n.cx - 125, y: n.cy - 150 },
          { x: n.cx + 125, y: n.cy + 125 }
        ])
      : [];
    applyCamera(fitCamera([...simulation.nodes, ...bounds], size.width, size.height));
  }
  function focusNode(id: string) {
    const n = simulation.byId.get(id);
    if (n) {
      const k = Math.max(0.8, camera.current.k);
      applyCamera({ x: size.width / 2 - n.x * k, y: size.height / 2 - n.y * k, k });
      setSelected(id);
    }
  }
  function focus() {
    const first = visible.nodes.find((n) => matches.has(n.id));
    if (query.trim()) {
      if (first) focusNode(first.id);
    } else if (active) focusNode(active.id);
    else fit();
  }
  function open(node: GraphNode) {
    const current = visible.nodes.find((n) => n.id === node.id);
    if (current?.page) onOpen(current.page);
    else if (current?.source) onOpenSource?.(current.source);
  }

  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const resize = new ResizeObserver((entries) => {
      const { width, height } = entries[0].contentRect;
      if (width > 0 && height > 0) setSize({ width, height });
    });
    resize.observe(el);
    return () => resize.disconnect();
  }, []);
  useEffect(() => {
    const current = drag.current;
    drag.current = null;
    if (current?.node) {
      current.node.fx = undefined;
      current.node.fy = undefined;
    }
    if (current && svg.current?.hasPointerCapture(current.pointer))
      svg.current.releasePointerCapture(current.pointer);
    svg.current?.classList.remove('is-dragging');
    fit();
    draw();
  }, [simulation, size.width, size.height]);
  useEffect(() => {
    if (selected && !simulation.byId.has(selected)) setSelected('');
    setHovered('');
  }, [simulation]);
  useEffect(() => {
    let frame = 0,
      last = 0,
      accumulator = 0;
    const tick = (now: number) => {
      if (!document.hidden) {
        const elapsed = last ? Math.min(50, now - last) : 16.667;
        accumulator += elapsed;
        while (accumulator >= 16.667) {
          simulation.step(true);
          accumulator -= 16.667;
        }
        draw();
      }
      last = now;
      frame = requestAnimationFrame(tick);
    };
    // Pausing cancels animation work, rather than merely hiding its visual effect.
    if (playing) frame = requestAnimationFrame(tick);
    else draw();
    return () => cancelAnimationFrame(frame);
  }, [simulation, playing]);
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      applyCamera(
        zoomAt(camera.current, Math.exp(-e.deltaY * 0.0015), {
          x: ((e.clientX - r.left) * size.width) / r.width,
          y: ((e.clientY - r.top) * size.height) / r.height
        })
      );
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [size]);
  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const changed = () => {
      if (preference.matches) setPlaying(false);
    };
    preference.addEventListener('change', changed);
    return () => preference.removeEventListener('change', changed);
  }, []);

  function point(e: React.PointerEvent) {
    const r = svg.current!.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) * size.width) / r.width,
      y: ((e.clientY - r.top) * size.height) / r.height
    };
  }
  function begin(e: React.PointerEvent, node?: Particle) {
    if (e.button !== 0 || !e.isPrimary || drag.current) return;
    e.preventDefault();
    e.stopPropagation();
    const p = point(e),
      c = camera.current;
    suppressOpen.current = false;
    drag.current = {
      pointer: e.pointerId,
      startX: p.x,
      startY: p.y,
      camera: { ...c },
      node,
      offsetX: node ? (p.x - c.x) / c.k - node.x : 0,
      offsetY: node ? (p.y - c.y) / c.k - node.y : 0,
      moved: false
    };
    if (node) {
      node.fx = node.x;
      node.fy = node.y;
    }
    svg.current?.setPointerCapture(e.pointerId);
    svg.current?.classList.add('is-dragging');
  }
  function move(e: React.PointerEvent) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const p = point(e),
      dx = p.x - d.startX,
      dy = p.y - d.startY;
    if (Math.hypot(dx, dy) > 4) d.moved = true;
    if (!d.moved) return;
    if (d.node) {
      const c = camera.current;
      d.node.fx = (p.x - c.x) / c.k - d.offsetX;
      d.node.fy = (p.y - c.y) / c.k - d.offsetY;
      d.node.x = d.node.fx;
      d.node.y = d.node.fy;
      draw();
    } else applyCamera({ ...d.camera, x: d.camera.x + dx, y: d.camera.y + dy });
  }
  function end(e: React.PointerEvent, cancelled = false) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    if (d.node) {
      d.node.fx = undefined;
      d.node.fy = undefined;
      d.node.vx = 0;
      d.node.vy = 0;
      if (!d.moved && !cancelled) setSelected(d.node.id);
    } else if (!d.moved && !cancelled) setSelected('');
    suppressOpen.current = d.moved;
    drag.current = null;
    svg.current?.classList.remove('is-dragging');
    if (svg.current?.hasPointerCapture(e.pointerId)) svg.current.releasePointerCapture(e.pointerId);
    draw();
  }
  const isolatedCount = model.nodes.filter((n) => n.degree === 0).length;
  const eligible = model.nodes.filter((n) => isolated || n.degree > 0).length;
  return (
    <main className="graph-page living-graph-page">
      <div className="graph-head">
        <div className="graph-scope">
          <span>
            <span className={'life-dot ' + (!playing ? 'paused' : '')} />
            {playing ? '生命律动' : '已暂停'}
            <small>双链驱动的知识关系网</small>
          </span>
          <div className="button-group">
            <div className="segmented">
              <button
                className={!includeSources ? 'active' : ''}
                onClick={() => setIncludeSources(false)}
              >
                仅 Wiki
              </button>
              <button
                className={includeSources ? 'active' : ''}
                onClick={() => setIncludeSources(true)}
              >
                含原始资料
              </button>
            </div>
            <button
              className="button"
              onClick={() => {
                setReset((n) => n + 1);
                setSelected('');
              }}
            >
              ↻ 重建布局
            </button>
          </div>
        </div>
        <div className="stats-row">
          {[
            ['图谱节点', model.nodes.length],
            ['图谱连线', model.edges.length],
            ['Wiki 页面', pages.length],
            ['原始资料节点', includeSources ? sources.length : 0]
          ].map(([label, value], i) => (
            <div className={'stat-card accent-' + i} key={label}>
              <strong>{value}</strong>
              <span>{label}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="graph-toolbar">
        <div className="segmented">
          <button className={cluster ? 'active' : ''} onClick={() => setCluster(true)}>
            聚类视图
          </button>
          <button className={!cluster ? 'active' : ''} onClick={() => setCluster(false)}>
            结构视图
          </button>
        </div>
        <form
          className="graph-search"
          onSubmit={(e) => {
            e.preventDefault();
            focus();
          }}
        >
          <input
            aria-label="筛选图谱"
            placeholder="定位词条并聚焦…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button className="button" disabled={!!query.trim() && !matches.size} type="submit">
            ◎ 聚焦
          </button>
        </form>
        <button
          className="button"
          onClick={() => {
            setQuery('');
            setSelected('');
            fit();
          }}
        >
          重置视图
        </button>
        <button
          className={'button ' + (playing ? 'live-enabled' : '')}
          aria-pressed={playing}
          onClick={() => setPlaying(!playing)}
        >
          {playing ? '暂停律动' : '继续律动'}
        </button>
        <div className="spacer" />
        <label>
          <input
            type="checkbox"
            role="switch"
            checked={isolated}
            onChange={(e) => setIsolated(e.target.checked)}
          />
          显示孤立节点 <small>{isolatedCount} 个</small>
        </label>
      </div>
      <div className="living-stage">
        <aside className="living-legend">
          <section className="panel">
            <h3>图谱概览</h3>
            <div className="graph-overview">
              {[
                ['节点', visible.nodes.length],
                ['连线', visible.edges.length],
                ['孤立', isolatedCount],
                ['最多关联', Math.max(0, ...model.nodes.map((n) => n.degree))]
              ].map(([label, value]) => (
                <div key={label}>
                  <strong>{value}</strong>
                  <small>{label}</small>
                </div>
              ))}
            </div>
          </section>
          <section className="panel">
            <h3>图例</h3>
            {Object.entries(graphPalette)
              .filter(([g]) => g !== 'source' || includeSources)
              .map(([g, { label, color }]) => (
                <div className="legend-row" key={g}>
                  <i style={{ background: color }} />
                  {label}
                  <small>{visible.nodes.filter((n) => n.group === g).length}</small>
                </div>
              ))}
          </section>
          <p className="graph-limit">
            显示 {visible.nodes.length} / {eligible} 个{isolated ? '' : '非孤立'}节点
            {eligible > 180 ? '，优先显示关联较多的 180 个节点' : ''}。双向引用合并为一条连线。
          </p>
          {model.unresolved > 0 && (
            <p className="graph-limit">{model.unresolved} 条 Wiki 引用无法唯一定位，未绘成连线。</p>
          )}
        </aside>
        <div className="living-viewport" ref={viewport}>
          <svg
            ref={svg}
            className="living-canvas"
            role="group"
            aria-label="可拖动的知识图谱"
            tabIndex={0}
            viewBox={`0 0 ${size.width} ${size.height}`}
            onPointerDown={(e) => begin(e)}
            onPointerMove={move}
            onPointerUp={(e) => end(e)}
            onPointerCancel={(e) => end(e, true)}
            onLostPointerCapture={(e) => end(e, true)}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === '+' || e.key === '=') {
                e.preventDefault();
                applyCamera(zoomAt(camera.current, 1.2, { x: size.width / 2, y: size.height / 2 }));
              }
              if (e.key === '-') {
                e.preventDefault();
                applyCamera(
                  zoomAt(camera.current, 1 / 1.2, { x: size.width / 2, y: size.height / 2 })
                );
              }
              if (e.key === '0') {
                e.preventDefault();
                fit();
              }
              if (e.key === 'Escape') setSelected('');
            }}
          >
            <defs>
              <filter id="living-node-glow" x="-100%" y="-100%" width="300%" height="300%">
                <feGaussianBlur stdDeviation="4" />
              </filter>
            </defs>
            <g
              ref={world}
              className="graph-world"
              transform={`translate(${camera.current.x} ${camera.current.y}) scale(${camera.current.k})`}
            >
              {cluster &&
                groups.map((g) => {
                  const n = simulation.nodes.find((n) => n.group === g)!;
                  return (
                    <g className="cluster-backdrop" key={g}>
                      <circle
                        cx={n.cx}
                        cy={n.cy}
                        r="125"
                        fill={graphPalette[g].color}
                        fillOpacity=".035"
                        stroke={graphPalette[g].color}
                        strokeOpacity=".15"
                        strokeDasharray="4 8"
                      />
                      <text
                        x={n.cx}
                        y={n.cy - 137}
                        textAnchor="middle"
                        fill={graphPalette[g].color}
                      >
                        {graphPalette[g].label}
                      </text>
                    </g>
                  );
                })}
              <g className="living-edges">
                {simulation.springs.map(({ a, b }, i) => (
                  <line
                    key={JSON.stringify([a.id, b.id])}
                    ref={(el) => {
                      if (el) edgeElements.current.set(i, el);
                      else edgeElements.current.delete(i);
                    }}
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    className={
                      emphasis && (a.id === emphasis || b.id === emphasis)
                        ? 'lit'
                        : emphasis
                          ? 'dim'
                          : ''
                    }
                    style={
                      emphasis && (a.id === emphasis || b.id === emphasis)
                        ? {
                            stroke:
                              graphPalette[simulation.byId.get(emphasis)?.group || 'concepts'].color
                          }
                        : undefined
                    }
                  />
                ))}
              </g>
              {simulation.nodes.map((n) => {
                const highlighted = n.id === emphasis || adjacent.has(n.id),
                  faded = (!!emphasis && !highlighted) || (!!query.trim() && !matches.has(n.id));
                const color = graphPalette[n.group].color;
                return (
                  <g
                    key={n.id}
                    ref={(el) => {
                      if (el) nodeElements.current.set(n.id, el);
                      else nodeElements.current.delete(n.id);
                    }}
                    data-node-id={n.id}
                    transform={`translate(${n.x} ${n.y})`}
                    className={
                      'living-node ' +
                      (faded ? 'faded ' : '') +
                      (n.id === selected ? 'selected ' : '') +
                      (playing ? 'breathing' : '')
                    }
                    style={
                      {
                        '--node-color': color,
                        '--pulse-delay': `${-n.phase}s`
                      } as React.CSSProperties
                    }
                    role="button"
                    tabIndex={0}
                    aria-label={'选择 ' + n.title}
                    aria-pressed={selected === n.id}
                    onPointerDown={(e) => begin(e, n)}
                    onPointerEnter={() => {
                      if (!drag.current) setHovered(n.id);
                    }}
                    onPointerLeave={() => setHovered('')}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      if (!suppressOpen.current) open(n);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        open(n);
                      }
                      if (e.key === ' ') {
                        e.preventDefault();
                        setSelected(n.id);
                      }
                      if (e.key === 'Escape') setSelected('');
                    }}
                  >
                    <title>{n.title + '\n' + n.id + '\n拖动移动 · 单击查看关系 · 双击打开'}</title>
                    <circle
                      className="node-halo"
                      r={n.radius + 9}
                      fill={color}
                      filter="url(#living-node-glow)"
                    />
                    <circle className="node-ring" r={n.radius + 6} fill="none" stroke={color} />
                    <circle className="node-body" r={n.radius} fill={color} />
                    <text y={n.radius + 19} textAnchor="middle">
                      {n.title.length > 17 ? n.title.slice(0, 16) + '…' : n.title}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>
          {!visible.nodes.length && (
            <div className="graph-empty">
              <h3>{lib ? '没有可显示的节点' : '打开知识库，看看知识如何生长'}</h3>
              <p>
                {lib
                  ? '可开启“显示孤立节点”，或添加带双链的 Wiki 页面。'
                  : '图谱从现有页面与双链生成，无需模型调用。'}
              </p>
            </div>
          )}
          {!!query.trim() && (
            <div className="graph-match-count" role="status">
              {matches.size
                ? `当前图中匹配 ${matches.size} 个节点，按 Enter 聚焦`
                : '当前图中没有匹配词条'}
              {eligible > 180 ? ' · 大库仅显示前 180 个节点' : ''}
            </div>
          )}
          <div className="graph-instructions">
            拖动节点 · 拖动空白平移 · 滚轮缩放 · 单击查看 · 双击打开
          </div>
          <div className="graph-zoom">
            <button
              aria-label="缩小图谱"
              onClick={() =>
                applyCamera(
                  zoomAt(camera.current, 1 / 1.2, { x: size.width / 2, y: size.height / 2 })
                )
              }
            >
              −
            </button>
            <span>{zoom}%</span>
            <button
              aria-label="放大图谱"
              onClick={() =>
                applyCamera(zoomAt(camera.current, 1.2, { x: size.width / 2, y: size.height / 2 }))
              }
            >
              ＋
            </button>
            <button aria-label="适应全部节点" onClick={fit}>
              ⊡
            </button>
          </div>
          {active && (
            <section className="graph-inspector" aria-label="节点详情">
              <button
                className="inspector-close"
                aria-label="关闭节点详情"
                onClick={() => setSelected('')}
              >
                ×
              </button>
              <span className="pill" style={{ color: graphPalette[active.group].color }}>
                {graphPalette[active.group].label}
              </span>
              <h3>{active.title}</h3>
              <small className="node-path">{active.id}</small>
              <p>{active.degree} 个关联节点</p>
              <div className="graph-neighbors">
                {visible.edges
                  .flatMap((e) =>
                    e.from === active.id ? [e.to] : e.to === active.id ? [e.from] : []
                  )
                  .slice(0, 6)
                  .map((id) => (
                    <button key={id} onClick={() => focusNode(id)}>
                      {simulation.byId.get(id)?.title}
                    </button>
                  ))}
              </div>
              <button className="button primary" onClick={() => open(active)}>
                {active.source ? '打开原始资料' : '打开知识页面'} ↗
              </button>
            </section>
          )}
        </div>
      </div>
    </main>
  );
}
