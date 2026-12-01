// Battle scene: rendering, camera, input and glue between sim, AI and HUD.
import { Application, Container, Graphics, RenderTexture, Sprite, Texture, TilingSprite, CanvasSource } from 'pixi.js';
import { unitSheet, prop, propPpm, emblemCanvas, type UnitSheet, type FrameInfo } from '../core/assets';
import { audio } from '../core/audio';
import { clamp, hexToNum, rand, TAU } from '../core/util';
import { troop, type SpriteKind } from '../data/troops';
import { aiCommand } from './ai';
import { Battle, CLASSES, Formation, Soldier, type Projectile, type Shape } from './sim';
import { FY, FZ, generateField, drawWall, type BattleBiome } from './terrain';
import { BattleHUD } from './hud';

export interface BattleSideSetup {
  name: string;
  color: string;
  color2: string;
  emblem: number;
  troops: { id: string; n: number }[];
  lord: string | null;
}

export interface BattleSetup {
  biome: BattleBiome;
  seed: number;
  siege: boolean;
  defender: number; // side index defending walls (siege)
  sides: [BattleSideSetup, BattleSideSetup];
  title: string;
  maxOnField: number;
}

export interface Casualties {
  killed: Map<string, number>;
  wounded: Map<string, number>;
  routed: Map<string, number>;
}

export interface BattleOutcome {
  won: boolean;
  retreated: boolean;
  cas: [Casualties, Casualties];
  lordDown: [boolean, boolean];
  kills: number;
}

interface View {
  spr: Sprite;
  sh: Sprite;
  sheet: UnitSheet;
  ring: Sprite | null;
  firedAt: number;
  lastFrame: FrameInfo | null;
}

interface Particle {
  spr: Sprite;
  vx: number;
  vy: number;
  vz: number;
  z: number;
  x: number;
  y: number;
  life: number;
  max: number;
  grow: number;
  kind: 'dust' | 'blood' | 'spark';
}

const SPEEDS = [0, 0.35, 1, 2];

export class BattleScene {
  app: Application;
  setup: BattleSetup;
  sim!: Battle;
  hud!: BattleHUD;
  root = new Container();
  world = new Container();
  ground = new Container();
  shadows = new Container();
  objects = new Container();
  air = new Container();
  overlay = new Container();
  screenUI = new Container();
  decalRT!: RenderTexture;
  decalBatch = new Container();
  previewG = new Graphics();
  boxG = new Graphics();
  banners: Container[][] = [[], []];
  camX = 0;
  camY = 0;
  zoom = 7;
  targetZoom = 7;
  speedIdx = 2;
  paused = false;
  acc = 0;
  private particles: Particle[] = [];
  private pool: Sprite[] = [];
  private texShadow!: Texture;
  private texRing!: Texture;
  private texDot!: Texture;
  private texArrow!: Texture;
  private texBlood!: Texture;
  private keys = new Set<string>();
  private drag: { button: number; sx: number; sy: number; wx: number; wy: number; moved: boolean } | null = null;
  private sounds = { hit: 0, clang: 0, bow: 0, death: 0 };
  private onDone: (o: BattleOutcome) => void;
  private ended = false;
  private endTimer = 0;
  private disposers: (() => void)[] = [];
  wallSprite: Sprite | null = null;
  private lastAmb = 0;
  started = false;
  retreated = false;
  playerSide = 0;

  constructor(app: Application, setup: BattleSetup, onDone: (o: BattleOutcome) => void) {
    this.app = app;
    this.setup = setup;
    this.onDone = onDone;
    this.build();
  }

