// Real-time battle simulation (pure logic, no rendering).
import { TAU, angleDiff, clamp, rand } from '../core/util';
import type { TroopClass, TroopDef } from '../data/troops';

export const CLASSES: TroopClass[] = ['infantry', 'archer', 'cavalry', 'horse_archer'];
export type Shape = 'line' | 'shieldwall' | 'loose' | 'square';
export type OrderType = 'hold' | 'move' | 'charge' | 'follow' | 'retreat';

export interface BattleEvents {
  hit(s: Soldier, by: Soldier | null, dmg: number, blocked: boolean, ranged: boolean): void;
  death(s: Soldier, by: Soldier | null): void;
  shoot(s: Soldier, p: Projectile): void;
  swing(s: Soldier): void;
  rout(f: Formation): void;
  charge(s: Soldier, target: Soldier): void;
}

export class Soldier {
  id: number;
  side: number;
  f: Formation;
  t: TroopDef;
  x: number;
  y: number;
  vx = 0;
  vy = 0;
  dir: number;
  hp: number;
  maxHp: number;
  state: 'ok' | 'dead' | 'rout' | 'gone' = 'ok';
  target: Soldier | null = null;
  retarget = 0;
  atkCd = 0;
  swing = 0; // >0 while swing animation plays
  swingHit = false;
  shootT = 0; // >0 while drawing bow
  ammo: number;
  slotX = 0;
  slotY = 0;
  hasSlot = false;
  animT = Math.random() * 10;
  deadT = 0;
  flash = 0;
  isLord = false;
  radius: number;
  stackId: string;
  kills = 0;
  speed = 0;
  onWall = false;
  // render hook
  view: unknown = null;

  constructor(id: number, side: number, f: Formation, t: TroopDef, x: number, y: number, dir: number) {
    this.id = id;
    this.side = side;
    this.f = f;
    this.t = t;
    this.x = x;
    this.y = y;
    this.dir = dir;
    this.hp = this.maxHp = t.hp;
    this.ammo = t.ranged?.ammo ?? 0;
    this.radius = t.mounted ? 1.2 : 0.42;
    this.stackId = t.id;
  }
  get alive(): boolean {
    return this.state === 'ok';
  }
  get active(): boolean {
    return this.state === 'ok';
  }
}

export class Formation {
  side: number;
  idx: number;
  cls: TroopClass;
  units: Soldier[] = [];
  order: OrderType = 'hold';
  cx = 0;
  cy = 0;
  facing = -Math.PI / 2;
  files = 20;
  shape: Shape = 'line';
  fireAtWill = true;
  attackF: Formation | null = null;
  morale = 100;
  initial = 0;
  routed = false;
  selected = false;
  ai: boolean;
  aiT = 0;
  center = { x: 0, y: 0 };
  engaged = 0;
  lastCasualty = 0;
  advancing = false;
  advT = 0;
  constructor(side: number, idx: number, cls: TroopClass, ai: boolean) {
    this.side = side;
    this.idx = idx;
    this.cls = cls;
    this.ai = ai;
  }
  get alive(): Soldier[] {
    return this.units.filter((u) => u.state === 'ok');
  }
  get count(): number {
    let n = 0;
    for (const u of this.units) if (u.state === 'ok') n++;
    return n;
  }
  get ranged(): boolean {
    return this.cls === 'archer' || this.cls === 'horse_archer';
  }
  get mounted(): boolean {
    return this.cls === 'cavalry' || this.cls === 'horse_archer';
  }
  spacing(): [number, number] {
    const m = this.mounted;
    switch (this.shape) {
      case 'shieldwall':
        return m ? [2.2, 3.2] : [0.95, 1.2];
      case 'loose':
        return m ? [4.2, 5] : [2.6, 2.8];
      case 'square':
        return m ? [2.4, 3.2] : [1.25, 1.35];
      default:
        return m ? [2.6, 3.6] : [1.3, 1.6];
    }
  }
}

export interface Projectile {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  t: number;
  dur: number;
  h: number; // arc height
  shooter: Soldier;
  dmg: number;
  x: number;
  y: number;
  z: number;
  dead: boolean;
  view?: unknown;
  ang: number;
}

export interface Wall {
  y: number; // wall line (defenders have y < wall.y when defenderSide's spawn is north)
  breaches: [number, number][]; // x ranges that are open
  height: number;
}

class Grid {
  cell = 4;
  w: number;
  h: number;
  cells: Soldier[][];
  constructor(W: number, H: number) {
    this.w = Math.ceil(W / this.cell) + 2;
    this.h = Math.ceil(H / this.cell) + 2;
    this.cells = Array.from({ length: this.w * this.h }, () => []);
  }
  clear(): void {
    for (const c of this.cells) c.length = 0;
  }
  key(x: number, y: number): number {
    const cx = clamp(Math.floor(x / this.cell) + 1, 0, this.w - 1);
    const cy = clamp(Math.floor(y / this.cell) + 1, 0, this.h - 1);
    return cy * this.w + cx;
  }
  add(s: Soldier): void {
    this.cells[this.key(s.x, s.y)].push(s);
  }
  query(x: number, y: number, r: number, out: Soldier[]): Soldier[] {
    out.length = 0;
    const c = this.cell;
    const x0 = clamp(Math.floor((x - r) / c) + 1, 0, this.w - 1), x1 = clamp(Math.floor((x + r) / c) + 1, 0, this.w - 1);
    const y0 = clamp(Math.floor((y - r) / c) + 1, 0, this.h - 1), y1 = clamp(Math.floor((y + r) / c) + 1, 0, this.h - 1);
    for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) for (const s of this.cells[cy * this.w + cx]) out.push(s);
    return out;
  }
}

