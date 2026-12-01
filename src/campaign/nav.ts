// A* path finding on the world navigation grid.
import { WORLD } from '../core/assets';

export const T = { WATER: 0, PLAIN: 1, FOREST: 2, HILLS: 3, MOUNT: 4, DESERT: 5, STEPPE: 6, SNOW: 7, ROAD: 8, RIVER: 9 } as const;
const COST = [Infinity, 1.0, 1.45, 1.55, Infinity, 1.25, 1.0, 1.45, 0.72, 2.2];
export const SPEED_MUL = [0, 1.0, 0.72, 0.68, 0, 0.82, 1.0, 0.7, 1.28, 0.55];

let grid: Uint8Array;
let W = 0, H = 0, CELL = 10;

export function initNav(): void {
  const n = WORLD.nav;
  W = n.w;
  H = n.h;
  CELL = n.cell;
  grid = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) grid[i] = n.data.charCodeAt(i) - 48;
}

export const terrainAt = (x: number, y: number): number => {
  const cx = Math.max(0, Math.min(W - 1, Math.floor(x / CELL)));
  const cy = Math.max(0, Math.min(H - 1, Math.floor(y / CELL)));
  return grid[cy * W + cx];
};
export const passable = (x: number, y: number): boolean => COST[terrainAt(x, y)] !== Infinity;

/** Find closest passable cell centre to a point. */
export function nearestPassable(x: number, y: number): [number, number] {
  if (passable(x, y)) return [x, y];
  for (let r = 1; r < 40; r++) {
    for (let a = 0; a < 16; a++) {
      const px = x + Math.cos((a / 16) * Math.PI * 2) * r * CELL;
      const py = y + Math.sin((a / 16) * Math.PI * 2) * r * CELL;
      if (passable(px, py)) return [px, py];
    }
  }
  return [x, y];
}

class Heap {
  private a: number[] = [];
  private p: number[] = [];
  get size(): number {
    return this.a.length;
  }
  push(v: number, pri: number): void {
    const a = this.a, p = this.p;
    a.push(v);
    p.push(pri);
    let i = a.length - 1;
    while (i > 0) {
      const j = (i - 1) >> 1;
      if (p[j] <= p[i]) break;
      [a[i], a[j]] = [a[j], a[i]];
      [p[i], p[j]] = [p[j], p[i]];
      i = j;
    }
  }
  pop(): number {
    const a = this.a, p = this.p;
    const top = a[0];
    const lv = a.pop()!, lp = p.pop()!;
    if (a.length) {
      a[0] = lv;
      p[0] = lp;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < a.length && p[l] < p[m]) m = l;
        if (r < a.length && p[r] < p[m]) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]];
        [p[i], p[m]] = [p[m], p[i]];
        i = m;
      }
    }
    return top;
  }
}

const gScore = new Float32Array(400 * 400);
const came = new Int32Array(400 * 400);
const stamp = new Uint32Array(400 * 400);
const closed = new Uint32Array(400 * 400);
let gen = 1;

/** Returns world-space waypoints (excluding start) or null. */
export function findPath(sx: number, sy: number, tx: number, ty: number, maxNodes = 50000): [number, number][] | null {
  [tx, ty] = nearestPassable(tx, ty);
  const s = Math.floor(sy / CELL) * W + Math.floor(sx / CELL);
  const t = Math.floor(ty / CELL) * W + Math.floor(tx / CELL);
  if (s === t) return [[tx, ty]];
  gen++;
  const heap = new Heap();
  stamp[s] = gen;
  gScore[s] = 0;
  came[s] = -1;
  heap.push(s, 0);
  const txc = t % W, tyc = Math.floor(t / W);
  let n = 0;
  const DX = [1, -1, 0, 0, 1, 1, -1, -1], DY = [0, 0, 1, -1, 1, -1, 1, -1];
  while (heap.size && n < maxNodes) {
    const c = heap.pop();
    if (closed[c] === gen) continue;
    closed[c] = gen;
    n++;
    if (c === t) break;
    const cx = c % W, cy = (c / W) | 0;
    const gc = gScore[c];
    for (let k = 0; k < 8; k++) {
      const nx = cx + DX[k], ny = cy + DY[k];
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const ni = ny * W + nx;
      const cost = COST[grid[ni]];
      if (cost === Infinity) continue;
      if (k >= 4 && (COST[grid[cy * W + nx]] === Infinity || COST[grid[ny * W + cx]] === Infinity)) continue;
      const ng = gc + cost * (k >= 4 ? 1.4142 : 1);
      if (stamp[ni] !== gen || ng < gScore[ni]) {
        stamp[ni] = gen;
        gScore[ni] = ng;
        came[ni] = c;
        heap.push(ni, ng + Math.hypot(txc - nx, tyc - ny) * 1.05);
      }
    }
  }
  if (stamp[t] !== gen) return null;
  const cells: number[] = [];
  for (let c = t; c !== -1 && c !== s; c = came[c]) cells.push(c);
  cells.reverse();
  // string pulling: keep only cells where direction changes, then smooth
  const pts: [number, number][] = cells.map((c) => [(c % W) * CELL + CELL / 2, Math.floor(c / W) * CELL + CELL / 2]);
  const out: [number, number][] = [];
  let anchor: [number, number] = [sx, sy];
  for (let i = 0; i < pts.length; i++) {
    const next = pts[i + 1];
    if (!next) break;
    if (!lineClear(anchor[0], anchor[1], next[0], next[1])) {
      out.push(pts[i]);
      anchor = pts[i];
    }
  }
  out.push([tx, ty]);
  return out;
}

/** True if straight segment stays on cells with cost <= max of endpoints (no obstacles, no slow terrain shortcut). */
function lineClear(ax: number, ay: number, bx: number, by: number): boolean {
  const d = Math.hypot(bx - ax, by - ay);
  const steps = Math.ceil(d / (CELL * 0.5));
  const c0 = COST[terrainAt(ax, ay)];
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const c = COST[terrainAt(ax + (bx - ax) * t, ay + (by - ay) * t)];
    if (c === Infinity || c > Math.max(c0, 1.0) + 0.05) return false;
  }
  return true;
}