  // ------------------------------------------------------------------ build
  private build(): void {
    const s = this.setup;
    const W = 320, H = 220;
    const wallY = s.siege ? Math.round(H * 0.34) : 0;
    const field = generateField(s.biome, s.seed, s.siege ? { wallY } : null, W, H);
    const ev = {
      hit: (t: Soldier, by: Soldier | null, dmg: number, blocked: boolean, ranged: boolean) => this.onHit(t, by, dmg, blocked, ranged),
      death: (t: Soldier) => this.onDeath(t),
      shoot: (t: Soldier, p: Projectile) => this.onShoot(t, p),
      swing: () => {},
      rout: (f: Formation) => this.onRout(f),
      charge: (c: Soldier) => this.onCharge(c),
    };
    const sim = new Battle(W, H, ev, field.height, s.maxOnField);
    this.sim = sim;
    if (s.siege) {
      const breaches: [number, number][] = [[W / 2 - 6, W / 2 + 6], [W * 0.22 - 5, W * 0.22 + 5], [W * 0.78 - 5, W * 0.78 + 5]];
      sim.wall = { y: wallY, breaches, height: 7 };
      sim.defenderSide = s.defender;
    }
    // sides: player (0) south facing north, enemy north facing south; in sieges the defender is north
    const southSide = s.siege ? 1 - s.defender : 0;
    for (let side = 0; side < 2; side++) {
      const ss = s.sides[side];
      const reserves: { t: ReturnType<typeof troop>; isLord?: boolean }[] = [];
      if (ss.lord) reserves.push({ t: troop(this.lordTroop(ss)), isLord: true });
      const flat: string[] = [];
      for (const st of ss.troops) for (let i = 0; i < st.n; i++) flat.push(st.id);
      // interleave so reinforcement waves are mixed
      flat.sort(() => Math.random() - 0.5);
      for (const id of flat) reserves.push({ t: troop(id) });
      const south = side === southSide;
      sim.addSide({
        name: ss.name, color: hexToNum(ss.color), reserves,
        spawnY: south ? H - 32 : s.siege ? wallY - 14 : 32,
        facing: south ? -Math.PI / 2 : Math.PI / 2,
      });
    }
    sim.playerSide = 0;
    sim.deployInitial();
    for (let side = 0; side < 2; side++) for (const f of sim.formations[side]) f.ai = side !== 0;
    if (s.siege) this.placeWallArchers();

    // textures
    this.texShadow = this.makeShadowTex();
    this.texRing = this.makeRingTex();
    this.texDot = this.makeDotTex();
    this.texArrow = this.makeArrowTex();
    this.texBlood = this.makeBloodTex();

    // ground
    const gs = new Sprite(Texture.from(field.canvas));
    gs.width = W;
    gs.height = H * FY;
    this.ground.addChild(gs);
    const detailTex = new Texture({ source: new CanvasSource({ resource: field.detail, addressMode: 'repeat' }) });
    const det = new TilingSprite({ texture: detailTex, width: W, height: H * FY });
    det.tileScale.set(10 / 256, (10 / 256) * FY);
    det.alpha = 0.55;
    this.ground.addChild(det);
    this.decalRT = RenderTexture.create({ width: Math.round(W * 6), height: Math.round(H * FY * 6) });
    const ds = new Sprite(this.decalRT);
    ds.scale.set(1 / 6);
    this.ground.addChild(ds);

    // props
    for (const p of field.props) {
      const fr = prop(p.name);
      if (!fr) continue;
      const spr = new Sprite(fr.tex);
      spr.anchor.set(fr.ax, fr.ay);
      const sc = (p.scale / propPpm(p.name)) * (p.name.startsWith('house') || p.name.startsWith('hut') ? 1 : 1);
      spr.scale.set(p.flip ? -sc : sc, sc);
      spr.position.set(p.x, p.y * FY);
      spr.zIndex = p.y;
      this.objects.addChild(spr);
    }
    if (s.siege && sim.wall) {
      const { canvas, top } = drawWall(W, sim.wall.y, sim.wall.breaches, sim.wall.height, 6);
      const ws = new Sprite(Texture.from(canvas));
      ws.scale.set(1 / 6);
      ws.position.set(0, top / 6);
      ws.zIndex = sim.wall.y + 1.6;
      this.objects.addChild(ws);
      this.wallSprite = ws;
    }

    this.objects.sortableChildren = true;
    this.world.addChild(this.ground, this.shadows, this.overlay, this.objects, this.air);
    this.root.addChild(this.world, this.screenUI);
    this.screenUI.addChild(this.boxG);
    this.overlay.addChild(this.previewG);
    this.app.stage.addChild(this.root);

    for (const so of sim.soldiers) this.makeView(so);
    this.makeBanners();

    // camera on player side
    const pf = sim.formations[0][0].count ? sim.formations[0][0] : sim.formations[0].find((f) => f.count)!;
    this.camX = pf.cx;
    this.camY = pf.cy - 25;
    this.zoom = this.targetZoom = clamp(Math.min(window.innerWidth / 105, window.innerHeight / 66), 5, 15);

    this.hud = new BattleHUD(this);
    this.bindInput();
    audio.music('battle_deploy');
    audio.ambience('amb_wind', 0.35);
  }

  private lordTroop(ss: BattleSideSetup): string {
    // the lord rides a heavy horse: use a knight of matching culture if possible
    const known = ss.troops.find((t) => troop(t.id).culture !== 'bandit');
    const c = known ? troop(known.id).culture : 'valdric';
    return c === 'bandit' ? 'bandit_chief' : `${c}_knight`;
  }

  private placeWallArchers(): void {
    const sim = this.sim;
    const d = this.setup.defender;
    const arch = sim.formations[d][1];
    const n = arch.count;
    if (!n || !sim.wall) return;
    arch.cy = sim.wall.y - 0.6;
    arch.cx = sim.W / 2;
    arch.files = n;
    arch.facing = Math.PI / 2;
    arch.shape = 'line';
    // spread along solid wall parts
    const solid: number[] = [];
    for (let x = 6; x < sim.W - 6; x += 1.6) if (!sim.wall.breaches.some(([a, b]) => x > a - 1 && x < b + 1)) solid.push(x);
    const units = arch.alive;
    const stepI = solid.length / units.length;
    units.forEach((u, i) => {
      const x = solid[Math.min(solid.length - 1, Math.floor(i * stepI + stepI / 2))];
      u.x = u.slotX = x;
      u.y = u.slotY = sim.wall!.y - 0.4;
      u.onWall = true;
      u.dir = Math.PI / 2;
      u.hasSlot = true;
    });
    arch.order = 'hold';
  }