export interface SideInfo {
  name: string;
  color: number;
  reserves: { t: TroopDef; isLord?: boolean }[];
  initial: number;
  spawnY: number;
  facing: number;
  lord: Soldier | null;
  routedAll: boolean;
}

export class Battle {
  W: number;
  H: number;
  soldiers: Soldier[] = [];
  formations: Formation[][] = [[], []];
  projectiles: Projectile[] = [];
  sides: SideInfo[] = [];
  time = 0;
  over = false;
  winner = -1;
  grid: Grid;
  ev: BattleEvents;
  height: (x: number, y: number) => number;
  wall: Wall | null = null;
  defenderSide = -1;
  maxOnField: number;
  playerSide = 0;
  private nextId = 1;
  private tmp: Soldier[] = [];
  private tmp2: Soldier[] = [];
  started = false;

  constructor(W: number, H: number, ev: BattleEvents, height: (x: number, y: number) => number, maxOnField: number) {
    this.W = W;
    this.H = H;
    this.ev = ev;
    this.height = height;
    this.grid = new Grid(W, H);
    this.maxOnField = maxOnField;
    for (let s = 0; s < 2; s++) for (let i = 0; i < 4; i++) this.formations[s].push(new Formation(s, i, CLASSES[i], s !== 0));
  }

  addSide(info: Omit<SideInfo, 'lord' | 'routedAll' | 'initial'>): void {
    this.sides.push({ ...info, lord: null, routedAll: false, initial: info.reserves.length });
  }

  /** Spawn units from reserves up to the field cap share. */
  deployInitial(): void {
    const total = this.sides[0].reserves.length + this.sides[1].reserves.length;
    for (let s = 0; s < 2; s++) {
      const share = Math.round((this.maxOnField * this.sides[s].reserves.length) / Math.max(1, total));
      const n = Math.min(this.sides[s].reserves.length, Math.max(share, Math.min(this.sides[s].reserves.length, 30)));
      this.spawnFromReserve(s, n, true);
    }
  }

  private spawnFromReserve(side: number, n: number, initial: boolean): void {
    const info = this.sides[side];
    const batch = info.reserves.splice(0, n);
    const byCls = new Map<number, { t: TroopDef; isLord?: boolean }[]>();
    for (const r of batch) {
      const fi = CLASSES.indexOf(r.t.cls);
      if (!byCls.has(fi)) byCls.set(fi, []);
      byCls.get(fi)!.push(r);
    }
    const fwdX = Math.cos(info.facing), fwdY = Math.sin(info.facing);
    const rtX = -fwdY, rtY = fwdX;
    const infCount = (byCls.get(0)?.length ?? 0) + this.formations[side][0].count;
    const infFiles = Math.max(10, Math.min(48, Math.ceil(infCount / 3)));
    const infW = infFiles * this.formations[side][0].spacing()[0];
    const FWD = [10, -6, 2, 2];
    for (const [fi, list] of byCls) {
      const f = this.formations[side][fi];
      if (initial || f.count === 0) {
        const n = list.length + f.count;
        if (fi === 0) f.files = infFiles;
        else if (fi === 1) f.files = Math.max(10, Math.min(50, Math.ceil(n / 2)));
        else f.files = Math.max(5, Math.min(24, Math.ceil(n / 3)));
        const w = f.files * f.spacing()[0];
        const lat = fi >= 2 ? (fi === 2 ? -1 : 1) * (infW / 2 + 14 + w / 2) : 0;
        f.cx = clamp(this.W / 2 + rtX * lat + fwdX * FWD[fi], 10, this.W - 10);
        f.cy = info.spawnY + rtY * lat + fwdY * FWD[fi];
        f.facing = info.facing;
      }
      for (const r of list) {
        const x = clamp(f.cx + rand(-10, 10), 2, this.W - 2);
        const y = initial ? f.cy : info.spawnY < this.H / 2 ? 1 : this.H - 1;
        const s = new Soldier(this.nextId++, side, f, r.t, x, y, info.facing);
        if (r.isLord) {
          s.isLord = true;
          s.hp = s.maxHp = r.t.hp * 2.2;
          info.lord = s;
        }
        f.units.push(s);
        f.initial++;
        this.soldiers.push(s);
      }
      this.assignSlots(f, initial);
    }
  }

