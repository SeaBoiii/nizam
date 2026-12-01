// Procedural battlefield ground painting (canvas) + prop placement.
import { Noise2, Rng, clamp } from '../core/util';
import { propNames } from '../core/assets';

export const FY = Math.SQRT1_2; // ground y foreshortening (45° camera)
export const FZ = Math.SQRT1_2; // height projection

export type BattleBiome = 'grass' | 'forest' | 'hills' | 'steppe' | 'desert' | 'snow';

export interface Hill {
  x: number;
  y: number;
  r: number;
  h: number;
}

export interface PropPlacement {
  name: string;
  x: number;
  y: number;
  scale: number;
  flip: boolean;
}

export interface Field {
  W: number;
  H: number;
  biome: BattleBiome;
  canvas: HTMLCanvasElement;
  detail: HTMLCanvasElement;
  props: PropPlacement[];
  hills: Hill[];
  height: (x: number, y: number) => number;
  pxPerM: number;
}

interface Palette {
  base: string;
  vars: string[];
  dirt: string;
  tuft: string[];
  light: string;
  shadow: string;
  flowers?: string[];
}

const PAL: Record<BattleBiome, Palette> = {
  grass: { base: '#5d7a33', vars: ['#6b8a3a', '#4f6b2b', '#7a8f3e', '#566f2e', '#83904a'], dirt: '#7d6644', tuft: ['#3f5a22', '#78963f', '#8aa04a'], light: 'rgba(255,245,200,0.16)', shadow: 'rgba(20,30,10,0.28)', flowers: ['#e8e1c0', '#d9b84a', '#b04a5a', '#9a7fd0'] },
  forest: { base: '#45602a', vars: ['#4f6b2f', '#3b5224', '#5a7333', '#3f5527'], dirt: '#5f4c33', tuft: ['#30461b', '#5a7a30', '#6b7f37'], light: 'rgba(255,240,190,0.12)', shadow: 'rgba(10,20,5,0.32)', flowers: ['#d8d0b0'] },
  hills: { base: '#6a7a3c', vars: ['#76853f', '#5c6b33', '#857f4a', '#6e7540'], dirt: '#857055', tuft: ['#4a5a28', '#8a9a4c'], light: 'rgba(255,245,200,0.2)', shadow: 'rgba(30,30,10,0.34)', flowers: ['#e0d8b8', '#c9a840'] },
  steppe: { base: '#9c9653', vars: ['#a9a05a', '#8e8a4b', '#b3a866', '#8b8f4f', '#a59358'], dirt: '#97805a', tuft: ['#7d7a3c', '#c1b46e', '#6e7036'], light: 'rgba(255,250,210,0.18)', shadow: 'rgba(40,35,10,0.26)' },
  desert: { base: '#cfac74', vars: ['#d8b67e', '#c29f68', '#dcbf8c', '#be9a62'], dirt: '#b18a58', tuft: ['#a88a55', '#8a8a4a'], light: 'rgba(255,250,225,0.22)', shadow: 'rgba(90,55,20,0.25)' },
  snow: { base: '#e4e8ee', vars: ['#f2f4f7', '#d6dce5', '#e9ecf1', '#cfd6e0'], dirt: '#9a9590', tuft: ['#b8c2cc', '#8f9a86'], light: 'rgba(255,255,255,0.25)', shadow: 'rgba(60,80,120,0.22)' },
};

export function navToBiome(t: number): BattleBiome {
  return (['grass', 'grass', 'forest', 'hills', 'hills', 'desert', 'steppe', 'snow', 'grass', 'grass'] as BattleBiome[])[t] ?? 'grass';
}

