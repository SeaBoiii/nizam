// Campaign map rendering + input.
import { Application, Container, Graphics, Sprite, Text, Texture } from 'pixi.js';
import { mapIcon, mapImage, unitSheet, emblemCanvas, type UnitSheet } from '../core/assets';
import { Noise2, clamp, dist, hexToNum } from '../core/util';
import type { SpriteKind } from '../data/troops';
import { BANDIT, PLAYER, SIGHT, type Campaign, type Party, type Settlement } from './model';

interface PView {
  c: Container;
  spr: Sprite;
  sh: Sprite;
  label: Text;
  sheet: UnitSheet;
  color: string;
  t: number;
  flag: Graphics;
}

interface SView {
  c: Container;
  icon: Sprite;
  label: Text;
  flag: Graphics;
  siege: Sprite | null;
  smoke: Sprite[];
  light: Sprite;
  faction: string;
}

const ICON_W = { town: 88, castle: 64, village: 54 };

export class CampaignView {
  app: Application;
  c: Campaign;
  root = new Container();
  world = new Container();
  mapLayer = new Container();
  settleLayer = new Container();
  partyLayer = new Container();
  pathG = new Graphics();
  fxLayer = new Container();
  night = new Graphics();
  lights = new Container();
  clouds: { s: Sprite; sh: Sprite; vx: number }[] = [];
  camX = 1200;
  camY = 900;
  zoom = 1;
  pviews = new Map<string, PView>();
  sviews = new Map<string, SView>();
  hover: Party | Settlement | null = null;
  onPick: ((x: number, y: number, target: Party | Settlement | null) => void) | null = null;
  onHover: ((t: Party | Settlement | null, sx: number, sy: number) => void) | null = null;
  private keys = new Set<string>();
  private drag: { x: number; y: number; moved: boolean; cx: number; cy: number } | null = null;
  private disposers: (() => void)[] = [];
  private texGlow: Texture;
  private texCloud: Texture;
  private texSmoke: Texture;
  private texShadow: Texture;
  follow = true;
  private time = 0;

  constructor(app: Application, c: Campaign) {
    this.app = app;
    this.c = c;
    const map = new Sprite(Texture.from(mapImage));
    map.width = 2400;
    map.height = 1800;
    this.mapLayer.addChild(map);
    this.texGlow = this.radial(64, [[0, 'rgba(255,200,120,0.9)'], [0.4, 'rgba(255,150,60,0.35)'], [1, 'rgba(255,120,40,0)']]);
    this.texSmoke = this.radial(64, [[0, 'rgba(70,64,60,0.55)'], [1, 'rgba(70,64,60,0)']]);
    this.texShadow = this.radial(64, [[0, 'rgba(0,0,0,0.5)'], [1, 'rgba(0,0,0,0)']]);
    this.texCloud = this.makeCloud();
    this.world.addChild(this.mapLayer, this.pathG, this.settleLayer, this.partyLayer, this.night, this.lights, this.fxLayer);
    this.partyLayer.sortableChildren = true;
    this.settleLayer.sortableChildren = true;
    this.root.addChild(this.world);
    app.stage.addChild(this.root);
    for (const s of c.settlements) this.makeSettlement(s);
    this.makeClouds();
    this.camX = c.pp.x;
    this.camY = c.pp.y;
    this.zoom = clamp(window.innerWidth / 1100, 0.8, 1.6);
    this.bindInput();
  }

  private radial(size: number, stops: [number, string][]): Texture {
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    const g = cv.getContext('2d')!;
    const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    for (const [o, col] of stops) grd.addColorStop(o, col);
    g.fillStyle = grd;
    g.fillRect(0, 0, size, size);
    return Texture.from(cv);
  }