  // ---------------------------------------------------------------- formation geometry
  slotOffsets(f: Formation, n: number): [number, number][] {
    const [sx, sy] = f.spacing();
    const out: [number, number][] = [];
    if (f.shape === 'square' && n > 8) {
      const side = Math.max(2, Math.ceil(n / 4));
      const half = (side * sx) / 2;
      for (let i = 0; i < n; i++) {
        const edge = i % 4, k = Math.floor(i / 4), ring = Math.floor(k / side);
        const p = -half + (k % side) * sx + sx / 2;
        const o = half - ring * sy;
        out.push(edge === 0 ? [p, -o] : edge === 1 ? [o, p] : edge === 2 ? [-p, o] : [-o, -p]);
      }
      return out;
    }
    const files = Math.max(1, Math.min(f.files, n));
    const ranks = Math.ceil(n / files);
    for (let r = 0; r < ranks; r++) {
      const inRank = Math.min(files, n - r * files);
      for (let i = 0; i < inRank; i++) {
        const lat = (i - (inRank - 1) / 2) * sx + (r % 2 ? sx * 0.25 : 0);
        out.push([lat, r * sy]);
      }
    }
    return out;
  }

  /** Assign slot targets to alive units, minimising crossing. */
  assignSlots(f: Formation, snap = false): void {
    const units = f.alive;
    if (!units.length) return;
    const offs = this.slotOffsets(f, units.length);
    const fx = Math.cos(f.facing), fy = Math.sin(f.facing);
    const rx = -fy, ry = fx; // right vector
    // world slot positions (rank depth goes backwards = -forward)
    const slots = offs.map(([lat, depth]) => [f.cx + rx * lat - fx * depth, f.cy + ry * lat - fy * depth, depth, lat] as [number, number, number, number]);
    // sort units by projected depth then lateral; same for slots
    const proj = (x: number, y: number) => [(x - f.cx) * -fx + (y - f.cy) * -fy, (x - f.cx) * rx + (y - f.cy) * ry];
    // prioritise heavy units front
    const scored = units.map((u) => {
      const [d, l] = proj(u.x, u.y);
      const pref = f.ranged ? 0 : -(u.t.def + u.t.hp / 20) * 0.6;
      return { u, d: d + pref, l };
    });
    scored.sort((a, b) => a.d - b.d);
    const sortedSlots = slots.map((s, i) => ({ s, i })).sort((a, b) => a.s[2] - b.s[2] || a.s[3] - b.s[3]);
    // process rank by rank
    let k = 0;
    while (k < scored.length) {
      const depth = sortedSlots[k].s[2];
      let e = k;
      while (e < sortedSlots.length && Math.abs(sortedSlots[e].s[2] - depth) < 0.01) e++;
      const rankUnits = scored.slice(k, e).sort((a, b) => a.l - b.l);
      const rankSlots = sortedSlots.slice(k, e).sort((a, b) => a.s[3] - b.s[3]);
      for (let i = 0; i < rankUnits.length; i++) {
        const u = rankUnits[i].u;
        u.slotX = clamp(rankSlots[i].s[0], 2, this.W - 2);
        u.slotY = clamp(rankSlots[i].s[1], 2, this.H - 2);
        u.hasSlot = true;
        if (snap) {
          u.x = u.slotX;
          u.y = u.slotY;
          u.dir = f.facing;
        }
      }
      k = e;
    }
  }

  /** Bounding info for UI: [cx, cy, frontWidth, depth] */
  formationExtent(f: Formation): [number, number] {
    const n = f.count;
    const [sx, sy] = f.spacing();
    const files = Math.min(f.files, n);
    return [files * sx, Math.ceil(n / Math.max(1, files)) * sy];
  }

  // ---------------------------------------------------------------- orders
  orderMove(f: Formation, x: number, y: number, facing?: number, width?: number): void {
    f.order = 'move';
    f.attackF = null;
    f.cx = clamp(x, 4, this.W - 4);
    f.cy = clamp(y, 4, this.H - 4);
    if (facing !== undefined) f.facing = facing;
    if (width !== undefined) {
      const [sx] = f.spacing();
      f.files = clamp(Math.round(width / sx) + 1, 1, 200);
    }
    for (const u of f.units) u.target = null;
    this.assignSlots(f, !this.started);
  }
  orderCharge(f: Formation, target: Formation | null = null): void {
    f.order = 'charge';
    f.attackF = target;
    for (const u of f.units) u.retarget = 0;
  }
  orderHold(f: Formation): void {
    if (f.order === 'charge' || f.order === 'retreat') {
      const c = this.centroid(f);
      f.cx = c.x;
      f.cy = c.y;
    }
    f.order = 'hold';
    f.attackF = null;
    for (const u of f.units) u.target = null;
    this.assignSlots(f);
  }
  orderRetreat(f: Formation): void {
    f.order = 'retreat';
  }
  setShape(f: Formation, s: Shape): void {
    f.shape = s;
    this.assignSlots(f);
  }

  centroid(f: Formation): { x: number; y: number } {
    let x = 0, y = 0, n = 0;
    for (const u of f.units) if (u.state === 'ok') {
      x += u.x;
      y += u.y;
      n++;
    }
    return n ? { x: x / n, y: y / n } : { x: f.cx, y: f.cy };
  }

