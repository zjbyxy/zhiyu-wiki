import type { Page, Source } from './shared';

export const graphPalette: Record<string, { label: string; color: string }> = {
  concepts: { label: '概念 / 核心', color: '#ff7d26' },
  entities: { label: '实体 / 工具', color: '#a58af9' },
  syntheses: { label: '专题综述', color: '#42b9b0' },
  summaries: { label: '资料精读', color: '#679bea' },
  navigation: { label: 'Wiki 导航', color: '#9eaec6' },
  source: { label: '原始资料', color: '#efbf56' }
};
export type GraphNode = {
  id: string;
  title: string;
  group: string;
  degree: number;
  page?: Page;
  source?: Source;
};
export type GraphEdge = { from: string; to: string };
export type GraphModel = { nodes: GraphNode[]; edges: GraphEdge[]; unresolved: number };

// Only resolve links that identify exactly one existing page.
export function graphData(pages: Page[]) {
  const aliases = new Map<string, Page[]>();
  for (const p of pages)
    for (const alias of new Set([
      p.path.slice(0, -3),
      p.path.slice(5, -3),
      p.path.split('/').pop()!.slice(0, -3)
    ]))
      aliases.set(alias, [...(aliases.get(alias) || []), p]);
  const edges: GraphEdge[] = [];
  let unresolved = 0;
  for (const p of pages)
    for (const link of new Set(p.links)) {
      const target = link.split('|')[0].split('#')[0].trim().replace(/\.md$/, '');
      if (/^(raw|sources)\//.test(target)) continue;
      const matches = aliases.get(target) || [];
      if (matches.length === 1) edges.push({ from: p.path, to: matches[0].path });
      else unresolved++;
    }
  const connected = new Set(edges.flatMap((e) => [e.from, e.to]));
  return { edges, unresolved, isolated: pages.filter((p) => !connected.has(p.path)) };
}

export function buildGraph(pages: Page[], sources: Source[], includeSources: boolean): GraphModel {
  const wiki = graphData(pages);
  const nodes: GraphNode[] = pages.map((p) => ({
    id: p.path,
    title: p.title,
    group: graphPalette[p.path.split('/')[1]] ? p.path.split('/')[1] : 'navigation',
    degree: 0,
    page: p
  }));
  const edges = [...wiki.edges];
  if (includeSources) {
    const known = new Set(sources.map((s) => s.path));
    nodes.push(
      ...sources.map((s) => ({ id: s.path, title: s.name, group: 'source', degree: 0, source: s }))
    );
    for (const p of pages)
      for (const raw of p.links) {
        const target = raw.split('|')[0].split('#')[0].trim();
        if (known.has(target)) edges.push({ from: p.path, to: target });
      }
  }
  // Reciprocal links share one visible edge and one spring. Self-links are not branches.
  const unique = new Map<string, GraphEdge>();
  for (const e of edges) if (e.from !== e.to) unique.set(JSON.stringify([e.from, e.to].sort()), e);
  const linked = [...unique.values()],
    byId = new Map(nodes.map((n) => [n.id, n]));
  for (const e of linked) {
    byId.get(e.from)!.degree++;
    byId.get(e.to)!.degree++;
  }
  return { nodes, edges: linked, unresolved: wiki.unresolved };
}

export function visibleGraph(model: GraphModel, showIsolated: boolean, limit = 180): GraphModel {
  const nodes = model.nodes
    .filter((n) => showIsolated || n.degree > 0)
    .sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id))
    .slice(0, limit);
  const ids = new Set(nodes.map((n) => n.id));
  return {
    nodes,
    edges: model.edges.filter((e) => ids.has(e.from) && ids.has(e.to)),
    unresolved: model.unresolved
  };
}