export function generateField(biome: BattleBiome, seed: number, siege: { wallY: number } | null, W = 320, H = 220): Field {
  const rng = new Rng(seed);
  const noise = new Noise2(seed);
  const P = PAL[biome];
  const ppm = 6;
  const cw = Math.round(W * ppm), ch = Math.round(H * FY * ppm);
  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  const g = c.getContext('2d')!;
  const sx = (x: number) => x * ppm;
  const sy = (y: number) => y * FY * ppm;

  // hills
  const hills: Hill[] = [];
  const nh = biome === 'hills' ? 4 : biome === 'snow' || biome === 'steppe' ? 2 : biome === 'desert' ? 3 : 2;
  for (let i = 0; i < nh; i++) {
    const side = rng.chance(0.5) ? 1 : -1;
    hills.push({
      x: W / 2 + side * rng.range(30, W * 0.42),
      y: rng.range(H * 0.2, H * 0.8),
      r: rng.range(28, 55),
      h: rng.range(3, biome === 'hills' ? 11 : 7),
    });
  }
  const height = (x: number, y: number): number => {
    let h = 0;
    for (const hl of hills) {
      const d2 = ((x - hl.x) ** 2 + (y - hl.y) ** 2) / (hl.r * hl.r);
      if (d2 < 4) h += hl.h * Math.exp(-d2 * 1.6);
    }
    return h + noise.fbm(x / 60, y / 60, 2) * 1.2;
  };

  // base
  g.fillStyle = P.base;
  g.fillRect(0, 0, cw, ch);
  // large colour variation blobs
  for (let i = 0; i < 260; i++) {
    const x = rng.range(-20, W + 20), y = rng.range(-20, H + 20), r = rng.range(6, 34);
    const col = rng.pick(P.vars);
    const grd = g.createRadialGradient(sx(x), sy(y), 0, sx(x), sy(y), r * ppm);
    grd.addColorStop(0, col + 'aa');
    grd.addColorStop(1, col + '00');
    g.fillStyle = grd;
    g.save();
    g.translate(sx(x), sy(y));
    g.scale(1, FY);
    g.translate(-sx(x), -sy(y));
    g.fillRect(sx(x) - r * ppm, sy(y) - r * ppm, r * ppm * 2, r * ppm * 2);
    g.restore();
  }
  // per-pixel-ish noise mottling (coarse)
  const step = 4;
  for (let y = 0; y < ch; y += step) {
    for (let x = 0; x < cw; x += step) {
      const n = noise.fbm(x / 70, y / 70, 3);
      if (Math.abs(n) < 0.12) continue;
      g.fillStyle = n > 0 ? `rgba(255,250,220,${Math.min(0.08, n * 0.12)})` : `rgba(0,0,0,${Math.min(0.09, -n * 0.12)})`;
      g.fillRect(x, y, step, step);
    }
  }
  // dirt road
  if (biome !== 'snow' || rng.chance(0.5)) {
    const pts: [number, number][] = [];
    const vertical = rng.chance(0.55);
    let x = vertical ? rng.range(W * 0.2, W * 0.8) : -10, y = vertical ? -10 : rng.range(H * 0.25, H * 0.75);
    for (let i = 0; i < 40; i++) {
      pts.push([x, y]);
      if (vertical) {
        y += H / 34;
        x += noise.noise(i * 0.25, 3) * 8;
      } else {
        x += W / 34;
        y += noise.noise(i * 0.25, 7) * 6;
      }
    }
    for (const [wid, a] of [[7, 0.18], [5, 0.3], [3.6, 0.45]] as [number, number][]) {
      g.strokeStyle = hexA(P.dirt, a);
      g.lineWidth = wid * ppm;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.beginPath();
      pts.forEach(([px, py], i) => (i ? g.lineTo(sx(px), sy(py)) : g.moveTo(sx(px), sy(py))));
      g.stroke();
    }
    // wheel ruts
    g.strokeStyle = 'rgba(60,45,30,0.18)';
    g.lineWidth = 0.35 * ppm;
    for (const off of [-0.9, 0.9]) {
      g.beginPath();
      pts.forEach(([px, py], i) => {
        const X = sx(px + (vertical ? off : 0)), Y = sy(py + (vertical ? 0 : off));
        if (i) g.lineTo(X, Y);
        else g.moveTo(X, Y);
      });
      g.stroke();
    }
  }
  // dirt / sand patches
  for (let i = 0; i < 26; i++) {
    const x = rng.range(0, W), y = rng.range(0, H), r = rng.range(2, 9);
    const grd = g.createRadialGradient(sx(x), sy(y), 0, sx(x), sy(y), r * ppm);
    grd.addColorStop(0, hexA(P.dirt, 0.45));
    grd.addColorStop(1, hexA(P.dirt, 0));
    g.fillStyle = grd;
    g.fillRect(sx(x) - r * ppm, sy(y) - r * ppm, r * ppm * 2, r * ppm * 2);
  }
  // desert dunes ripple
  if (biome === 'desert') {
    g.strokeStyle = 'rgba(120,80,40,0.07)';
    g.lineWidth = 2;
    for (let i = 0; i < 260; i++) {
      const x = rng.range(0, W), y = rng.range(0, H), L = rng.range(4, 14);
      g.beginPath();
      g.moveTo(sx(x), sy(y));
      g.quadraticCurveTo(sx(x + L / 2), sy(y - 1), sx(x + L), sy(y));
      g.stroke();
    }
  }
  // hill shading: lit from north-west
  const shadeStep = 2; // metres
  const img = g.getImageData(0, 0, cw, ch);
  const d = img.data;
  for (let py = 0; py < ch; py += 3) {
    for (let px = 0; px < cw; px += 3) {
      const wx = px / ppm, wy = py / ppm / FY;
      const hx = height(wx + shadeStep, wy) - height(wx - shadeStep, wy);
      const hy = height(wx, wy + shadeStep) - height(wx, wy - shadeStep);
      const lum = clamp(-(hx * 0.7 + hy * 0.7) * 0.11, -0.35, 0.3);
      if (Math.abs(lum) < 0.01) continue;
      for (let oy = 0; oy < 3 && py + oy < ch; oy++)
        for (let ox = 0; ox < 3 && px + ox < cw; ox++) {
          const i = ((py + oy) * cw + px + ox) * 4;
          if (lum > 0) {
            d[i] += (255 - d[i]) * lum * 0.6;
            d[i + 1] += (250 - d[i + 1]) * lum * 0.6;
            d[i + 2] += (210 - d[i + 2]) * lum * 0.5;
          } else {
            d[i] *= 1 + lum;
            d[i + 1] *= 1 + lum;
            d[i + 2] *= 1 + lum * 0.7;
          }
        }
    }
  }
  g.putImageData(img, 0, 0);
  // grass tufts / detail strokes
  const tufts = biome === 'desert' ? 900 : biome === 'snow' ? 700 : 5200;
  for (let i = 0; i < tufts; i++) {
    const x = rng.range(0, W), y = rng.range(0, H);
    g.strokeStyle = hexA(rng.pick(P.tuft), rng.range(0.25, 0.6));
    g.lineWidth = 1;
    const n = rng.int(2, 4);
    for (let k = 0; k < n; k++) {
      g.beginPath();
      g.moveTo(sx(x), sy(y));
      g.lineTo(sx(x + rng.range(-0.35, 0.35)), sy(y) - rng.range(1.5, 4));
      g.stroke();
    }
  }
  if (P.flowers) {
    for (let i = 0; i < 700; i++) {
      const x = rng.range(0, W), y = rng.range(0, H);
      if (noise.fbm(x / 30, y / 30, 2) < 0.15) continue;
      g.fillStyle = rng.pick(P.flowers);
      g.fillRect(sx(x), sy(y), 1.6, 1.6);
    }
  }
  // pebbles
  for (let i = 0; i < 300; i++) {
    const x = rng.range(0, W), y = rng.range(0, H);
    g.fillStyle = `rgba(${biome === 'snow' ? '90,95,105' : '110,100,85'},${rng.range(0.3, 0.6)})`;
    g.beginPath();
    g.ellipse(sx(x), sy(y), rng.range(0.6, 1.6), rng.range(0.4, 1), 0, 0, Math.PI * 2);
    g.fill();
  }
  // siege: paved courtyard behind the wall
  if (siege) {
    const wy = siege.wallY;
    g.fillStyle = 'rgba(120,112,98,0.92)';
    g.fillRect(0, 0, cw, sy(wy - 1));
    for (let y = 0; y < wy - 1; y += 1.2) {
      for (let x = (y * 7) % 2.4; x < W; x += 2.4) {
        const v = rng.int(105, 160);
        g.fillStyle = `rgba(${v},${v - 8},${v - 22},0.55)`;
        g.fillRect(sx(x), sy(y), 2.2 * ppm, 1.05 * ppm * FY);
      }
    }
    // moat-ish dirt band
    const grd = g.createLinearGradient(0, sy(wy), 0, sy(wy + 14));
    grd.addColorStop(0, 'rgba(70,55,40,0.6)');
    grd.addColorStop(1, 'rgba(70,55,40,0)');
    g.fillStyle = grd;
    g.fillRect(0, sy(wy), cw, sy(14));
  }
  // vignette edges
  const vg = g.createRadialGradient(cw / 2, ch / 2, Math.min(cw, ch) * 0.45, cw / 2, ch / 2, Math.max(cw, ch) * 0.75);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,0.35)');
  g.fillStyle = vg;
  g.fillRect(0, 0, cw, ch);

  // ---------------- detail tile
  const dt = document.createElement('canvas');
  dt.width = dt.height = 256;
  const dg = dt.getContext('2d')!;
  const r2 = new Rng(seed + 9);
  const tc = biome === 'snow' ? [150, 160, 175] : biome === 'desert' ? [120, 90, 50] : [30, 45, 15];
  for (let i = 0; i < 2600; i++) {
    const x = r2.range(0, 256), y = r2.range(0, 256);
    const light = r2.chance(0.4);
    dg.strokeStyle = light ? `rgba(255,250,210,${r2.range(0.15, 0.35)})` : `rgba(${tc[0]},${tc[1]},${tc[2]},${r2.range(0.2, 0.5)})`;
    dg.beginPath();
    dg.moveTo(x, y);
    dg.lineTo(x + r2.range(-1.5, 1.5), y - r2.range(2, 6));
    dg.stroke();
  }

  // ---------------- props
  const props: PropPlacement[] = [];
  const treeKinds = biome === 'desert' ? ['palm', 'palm2', 'deadtree'] : biome === 'snow' ? ['pine', 'deadtree'] : biome === 'steppe' ? ['oak2', 'deadtree'] : biome === 'forest' ? ['pine', 'oak', 'oak2'] : ['oak', 'oak2', 'pine'];
  const treeFrames = treeKinds.flatMap((k) => propNames(k));
  const rockFrames = ['rock', 'rock2', 'rock3'].flatMap((k) => propNames(k));
  const bushFrames = propNames('bush');
  const density = biome === 'forest' ? 2.2 : biome === 'desert' || biome === 'steppe' ? 0.45 : biome === 'snow' ? 1 : 1;
  const inPlay = (x: number, y: number) => x > 36 && x < W - 36 && y > 24 && y < H - 24;
  // clusters near edges
  const nClusters = Math.round(10 * density);
  for (let i = 0; i < nClusters; i++) {
    const edge = rng.int(0, 3);
    const cx = edge === 0 ? rng.range(0, 30) : edge === 1 ? rng.range(W - 30, W) : rng.range(0, W);
    const cy = edge === 2 ? rng.range(0, 20) : edge === 3 ? rng.range(H - 18, H) : rng.range(0, H);
    const n = rng.int(3, 9);
    for (let k = 0; k < n; k++) {
      const x = cx + rng.range(-12, 12), y = cy + rng.range(-10, 10);
      if (siege && y < siege.wallY + 4) continue;
      if (treeFrames.length) props.push({ name: rng.pick(treeFrames), x, y, scale: rng.range(0.8, 1.2), flip: rng.chance(0.5) });
    }
  }
  // a couple of mid-field groves on the flanks
  for (let i = 0; i < Math.round(2 * density); i++) {
    const cx = rng.chance(0.5) ? rng.range(20, 70) : rng.range(W - 70, W - 20), cy = rng.range(H * 0.35, H * 0.65);
    for (let k = 0; k < rng.int(3, 6); k++) {
      const x = cx + rng.range(-9, 9), y = cy + rng.range(-7, 7);
      if (siege && y < siege.wallY + 4) continue;
      if (treeFrames.length) props.push({ name: rng.pick(treeFrames), x, y, scale: rng.range(0.85, 1.15), flip: rng.chance(0.5) });
    }
  }
  for (let i = 0; i < 26; i++) {
    const x = rng.range(4, W - 4), y = rng.range(4, H - 4);
    if (siege && y < siege.wallY + 4) continue;
    const f = rng.chance(0.55) ? bushFrames : rockFrames;
    if (!f.length) continue;
    if (inPlay(x, y) && rng.chance(0.6)) continue;
    props.push({ name: rng.pick(f), x, y, scale: rng.range(0.7, 1.15), flip: rng.chance(0.5) });
  }
  if (siege) {
    const houses = [...propNames('house'), ...propNames('hut')];
    for (let i = 0; i < 9; i++) {
      const x = rng.range(10, W - 10), y = rng.range(6, siege.wallY - 22);
      if (Math.abs(x - W / 2) < 40) continue;
      if (houses.length) props.push({ name: rng.pick(houses), x, y, scale: rng.range(0.9, 1.1), flip: rng.chance(0.5) });
    }
  }
  return { W, H, biome, canvas: c, detail: dt, props, hills, height, pxPerM: ppm };
}