  private makeCloud(): Texture {
    const W = 512, H = 320;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const g = cv.getContext('2d')!;
    const n = new Noise2(42);
    const img = g.createImageData(W, H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const dx = (x - W / 2) / (W / 2), dy = (y - H / 2) / (H / 2);
        const fall = Math.max(0, 1 - (dx * dx + dy * dy));
        const v = (n.fbm(x / 70, y / 70, 5) * 0.5 + 0.5) * fall * fall;
        const a = clamp((v - 0.18) * 2.6, 0, 1);
        const i = (y * W + x) * 4;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
        img.data[i + 3] = a * 255;
      }
    }
    g.putImageData(img, 0, 0);
    return Texture.from(cv);
  }

  private makeClouds(): void {
    for (let i = 0; i < 9; i++) {
      const s = new Sprite(this.texCloud);
      s.anchor.set(0.5);
      const sc = 0.9 + Math.random() * 1.2;
      s.scale.set(sc, sc * 0.7);
      s.alpha = 0.42;
      const sh = new Sprite(this.texCloud);
      sh.anchor.set(0.5);
      sh.scale.copyFrom(s.scale);
      sh.tint = 0x0a1020;
      sh.alpha = 0.16;
      s.position.set(Math.random() * 2600 - 100, Math.random() * 1900 - 50);
      this.fxLayer.addChild(sh, s);
      this.clouds.push({ s, sh, vx: 4 + Math.random() * 5 });
    }
  }

  private label(text: string, size: number, color = '#fff6dd'): Text {
    const t = new Text({
      text,
      style: { fontFamily: 'Cinzel, serif', fontSize: size, fontWeight: '700', fill: color, stroke: { color: '#1a120a', width: 4 }, letterSpacing: 0.5 },
      resolution: 2,
    });
    t.anchor.set(0.5, 0);
    return t;
  }

  private makeSettlement(s: Settlement): void {
    const c = new Container();
    const desert = s.culture === 'qasri' && s.kind === 'town';
    const name = s.kind === 'town' ? (desert ? 'map_desert_town_0' : 'map_town_0') : s.kind === 'castle' ? (s.culture === 'norr' || s.culture === 'tarkhani' ? 'map_fort_0' : 'map_castle_0') : 'map_village_0';
    const fr = mapIcon(name);
    const icon = new Sprite(fr.tex);
    icon.anchor.set(fr.ax, fr.ay);
    const sc = ICON_W[s.kind] / fr.tex.width;
    icon.scale.set(sc);
    c.addChild(icon);
    const flag = new Graphics();
    c.addChild(flag);
    const label = this.label(s.name, s.kind === 'village' ? 15 : s.kind === 'castle' ? 17 : 20);
    label.position.set(0, 6);
    c.addChild(label);
    const light = new Sprite(this.texGlow);
    light.anchor.set(0.5);
    light.blendMode = 'add';
    light.scale.set((ICON_W[s.kind] * 1.6) / 64);
    light.position.set(s.x, s.y - 6);
    this.lights.addChild(light);
    c.position.set(s.x, s.y);
    c.zIndex = s.y;
    c.eventMode = 'none';
    this.settleLayer.addChild(c);
    const v: SView = { c, icon, label, flag, siege: null, smoke: [], light, faction: '' };
    this.sviews.set(s.id, v);
    this.drawFlag(s, v);
  }

  private drawFlag(s: Settlement, v: SView): void {
    const f = this.c.factions.get(s.faction)!;
    v.faction = s.faction;
    v.flag.clear();
    const h = s.kind === 'town' ? 34 : s.kind === 'castle' ? 28 : 20;
    const x = s.kind === 'village' ? 12 : ICON_W[s.kind] * 0.18;
    v.flag.rect(x - 0.8, -h, 1.6, h).fill(0x2a1c10);
    v.flag.poly([x + 0.8, -h, x + 15, -h, x + 15, -h + 9, x + 8, -h + 12, x + 0.8, -h + 9]).fill(hexToNum(f.color)).stroke({ width: 1, color: hexToNum(f.color2) });
  }

  private makeParty(p: Party): PView {
    const c = new Container();
    const color = this.c.partyColor(p);
    const sheet = unitSheet(p.sprite as SpriteKind, hexToNum(color), 0.3);
    const sh = new Sprite(this.texShadow);
    sh.anchor.set(0.5);
    sh.scale.set(24 / 64, 10 / 64);
    const spr = new Sprite();
    c.addChild(sh, spr);
    const flag = new Graphics();
    const fc = this.c.factions.get(p.faction);
    flag.ellipse(0, 0, 11, 4.6).fill({ color: hexToNum(color), alpha: 0.55 }).stroke({ width: 1.4, color: hexToNum(fc?.color2 ?? '#ffffff'), alpha: 0.9 });
    c.addChildAt(flag, 0);
    const label = this.label('', 13);
    label.position.set(0, 3);
    c.addChild(label);
    this.partyLayer.addChild(c);
    const v: PView = { c, spr, sh, label, sheet, color, t: Math.random() * 5, flag };
    this.pviews.set(p.id, v);
    return v;
  }

  // ------------------------------------------------------------------ input
  toWorld(sx: number, sy: number): [number, number] {
    return [(sx - this.app.screen.width / 2) / this.zoom + this.camX, (sy - this.app.screen.height / 2) / this.zoom + this.camY];
  }
  toScreen(x: number, y: number): [number, number] {
    return [(x - this.camX) * this.zoom + this.app.screen.width / 2, (y - this.camY) * this.zoom + this.app.screen.height / 2];
  }

  pickAt(wx: number, wy: number): Party | Settlement | null {
    let best: Party | Settlement | null = null, bd = 1e9;
    for (const p of this.c.parties) {
      if (p.dead || p.inside || !this.visible(p)) continue;
      const d = dist(p.x, p.y - 8, wx, wy);
      if (d < 14 / Math.min(1, this.zoom) && d < bd) {
        bd = d;
        best = p;
      }
    }
    if (best) return best;
    for (const s of this.c.settlements) {
      const r = ICON_W[s.kind] * 0.5;
      const d = dist(s.x, s.y - r * 0.4, wx, wy);
      if (d < r && d < bd) {
        bd = d;
        best = s;
      }
    }
    return best;
  }

  visible(p: Party): boolean {
    if (p.kind === 'player') return true;
    const pp = this.c.pp;
    if (p.faction === this.c.playerFaction && p.faction !== PLAYER) return true;
    return dist(p.x, p.y, pp.x, pp.y) < SIGHT;
  }

  private bindInput(): void {
    const cv = this.app.canvas;
    const down = (e: PointerEvent) => {
      this.drag = { x: e.offsetX, y: e.offsetY, moved: false, cx: this.camX, cy: this.camY };
    };
    const move = (e: PointerEvent) => {
      const [wx, wy] = this.toWorld(e.offsetX, e.offsetY);
      const d = this.drag;
      if (d && (e.buttons & 1 || e.buttons & 4)) {
        if (Math.hypot(e.offsetX - d.x, e.offsetY - d.y) > 6) d.moved = true;
        if (d.moved) {
          this.follow = false;
          this.camX = d.cx - (e.offsetX - d.x) / this.zoom;
          this.camY = d.cy - (e.offsetY - d.y) / this.zoom;
        }
      }
      const h = this.pickAt(wx, wy);
      if (h !== this.hover) {
        this.hover = h;
        cv.style.cursor = h ? 'pointer' : 'default';
      }
      this.onHover?.(h, e.clientX, e.clientY);
    };
    const up = (e: PointerEvent) => {
      const d = this.drag;
      this.drag = null;
      if (!d || d.moved || e.button !== 0) return;
      const [wx, wy] = this.toWorld(e.offsetX, e.offsetY);
      this.onPick?.(wx, wy, this.pickAt(wx, wy));
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const [wx, wy] = this.toWorld(e.offsetX, e.offsetY);
      const nz = clamp(this.zoom * Math.exp(-e.deltaY * 0.0015), 0.42, 3.2);
      const k = nz / this.zoom;
      this.zoom = nz;
      this.camX = wx - (wx - this.camX) / k;
      this.camY = wy - (wy - this.camY) / k;
      this.follow = false;
    };
    const kd = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      this.keys.add(e.key.toLowerCase());
    };
    const ku = (e: KeyboardEvent) => this.keys.delete(e.key.toLowerCase());
    const ctx = (e: Event) => e.preventDefault();
    const leave = () => this.onHover?.(null, 0, 0);
    cv.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    cv.addEventListener('wheel', wheel, { passive: false });
    cv.addEventListener('contextmenu', ctx);
    cv.addEventListener('pointerleave', leave);
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    this.disposers.push(() => {
      cv.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      cv.removeEventListener('wheel', wheel);
      cv.removeEventListener('contextmenu', ctx);
      cv.removeEventListener('pointerleave', leave);
      window.removeEventListener('keydown', kd);
      window.removeEventListener('keyup', ku);
    });
  }

  centerOnPlayer(): void {
    this.follow = true;
  }

  // ------------------------------------------------------------------ frame
  update(dt: number): void {
    this.time += dt;
    const c = this.c;
    const pan = (700 / this.zoom) * dt;
    if (this.keys.has('w') || this.keys.has('arrowup')) (this.camY -= pan), (this.follow = false);
    if (this.keys.has('s') || this.keys.has('arrowdown')) (this.camY += pan), (this.follow = false);
    if (this.keys.has('a') || this.keys.has('arrowleft')) (this.camX -= pan), (this.follow = false);
    if (this.keys.has('d') || this.keys.has('arrowright')) (this.camX += pan), (this.follow = false);
    if (this.follow) {
      this.camX += (c.pp.x - this.camX) * Math.min(1, dt * 4);
      this.camY += (c.pp.y - this.camY) * Math.min(1, dt * 4);
    }
    const sw = this.app.screen.width, sh = this.app.screen.height;
    const halfW = sw / 2 / this.zoom, halfH = sh / 2 / this.zoom;
    this.camX = clamp(this.camX, Math.min(1200, halfW), Math.max(1200, 2400 - halfW));
    this.camY = clamp(this.camY, Math.min(900, halfH), Math.max(900, 1800 - halfH));
    this.world.scale.set(this.zoom);
    this.world.position.set(sw / 2 - this.camX * this.zoom, sh / 2 - this.camY * this.zoom);
    const inv = 1 / clamp(this.zoom, 0.6, 2.2);

    // settlements
    const hour = c.time % 24;
    const nightK = hour < 5 ? 1 : hour < 8 ? 1 - (hour - 5) / 3 : hour < 18 ? 0 : hour < 21 ? (hour - 18) / 3 : 1;
    for (const s of c.settlements) {
      const v = this.sviews.get(s.id)!;
      if (v.faction !== s.faction) this.drawFlag(s, v);
      const sz = clamp(1.15 / this.zoom, 0.85, 1.5);
      v.icon.scale.set((ICON_W[s.kind] / v.icon.texture.width) * sz);
      v.flag.scale.set(sz);
      v.label.y = 6 * sz;
      v.label.scale.set(inv);
      v.label.visible = s.kind !== 'village' || this.zoom > 0.9;
      v.label.style.fill = s.owner === 'player' ? '#ffe08a' : c.hostile(c.playerFaction, s.faction) ? '#ffb3a0' : '#fff6dd';
      v.light.alpha = nightK * (s.kind === 'village' ? 0.5 : 0.8) * (0.85 + Math.sin(this.time * 3 + s.x) * 0.15);
      // siege camp
      if (s.siegeBy && !v.siege) {
        const fr = mapIcon('map_camp_0');
        v.siege = new Sprite(fr.tex);
        v.siege.anchor.set(fr.ax, fr.ay);
        v.siege.scale.set(34 / fr.tex.width);
        v.siege.position.set(22, 18);
        v.c.addChild(v.siege);
      } else if (!s.siegeBy && v.siege) {
        v.siege.destroy();
        v.siege = null;
      }
      const burning = s.raidedUntil > c.time || !!s.siegeBy;
      if (burning && v.smoke.length < 5 && Math.random() < dt * 3) {
        const sm = new Sprite(this.texSmoke);
        sm.anchor.set(0.5);
        sm.position.set(s.x + (Math.random() - 0.5) * 16, s.y - 6);
        sm.scale.set(0.2);
        this.fxLayer.addChild(sm);
        v.smoke.push(sm);
      }
      for (const sm of v.smoke) {
        sm.y -= dt * 9;
        sm.x += dt * 4;
        sm.scale.x += dt * 0.25;
        sm.scale.y = sm.scale.x;
        sm.alpha -= dt * 0.22;
      }
      v.smoke = v.smoke.filter((sm) => {
        if (sm.alpha <= 0) {
          sm.destroy();
          return false;
        }
        return true;
      });
    }
    // parties
    const seen = new Set<string>();
    for (const p of c.parties) {
      if (p.dead || p.inside) continue;
      let v = this.pviews.get(p.id);
      const col = c.partyColor(p);
      if (v && v.color !== col) {
        v.c.destroy({ children: true });
        this.pviews.delete(p.id);
        v = undefined;
      }
      v ??= this.makeParty(p);
      seen.add(p.id);
      const vis = this.visible(p);
      v.c.visible = vis;
      if (!vis) continue;
      v.c.position.set(p.x, p.y);
      v.c.zIndex = p.y;
      v.t += dt;
      const heading = p.heading;
      const dir = ((Math.round(heading / (Math.PI / 4)) % 8) + 8) % 8;
      const anim = p.moving ? (p.sprite.startsWith('cav') || p.sprite === 'lord' || p.sprite === 'horse_archer' ? 'walk' : 'walk') : 'idle';
      const frames = v.sheet.frames[anim][dir];
      const fr = frames[Math.floor(v.t * (anim === 'walk' ? 8 : 3)) % frames.length];
      v.spr.texture = fr.tex;
      v.spr.anchor.set(fr.ax, fr.ay);
      const zf = clamp(1.35 / this.zoom, 0.8, 1.9);
      const scale = ((p.kind === 'player' ? 15 : p.kind === 'lord' ? 13 : 11) / v.sheet.ppm) * zf;
      v.spr.scale.set(scale);
      v.sh.scale.set(((p.sprite === 'inf_light' ? 14 : 24) / 64) * zf, (9 / 64) * zf);
      v.flag.scale.set(zf * (p.kind === 'player' ? 1.25 : 1));
      v.label.y = 4 * zf;
      const n = p.roster.total;
      const fname = p.kind === 'lord' ? p.leader : p.kind === 'player' ? c.player.name : p.name;
      const txt = `${fname} (${n})`;
      if (v.label.text !== txt) v.label.text = txt;
      v.label.scale.set(inv * 0.95);
      v.label.style.fill = p.kind === 'player' ? '#ffe08a' : c.hostile(c.playerFaction, p.faction) ? '#ffb3a0' : p.faction === BANDIT ? '#e0c8a8' : '#e8f0ff';
      v.label.visible = this.zoom > 0.7 || p.kind !== 'bandit';
      if (this.hover === p) v.spr.tint = 0xffffcc;
      else v.spr.tint = 0xffffff;
    }
    for (const [id, v] of this.pviews) {
      if (!seen.has(id)) {
        v.c.destroy({ children: true });
        this.pviews.delete(id);
      }
    }
    // player path
    const pp = c.pp;
    this.pathG.clear();
    if (pp.path.length) {
      let px = pp.x, py = pp.y;
      for (const [x, y] of pp.path) {
        const d = dist(px, py, x, y);
        const steps = Math.max(1, Math.floor(d / 9));
        for (let i = 1; i <= steps; i += 1) {
          const t = i / steps;
          this.pathG.circle(px + (x - px) * t, py + (y - py) * t, 1.6 / Math.max(0.6, this.zoom) + 0.6);
        }
        px = x;
        py = y;
      }
      this.pathG.fill({ color: 0xffe08a, alpha: 0.85 });
      const [lx, ly] = pp.path[pp.path.length - 1];
      this.pathG.circle(lx, ly, 6).stroke({ width: 2, color: 0xffe08a, alpha: 0.9 });
    }
    // day / night
    this.night.clear();
    const dusk = hour >= 17 && hour < 21 ? 1 - Math.abs(hour - 19) / 2 : hour >= 5 && hour < 8 ? 1 - Math.abs(hour - 6.5) / 1.5 : 0;
    if (nightK > 0.01) this.night.rect(-200, -200, 2800, 2200).fill({ color: 0x0a1430, alpha: nightK * 0.36 });
    if (dusk > 0.01) this.night.rect(-200, -200, 2800, 2200).fill({ color: 0xff7a30, alpha: dusk * 0.12 });
    // clouds
    for (const cl of this.clouds) {
      cl.s.x += cl.vx * dt;
      if (cl.s.x > 2700) cl.s.x = -300;
      cl.sh.position.set(cl.s.x + 50, cl.s.y + 80);
      cl.s.alpha = clamp(0.25 + (this.zoom - 0.5) * 0.15, 0.2, 0.45) * (1 - nightK * 0.5);
      cl.sh.alpha = 0.14 * (1 - nightK);
    }
  }

  destroy(): void {
    for (const d of this.disposers) d();
    this.root.destroy({ children: true });
  }
}

export function emblemTexture(i: number, color: string): Texture {
  return Texture.from(emblemCanvas(i, color, 64));
}