  // ---------------------------------------------------------------- main update
  update(dt: number): void {
    if (this.over) return;
    if (this.started) this.time += dt;
    this.grid.clear();
    for (const s of this.soldiers) if (s.state === 'ok') this.grid.add(s);
    for (let side = 0; side < 2; side++) for (const f of this.formations[side]) {
      f.center = this.centroid(f);
      f.engaged = 0;
    }
    if (this.started) for (let side = 0; side < 2; side++) for (const f of this.formations[side]) this.updateAdvance(f, dt);
    for (const s of this.soldiers) {
      if (s.state === 'dead') {
        s.deadT += dt;
        continue;
      }
      if (s.state === 'gone') continue;
      this.updateSoldier(s, dt);
    }
    this.updateProjectiles(dt);
    if (this.started) {
      this.updateMorale(dt);
      this.reinforce();
      this.checkEnd();
    }
  }

  /** Charging foot formations march in line until close, then break into individual fights. */
  private updateAdvance(f: Formation, dt: number): void {
    if (f.order !== 'charge' || f.mounted || !f.count || (f.ranged && f.units.some((u) => u.state === 'ok' && u.ammo > 0))) {
      f.advancing = false;
      return;
    }
    let tgt = f.attackF && f.attackF.count ? f.attackF : null;
    if (!tgt) {
      let bd = 1e12;
      for (const o of this.formations[1 - f.side]) {
        if (!o.count) continue;
        const d = (o.center.x - f.center.x) ** 2 + (o.center.y - f.center.y) ** 2;
        if (d < bd) {
          bd = d;
          tgt = o;
        }
      }
    }
    if (!tgt) return;
    // distance from our front to their closest soldier (approx via centres and depth)
    const d = Math.hypot(tgt.center.x - f.center.x, tgt.center.y - f.center.y);
    const [, depth] = this.formationExtent(f);
    const [, tdepth] = this.formationExtent(tgt);
    const gap = d - depth / 2 - tdepth / 2;
    if (gap < 18 || f.engaged > 2) {
      f.advancing = false;
      return;
    }
    f.advancing = true;
    f.advT -= dt;
    if (f.advT > 0) return;
    f.advT = 0.7;
    const a = Math.atan2(tgt.center.y - f.center.y, tgt.center.x - f.center.x);
    f.facing = a;
    const step = Math.min(gap - 8, 9);
    f.cx = clamp(f.center.x + Math.cos(a) * step, 4, this.W - 4);
    f.cy = clamp(f.center.y + Math.sin(a) * step, 4, this.H - 4);
    this.assignSlots(f);
  }

  private nearestEnemy(s: Soldier, r: number, inForm: Formation | null = null): Soldier | null {
    const near = this.grid.query(s.x, s.y, r, this.tmp);
    let best: Soldier | null = null, bd = r * r;
    for (const o of near) {
      if (o.side === s.side || o.state !== 'ok') continue;
      if (inForm && o.f !== inForm) continue;
      const d = (o.x - s.x) ** 2 + (o.y - s.y) ** 2;
      if (d < bd) {
        bd = d;
        best = o;
      }
    }
    return best;
  }

  private nearestEnemyGlobal(s: Soldier, inForm: Formation | null): Soldier | null {
    let best: Soldier | null = null, bd = 1e12;
    const list = inForm ? inForm.units : this.soldiers;
    for (const o of list) {
      if (o.side === s.side || o.state !== 'ok') continue;
      const d = (o.x - s.x) ** 2 + (o.y - s.y) ** 2;
      if (d < bd) {
        bd = d;
        best = o;
      }
    }
    return best;
  }

