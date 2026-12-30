import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGraph, graphData, visibleGraph } from '../src/graph-model';
import { LivingGraph, zoomAt, fitCamera } from '../src/graph-physics';
import type { Page } from '../src/shared';
const page = (path: string, links: string[] = []): Page => ({
  path,
  links,
  title: path,
  content: '',
  hash: '',
  updated: 0
});

test('graph does not turn ambiguous titles, source links or missing targets into confirmed edges', () => {
  const a = page('wiki/concepts/入口.md', [
    '同名',
    'concepts/同名',
    'sources/资料.md',
    '不存在',
    'concepts/同名'
  ]);
  const b = page('wiki/concepts/同名.md'),
    c = page('wiki/entities/同名.md');
  const graph = graphData([a, b, c]);
  assert.deepEqual(graph.edges, [{ from: a.path, to: b.path }]);
  assert.equal(graph.unresolved, 2);
  assert.deepEqual(graph.isolated, [c]);
});

test('graph resolves full paths, file extensions and anchors without creating synthetic nodes', () => {
  const a = page('wiki/index.md', ['wiki/concepts/知识.md#来源']),
    b = page('wiki/concepts/知识.md', ['index']);
  assert.deepEqual(graphData([a, b]), {
    edges: [
      { from: a.path, to: b.path },
      { from: b.path, to: a.path }
    ],
    unresolved: 0,
    isolated: []
  });
});

test('living graph combines reciprocal links and only connects real source paths', () => {
  const pages = [
    page('wiki/index.md', ['concepts/知识', 'sources/资料.txt', 'sources/失效.txt']),
    page('wiki/concepts/知识.md', ['index', 'concepts/知识']),
    page('wiki/entities/孤立.md')
  ];
  const sources = [{ path: 'sources/资料.txt', name: '资料.txt', size: 12 }];
  const graph = buildGraph(pages, sources, true);
  assert.equal(graph.nodes.length, 4);
  assert.equal(graph.edges.length, 2);
  assert.equal(graph.nodes[0].degree, 2);
  assert.equal(visibleGraph(graph, false).nodes.length, 3);
  const capped = visibleGraph(graph, true, 2);
  assert.equal(capped.nodes.length, 2);
  assert.ok(
    capped.edges.every(
      (e) => capped.nodes.some((n) => n.id === e.from) && capped.nodes.some((n) => n.id === e.to)
    )
  );
});

test('simulation stays finite, respects dragged pin and moves neighboring nodes without editing documents', () => {
  const model = buildGraph(
    [page('wiki/index.md', ['concepts/知识']), page('wiki/concepts/知识.md', ['index'])],
    [],
    false
  );
  const snapshot = JSON.stringify(model),
    sim = new LivingGraph(model, false);
  sim.settle();
  const [a, b] = sim.nodes,
    old = { x: b.x, y: b.y };
  a.fx = a.x + 200;
  a.fy = a.y + 80;
  for (let i = 0; i < 120; i++) sim.step();
  assert.equal(a.x, a.fx);
  assert.equal(a.y, a.fy);
  assert.ok(Math.hypot(b.x - old.x, b.y - old.y) > 20);
  a.fx = undefined;
  a.fy = undefined;
  for (let i = 0; i < 1200; i++) sim.step();
  assert.ok(
    sim.nodes.every(
      (n) =>
        Number.isFinite(n.x) && Number.isFinite(n.y) && Math.abs(n.x) < 2000 && Math.abs(n.y) < 2000
    )
  );
  assert.equal(JSON.stringify(model), snapshot);
});

test('zoom anchors cursor position and fit includes nodes at ordinary viewport sizes', () => {
  const before = { x: 100, y: 80, k: 1.2 },
    point = { x: 340, y: 260 },
    after = zoomAt(before, 1.5, point);
  assert.ok(Math.abs((point.x - before.x) / before.k - (point.x - after.x) / after.k) < 1e-9);
  assert.ok(Math.abs((point.y - before.y) / before.k - (point.y - after.y) / after.k) < 1e-9);
  const nodes = [
      { x: -200, y: -180 },
      { x: 300, y: 250 }
    ],
    c = fitCamera(nodes, 800, 500);
  assert.ok(
    nodes.every(
      (n) =>
        n.x * c.k + c.x > 0 && n.x * c.k + c.x < 800 && n.y * c.k + c.y > 0 && n.y * c.k + c.y < 500
    )
  );
  assert.equal(zoomAt(before, 100, point).k, 4);
});