  // ------------------------------------------------------------------ textures
  private canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): Texture {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    draw(c.getContext('2d')!);
    return Texture.from(c);
  }
  private makeShadowTex(): Texture {
    return this.canvasTex(64, 32, (g) => {
      const grd = g.createRadialGradient(32, 16, 0, 32, 16, 32);
      grd.addColorStop(0, 'rgba(0,0,0,0.55)');
      grd.addColorStop(0.6, 'rgba(0,0,0,0.25)');
      grd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grd;
      g.save();
      g.scale(1, 0.5);
      g.beginPath();
      g.arc(32, 32, 32, 0, TAU);
      g.restore();
      g.fill();
    });
  }
  private makeRingTex(): Texture {
    return this.canvasTex(64, 32, (g) => {
      g.strokeStyle = 'rgba(255,255,255,0.95)';
      g.lineWidth = 3;
      g.beginPath();
      g.ellipse(32, 16, 28, 13, 0, 0, TAU);
      g.stroke();
    });
  }
  private makeDotTex(): Texture {
    return this.canvasTex(32, 32, (g) => {
      const grd = g.createRadialGradient(16, 16, 0, 16, 16, 16);
      grd.addColorStop(0, 'rgba(255,255,255,1)');
      grd.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grd;
      g.fillRect(0, 0, 32, 32);
    });
  }
  private makeArrowTex(): Texture {
    return this.canvasTex(40, 6, (g) => {
      g.fillStyle = '#4a3420';
      g.fillRect(2, 2, 30, 2);
      g.fillStyle = '#dcd6c8';
      g.fillRect(0, 1, 7, 4);
      g.fillStyle = '#9aa0a8';
      g.beginPath();
      g.moveTo(31, 0);
      g.lineTo(40, 3);
      g.lineTo(31, 6);
      g.fill();
    });
  }
  private makeBloodTex(): Texture {
    return this.canvasTex(64, 64, (g) => {
      for (let i = 0; i < 9; i++) {
        g.fillStyle = `rgba(${rand(90, 130) | 0},${rand(8, 20) | 0},${rand(8, 16) | 0},${rand(0.35, 0.7)})`;
        g.beginPath();
        g.arc(32 + rand(-14, 14), 32 + rand(-10, 10), rand(4, 11), 0, TAU);
        g.fill();
      }
    });
  }

  // ------------------------------------------------------------------ views
  private makeView(s: Soldier): void {
    const side = this.setup.sides[s.side];
    const kind: SpriteKind = s.isLord ? 'lord' : s.t.sprite;
    const sheet = unitSheet(kind, hexToNum(side.color));
    const spr = new Sprite();
    const sh = new Sprite(this.texShadow);
    sh.anchor.set(0.5);
    const sw = s.t.mounted || s.isLord ? 2.6 : 1.1;
    sh.scale.set(sw / 64, (sw * 0.55) / 32);
    this.shadows.addChild(sh);
    this.objects.addChild(spr);
    const v: View = { spr, sh, sheet, ring: null, firedAt: -9, lastFrame: null };
    s.view = v;
  }

  private frameFor(s: Soldier, v: View): FrameInfo {
    const sh = v.sheet;
    const dir = ((Math.round(s.dir / (Math.PI / 4)) % 8) + 8) % 8;
    let anim = 'idle';
    let idx = 0;
    const fr = sh.frames;
    if (s.state === 'dead') {
      anim = 'die';
      const n = fr.die[dir].length;
      idx = Math.min(n - 1, Math.floor(s.deadT * 11));
    } else if (s.swing > 0) {
      anim = 'attack';
      const dur = s.t.mounted ? 0.7 : 0.62;
      const n = fr.attack[dir].length;
      idx = clamp(Math.floor((1 - s.swing / dur) * n), 0, n - 1);
    } else if (s.shootT > 0 && fr.attack) {
      anim = 'attack';
      const dur = s.t.mounted ? 0.55 : 0.75;
      idx = clamp(Math.floor((1 - s.shootT / dur) * 5), 0, 4);
      if (s.t.mounted && s.speed > 1) {
        anim = s.speed > 4 ? 'run' : 'walk';
        idx = Math.floor(s.animT * (anim === 'run' ? 11 : 8)) % fr[anim][dir].length;
      }
    } else if (this.sim.time - v.firedAt < 0.3 && s.t.ranged && !s.t.mounted) {
      anim = 'attack';
      idx = 5 + Math.min(2, Math.floor(((this.sim.time - v.firedAt) / 0.3) * 3));
    } else if (s.speed > (s.t.mounted ? 4 : 2.6)) {
      anim = 'run';
      const n = fr.run[dir].length;
      idx = Math.floor(s.animT * (s.t.mounted ? 11 : 12)) % n;
    } else if (s.speed > 0.35) {
      anim = 'walk';
      const n = fr.walk[dir].length;
      idx = Math.floor(s.animT * (s.t.mounted ? 7 : 9) * Math.max(0.6, s.speed / 3)) % n;
    } else {
      const n = fr.idle[dir].length;
      idx = Math.floor(s.animT * 3) % n;
    }
    return fr[anim]?.[dir]?.[idx] ?? fr.idle[dir][0];
  }

  private syncViews(): void {
    const sel = this.hud?.selected ?? new Set<Formation>();
    for (const s of this.sim.soldiers) {
      const v = s.view as View;
      if (!v) {
        this.makeView(s);
        continue;
      }
      if (s.state === 'gone') {
        if (v.spr.visible) {
          v.spr.visible = false;
          v.sh.visible = false;
          if (v.ring) v.ring.visible = false;
        }
        continue;
      }
      const f = this.frameFor(s, v);
      if (f !== v.lastFrame) {
        v.spr.texture = f.tex;
        v.spr.anchor.set(f.ax, f.ay);
        v.lastFrame = f;
      }
      const sc = 1 / v.sheet.ppm;
      v.spr.scale.set(sc);
      const z = s.onWall ? (this.sim.wall?.height ?? 0) : 0;
      v.spr.position.set(s.x, s.y * FY - z * FZ);
      v.spr.zIndex = s.state === 'dead' ? s.y - 1000 : s.y + (s.onWall ? 3 : 0);
      if (s.state === 'dead') {
        v.spr.tint = 0xb8b0a8;
        v.sh.visible = s.deadT < 1;
        v.sh.alpha = Math.max(0, 1 - s.deadT);
      } else {
        v.spr.tint = s.flash > 0 ? 0xff9a8a : s.state === 'rout' ? 0xd8d0c0 : 0xffffff;
      }
      v.sh.position.set(s.x + 0.15, s.y * FY + 0.08 - z * FZ);
      // selection ring
      const selected = s.state === 'ok' && sel.has(s.f) && s.side === 0;
      if (selected) {
        if (!v.ring) {
          v.ring = new Sprite(this.texRing);
          v.ring.anchor.set(0.5);
          const rw = s.t.mounted ? 2.4 : 1.2;
          v.ring.scale.set(rw / 64, (rw * 0.5) / 32);
          this.overlay.addChild(v.ring);
        }
        v.ring.visible = true;
        v.ring.tint = 0xb8f090;
        v.ring.alpha = 0.55;
        v.ring.position.set(s.x, s.y * FY - z * FZ);
      } else if (v.ring) v.ring.visible = false;
    }
  }

  // ------------------------------------------------------------------ banners
  private makeBanners(): void {
    for (let side = 0; side < 2; side++) {
      const ss = this.setup.sides[side];
      const em = emblemCanvas(ss.emblem, ss.color2, 64);
      const emTex = Texture.from(em);
      for (let i = 0; i < 4; i++) {
        const c = new Container();
        const g = new Graphics();
        g.rect(-1, -44, 2, 44).fill(0x3a2a18);
        g.poly([1, -44, 30, -44, 30, -20, 16, -14, 1, -20]).fill(hexToNum(ss.color)).stroke({ width: 1.5, color: hexToNum(ss.color2) });
        c.addChild(g);
        const e = new Sprite(emTex);
        e.width = e.height = 20;
        e.position.set(5.5, -42);
        c.addChild(e);
        const lbl = new Graphics();
        c.addChild(lbl);
        c.eventMode = side === 0 ? 'static' : 'none';
        c.cursor = 'pointer';
        if (side === 0) {
          const fi = i;
          c.on('pointerdown', (e) => {
            if (e.button !== 0) return;
            e.stopPropagation();
            this.hud.select(this.sim.formations[0][fi], e.shiftKey);
          });
        }
        this.screenUI.addChild(c);
        this.banners[side].push(c);
      }
    }
  }

  private syncBanners(): void {
    for (let side = 0; side < 2; side++) {
      for (let i = 0; i < 4; i++) {
        const f = this.sim.formations[side][i];
        const b = this.banners[side][i];
        const n = f.count;
        b.visible = n > 0;
        if (!n) continue;
        const [sx, sy] = this.toScreen(f.center.x, f.center.y, f.mounted ? 4.5 : 3);
        b.position.set(sx - 1, sy - 6);
        const sel = this.hud.selected.has(f);
        b.scale.set(sel ? 1.12 : 0.92);
        b.alpha = f.routed ? 0.4 : 1;
      }
    }
  }

  // ------------------------------------------------------------------ camera
  toScreen(x: number, y: number, z = 0): [number, number] {
    const w = this.app.screen.width, h = this.app.screen.height;
    return [(x - this.camX) * this.zoom + w / 2, (y * FY - z * FZ - this.camY * FY) * this.zoom + h / 2];
  }
  toWorld(sx: number, sy: number): [number, number] {
    const w = this.app.screen.width, h = this.app.screen.height;
    return [(sx - w / 2) / this.zoom + this.camX, ((sy - h / 2) / this.zoom + this.camY * FY) / FY];
  }
  private applyCamera(): void {
    const w = this.app.screen.width, h = this.app.screen.height;
    this.world.scale.set(this.zoom);
    this.world.position.set(w / 2 - this.camX * this.zoom, h / 2 - this.camY * FY * this.zoom);
  }

  // ------------------------------------------------------------------ input
  private bindInput(): void {
    const cv = this.app.canvas;
    const down = (e: PointerEvent) => {
      if (this.ended) return;
      const [wx, wy] = this.toWorld(e.offsetX, e.offsetY);
      this.drag = { button: e.button, sx: e.offsetX, sy: e.offsetY, wx, wy, moved: false };
      if (e.button === 1) e.preventDefault();
    };
    const move = (e: PointerEvent) => {
      const d = this.drag;
      if (!d) return;
      const dx = e.offsetX - d.sx, dy = e.offsetY - d.sy;
      if (!d.moved && Math.hypot(dx, dy) > 7) d.moved = true;
      if (!d.moved) return;
      if (d.button === 1 || (d.button === 0 && e.altKey)) {
        this.camX -= e.movementX / this.zoom;
        this.camY -= e.movementY / this.zoom / FY;
      } else if (d.button === 0) {
        this.boxG.clear();
        this.boxG.rect(Math.min(d.sx, e.offsetX), Math.min(d.sy, e.offsetY), Math.abs(dx), Math.abs(dy))
          .fill({ color: 0x9fe870, alpha: 0.08 }).stroke({ width: 1, color: 0x9fe870, alpha: 0.8 });
      } else if (d.button === 2) {
        const [wx, wy] = this.toWorld(e.offsetX, e.offsetY);
        this.previewLine(d.wx, d.wy, wx, wy);
      }
    };
    const up = (e: PointerEvent) => {
      const d = this.drag;
      this.drag = null;
      this.boxG.clear();
      this.previewG.clear();
      if (!d || this.ended) return;
      const [wx, wy] = this.toWorld(e.offsetX, e.offsetY);
      if (d.button === 0) {
        if (d.moved && !e.altKey) this.boxSelect(d.sx, d.sy, e.offsetX, e.offsetY, e.shiftKey);
        else if (!d.moved) this.clickSelect(wx, wy, e.shiftKey);
      } else if (d.button === 2) {
        if (d.moved && Math.hypot(wx - d.wx, wy - d.wy) > 3) this.orderLine(d.wx, d.wy, wx, wy);
        else this.orderClick(wx, wy);
      }
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const [wx, wy] = this.toWorld(e.offsetX, e.offsetY);
      this.targetZoom = clamp(this.targetZoom * Math.exp(-e.deltaY * 0.0015), 2.2, 42);
      // zoom toward cursor
      const k = this.targetZoom / this.zoom;
      this.zoom = this.targetZoom;
      this.camX = wx - (wx - this.camX) / k;
      this.camY = wy - (wy - this.camY) / k;
    };
    const ctx = (e: Event) => e.preventDefault();
    const kd = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      this.keys.add(e.key.toLowerCase());
      this.hud.key(e);
    };
    const ku = (e: KeyboardEvent) => this.keys.delete(e.key.toLowerCase());
    cv.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    cv.addEventListener('wheel', wheel, { passive: false });
    cv.addEventListener('contextmenu', ctx);
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    const blur = () => this.keys.clear();
    window.addEventListener('blur', blur);
    this.disposers.push(() => {
      cv.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      cv.removeEventListener('wheel', wheel);
      cv.removeEventListener('contextmenu', ctx);
      window.removeEventListener('keydown', kd);
      window.removeEventListener('keyup', ku);
      window.removeEventListener('blur', blur);
    });
  }

  private clickSelect(wx: number, wy: number, add: boolean): void {
    let best: Soldier | null = null, bd = 2.2 * 2.2;
    for (const s of this.sim.soldiers) {
      if (s.side !== 0 || s.state !== 'ok') continue;
      const d = (s.x - wx) ** 2 + (s.y - wy) ** 2;
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    if (best) this.hud.select(best.f, add);
  }

  private boxSelect(x0: number, y0: number, x1: number, y1: number, add: boolean): void {
    const [ax, bx] = [Math.min(x0, x1), Math.max(x0, x1)];
    const [ay, by] = [Math.min(y0, y1), Math.max(y0, y1)];
    const hit = new Set<Formation>();
    for (const s of this.sim.soldiers) {
      if (s.side !== 0 || s.state !== 'ok') continue;
      const [sx, sy] = this.toScreen(s.x, s.y);
      if (sx >= ax && sx <= bx && sy >= ay && sy <= by) hit.add(s.f);
    }
    if (!add) this.hud.selected.clear();
    for (const f of hit) this.hud.selected.add(f);
    this.hud.refresh();
  }

  private selectedList(): Formation[] {
    return [...this.hud.selected].filter((f) => f.count > 0 && !(f.idx === 1 && this.setup.siege && this.setup.defender === 0));
  }

  private enemyFacing(x: number, y: number): number {
    let best: { x: number; y: number } | null = null, bd = 1e12;
    for (const f of this.sim.formations[1]) {
      if (!f.count) continue;
      const d = (f.center.x - x) ** 2 + (f.center.y - y) ** 2;
      if (d < bd) {
        bd = d;
        best = f.center;
      }
    }
    return best ? Math.atan2(best.y - y, best.x - x) : -Math.PI / 2;
  }

  private orderClick(wx: number, wy: number): void {
    const sel = this.selectedList();
    if (!sel.length) return;
    // enemy under cursor?
    let target: Soldier | null = null, bd = 2.5 * 2.5;
    for (const s of this.sim.soldiers) {
      if (s.side === 0 || s.state !== 'ok') continue;
      const d = (s.x - wx) ** 2 + (s.y - wy) ** 2;
      if (d < bd) {
        bd = d;
        target = s;
      }
    }
    if (target && this.started) {
      for (const f of sel) {
        f.ai = false;
        this.sim.orderCharge(f, target.f);
      }
      this.hud.flashOrder('Attack!');
      void audio.sfx('horn_charge', 0.6, 1, 0, 1);
      this.spawnMarker(target.f.center.x, target.f.center.y, 0xe05040);
      return;
    }
    // group move keeping relative offsets
    let gx = 0, gy = 0;
    for (const f of sel) {
      gx += f.cx;
      gy += f.cy;
    }
    gx /= sel.length;
    gy /= sel.length;
    for (const f of sel) {
      f.ai = false;
      const nx = wx + (f.cx - gx), ny = wy + (f.cy - gy);
      const face = this.enemyFacing(nx, ny);
      this.sim.orderMove(f, nx, ny, sel.length === 1 ? face : f.facing);
      if (this.sim.wall && this.setup.defender === 0) this.clampDefender(f);
    }
    this.spawnMarker(wx, wy, 0x9fe870);
    this.hud.refresh();
  }

  private clampDefender(f: Formation): void {
    if (!this.sim.wall) return;
    // keep it simple: defenders may move anywhere; sim handles wall crossing via breaches
    void f;
  }

  private lineLayout(x0: number, y0: number, x1: number, y1: number): { f: Formation; cx: number; cy: number; facing: number; width: number }[] {
    const sel = this.selectedList();
    if (!sel.length) return [];
    const L = Math.hypot(x1 - x0, y1 - y0);
    const ux = (x1 - x0) / L, uy = (y1 - y0) / L;
    const facing = Math.atan2(uy, ux) - Math.PI / 2;
    // order formations left-to-right by their current lateral position along the line
    sel.sort((a, b) => (a.center.x - x0) * ux + (a.center.y - y0) * uy - ((b.center.x - x0) * ux + (b.center.y - y0) * uy));
    const weights = sel.map((f) => Math.max(4, f.count * f.spacing()[0] * (f.mounted ? 0.5 : 1)));
    const tot = weights.reduce((a, b) => a + b, 0);
    const gap = sel.length > 1 ? 4 : 0;
    const usable = Math.max(2, L - gap * (sel.length - 1));
    let t = 0;
    return sel.map((f, i) => {
      const w = (usable * weights[i]) / tot;
      const mid = t + w / 2;
      t += w + gap;
      return { f, cx: x0 + ux * mid, cy: y0 + uy * mid, facing, width: w };
    });
  }

  private previewLine(x0: number, y0: number, x1: number, y1: number): void {
    const g = this.previewG;
    g.clear();
    if (Math.hypot(x1 - x0, y1 - y0) < 3) return;
    const lay = this.lineLayout(x0, y0, x1, y1);
    for (const l of lay) {
      const [sx] = l.f.spacing();
      const files = clamp(Math.round(l.width / sx) + 1, 1, 200);
      const save = { cx: l.f.cx, cy: l.f.cy, facing: l.f.facing, files: l.f.files };
      l.f.files = files;
      l.f.facing = l.facing;
      const offs = this.sim.slotOffsets(l.f, l.f.count);
      Object.assign(l.f, save);
      const fx = Math.cos(l.facing), fy = Math.sin(l.facing);
      const rx = -fy, ry = fx;
      for (const [lat, depth] of offs) {
        const x = l.cx + rx * lat - fx * depth, y = l.cy + ry * lat - fy * depth;
        g.circle(x, y * FY, 0.32).fill({ color: 0x9fe870, alpha: 0.55 });
      }
      // facing arrow
      g.moveTo(l.cx, l.cy * FY).lineTo(l.cx + fx * 5, (l.cy + fy * 5) * FY).stroke({ width: 0.35, color: 0x9fe870, alpha: 0.9 });
    }
  }

  private orderLine(x0: number, y0: number, x1: number, y1: number): void {
    for (const l of this.lineLayout(x0, y0, x1, y1)) {
      l.f.ai = false;
      this.sim.orderMove(l.f, l.cx, l.cy, l.facing, l.width);
    }
    this.hud.refresh();
  }

  private spawnMarker(x: number, y: number, color: number): void {
    const m = new Sprite(this.texRing);
    m.anchor.set(0.5);
    m.tint = color;
    m.position.set(x, y * FY);
    m.scale.set(4 / 64, 2 / 32);
    this.overlay.addChild(m);
    const t0 = performance.now();
    const tick = () => {
      const k = (performance.now() - t0) / 600;
      if (k >= 1 || m.destroyed) {
        m.destroy();
        this.app.ticker.remove(tick);
        return;
      }
      m.alpha = 1 - k;
      m.scale.set((4 + k * 4) / 64, ((4 + k * 4) * 0.5) / 32);
    };
    this.app.ticker.add(tick);
  }

  // ------------------------------------------------------------------ orders from HUD
  orderSelected(kind: 'hold' | 'charge' | 'retreat' | 'fire' | Shape | 'advance' | 'fallback'): void {
    const sel = this.selectedList();
    if (!sel.length) return;
    for (const f of sel) {
      f.ai = false;
      switch (kind) {
        case 'hold':
          this.sim.orderHold(f);
          break;
        case 'charge':
          this.sim.orderCharge(f);
          break;
        case 'retreat':
          this.sim.orderRetreat(f);
          break;
        case 'fire':
          f.fireAtWill = !f.fireAtWill;
          break;
        case 'advance':
        case 'fallback': {
          const k = kind === 'advance' ? 15 : -15;
          this.sim.orderMove(f, f.cx + Math.cos(f.facing) * k, f.cy + Math.sin(f.facing) * k, f.facing);
          break;
        }
        default:
          this.sim.setShape(f, kind as Shape);
      }
    }
    if (kind === 'charge') {
      void audio.sfx('horn_charge', 0.7, 1, 0, 1);
      this.hud.flashOrder('Charge!');
    }
    this.hud.refresh();
  }

  delegate(on: boolean): void {
    for (const f of this.sim.formations[0]) f.ai = on;
  }

  begin(): void {
    if (this.started) return;
    this.started = true;
    this.sim.started = true;
    void audio.sfx('horn_charge', 0.9, 0.9, 0, 1);
    void audio.sfx('drums', 0.9, 1, 0, 1);
    audio.music('battle');
    this.hud.refresh();
  }

  retreat(): void {
    this.retreated = true;
    this.finish(false);
  }

  // ------------------------------------------------------------------ events
  private distVol(x: number, y: number): [number, number] {
    const [sx, sy] = this.toScreen(x, y);
    const w = this.app.screen.width, h = this.app.screen.height;
    const off = Math.hypot((sx - w / 2) / w, (sy - h / 2) / h);
    const zoomF = clamp(this.zoom / 10, 0.35, 1);
    return [clamp(1.1 - off, 0, 1) * zoomF, clamp((sx - w / 2) / (w / 2), -1, 1) * 0.7];
  }

  private onHit(t: Soldier, _by: Soldier | null, dmg: number, blocked: boolean, ranged: boolean): void {
    const [v, pan] = this.distVol(t.x, t.y);
    if (blocked) {
      if (this.sounds.clang < 3 && v > 0.05) {
        this.sounds.clang++;
        void audio.sfx(ranged ? 'arrow_shield' : 'clang', v * 0.55, 1, pan, 8);
      }
      this.spark(t.x, t.y, 1.2);
      return;
    }
    if (this.sounds.hit < 3 && v > 0.05) {
      this.sounds.hit++;
      void audio.sfx(ranged ? 'arrow_hit' : 'hit', v * 0.6, 1, pan, 8);
    }
    if (dmg > 6) this.bleed(t.x, t.y, Math.min(6, dmg / 8));
  }

  private onDeath(t: Soldier): void {
    const [v, pan] = this.distVol(t.x, t.y);
    if (this.sounds.death < 2 && v > 0.05) {
      this.sounds.death++;
      void audio.sfx(t.t.mounted ? 'horse_fall' : 'death', v * 0.6, rand(0.9, 1.1), pan, 6);
    }
    this.stampBlood(t.x, t.y, t.t.mounted ? 1.8 : 1.1);
  }

  private onShoot(t: Soldier, p: Projectile): void {
    (t.view as View).firedAt = this.sim.time;
    const [v, pan] = this.distVol(t.x, t.y);
    if (this.sounds.bow < 2 && v > 0.05) {
      this.sounds.bow++;
      void audio.sfx('bow', v * 0.45, 1, pan, 6);
    }
    const spr = new Sprite(this.texArrow);
    spr.anchor.set(0.5);
    spr.scale.set(0.95 / 40);
    this.air.addChild(spr);
    const sh = new Sprite(this.texArrow);
    sh.anchor.set(0.5);
    sh.scale.set(0.95 / 40);
    sh.tint = 0x000000;
    sh.alpha = 0.25;
    this.shadows.addChild(sh);
    p.view = { spr, sh };
  }

  private onRout(f: Formation): void {
    const own = f.side === 0;
    this.hud.message(own ? `Your ${f.cls.replace('_', ' ')} are fleeing!` : `Enemy ${f.cls.replace('_', ' ')} are routing!`, own ? 'bad' : 'good');
    if (!own) void audio.sfx('horn_retreat', 0.45, 1, 0, 1);
  }

  private onCharge(c: Soldier): void {
    const [v, pan] = this.distVol(c.x, c.y);
    if (v > 0.05) void audio.sfx('impact', v * 0.7, 1, pan, 4);
    this.dust(c.x, c.y, 4);
  }

  // ------------------------------------------------------------------ particles / decals
  private getSprite(tex: Texture): Sprite {
    const s = this.pool.pop() ?? new Sprite();
    s.texture = tex;
    s.anchor.set(0.5);
    s.visible = true;
    s.alpha = 1;
    s.tint = 0xffffff;
    s.blendMode = 'normal';
    return s;
  }
  private spawnParticle(kind: Particle['kind'], x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, tint: number, grow = 0): void {
    if (this.particles.length > 700) return;
    const spr = this.getSprite(this.texDot);
    spr.tint = tint;
    spr.scale.set(size / 32);
    this.air.addChild(spr);
    this.particles.push({ spr, x, y, z, vx, vy, vz, life, max: life, grow, kind });
  }
  private dust(x: number, y: number, n: number): void {
    const col = this.setup.biome === 'snow' ? 0xe8eef5 : this.setup.biome === 'desert' ? 0xd9b98a : 0xa89470;
    for (let i = 0; i < n; i++) this.spawnParticle('dust', x + rand(-0.8, 0.8), y + rand(-0.5, 0.5), 0.3, rand(-0.8, 0.8), rand(-0.4, 0.4), rand(0.2, 0.8), rand(0.8, 1.6), rand(1.2, 2.2), col, 1.4);
  }
  private bleed(x: number, y: number, n: number): void {
    for (let i = 0; i < n; i++) this.spawnParticle('blood', x, y, 1.2, rand(-1.5, 1.5), rand(-1, 1), rand(1, 3), rand(0.3, 0.6), rand(0.25, 0.45), 0x8a1010);
  }
  private spark(x: number, y: number, z: number): void {
    for (let i = 0; i < 4; i++) {
      this.spawnParticle('spark', x, y, z, rand(-3, 3), rand(-2, 2), rand(1, 4), rand(0.12, 0.25), 0.25, 0xffe6a0);
      this.particles[this.particles.length - 1].spr.blendMode = 'add';
    }
  }
  private stampBlood(x: number, y: number, size: number): void {
    const s = new Sprite(this.texBlood);
    s.anchor.set(0.5);
    s.position.set(x * 6, y * FY * 6);
    s.scale.set((size * 6 * rand(0.8, 1.3)) / 64, (size * 6 * FY * rand(0.8, 1.3)) / 64);
    s.rotation = rand(0, TAU);
    s.alpha = 0.75;
    this.decalBatch.addChild(s);
  }
  private stampArrow(x: number, y: number, ang: number): void {
    const s = new Sprite(this.texArrow);
    s.anchor.set(0.85, 0.5);
    s.position.set(x * 6, y * FY * 6);
    s.scale.set((0.55 * 6) / 40);
    s.rotation = ang + rand(-0.4, 0.4);
    s.alpha = 0.9;
    this.decalBatch.addChild(s);
  }

  private updateParticles(dt: number): void {
    for (const p of this.particles) {
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.kind === 'blood' || p.kind === 'spark') p.vz -= 12 * dt;
      if (p.kind === 'dust') {
        p.vx *= 0.96;
        p.vy *= 0.96;
        p.spr.scale.x += p.grow * dt * 0.03;
        p.spr.scale.y = p.spr.scale.x;
      }
      if (p.z < 0 && p.kind === 'blood') p.life = 0;
      const k = Math.max(0, p.life / p.max);
      p.spr.alpha = p.kind === 'dust' ? k * 0.45 : k;
      p.spr.position.set(p.x, p.y * FY - p.z * FZ);
      if (p.life <= 0) {
        p.spr.visible = false;
        p.spr.removeFromParent();
        this.pool.push(p.spr);
      }
    }
    this.particles = this.particles.filter((p) => p.life > 0);
  }

  private updateProjectiles(): void {
    for (const p of this.sim.projectiles) {
      const v = p.view as { spr: Sprite; sh: Sprite } | undefined;
      if (!v) continue;
      if (p.dead) {
        v.spr.destroy();
        v.sh.destroy();
        p.view = undefined;
        if (Math.random() < 0.55) this.stampArrow(p.x, p.y, Math.atan2(p.y1 - p.y0, p.x1 - p.x0) + Math.PI);
        continue;
      }
      v.spr.position.set(p.x, p.y * FY - p.z * FZ);
      // screen-space angle of velocity
      const k = Math.min(1, p.t / p.dur);
      const dzdt = (4 * p.h * (1 - 2 * k) - 1.2) / p.dur;
      const vx = (p.x1 - p.x0) / p.dur, vy = (p.y1 - p.y0) / p.dur;
      v.spr.rotation = Math.atan2(vy * FY - dzdt * FZ, vx);
      v.sh.position.set(p.x, p.y * FY);
      v.sh.rotation = Math.atan2(vy * FY, vx);
    }
  }

  // ------------------------------------------------------------------ frame
  update(dtMs: number): void {
    const dt = Math.min(0.1, dtMs / 1000);
    // camera keys
    const pan = (500 / this.zoom) * dt * (this.keys.has('shift') ? 2.2 : 1);
    if (this.keys.has('w') || this.keys.has('arrowup')) this.camY -= pan / FY;
    if (this.keys.has('s') || this.keys.has('arrowdown')) this.camY += pan / FY;
    if (this.keys.has('a') || this.keys.has('arrowleft')) this.camX -= pan;
    if (this.keys.has('d') || this.keys.has('arrowright')) this.camX += pan;
    {
      const hw = this.app.screen.width / 2 / this.zoom, hh = this.app.screen.height / 2 / this.zoom / FY;
      const W = this.sim.W, H = this.sim.H;
      this.camX = hw * 2 >= W ? W / 2 : clamp(this.camX, hw, W - hw);
      this.camY = hh * 2 >= H + 20 ? H / 2 : clamp(this.camY, hh - 12, H - hh + 4);
    }

    const speed = this.paused ? 0 : SPEEDS[this.speedIdx];
    this.acc += dt * speed;
    const step = 1 / 30;
    let n = 0;
    while (this.acc >= step && n < 6) {
      this.acc -= step;
      if (this.started) aiCommand(this.sim, 1, step);
      if (this.started) aiCommand(this.sim, 0, step);
      this.sim.update(step);
      n++;
    }
    if (n >= 6) this.acc = 0;
    this.sounds = { hit: 0, clang: 0, bow: 0, death: 0 };

    // dust from galloping horses
    if (speed > 0) {
      for (const s of this.sim.soldiers) {
        if (s.state === 'ok' && s.t.mounted && s.speed > 5 && Math.random() < dt * 4) this.dust(s.x - Math.cos(s.dir) * 1.2, s.y - Math.sin(s.dir) * 1.2, 1);
      }
    }
    this.updateParticles(dt * (speed || 0));
    this.updateProjectiles();
    if (this.decalBatch.children.length) {
      this.app.renderer.render({ container: this.decalBatch, target: this.decalRT, clear: false });
      for (const c of this.decalBatch.removeChildren()) c.destroy();
    }
    this.applyCamera();
    this.syncViews();
    this.syncBanners();
    // ambience
    this.lastAmb -= dt;
    if (this.lastAmb <= 0) {
      this.lastAmb = 0.5;
      let engaged = 0, gallop = 0;
      for (const s of this.sim.soldiers) {
        if (s.state !== 'ok') continue;
        if (s.target && s.swing > 0) engaged++;
        if (s.t.mounted && s.speed > 4) gallop++;
      }
      const zf = clamp(this.zoom / 12, 0.4, 1);
      void audio.ambience('amb_battle', clamp(engaged / 40, 0, 1) * 0.8 * zf);
      void audio.ambience('amb_gallop', clamp(gallop / 25, 0, 1) * 0.6 * zf);
    }
    this.hud.update(dt);
    if (this.sim.over && !this.ended) {
      this.endTimer += dt;
      if (this.endTimer > 1.5) this.finish(this.sim.winner === 0);
    }
  }

  private finish(won: boolean): void {
    if (this.ended) return;
    this.ended = true;
    audio.stopAmbience(1.5);
    audio.music(won ? 'sting_victory' : 'sting_defeat', 0.4);
    const outcome = this.computeOutcome(won);
    this.hud.showResults(outcome, () => this.onDone(outcome));
  }

  private computeOutcome(won: boolean): BattleOutcome {
    const mk = (): Casualties => ({ killed: new Map(), wounded: new Map(), routed: new Map() });
    const cas: [Casualties, Casualties] = [mk(), mk()];
    const lordDown: [boolean, boolean] = [false, false];
    let kills = 0;
    for (const s of this.sim.soldiers) {
      if (s.side === 1 && s.state === 'dead') kills++;
      if (s.isLord) {
        if (s.state === 'dead') lordDown[s.side] = true;
        continue;
      }
      const c = cas[s.side];
      const add = (m: Map<string, number>) => m.set(s.stackId, (m.get(s.stackId) ?? 0) + 1);
      if (s.state === 'dead') {
        const woundChance = s.side === 0 ? 0.62 : 0.45;
        add(Math.random() < woundChance ? c.wounded : c.killed);
      } else if (s.state === 'rout' || s.state === 'gone') add(c.routed);
      else if (this.retreated && s.side === 0) {
        // covering the retreat costs some men
        if (Math.random() < 0.2) add(c.killed);
      }
    }
    return { won, retreated: this.retreated, cas, lordDown, kills };
  }

  destroy(): void {
    for (const d of this.disposers) d();
    this.hud.destroy();
    audio.stopAmbience(0.5);
    this.root.destroy({ children: true });
    this.decalRT.destroy(true);
  }
}

export { CLASSES };