  private updateSoldier(s: Soldier, dt: number): void {
    const t = s.t;
    s.animT += dt;
    s.flash = Math.max(0, s.flash - dt * 4);
    s.atkCd -= dt;
    if (s.swing > 0) {
      s.swing -= dt;
      if (!s.swingHit && s.swing < 0.32) {
        s.swingHit = true;
        if (s.target && s.target.state === 'ok') this.resolveMelee(s, s.target);
      }
    }
    let gx = s.x, gy = s.y; // goal
    let maxSpeed = t.speed;
    let wantFace: number | null = null;
    const f = s.f;

    if (s.state === 'rout') {
      // flee towards own edge
      const edgeY = this.sides[s.side].spawnY < this.H / 2 ? -10 : this.H + 10;
      gx = s.x + (s.x < this.W / 2 ? -20 : 20) * 0.3;
      gy = edgeY;
      maxSpeed *= 1.05;
      if (s.y < 1 || s.y > this.H - 1 || s.x < 1 || s.x > this.W - 1) {
        s.state = 'gone';
        return;
      }
    } else if (!this.started) {
      // deployment: idle in slot
      gx = s.slotX;
      gy = s.slotY;
      wantFace = f.facing;
    } else {
      s.retarget -= dt;
      const ranged = t.ranged && s.ammo > 0;
      // --- target selection
      if (s.retarget <= 0) {
        s.retarget = 0.3 + Math.random() * 0.3;
        if (f.advancing) {
          s.target = this.nearestEnemy(s, 5);
        } else if (f.order === 'charge' || f.order === 'follow') {
          s.target = (f.attackF && f.attackF.count ? this.nearestEnemy(s, 30, f.attackF) : null) ??
            this.nearestEnemy(s, 30) ?? this.nearestEnemyGlobal(s, f.attackF && f.attackF.count ? f.attackF : null);
        } else if (f.order === 'retreat') {
          s.target = null;
        } else {
          const leash = f.mounted ? 7 : 9;
          const e = this.nearestEnemy(s, leash);
          if (e && (Math.hypot(e.x - s.slotX, e.y - s.slotY) < leash + 4 || Math.hypot(e.x - s.x, e.y - s.y) < 2.5)) s.target = e;
          else if (!ranged) s.target = null;
          else if (s.target && Math.hypot(s.target.x - s.x, s.target.y - s.y) > t.ranged!.range * 1.05) s.target = null;
        }
        // ranged units pick shooting targets
        if (ranged && f.fireAtWill) {
          const close = this.nearestEnemy(s, 3.5);
          if (close) s.target = close;
          else if (!s.target || Math.random() < 0.25) {
            const rng = t.ranged!.range * (s.onWall ? 1.2 : 1);
            const tf = f.attackF && f.attackF.count ? f.attackF : null;
            const cand = tf ? this.nearestEnemy(s, rng, tf) : this.nearestEnemy(s, rng);
            s.target = cand ?? (f.order === 'charge' ? s.target : null);
          }
        }
      }
      const tg = s.target && s.target.state === 'ok' ? s.target : null;
      if (!tg) s.target = null;
      const dToT = tg ? Math.hypot(tg.x - s.x, tg.y - s.y) : 1e9;
      const reach = t.reach + s.radius + (tg ? tg.radius : 0);
      const shootRange = ranged ? t.ranged!.range * (s.onWall ? 1.2 : 1) : 0;

      if (tg && ranged && dToT > 3.5 && dToT < shootRange && f.fireAtWill) {
        // --- shooting
        const mountedArcher = t.cls === 'horse_archer';
        if (mountedArcher) {
          // skirmish: keep distance
          const desired = 45;
          const ang = Math.atan2(s.y - tg.y, s.x - tg.x);
          const orbit = ang + 0.6 * (s.id % 2 ? 1 : -1);
          const r = dToT < desired ? desired + 12 : dToT > desired + 25 ? desired : dToT;
          gx = tg.x + Math.cos(orbit) * r;
          gy = tg.y + Math.sin(orbit) * r;
          if (f.order !== 'charge') {
            gx = (gx + s.slotX) / 2;
            gy = (gy + s.slotY) / 2;
          }
        } else if (f.order === 'charge' && dToT > shootRange * 0.85) {
          gx = tg.x;
          gy = tg.y;
        } else {
          gx = s.slotX;
          gy = s.slotY;
          maxSpeed *= 0.6;
        }
        wantFace = Math.atan2(tg.y - s.y, tg.x - s.x);
        const still = Math.hypot(s.vx, s.vy) < (mountedArcher ? 99 : 0.8);
        if (s.shootT > 0) {
          s.shootT -= dt;
          if (s.shootT <= 0) this.fire(s, tg);
        } else if (s.atkCd <= 0 && still) {
          s.shootT = mountedArcher ? 0.55 : 0.75;
          s.atkCd = (mountedArcher ? 2.6 : 2.3) + Math.random() * 0.8;
          s.animT = 0;
        }
      } else if (tg && (!ranged || dToT <= 3.5 || f.order === 'charge') && (f.order === 'charge' || dToT < 14 || !s.hasSlot)) {
        // --- melee
        s.shootT = 0;
        if (dToT > reach * 0.92) {
          gx = tg.x;
          gy = tg.y;
          if (t.mounted && f.order === 'charge') {
            // aim a bit beyond the target for a ride-through charge
            const a = Math.atan2(tg.y - s.y, tg.x - s.x);
            gx += Math.cos(a) * 6;
            gy += Math.sin(a) * 6;
          }
        } else {
          f.engaged++;
          wantFace = Math.atan2(tg.y - s.y, tg.x - s.x);
          if (!t.mounted) {
            gx = s.x;
            gy = s.y;
          } else {
            // cavalry keeps moving slowly while fighting
            gx = s.x + Math.cos(s.dir) * 2;
            gy = s.y + Math.sin(s.dir) * 2;
            maxSpeed *= 0.35;
          }
          if (s.atkCd <= 0 && s.swing <= 0) {
            s.swing = t.mounted ? 0.7 : 0.62;
            s.swingHit = false;
            s.atkCd = (t.mounted ? 1.5 : 1.25) + Math.random() * 0.6 + (t.atk > 15 ? 0.15 : 0);
            s.animT = 0;
            this.ev.swing(s);
          }
        }
      } else if (f.order === 'retreat') {
        gx = s.x;
        gy = this.sides[s.side].spawnY < this.H / 2 ? -5 : this.H + 5;
        if (s.y < 2 || s.y > this.H - 2) {
          s.state = 'gone';
          return;
        }
      } else {
        // --- return to slot
        gx = s.slotX;
        gy = s.slotY;
        if (Math.hypot(gx - s.x, gy - s.y) < 1.5) wantFace = f.facing;
        s.shootT = 0;
      }
      if (s.swing > 0) {
        maxSpeed *= t.mounted ? 0.5 : 0.15;
      }
    }

    // --- siege wall routing
    if (this.wall && s.state !== 'gone') [gx, gy] = this.routeWall(s, gx, gy);

    // --- steering
    const dx = gx - s.x, dy = gy - s.y;
    const d = Math.hypot(dx, dy);
    let dvx = 0, dvy = 0;
    if (d > 0.15) {
      const slow = d < 3 ? Math.max(0.25, d / 3) : 1;
      // formation moves together: slower units in front wait
      let sp = maxSpeed * slow;
      if (f.order === 'move' && !t.mounted && d > 3 && s.state === 'ok') sp = Math.min(sp, t.speed * 0.85);
      dvx = (dx / d) * sp;
      dvy = (dy / d) * sp;
    }
    // separation
    const near = this.grid.query(s.x, s.y, 2.2, this.tmp2);
    let px = 0, py = 0;
    for (const o of near) {
      if (o === s || o.state !== 'ok') continue;
      const ox = s.x - o.x, oy = s.y - o.y;
      const dd = ox * ox + oy * oy;
      const min = s.radius + o.radius;
      if (dd < min * min && dd > 1e-6) {
        const dl = Math.sqrt(dd);
        const push = (min - dl) / min;
        const w = o.t.mounted && !s.t.mounted ? 2.2 : o.side !== s.side ? 1.4 : 1;
        px += (ox / dl) * push * w;
        py += (oy / dl) * push * w;
      }
    }
    const acc = t.mounted ? 5.5 : 9;
    s.vx += (dvx - s.vx) * Math.min(1, acc * dt) + px * 6 * dt * 3;
    s.vy += (dvy - s.vy) * Math.min(1, acc * dt) + py * 6 * dt * 3;
    const sp = Math.hypot(s.vx, s.vy);
    const cap = maxSpeed * 1.25 + 1;
    if (sp > cap) {
      s.vx *= cap / sp;
      s.vy *= cap / sp;
    }
    s.x = clamp(s.x + s.vx * dt, 0.5, this.W - 0.5);
    s.y = clamp(s.y + s.vy * dt, -2, this.H + 2);
    if (this.wall) this.collideWall(s);
    s.speed = Math.hypot(s.vx, s.vy);
    // facing
    if (wantFace === null && s.speed > 0.6) wantFace = Math.atan2(s.vy, s.vx);
    if (wantFace !== null) {
      const diff = angleDiff(s.dir, wantFace);
      const turn = (t.mounted ? 3.2 : 7) * dt;
      s.dir += clamp(diff, -turn, turn);
      s.dir = ((s.dir % TAU) + TAU) % TAU;
    }
    // cav charge impact
    if (t.mounted && s.state === 'ok' && s.speed > 6 && this.started) {
      const hitR = s.radius + 0.6;
      const near2 = this.grid.query(s.x, s.y, hitR + 0.5, this.tmp);
      for (const o of near2) {
        if (o.side === s.side || o.state !== 'ok' || o.t.mounted) continue;
        if ((o.x - s.x) ** 2 + (o.y - s.y) ** 2 > hitR * hitR) continue;
        if (Math.abs(angleDiff(s.dir, Math.atan2(o.y - s.y, o.x - s.x))) > 1.1) continue;
        if (s.atkCd > 0.6) continue;
        this.chargeImpact(s, o);
        break;
      }
    }
  }

