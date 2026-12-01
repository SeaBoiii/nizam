// Asset loading: sprite atlases (with runtime faction recolouring), props, map
// icons, emblems and the world description.
import { CanvasSource, Rectangle, Texture } from 'pixi.js';
import type { SpriteKind } from '../data/troops';
import { ALL_SPRITES } from '../data/troops';

export const BASE = import.meta.env.BASE_URL;
export const url = (p: string): string => `${BASE}assets/${p}`;

interface AtlasJson {
  frames: Record<string, [number, number, number, number, number, number]>;
  size: [number, number];
  anims?: Record<string, { frames: number; loop: boolean }>;
  cav?: boolean;
  ppm?: number | Record<string, number>;
}

export interface FrameInfo {
  tex: Texture;
  ax: number; // anchor (0..1)
  ay: number;
}

export interface UnitSheet {
  kind: SpriteKind;
  ppm: number;
  cav: boolean;
  anims: Record<string, { frames: number; loop: boolean }>;
  /** frames[anim][dir][i] */
  frames: Record<string, FrameInfo[][]>;
}

const images = new Map<string, HTMLImageElement>();
const atlasJson = new Map<string, AtlasJson>();
const unitCache = new Map<string, UnitSheet>();

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const im = new Image();
    im.decoding = 'async';
    im.onload = () => res(im);
    im.onerror = () => rej(new Error('failed to load ' + src));
    im.src = src;
  });
}

async function loadAtlas(name: string, path: string): Promise<void> {
  const [json, img] = await Promise.all([fetch(url(path + '.json')).then((r) => r.json()), loadImage(url(path + '.webp'))]);
  atlasJson.set(name, json);
  images.set(name, img);
}

// ----------------------------------------------------------------- recolour
function recolourCanvas(img: HTMLImageElement, color: number | null): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0);
  if (color === null) return c;
  const d = g.getImageData(0, 0, c.width, c.height);
  const p = d.data;
  const cr = (color >> 16) & 255, cg = (color >> 8) & 255, cb = color & 255;
  for (let i = 0; i < p.length; i += 4) {
    if (p[i + 3] === 0) continue;
    const r = p[i], gg = p[i + 1], b = p[i + 2];
    const k = Math.min(r, b) - gg;
    if (k < 24) continue;
    const t = Math.min(1, (k - 24) / 90) * (Math.abs(r - b) < 90 ? 1 : 0.4);
    const L = (r + b) / 2 / 210; // magenta lit value -> 0..1.2
    const nr = Math.min(255, cr * L * 1.05 + 6), ng = Math.min(255, cg * L * 1.05 + 6), nb = Math.min(255, cb * L * 1.05 + 6);
    p[i] = r + (nr - r) * t;
    p[i + 1] = gg + (ng - gg) * t;
    p[i + 2] = b + (nb - b) * t;
  }
  g.putImageData(d, 0, 0);
  return c;
}

function sourceFrom(canvas: HTMLCanvasElement, mip = true): CanvasSource {
  return new CanvasSource({ resource: canvas, autoGenerateMipmaps: mip, scaleMode: 'linear' });
}

