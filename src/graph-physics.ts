import type { GraphModel, GraphNode } from './graph-model';
export type Particle = GraphNode & {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  phase: number;
  fx?: number;
  fy?: number;
  cx: number;
  cy: number;
};
export type Camera = { x: number; y: number; k: number };
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
function seed(id: string) {
  let v = 2166136261;
  for (const c of id) v = Math.imul(v ^ c.charCodeAt(0), 16777619);
  return (v >>> 0) / 4294967296;
}
export function zoomAt(camera: Camera, factor: number, point: { x: number; y: number }): Camera {
  const k = clamp(camera.k * factor, 0.15, 4);
  return {
    k,
    x: point.x - ((point.x - camera.x) * k) / camera.k,
    y: point.y - ((point.y - camera.y) * k) / camera.k
  };
}
export function fitCamera(
  nodes: { x: number; y: number }[],
  width: number,
  height: number
): Camera {
  if (!nodes.length) return { x: width / 2, y: height / 2, k: 1 };
  const minX = Math.min(...nodes.map((n) => n.x)),
    maxX = Math.max(...nodes.map((n) => n.x)),
    minY = Math.min(...nodes.map((n) => n.y)),
    maxY = Math.max(...nodes.map((n) => n.y));
  const k = clamp(
    Math.min(
      Math.max(100, width - 150) / Math.max(260, maxX - minX),
      Math.max(100, height - 170) / Math.max(220, maxY - minY)
    ),
    0.15,
    1.45
  );
  return { k, x: width / 2 - ((minX + maxX) / 2) * k, y: height / 2 - ((minY + maxY) / 2) * k };
}
/** Small, bounded spring simulation; coordinates are view state, never document data. */
export class LivingGraph {
  nodes: Particle[];
  byId: Map<string, Particle>;
  springs: { a: Particle; b: Particle }[];
  time = 0;
  constructor(
    model: GraphModel,
    public cluster: boolean
  ) {
    const groups = [...new Set(model.nodes.map((n) => n.group))];
    this.nodes = model.nodes.map((n, i) => {
      const phase = seed(n.id) * Math.PI * 2,
        angle = i * 2.3999632297,
        r = 20 + Math.sqrt(i) * 27,
        g = groups.indexOf(n.group),
        ga = (g / groups.length) * Math.PI * 2;
      const cx = groups.length > 1 ? Math.cos(ga) * 190 : 0,
        cy = groups.length > 1 ? Math.sin(ga) * 155 : 0;
      return {
        ...n,
        x: Math.cos(angle) * r,
        y: Math.sin(angle) * r,
        vx: 0,
        vy: 0,
        radius: 6 + Math.min(9, Math.sqrt(n.degree) * 1.8),
        phase,
        cx,
        cy
      };
    });
    this.byId = new Map(this.nodes.map((n) => [n.id, n]));
    this.springs = model.edges.flatMap((e) => {
      const a = this.byId.get(e.from),
        b = this.byId.get(e.to);
      return a && b && a !== b ? [{ a, b }] : [];
    });
  }
  step(living = true) {
    this.time += 1 / 60;
    for (let i = 0; i < this.nodes.length; i++)
      for (let j = i + 1; j < this.nodes.length; j++) {
        const a = this.nodes[i],
          b = this.nodes[j];
        let dx = b.x - a.x,
          dy = b.y - a.y;
        if (Math.abs(dx) + Math.abs(dy) < 0.01) {
          dx = 0.1;
          dy = 0.1;
        }
        const d = Math.sqrt(dx * dx + dy * dy),
          minimum = a.radius + b.radius + 22;
        const force = Math.min(3, 650 / (d * d + 60)) + (d < minimum ? (minimum - d) * 0.06 : 0);
        const fx = (dx / d) * force,
          fy = (dy / d) * force;
        a.vx -= fx;
        a.vy -= fy;
        b.vx += fx;
        b.vy += fy;
      }
    for (const { a, b } of this.springs) {
      const dx = b.x - a.x,
        dy = b.y - a.y,
        d = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const desired = 95 + (this.cluster && a.group !== b.group ? 100 : 0),
        force = (d - desired) * 0.008;
      a.vx += (dx / d) * force;
      a.vy += (dy / d) * force;
      b.vx -= (dx / d) * force;
      b.vy -= (dy / d) * force;
    }
    for (const n of this.nodes) {
      if (n.fx !== undefined && n.fy !== undefined) {
        n.x = n.fx;
        n.y = n.fy;
        n.vx = 0;
        n.vy = 0;
        continue;
      }
      n.vx += ((this.cluster ? n.cx : 0) - n.x) * (this.cluster ? 0.006 : 0.0015);
      n.vy += ((this.cluster ? n.cy : 0) - n.y) * (this.cluster ? 0.006 : 0.0015);
      if (living) {
        n.vx += Math.sin(this.time * 0.65 + n.phase) * 0.065;
        n.vy += Math.cos(this.time * 0.55 + n.phase) * 0.065;
      }
      n.vx = clamp(n.vx * 0.82, -7, 7);
      n.vy = clamp(n.vy * 0.82, -7, 7);
      n.x += n.vx;
      n.y += n.vy;
    }
  }
  settle() {
    for (let i = 0; i < 200; i++) this.step(false);
  }
}