  private chargeImpact(c: Soldier, o: Soldier): void {
    // braced spears in front hurt the horse instead
    const facingCav = Math.abs(angleDiff(o.dir, Math.atan2(c.y - o.y, c.x - o.x))) < 1.0;
    const braced = o.t.antiCav > 1.5 && facingCav && o.speed < 1.2 && o.f.order !== 'charge';
    c.atkCd = 1.1;
    this.ev.charge(c, o);
    if (braced) {
      const dmg = o.t.atk * o.t.antiCav * 2.4 * rand(0.8, 1.2);
      this.applyDamage(c, o, dmg, false, false);
      c.vx *= 0.2;
      c.vy *= 0.2;
      return;
    }
    const sp = Math.hypot(c.vx, c.vy);
    const dmg = c.t.atk * (1 + c.t.charge * (sp / 10)) * rand(0.9, 1.3) - o.t.def * 0.4;
    const blocked = facingCav && Math.random() < o.t.shield * (o.f.shape === 'shieldwall' ? 0.55 : 0.25);
    this.applyDamage(o, c, blocked ? dmg * 0.25 : dmg, blocked, false);
    // knockback
    o.vx += c.vx * 0.6;
    o.vy += c.vy * 0.6;
    c.vx *= 0.82;
    c.vy *= 0.82;
    o.f.morale -= 0.6;
  }