/** Recoloured sprite sheet. scale < 1 builds a downscaled copy (used on the campaign map). */
export function unitSheet(kind: SpriteKind, color: number, scale = 1): UnitSheet {
  const key = kind + ':' + color + ':' + scale;
  const hit = unitCache.get(key);
  if (hit) return hit;
  const img = images.get('unit_' + kind)!;
  const js = atlasJson.get('unit_' + kind)!;
  let canvas = recolourCanvas(img, color);
  if (scale !== 1) {
    const small = document.createElement('canvas');
    small.width = Math.ceil(canvas.width * scale);
    small.height = Math.ceil(canvas.height * scale);
    const g = small.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(canvas, 0, 0, small.width, small.height);
    canvas = small;
  }
  const src = sourceFrom(canvas);
  const frames: Record<string, FrameInfo[][]> = {};
  for (const [name, [x, y, w, h, ax, ay]] of Object.entries(js.frames)) {
    const m = /^(\w+?)_(\d)_(\d+)$/.exec(name);
    if (!m) continue;
    const anim = m[1], dir = +m[2], i = +m[3];
    frames[anim] ??= Array.from({ length: 8 }, () => []);
    const rect = new Rectangle(Math.floor(x * scale), Math.floor(y * scale), Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
    frames[anim][dir][i] = { tex: new Texture({ source: src, frame: rect }), ax: ax / w, ay: ay / h };
  }
  const sheet: UnitSheet = { kind, ppm: ((js.ppm as number) ?? 44) * scale, cav: !!js.cav, anims: js.anims ?? {}, frames };
  unitCache.set(key, sheet);
  return sheet;
}

/** Free full-resolution battle sheets whose colour is not in keepColors. */
export function clearUnitCache(keepColors: number[] = []): void {
  for (const [k, sheet] of unitCache) {
    const [, colS, scS] = k.split(':');
    if (scS !== '1') continue;
    if (keepColors.includes(+colS)) continue;
    const any = Object.values(sheet.frames)[0]?.[0]?.[0];
    any?.tex.source.destroy();
    unitCache.delete(k);
  }
}

// ----------------------------------------------------------------- props / icons
const propTex = new Map<string, FrameInfo>();
const iconTex = new Map<string, FrameInfo>();

function buildStatic(name: string, into: Map<string, FrameInfo>): void {
  const img = images.get(name)!;
  const js = atlasJson.get(name)!;
  const src = sourceFrom(recolourCanvas(img, null));
  for (const [k, [x, y, w, h, ax, ay]] of Object.entries(js.frames)) {
    into.set(k, { tex: new Texture({ source: src, frame: new Rectangle(x, y, w, h) }), ax: ax / w, ay: ay / h });
  }
}

export const prop = (name: string): FrameInfo => propTex.get(name)!;
export const propPpm = (name: string): number => {
  const p = atlasJson.get('props')!.ppm as Record<string, number>;
  return p[name] ?? 44;
};
export const propNames = (prefix: string): string[] => [...propTex.keys()].filter((k) => k.startsWith(prefix + '_'));
export const mapIcon = (name: string): FrameInfo => iconTex.get(name)!;

// ----------------------------------------------------------------- emblems
let emblemImg: HTMLImageElement | null = null;
const emblemCache = new Map<string, string>();

/** Returns a data URL of emblem i tinted with colour (for DOM). */
export function emblemURL(i: number, color = '#ffffff', size = 64): string {
  const key = `${i}:${color}:${size}`;
  const hit = emblemCache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  g.drawImage(emblemImg!, i * 128, 0, 128, 128, 0, 0, size, size);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = color;
  g.fillRect(0, 0, size, size);
  const u = c.toDataURL();
  emblemCache.set(key, u);
  return u;
}

export function emblemCanvas(i: number, color: string, size: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  g.drawImage(emblemImg!, i * 128, 0, 128, 128, 0, 0, size, size);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = color;
  g.fillRect(0, 0, size, size);
  return c;
}

/** Banner (shield-shaped flag) with emblem as a data URL. */
export function bannerURL(emblem: number, bg: string, fg: string, w = 48, h = 64): string {
  const key = `banner:${emblem}:${bg}:${fg}:${w}x${h}`;
  const hit = emblemCache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = w * 2;
  c.height = h * 2;
  const g = c.getContext('2d')!;
  g.scale(2, 2);
  g.beginPath();
  g.moveTo(2, 2);
  g.lineTo(w - 2, 2);
  g.lineTo(w - 2, h * 0.78);
  g.lineTo(w / 2, h - 2);
  g.lineTo(2, h * 0.78);
  g.closePath();
  const grd = g.createLinearGradient(0, 0, w, h);
  grd.addColorStop(0, bg);
  grd.addColorStop(1, shade(bg, -0.35));
  g.fillStyle = grd;
  g.fill();
  g.lineWidth = 2.5;
  g.strokeStyle = fg;
  g.stroke();
  const es = Math.min(w, h) * 0.72;
  g.drawImage(emblemCanvas(emblem, fg, 128), (w - es) / 2, h * 0.36 - es / 2, es, es);
  const u = c.toDataURL();
  emblemCache.set(key, u);
  return u;
}

export function shade(hex: string, amt: number): string {
  const n = parseInt(hex.slice(1), 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(amt < 0 ? v * (1 + amt) : v + (255 - v) * amt)));
  r = f(r);
  g = f(g);
  b = f(b);
  return '#' + ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0');
}

// ----------------------------------------------------------------- world
export interface WorldSettlement {
  id: string;
  kind: 'town' | 'castle' | 'village';
  faction: string;
  x: number;
  y: number;
  name: string;
  biome: number;
  bound?: string;
}

export interface WorldFaction {
  id: string;
  name: string;
  short: string;
  culture: string;
  color: string;
  color2: string;
  emblem: number;
  seed: [number, number];
  portraits: number[];
}

export interface WorldJson {
  width: number;
  height: number;
  nav: { cell: number; w: number; h: number; data: string };
  terrainNames: string[];
  factions: WorldFaction[];
  names: Record<string, { lords: string[] }>;
  settlements: WorldSettlement[];
  roads: [number, number][][];
}

export let WORLD: WorldJson;
export let mapImage: HTMLImageElement;

// ----------------------------------------------------------------- load all
export async function loadAll(progress: (f: number, label: string) => void): Promise<void> {
  const jobs: [string, () => Promise<unknown>][] = [
    ['World', async () => (WORLD = await fetch(url('world/world.json')).then((r) => r.json()))],
    ['Map', async () => (mapImage = await loadImage(url('world/map.webp')))],
    ['Props', () => loadAtlas('props', 'props')],
    ['Icons', () => loadAtlas('map_icons', 'map_icons')],
    ['Heraldry', async () => (emblemImg = await loadImage(url('ui/emblems.png')))],
    ...ALL_SPRITES.map((k) => [`Troops: ${k}`, () => loadAtlas('unit_' + k, 'units/' + k)] as [string, () => Promise<unknown>]),
  ];
  let done = 0;
  await Promise.all(
    jobs.map(async ([label, fn]) => {
      await fn();
      done++;
      progress(done / jobs.length, label);
    }),
  );
  buildStatic('props', propTex);
  buildStatic('map_icons', iconTex);
}

export function portraitURL(i: number): string {
  return url(`portraits/p${i}.webp`);
}

export function sceneURL(name: string): string {
  return url(`scenes/${name}.webp`);
}