function hexA(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/** Draws a castle wall (front face + top + crenellations + towers) into a canvas, in projected space. */
export function drawWall(W: number, wallY: number, breaches: [number, number][], height: number, ppm: number): { canvas: HTMLCanvasElement; top: number } {
  const hpx = height * FZ * ppm;
  const thick = 3.2;
  const topY = (wallY - thick / 2) * FY * ppm - hpx - 12;
  const c = document.createElement('canvas');
  c.width = Math.round(W * ppm);
  c.height = Math.round(thick * FY * ppm + hpx + 40);
  const g = c.getContext('2d')!;
  const rng = new Rng(77);
  const baseY = (y: number) => y * FY * ppm - topY;
  const isOpen = (x: number) => breaches.some(([a, b]) => x > a && x < b);
  const segs: [number, number][] = [];
  let start = 0;
  const sorted = [...breaches].sort((a, b) => a[0] - b[0]);
  for (const [a, b] of sorted) {
    segs.push([start, a]);
    start = b;
  }
  segs.push([start, W]);
  for (const [a, b] of segs) {
    if (b - a < 0.5) continue;
    const x0 = a * ppm, x1 = b * ppm;
    const frontTop = baseY(wallY + thick / 2) - hpx, frontBot = baseY(wallY + thick / 2);
    const backTop = baseY(wallY - thick / 2) - hpx;
    // top walkway
    g.fillStyle = '#8f8676';
    g.fillRect(x0, backTop, x1 - x0, frontTop - backTop);
    // front face
    const grd = g.createLinearGradient(0, frontTop, 0, frontBot);
    grd.addColorStop(0, '#a39a88');
    grd.addColorStop(1, '#6f665a');
    g.fillStyle = grd;
    g.fillRect(x0, frontTop, x1 - x0, frontBot - frontTop);
    // stone courses
    g.strokeStyle = 'rgba(40,34,28,0.35)';
    g.lineWidth = 1;
    const course = 0.75 * FZ * ppm;
    let row = 0;
    for (let y = frontTop + course; y < frontBot; y += course, row++) {
      g.beginPath();
      g.moveTo(x0, y);
      g.lineTo(x1, y);
      g.stroke();
      for (let x = x0 + ((row % 2) * 0.8 * ppm); x < x1; x += 1.6 * ppm) {
        g.beginPath();
        g.moveTo(x, y - course);
        g.lineTo(x, y);
        g.stroke();
      }
    }
    // stains
    for (let i = 0; i < (x1 - x0) / 6; i++) {
      g.fillStyle = `rgba(30,40,20,${rng.range(0.03, 0.1)})`;
      g.fillRect(x0 + rng.range(0, x1 - x0), frontTop + rng.range(0, frontBot - frontTop), rng.range(3, 12), rng.range(4, 18));
    }
    // crenellations on the front edge
    const cw = 1.1 * ppm, cg = 0.9 * ppm, chh = 1.0 * FZ * ppm;
    for (let x = x0 + 2; x + cw < x1 - 2; x += cw + cg) {
      g.fillStyle = '#b0a794';
      g.fillRect(x, frontTop - chh, cw, chh);
      g.fillStyle = 'rgba(0,0,0,0.25)';
      g.fillRect(x + cw - 2, frontTop - chh, 2, chh);
    }
    // inner parapet line
    g.fillStyle = '#7b7365';
    g.fillRect(x0, backTop - 2, x1 - x0, 3);
    // edge shadows at breaches (rubble)
    for (const ex of [x0, x1]) {
      if (ex <= 0 || ex >= W * ppm) continue;
      for (let i = 0; i < 14; i++) {
        g.fillStyle = `rgb(${rng.int(100, 150)},${rng.int(94, 140)},${rng.int(84, 120)})`;
        const rx = ex + (ex === x0 ? -rng.range(0, 3.5 * ppm) : rng.range(0, 3.5 * ppm));
        g.beginPath();
        g.ellipse(rx, frontBot - rng.range(0, 6), rng.range(2, 6), rng.range(1.5, 4), 0, 0, Math.PI * 2);
        g.fill();
      }
    }
  }
  // towers every ~50m on solid parts
  for (let x = 25; x < W; x += 50) {
    if (isOpen(x) || isOpen(x - 5) || isOpen(x + 5)) continue;
    const tw = 7 * ppm, th = hpx * 1.35;
    const tx = x * ppm - tw / 2;
    const bot = baseY(wallY + thick / 2 + 1.2);
    const grd = g.createLinearGradient(tx, 0, tx + tw, 0);
    grd.addColorStop(0, '#8d8473');
    grd.addColorStop(0.5, '#b2a994');
    grd.addColorStop(1, '#6d6558');
    g.fillStyle = grd;
    g.fillRect(tx, bot - th, tw, th);
    g.fillStyle = '#9d947f';
    g.fillRect(tx - 3, bot - th - 6, tw + 6, 8);
    for (let k = 0; k < 4; k++) {
      g.fillStyle = '#b8ae99';
      g.fillRect(tx - 3 + k * (tw + 6) / 4 + 1, bot - th - 13, (tw + 6) / 4 - 4, 8);
    }
    g.fillStyle = 'rgba(20,15,10,0.6)';
    g.fillRect(tx + tw / 2 - 2, bot - th * 0.6, 4, 9);
  }
  return { canvas: c, top: topY };
}