  private resolveMelee(a: Soldier, d: Soldier): void {
    const dist = Math.hypot(d.x - a.x, d.y - a.y);
    if (dist > a.t.reach + a.radius + d.radius + 0.6) return;
    const angToA = Math.atan2(a.y - d.y, a.x - d.x);
    const rel = Math.abs(angleDiff(d.dir, angToA));
    const front = rel < 1.1;
    const rear = rel > 2.2;
    let dmg = a.t.atk * rand(0.75, 1.3);
    if (a.t.antiCav > 1 && d.t.mounted) dmg *= a.t.antiCav;
    if (a.t.mounted && !d.t.mounted) dmg *= 1.15 + Math.min(0.6, a.speed / 14) * a.t.charge;
    if (!front) dmg *= rear ? 1.6 : 1.3;
    if (a.isLord) dmg *= 1.4;
    const hA = this.height(a.x, a.y), hD = this.height(d.x, d.y);
    dmg *= 1 + clamp((hA - hD) / 12, -0.15, 0.25);
    dmg -= d.t.def * 0.55;
    dmg = Math.max(3, dmg);
    // hit chance
    const hitChance = clamp(0.68 + (a.t.atk - d.t.def) * 0.012, 0.35, 0.92);
    if (Math.random() > hitChance) return;
    let block = 0;
    if (front && d.t.shield > 0) {
      block = d.t.shield * (d.f.shape === 'shieldwall' ? 1.45 : 1) * (d.swing > 0 ? 0.55 : 1);
    }
    if (Math.random() < block) {
      this.ev.hit(d, a, 0, true, false);
      return;
    }
    this.applyDamage(d, a, dmg, false, false);
  }

  private applyDamage(d: Soldier, by: Soldier | null, dmg: number, blocked: boolean, ranged: boolean): void {
    if (d.state !== 'ok') return;
    if (d.onWall && ranged) dmg *= 0.55;
    d.hp -= dmg;
    d.flash = 1;
    this.ev.hit(d, by, dmg, blocked, ranged);
    if (d.hp <= 0) {
      d.state = 'dead';
      d.deadT = 0;
      d.animT = 0;
      d.f.lastCasualty = this.time;
      if (by) by.kills++;
      // morale shock to the formation
      d.f.morale -= (100 / Math.max(8, d.f.initial)) * 0.9 * (d.isLord ? 6 : 1);
      if (d.isLord) for (const f of this.formations[d.side]) f.morale -= 18;
      this.ev.death(d, by);
    }
  }

  // ---------------------------------------------------------------- ranged
  private fire(s: Soldier, tg: Soldier): void {
    if (s.ammo <= 0) return;
    s.ammo--;
    const r = s.t.ranged!;
    const d = Math.hypot(tg.x - s.x, tg.y - s.y);
    const speed = 48;
    const dur = Math.max(0.35, d / speed);
    // lead target
    let tx = tg.x + tg.vx * dur, ty = tg.y + tg.vy * dur;
    const scatter = (1 - r.acc) * d * 0.09 + 0.35 + (s.t.mounted ? 0.8 : 0);
    const a = Math.random() * TAU, m = Math.random() * scatter;
    tx += Math.cos(a) * m;
    ty += Math.sin(a) * m;
    const p: Projectile = {
      x0: s.x, y0: s.y, x1: tx, y1: ty, t: 0, dur, h: Math.min(28, d * 0.22) + 1.5, shooter: s,
      dmg: r.dmg * rand(0.85, 1.15) * (s.onWall ? 1.15 : 1), x: s.x, y: s.y, z: 1.5, dead: false, ang: 0,
    };
    this.projectiles.push(p);
    this.ev.shoot(s, p);
  }

  private updateProjectiles(dt: number): void {
    for (const p of this.projectiles) {
      if (p.dead) continue;
      p.t += dt;
      const k = Math.min(1, p.t / p.dur);
      const px = p.x, py = p.y, pz = p.z;
      p.x = p.x0 + (p.x1 - p.x0) * k;
      p.y = p.y0 + (p.y1 - p.y0) * k;
      p.z = 1.5 + 4 * p.h * k * (1 - k) - k * 1.2;
      p.ang = Math.atan2(p.y - py - (p.z - pz) * 1.0, p.x - px);
      if (k >= 1) {
        p.dead = true;
        // impact
        const near = this.grid.query(p.x, p.y, 1.2, this.tmp);
        let best: Soldier | null = null, bd = 1e9;
        for (const o of near) {
          if (o.state !== 'ok') continue;
          const d = (o.x - p.x) ** 2 + (o.y - p.y) ** 2;
          const r = o.radius + 0.35;
          if (d < r * r && d < bd) {
            bd = d;
            best = o;
          }
        }
        if (best && (best.side !== p.shooter.side || Math.random() < 0.3)) {
          const ang = Math.atan2(p.y0 - best.y, p.x0 - best.x);
          const front = Math.abs(angleDiff(best.dir, ang)) < 1.2;
          const blockC = front ? best.t.shield * (best.f.shape === 'shieldwall' ? 1.7 : best.f.shape === 'loose' ? 0.8 : 1.15) : 0;
          if (Math.random() < blockC) this.ev.hit(best, p.shooter, 0, true, true);
          else {
            let dmg = p.dmg - best.t.def * 0.35;
            if (best.f.shape === 'loose') dmg *= 0.9;
            this.applyDamage(best, p.shooter, Math.max(2, dmg), false, true);
          }
        }
      }
    }
    if (this.projectiles.length > 600 || Math.random() < 0.05) this.projectiles = this.projectiles.filter((p) => !p.dead || p.view);
  }

  // ---------------------------------------------------------------- morale
  private updateMorale(dt: number): void {
    for (let side = 0; side < 2; side++) {
      const lord = this.sides[side].lord;
      for (const f of this.formations[side]) {
        const n = f.count;
        if (!n) continue;
        // recover slowly when not taking losses
        if (this.time - f.lastCasualty > 6) f.morale = Math.min(100, f.morale + dt * 1.5);
        if (lord && lord.state === 'ok' && Math.hypot(lord.x - f.center.x, lord.y - f.center.y) < 30) f.morale = Math.min(100, f.morale + dt * 1.2);
        // side strength comparison
        const ratio = this.sideStrength(side) / Math.max(1, this.sideStrength(1 - side));
        if (ratio < 0.35) f.morale -= dt * 2.2;
        if (f.morale < 22 && !f.routed) {
          f.routed = true;
          this.ev.rout(f);
        }
        if (f.routed) {
          for (const u of f.units) if (u.state === 'ok' && Math.random() < dt * 0.9) u.state = 'rout';
        }
      }
    }
  }

  sideStrength(side: number): number {
    let p = 0;
    for (const s of this.soldiers) if (s.side === side && s.state === 'ok') p += s.t.hp + s.t.atk * 4;
    for (const r of this.sides[side].reserves) p += r.t.hp + r.t.atk * 4;
    return p;
  }

  sideCount(side: number): number {
    let n = 0;
    for (const s of this.soldiers) if (s.side === side && s.state === 'ok') n++;
    return n + this.sides[side].reserves.length;
  }

  private reinforce(): void {
    for (let side = 0; side < 2; side++) {
      const info = this.sides[side];
      if (!info.reserves.length) continue;
      let onField = 0;
      for (const s of this.soldiers) if (s.side === side && s.state === 'ok') onField++;
      const cap = Math.round(this.maxOnField * (info.initial / Math.max(1, this.sides[0].initial + this.sides[1].initial)));
      if (onField < cap * 0.6) {
        this.spawnFromReserve(side, Math.min(info.reserves.length, Math.round(cap - onField)), false);
        for (const f of this.formations[side]) if (f.ai || side === this.playerSide) this.assignSlots(f);
      }
    }
  }

  private checkEnd(): void {
    for (let side = 0; side < 2; side++) {
      if (this.sideCount(side) === 0) {
        this.over = true;
        this.winner = 1 - side;
        return;
      }
    }
  }

  // ---------------------------------------------------------------- siege wall
  private onDefSide(y: number): boolean {
    const defNorth = this.sides[this.defenderSide].spawnY < this.H / 2;
    return defNorth ? y < this.wall!.y : y > this.wall!.y;
  }

  private routeWall(s: Soldier, gx: number, gy: number): [number, number] {
    const w = this.wall!;
    if (s.onWall) return [s.x, s.y];
    const a = this.onDefSide(s.y), b = this.onDefSide(gy);
    if (a === b) return [gx, gy];
    // need to cross: find nearest breach
    let bx = s.x, bestD = 1e9;
    for (const [x0, x1] of w.breaches) {
      const cx = clamp(s.x, x0 + 1.2, x1 - 1.2);
      const d = Math.abs(cx - s.x) + Math.abs(cx - gx) * 0.3;
      if (d < bestD) {
        bestD = d;
        bx = cx;
      }
    }
    const inBreach = w.breaches.some(([x0, x1]) => s.x > x0 + 0.5 && s.x < x1 - 0.5);
    if (inBreach && Math.abs(s.y - w.y) < 5) return [s.x, gy > w.y ? w.y + 6 : w.y - 6];
    const side = s.y < w.y ? -3 : 3;
    return [bx, w.y + side];
  }

  private collideWall(s: Soldier): void {
    const w = this.wall!;
    if (s.onWall) return;
    const half = 1.6;
    if (Math.abs(s.y - w.y) < half + s.radius) {
      const inBreach = w.breaches.some(([x0, x1]) => s.x > x0 + s.radius * 0.5 && s.x < x1 - s.radius * 0.5);
      if (!inBreach) {
        s.y = s.y < w.y ? w.y - half - s.radius : w.y + half + s.radius;
        s.vy = 0;
      }
    }
  }
}
