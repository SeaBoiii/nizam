// Campaign simulation: factions, settlements, parties, AI, economy, diplomacy.
import { WORLD } from '../core/assets';
import { Rng, clamp, dist } from '../core/util';
import { TROOPS, troop, troopPower, recruitFor, type Culture } from '../data/troops';
import { findPath, nearestPassable, passable, SPEED_MUL, terrainAt } from './nav';

// ============================================================ roster
export interface Stack {
  id: string;
  n: number;
  wounded: number;
  xp: number;
}

export class Roster {
  stacks: Stack[] = [];
  constructor(stacks?: Stack[]) {
    if (stacks) this.stacks = stacks.map((s) => ({ ...s }));
  }
  get total(): number {
    let t = 0;
    for (const s of this.stacks) t += s.n;
    return t;
  }
  get healthy(): number {
    let t = 0;
    for (const s of this.stacks) t += s.n - s.wounded;
    return t;
  }
  get wounded(): number {
    let t = 0;
    for (const s of this.stacks) t += s.wounded;
    return t;
  }
  add(id: string, n: number, wounded = 0, xp = 0): void {
    if (n <= 0) return;
    let s = this.stacks.find((q) => q.id === id);
    if (!s) {
      s = { id, n: 0, wounded: 0, xp: 0 };
      this.stacks.push(s);
      this.stacks.sort((a, b) => troop(b.id).tier - troop(a.id).tier || a.id.localeCompare(b.id));
    }
    s.n += n;
    s.wounded += wounded;
    s.xp += xp;
  }
  /** Remove n troops (healthy first unless woundedFirst). Returns removed count. */
  remove(id: string, n: number, woundedFirst = false): number {
    const s = this.stacks.find((q) => q.id === id);
    if (!s) return 0;
    const k = Math.min(n, s.n);
    const healthy = s.n - s.wounded;
    if (woundedFirst) s.wounded -= Math.min(s.wounded, k);
    else if (k > healthy) s.wounded -= k - healthy;
    s.xp = s.n > 0 ? Math.round(s.xp * ((s.n - k) / s.n)) : 0;
    s.n -= k;
    if (s.n <= 0) this.stacks = this.stacks.filter((q) => q !== s);
    return k;
  }
  wound(id: string, n: number): void {
    const s = this.stacks.find((q) => q.id === id);
    if (s) s.wounded = Math.min(s.n, s.wounded + n);
  }
  power(healthyOnly = true): number {
    let p = 0;
    for (const s of this.stacks) p += troopPower(troop(s.id)) * (healthyOnly ? s.n - s.wounded : s.n);
    return p;
  }
  wages(): number {
    let w = 0;
    for (const s of this.stacks) w += troop(s.id).wage * s.n;
    return w;
  }
  heal(frac: number): void {
    for (const s of this.stacks) s.wounded = Math.max(0, s.wounded - Math.max(s.wounded > 0 ? 1 : 0, Math.round(s.wounded * frac)));
  }
  /** Random healthy troop ids weighted by count. */
  randomHealthy(rng: Rng): string | null {
    const h = this.healthy;
    if (h <= 0) return null;
    let r = rng.next() * h;
    for (const s of this.stacks) {
      r -= s.n - s.wounded;
      if (r < 0) return s.id;
    }
    return this.stacks[0]?.id ?? null;
  }
  clone(): Roster {
    return new Roster(this.stacks);
  }
  mounted(): number {
    let m = 0;
    for (const s of this.stacks) if (troop(s.id).mounted) m += s.n;
    return m;
  }
}

// ============================================================ entities
export type Relation = 'war' | 'peace';

export interface Faction {
  id: string;
  name: string;
  short: string;
  culture: Culture;
  color: string;
  color2: string;
  emblem: number;
  portraits: number[];
  leader: string;
  alive: boolean;
  isPlayer?: boolean;
  lordNames: string[];
}

export type SettlementKind = 'town' | 'castle' | 'village';

export interface Settlement {
  id: string;
  name: string;
  kind: SettlementKind;
  x: number;
  y: number;
  faction: string;
  owner: string; // lord id or 'player'
  culture: Culture;
  biome: number;
  bound?: string;
  garrison: Roster;
  prosperity: number;
  volunteers: string[]; // troop ids available
  raidedUntil: number;
  siegeBy: string | null;
  siegeProgress: number;
  mercs?: { id: string; n: number; price: number } | null;
  lastMercRefresh: number;
}

export type PartyKind = 'player' | 'lord' | 'bandit';
export type AiMode = 'idle' | 'patrol' | 'recruit' | 'raid' | 'besiege' | 'chase' | 'flee' | 'wander' | 'defend';

export interface Party {
  id: string;
  kind: PartyKind;
  name: string;
  faction: string;
  leader: string;
  portrait: number;
  x: number;
  y: number;
  path: [number, number][];
  roster: Roster;
  prisoners: Roster;
  gold: number;
  food: number;
  morale: number;
  ai: { mode: AiMode; target: string | null; timer: number; tx?: number; ty?: number };
  inside: string | null;
  speed: number;
  dead: boolean;
  respawnAt: number;
  home: string | null;
  sprite: string;
  renown: number;
  despawnAt?: number;
  waitUntil?: number;
  heading: number;
  moving: boolean;
}

export interface LogEntry {
  t: number;
  msg: string;
  kind: 'info' | 'good' | 'bad' | 'war';
}

export interface PlayerInfo {
  name: string;
  color: string;
  color2: string;
  emblem: number;
  renown: number;
  hp: number;
  vassalOf: string | null; // faction id or null if independent
  battlesWon: number;
  battlesLost: number;
  kills: number;
}

export const BANDIT = 'bandits';
export const PLAYER = 'player';
export const ENGAGE_R = 9;
export const SIGHT = 210;

// ============================================================ campaign
export class Campaign {
  time = 8; // hours since start (day 1, 08:00)
  factions = new Map<string, Faction>();
  settlements: Settlement[] = [];
  parties: Party[] = [];
  relations = new Map<string, Relation>();
  log: LogEntry[] = [];
  player!: PlayerInfo;
  rng = new Rng(1);
  private nextId = 1;
  private lastDay = 0;
  onLog: ((e: LogEntry) => void) | null = null;
  /** Called when the player party meets another party. Should pause & open UI. */
  onEncounter: ((other: Party) => void) | null = null;
  onSiegeReady: ((s: Settlement) => void) | null = null;
  pendingEncounter: Party | null = null;
  playerSiege: { target: string; progress: number } | null = null;

  // ---------------------------------------------------------- setup
  static create(player: Omit<PlayerInfo, 'renown' | 'hp' | 'vassalOf' | 'battlesWon' | 'battlesLost' | 'kills'>, seed: number): Campaign {
    const c = new Campaign();
    c.rng = new Rng(seed);
    c.player = { ...player, renown: 0, hp: 100, vassalOf: null, battlesWon: 0, battlesLost: 0, kills: 0 };
    for (const f of WORLD.factions) {
      const names = [...WORLD.names[f.culture].lords];
      c.factions.set(f.id, {
        id: f.id, name: f.name, short: f.short, culture: f.culture as Culture, color: f.color, color2: f.color2,
        emblem: f.emblem, portraits: f.portraits, leader: names[0], alive: true, lordNames: names,
      });
    }
    c.factions.set(BANDIT, {
      id: BANDIT, name: 'Bandits', short: 'Bandits', culture: 'bandit', color: '#6d5236', color2: '#2a2018', emblem: 4,
      portraits: [], leader: '', alive: true, lordNames: [],
    });
    c.factions.set(PLAYER, {
      id: PLAYER, name: `${player.name}'s Warband`, short: player.name, culture: 'valdric', color: player.color, color2: player.color2,
      emblem: player.emblem, portraits: [], leader: player.name, alive: true, isPlayer: true, lordNames: [],
    });
    // settlements
    for (const s of WORLD.settlements) {
      const f = c.factions.get(s.faction)!;
      const st: Settlement = {
        id: s.id, name: s.name, kind: s.kind, x: s.x, y: s.y, faction: s.faction, owner: '', culture: f.culture, biome: s.biome,
        bound: s.bound, garrison: new Roster(), prosperity: s.kind === 'town' ? 70 : 50, volunteers: [], raidedUntil: 0,
        siegeBy: null, siegeProgress: 0, mercs: null, lastMercRefresh: -999,
      };
      if (s.kind !== 'village') c.fillGarrison(st, s.kind === 'town' ? 70 : 45);
      for (let i = 0; i < 4; i++) c.addVolunteer(st);
      c.settlements.push(st);
    }
    // initial diplomacy: a couple of wars
    const ids = WORLD.factions.map((f) => f.id);
    for (const a of ids) {
      c.setRel(a, BANDIT, 'war');
      c.setRel(a, PLAYER, 'peace');
      for (const b of ids) if (a < b) c.setRel(a, b, 'peace');
    }
    c.setRel(PLAYER, BANDIT, 'war');
    c.setRel('valdren', 'aurelion', 'war');
    c.setRel('qasr', 'tarkhan', 'war');
    c.setRel('norrvik', 'aurelion', 'war');
    // lords
    for (const f of WORLD.factions) {
      const fac = c.factions.get(f.id)!;
      const towns = c.settlements.filter((s) => s.faction === f.id && s.kind !== 'village');
      fac.lordNames.forEach((ln, i) => {
        const home = towns[i % towns.length];
        const p = c.spawnLord(fac, ln, home, i === 0 ? 90 : 45 + c.rng.int(0, 35));
        p.portrait = f.portraits[i % 2];
        home.owner = p.id;
      });
      for (const s of c.settlements) if (s.faction === f.id && !s.owner) s.owner = c.parties.find((p) => p.faction === f.id)!.id;
    }
    for (let i = 0; i < 10; i++) c.spawnBandits();
    // player party
    const start = c.settlements.find((s) => s.kind === 'town' && s.faction === 'aurelion') ?? c.settlements[0];
    const pp = c.makeParty('player', player.name + "'s Party", PLAYER, player.name, start.x + 22, start.y + 14);
    pp.roster.add('valdric_recruit', 6);
    pp.roster.add('aurelian_recruit', 6);
    pp.roster.add('aurelian_footman', 4);
    pp.roster.add('aurelian_bowman', 4);
    pp.gold = 1200;
    pp.food = 40;
    pp.sprite = 'lord';
    c.parties.unshift(pp);
    c.addLog(`You set out from ${start.name} with a small band of fighters. Glory awaits.`, 'good');
    c.lastDay = Math.floor(c.time / 24);
    return c;
  }

  get pp(): Party {
    return this.parties[0];
  }

  makeParty(kind: PartyKind, name: string, faction: string, leader: string, x: number, y: number): Party {
    [x, y] = nearestPassable(x, y);
    return {
      id: 'p' + this.nextId++, kind, name, faction, leader, portrait: 0, x, y, path: [], roster: new Roster(), prisoners: new Roster(),
      gold: 0, food: 30, morale: 70, ai: { mode: 'idle', target: null, timer: 0 }, inside: null, speed: 1, dead: false, respawnAt: 0,
      home: null, sprite: 'lord', renown: 0, heading: 0, moving: false,
    };
  }

  spawnLord(f: Faction, name: string, home: Settlement, size: number): Party {
    const p = this.makeParty('lord', name, f.id, name, home.x + this.rng.range(-20, 20), home.y + this.rng.range(-20, 20));
    p.home = home.id;
    p.gold = 2000;
    p.renown = 100 + this.rng.int(0, 200);
    this.fillArmy(p.roster, f.culture, size, 2.6);
    this.parties.push(p);
    return p;
  }

  fillArmy(r: Roster, c: Culture, n: number, avgTier: number): void {
    const keys = ['recruit', 'footman', 'bowman', 'spearman', 'maa', 'archer', 'outrider', 'pikeman', 'guard', 'marksman', 'knight', 'horsearcher'];
    for (let i = 0; i < n; i++) {
      const tier = clamp(Math.round(avgTier + this.rng.range(-1.4, 1.4)), 1, 4);
      const cands = keys.filter((k) => TROOPS[`${c}_${k}`]?.tier === tier);
      let k = this.rng.pick(cands);
      if (c === 'tarkhani' && tier >= 3 && this.rng.chance(0.35)) k = tier === 4 ? 'horsearcher' : 'outrider';
      if (c === 'norr' && (k === 'outrider' || k === 'knight' || k === 'horsearcher') && this.rng.chance(0.6)) k = tier === 4 ? 'guard' : 'maa';
      r.add(`${c}_${k}`, 1);
    }
  }

  fillGarrison(s: Settlement, n: number): void {
    this.fillArmy(s.garrison, s.culture, n, 2.3);
  }

  addVolunteer(s: Settlement): void {
    if (s.volunteers.length >= (s.kind === 'village' ? 5 : 4)) return;
    const c = s.culture;
    const r = this.rng.next();
    const id = r < 0.12 ? `${c}_footman` : r < 0.2 ? `${c}_bowman` : recruitFor(c);
    s.volunteers.push(id);
  }

  spawnBandits(): void {
    for (let tries = 0; tries < 40; tries++) {
      const x = this.rng.range(80, WORLD.width - 80), y = this.rng.range(80, WORLD.height - 80);
      if (!passable(x, y)) continue;
      if (this.settlements.some((s) => s.kind !== 'village' && dist(s.x, s.y, x, y) < 110)) continue;
      const ter = terrainAt(x, y);
      const p = this.makeParty('bandit', '', BANDIT, '', x, y);
      if (ter === 6) {
        p.name = 'Steppe Raiders';
        p.roster.add('steppe_raider', this.rng.int(5, 14));
        p.roster.add('raider', this.rng.int(0, 6));
        p.sprite = 'horse_archer';
      } else if (ter === 5) {
        p.name = 'Desert Bandits';
        p.roster.add('raider', this.rng.int(4, 10));
        p.roster.add('bandit_archer', this.rng.int(3, 8));
        p.roster.add('bandit', this.rng.int(2, 8));
        p.sprite = 'cav_light';
      } else if (this.rng.chance(0.55)) {
        p.name = 'Looters';
        p.roster.add('looter', this.rng.int(8, 26));
        p.sprite = 'inf_light';
      } else {
        p.name = 'Forest Brigands';
        p.roster.add('bandit', this.rng.int(6, 14));
        p.roster.add('bandit_archer', this.rng.int(4, 10));
        p.roster.add('bandit_chief', 1);
        p.sprite = 'inf_light';
      }
      p.ai.mode = 'wander';
      p.despawnAt = this.time + 24 * this.rng.range(8, 16);
      this.parties.push(p);
      return;
    }
  }

  // ---------------------------------------------------------- diplomacy
  private rk(a: string, b: string): string {
    return a < b ? a + '|' + b : b + '|' + a;
  }
  setRel(a: string, b: string, r: Relation): void {
    this.relations.set(this.rk(a, b), r);
  }
  rel(a: string, b: string): Relation {
    if (a === b) return 'peace';
    return this.relations.get(this.rk(a, b)) ?? 'peace';
  }
  /** effective faction of player (their liege or own) */
  get playerFaction(): string {
    return this.player.vassalOf ?? PLAYER;
  }
  hostile(a: Party | Settlement | string, b: Party | Settlement | string): boolean {
    const fa = typeof a === 'string' ? a : a.faction;
    const fb = typeof b === 'string' ? b : b.faction;
    return this.rel(fa, fb) === 'war';
  }

  declareWar(a: string, b: string, quiet = false): void {
    if (this.rel(a, b) === 'war') return;
    this.setRel(a, b, 'war');
    if (!quiet) this.addLog(`${this.fname(a)} has declared war on ${this.fname(b)}!`, 'war');
  }
  makePeace(a: string, b: string): void {
    if (this.rel(a, b) === 'peace') return;
    this.setRel(a, b, 'peace');
    this.addLog(`${this.fname(a)} and ${this.fname(b)} have made peace.`, 'info');
    for (const s of this.settlements) {
      const sieger = s.siegeBy ? this.party(s.siegeBy) : null;
      if (sieger && ((sieger.faction === a && s.faction === b) || (sieger.faction === b && s.faction === a))) this.liftSiege(s);
    }
  }
  fname(id: string): string {
    if (id === PLAYER) return this.factions.get(PLAYER)!.name;
    return this.factions.get(id)?.name ?? id;
  }

  // ---------------------------------------------------------- queries
  party(id: string | null): Party | undefined {
    return id ? this.parties.find((p) => p.id === id) : undefined;
  }
  settlement(id: string | null | undefined): Settlement | undefined {
    return id ? this.settlements.find((s) => s.id === id) : undefined;
  }
  factionOf(p: Party | Settlement): Faction {
    return this.factions.get(p.faction)!;
  }
  partyColor(p: Party): string {
    return this.factions.get(p.faction)?.color ?? '#888888';
  }
  ownerName(s: Settlement): string {
    if (s.owner === 'player') return this.player.name;
    return this.party(s.owner)?.leader ?? this.factions.get(s.faction)?.leader ?? '—';
  }
  partyLimit(): number {
    return 30 + Math.floor(this.player.renown / 8) + this.settlements.filter((s) => s.owner === 'player').length * 10;
  }
  dailyWages(): number {
    return this.pp.roster.wages() + Math.floor(this.pp.prisoners.total * 0.5);
  }
  dailyFood(): number {
    return Math.max(1, (this.pp.roster.total + this.pp.prisoners.total) / 12);
  }
  dailyIncome(): number {
    let g = 0;
    for (const s of this.settlements) if (s.owner === 'player') g += s.kind === 'town' ? 140 : s.kind === 'castle' ? 70 : 35;
    if (this.player.vassalOf) g += Math.round(this.pp.roster.total * 1.2); // stipend
    return g;
  }

  addLog(msg: string, kind: LogEntry['kind'] = 'info'): void {
    const e = { t: this.time, msg, kind };
    this.log.push(e);
    if (this.log.length > 200) this.log.shift();
    this.onLog?.(e);
  }

  // ---------------------------------------------------------- movement
  partySpeed(p: Party): number {
    const n = Math.max(1, p.roster.total);
    let s = p.kind === 'bandit' ? 27 : 25;
    s *= 1 - Math.min(0.3, n / 500);
    s *= 1 + 0.3 * (p.roster.mounted() / n);
    s *= SPEED_MUL[terrainAt(p.x, p.y)] || 0.6;
    if (p.kind === 'player' && p.food <= 0) s *= 0.75;
    if (p.prisoners.total > 0) s *= 1 - Math.min(0.2, p.prisoners.total / 200);
    const hour = this.time % 24;
    if (hour < 5 || hour > 21) s *= 0.85;
    return s;
  }

  moveTo(p: Party, x: number, y: number): boolean {
    const path = findPath(p.x, p.y, x, y);
    if (!path) return false;
    p.path = path;
    if (p.inside) this.leave(p);
    return true;
  }

  leave(p: Party): void {
    p.inside = null;
  }

  private stepParty(p: Party, dtH: number): void {
    p.moving = false;
    if (p.inside || p.path.length === 0) return;
    let budget = this.partySpeed(p) * dtH;
    while (budget > 0 && p.path.length) {
      const [tx, ty] = p.path[0];
      const d = dist(p.x, p.y, tx, ty);
      if (d < 0.001) {
        p.path.shift();
        continue;
      }
      p.heading = Math.atan2(ty - p.y, tx - p.x);
      p.moving = true;
      if (d <= budget) {
        p.x = tx;
        p.y = ty;
        budget -= d;
        p.path.shift();
      } else {
        p.x += ((tx - p.x) / d) * budget;
        p.y += ((ty - p.y) / d) * budget;
        budget = 0;
      }
    }
  }

  // ---------------------------------------------------------- main tick
  tick(dtH: number): void {
    if (this.pendingEncounter) return;
    // sub-step for stable encounters
    const steps = Math.ceil(dtH / 0.25);
    const h = dtH / steps;
    for (let i = 0; i < steps; i++) {
      this.time += h;
      for (const p of this.parties) {
        if (p.dead) continue;
        if (p.kind !== 'player') this.think(p, h);
        this.stepParty(p, h);
      }
      this.checkEncounters();
      this.updateSieges(h);
      if (this.playerSiege) {
        this.playerSiege.progress += h;
      }
      const day = Math.floor(this.time / 24);
      if (day !== this.lastDay) {
        this.lastDay = day;
        this.daily();
      }
      if (this.pendingEncounter) break;
    }
    this.parties = this.parties.filter((p) => !p.dead || p.kind === 'lord');
  }

  private checkEncounters(): void {
    const pp = this.pp;
    for (let i = 0; i < this.parties.length; i++) {
      const a = this.parties[i];
      if (a.dead || a.inside) continue;
      for (let j = i + 1; j < this.parties.length; j++) {
        const b = this.parties[j];
        if (b.dead || b.inside) continue;
        if (Math.abs(a.x - b.x) > ENGAGE_R || Math.abs(a.y - b.y) > ENGAGE_R) continue;
        if (dist(a.x, a.y, b.x, b.y) > ENGAGE_R) continue;
        if (a === pp || b === pp) {
          const other = a === pp ? b : a;
          const hostile = this.hostile(pp, other);
          const playerTarget = pp.ai.target === other.id;
          const aggressive = hostile && other.ai.mode === 'chase' && other.ai.target === pp.id;
          if (playerTarget || aggressive) {
            pp.path = [];
            pp.ai.target = null;
            this.pendingEncounter = other;
            this.onEncounter?.(other);
            return;
          }
          continue;
        }
        if (this.hostile(a, b)) this.aiBattle(a, b);
      }
    }
  }

  /** Auto-resolve battle between two AI parties (with nearby allies). */
  aiBattle(a: Party, b: Party): void {
    const res = autoResolve([a.roster], [b.roster], this.rng);
    const [win, lose] = res.attackerWon ? [a, b] : [b, a];
    this.defeatParty(lose, win);
    if (a.kind === 'lord' || b.kind === 'lord') {
      if (win.kind === 'lord' && lose.kind === 'lord')
        this.addLog(`${win.leader} (${this.fname(win.faction)}) defeated ${lose.leader} of ${this.fname(lose.faction)}.`, 'war');
    }
  }

  defeatParty(lose: Party, win: Party | null): void {
    if (win) {
      // winners take prisoners/loot
      win.gold += Math.round(lose.roster.power() * 3 + lose.gold * 0.3);
      const capt = Math.floor(lose.roster.healthy * 0.3);
      for (let i = 0; i < capt; i++) {
        const id = lose.roster.randomHealthy(this.rng);
        if (id) win.prisoners.add(id, 1);
      }
    }
    if (lose.kind === 'lord') {
      lose.dead = true;
      lose.respawnAt = this.time + this.rng.range(36, 96);
      lose.roster = new Roster();
      lose.path = [];
      lose.inside = null;
      for (const s of this.settlements) if (s.siegeBy === lose.id) this.liftSiege(s);
    } else if (lose.kind === 'bandit') {
      lose.dead = true;
    }
  }

  // ---------------------------------------------------------- AI
  private think(p: Party, h: number): void {
    if (p.dead) {
      if (p.kind === 'lord' && this.time >= p.respawnAt) this.respawn(p);
      return;
    }
    if (p.kind === 'bandit' && p.despawnAt && this.time > p.despawnAt) {
      p.dead = true;
      return;
    }
    if (p.waitUntil && this.time < p.waitUntil) return;
    p.ai.timer -= h;
    // continuous threat / chase updates
    if (p.ai.mode === 'chase') {
      const t = this.party(p.ai.target);
      if (!t || t.dead || t.inside || dist(p.x, p.y, t.x, t.y) > SIGHT * 1.3) {
        p.ai.mode = 'idle';
        p.ai.timer = 0;
      } else if (p.ai.timer <= 0 || p.path.length === 0) {
        p.path = [[t.x, t.y]];
        if (!passable(t.x, t.y)) p.ai.mode = 'idle';
        p.ai.timer = 0.5;
      }
      return;
    }
    if (p.ai.mode === 'besiege') {
      const s = this.settlement(p.ai.target);
      if (!s || !this.hostile(p, s)) {
        p.ai.mode = 'idle';
      } else if (p.path.length === 0 && dist(p.x, p.y, s.x, s.y) < 30) {
        if (!s.siegeBy) {
          s.siegeBy = p.id;
          s.siegeProgress = 0;
          this.addLog(`${p.leader} of ${this.fname(p.faction)} has laid siege to ${s.name}!`, 'war');
        }
        if (s.siegeBy !== p.id) p.ai.mode = 'idle';
        return;
      } else if (p.path.length === 0) {
        if (!this.moveTo(p, s.x + 18, s.y + 12)) p.ai.mode = 'idle';
      }
      if (p.ai.timer > 0) return;
    }
    if (p.ai.mode === 'raid') {
      const s = this.settlement(p.ai.target);
      if (!s || !this.hostile(p, s) || s.raidedUntil > this.time) {
        p.ai.mode = 'idle';
      } else if (dist(p.x, p.y, s.x, s.y) < 16) {
        p.waitUntil = this.time + 6;
        s.raidedUntil = this.time + 24 * 4;
        s.prosperity = Math.max(5, s.prosperity - 15);
        s.volunteers = [];
        p.gold += 300;
        p.food += 40;
        this.addLog(`${s.name} was raided by ${p.kind === 'lord' ? p.leader : p.name}!`, 'war');
        p.ai.mode = 'idle';
        return;
      } else if (p.path.length === 0 && !this.moveTo(p, s.x, s.y)) p.ai.mode = 'idle';
      if (p.ai.timer > 0) return;
    }
    if (p.ai.timer > 0 && p.path.length) return;
    p.ai.timer = this.rng.range(2, 4);

    const myPow = p.roster.power();
    // threats & prey within sight
    let threat: Party | null = null, prey: Party | null = null;
    let threatD = 1e9, preyD = 1e9;
    for (const o of this.parties) {
      if (o === p || o.dead || o.inside || !this.hostile(p, o)) continue;
      const d = dist(p.x, p.y, o.x, o.y);
      if (d > SIGHT) continue;
      const op = o.roster.power();
      if (op > myPow * 1.25 && d < threatD) {
        threat = o;
        threatD = d;
      } else if (op < myPow * (p.kind === 'bandit' ? 0.75 : 0.9) && d < preyD && (o.kind !== 'bandit' || p.kind !== 'lord' || d < SIGHT * 0.6)) {
        prey = o;
        preyD = d;
      }
    }
    if (threat && threatD < SIGHT * 0.8) {
      // flee away (towards own fortress if lord)
      const ang = Math.atan2(p.y - threat.y, p.x - threat.x);
      let fx = p.x + Math.cos(ang) * 160, fy = p.y + Math.sin(ang) * 160;
      if (p.kind === 'lord') {
        const safe = this.nearestOwn(p, (s) => s.kind !== 'village');
        if (safe && dist(safe.x, safe.y, threat.x, threat.y) > dist(p.x, p.y, threat.x, threat.y) * 0.8) {
          fx = safe.x;
          fy = safe.y;
        }
      }
      p.ai.mode = 'flee';
      if (!this.moveTo(p, fx, fy)) this.moveTo(p, p.x - Math.cos(ang) * 80, p.y - Math.sin(ang) * 80);
      return;
    }
    if (prey && (p.kind === 'bandit' || p.roster.healthy > 15)) {
      p.ai.mode = 'chase';
      p.ai.target = prey.id;
      p.ai.timer = 0;
      p.path = [[prey.x, prey.y]];
      return;
    }
    if (p.kind === 'bandit') {
      if (p.path.length === 0) {
        const a = this.rng.range(0, Math.PI * 2);
        this.moveTo(p, p.x + Math.cos(a) * 120, p.y + Math.sin(a) * 120);
      }
      return;
    }
    // lords: strategic goals
    const fac = this.factions.get(p.faction)!;
    const desired = 60 + Math.min(80, p.renown / 5);
    if (p.roster.total < desired * 0.45) {
      const s = this.nearestOwn(p, (q) => q.volunteers.length > 0 && q.raidedUntil < this.time);
      if (s) {
        if (dist(p.x, p.y, s.x, s.y) < 14) {
          for (const v of s.volunteers.splice(0)) p.roster.add(v, 1);
          p.waitUntil = this.time + 3;
          // lords also get fresh levies from home
          this.fillArmy(p.roster, fac.culture, this.rng.int(4, 10), 1.8);
        } else {
          p.ai.mode = 'recruit';
          this.moveTo(p, s.x, s.y);
        }
        return;
      }
    }
    const enemies = [...this.factions.keys()].filter((f) => f !== p.faction && f !== BANDIT && this.rel(p.faction, f) === 'war');
    if (enemies.length && p.roster.total >= desired * 0.6) {
      // defend own besieged settlements first
      const besieged = this.settlements.find((s) => s.faction === p.faction && s.siegeBy && dist(s.x, s.y, p.x, p.y) < 600);
      if (besieged) {
        const sieger = this.party(besieged.siegeBy);
        if (sieger && sieger.roster.power() < myPow * 1.1) {
          p.ai.mode = 'chase';
          p.ai.target = sieger.id;
          p.path = [[sieger.x, sieger.y]];
          return;
        }
      }
      const r = this.rng.next();
      if (r < 0.45) {
        // siege target
        const tgt = this.settlements
          .filter((s) => s.kind !== 'village' && enemies.includes(s.faction) && !s.siegeBy)
          .filter((s) => s.garrison.power() * 1.5 < myPow)
          .sort((a, b) => dist(a.x, a.y, p.x, p.y) - dist(b.x, b.y, p.x, p.y))[0];
        if (tgt && dist(tgt.x, tgt.y, p.x, p.y) < 750) {
          p.ai.mode = 'besiege';
          p.ai.target = tgt.id;
          p.ai.timer = 6;
          this.moveTo(p, tgt.x + 18, tgt.y + 12);
          return;
        }
      }
      if (r < 0.75) {
        const v = this.settlements
          .filter((s) => s.kind === 'village' && enemies.includes(s.faction) && s.raidedUntil < this.time)
          .sort((a, b) => dist(a.x, a.y, p.x, p.y) - dist(b.x, b.y, p.x, p.y))[0];
        if (v && dist(v.x, v.y, p.x, p.y) < 600) {
          p.ai.mode = 'raid';
          p.ai.target = v.id;
          p.ai.timer = 4;
          this.moveTo(p, v.x, v.y);
          return;
        }
      }
    }
    // patrol own lands
    if (p.path.length === 0) {
      const own = this.settlements.filter((s) => s.faction === p.faction);
      if (own.length) {
        const s = this.rng.pick(own);
        p.ai.mode = 'patrol';
        this.moveTo(p, s.x + this.rng.range(-40, 40), s.y + this.rng.range(-40, 40));
      }
    }
  }

  nearestOwn(p: Party, pred: (s: Settlement) => boolean): Settlement | undefined {
    let best: Settlement | undefined, bd = 1e9;
    for (const s of this.settlements) {
      if (s.faction !== p.faction || !pred(s)) continue;
      const d = dist(s.x, s.y, p.x, p.y);
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    return best;
  }

  private respawn(p: Party): void {
    const own = this.settlements.filter((s) => s.faction === p.faction && s.kind !== 'village' && !s.siegeBy);
    const fac = this.factions.get(p.faction)!;
    if (!own.length || !fac.alive) return;
    const home = own[this.rng.int(0, own.length - 1)];
    [p.x, p.y] = nearestPassable(home.x + 12, home.y + 12);
    p.dead = false;
    p.roster = new Roster();
    this.fillArmy(p.roster, fac.culture, this.rng.int(25, 40), 2.1);
    p.ai = { mode: 'idle', target: null, timer: 2 };
    p.path = [];
  }

  // ---------------------------------------------------------- sieges
  private updateSieges(h: number): void {
    for (const s of this.settlements) {
      if (!s.siegeBy) continue;
      if (s.siegeBy === 'player') {
        if (!this.playerSiege || this.playerSiege.target !== s.id || dist(this.pp.x, this.pp.y, s.x, s.y) > 45) this.liftSiege(s);
        continue;
      }
      const p = this.party(s.siegeBy);
      if (!p || p.dead || dist(p.x, p.y, s.x, s.y) > 45 || !this.hostile(p, s)) {
        this.liftSiege(s);
        continue;
      }
      s.siegeProgress += h;
      if (s.siegeProgress >= 30) {
        const res = autoResolve([p.roster], [s.garrison], this.rng, 1.5);
        if (res.attackerWon) this.capture(s, p);
        else {
          this.addLog(`The assault on ${s.name} by ${p.leader} was repulsed!`, 'war');
          this.defeatParty(p, null);
          this.liftSiege(s);
        }
      }
    }
  }

  liftSiege(s: Settlement): void {
    s.siegeBy = null;
    s.siegeProgress = 0;
  }

  capture(s: Settlement, by: Party | 'player'): void {
    const old = s.faction;
    const newFaction = by === 'player' ? this.playerFaction : by.faction;
    this.liftSiege(s);
    s.faction = newFaction;
    s.owner = by === 'player' ? 'player' : by.id;
    s.prosperity = Math.max(10, s.prosperity - 20);
    if (by !== 'player') {
      s.garrison = new Roster();
      // leave some troops as garrison
      for (let i = 0; i < Math.min(25, by.roster.healthy - 10); i++) {
        const id = by.roster.randomHealthy(this.rng);
        if (id) {
          by.roster.remove(id, 1);
          s.garrison.add(id, 1);
        }
      }
      by.ai.mode = 'idle';
    }
    // bound villages follow
    for (const v of this.settlements) if (v.bound === s.id) {
      v.faction = newFaction;
      v.owner = s.owner;
    }
    this.addLog(`${s.name} has fallen to ${this.fname(newFaction)}!`, by === 'player' ? 'good' : 'war');
    this.checkEliminated(old);
  }

  checkEliminated(fid: string): void {
    const f = this.factions.get(fid);
    if (!f || fid === PLAYER || fid === BANDIT) return;
    if (this.settlements.some((s) => s.faction === fid && s.kind !== 'village')) return;
    f.alive = false;
    for (const p of this.parties) if (p.faction === fid && p.kind === 'lord') p.dead = true, p.respawnAt = Infinity;
    for (const s of this.settlements) if (s.faction === fid) s.faction = this.settlements.find((q) => q.id === s.bound)?.faction ?? s.faction;
    this.addLog(`${f.name} has been destroyed!`, 'war');
    if (this.player.vassalOf === fid) this.player.vassalOf = null;
  }

  // ---------------------------------------------------------- daily
  private daily(): void {
    const pp = this.pp;
    // player economy
    const wages = this.dailyWages();
    const income = this.dailyIncome();
    pp.gold += income - wages;
    pp.food -= this.dailyFood();
    if (pp.food < 0) {
      pp.food = 0;
      pp.morale = Math.max(0, pp.morale - 8);
      this.addLog('Your troops are starving! Buy food at a settlement.', 'bad');
    } else pp.morale = clamp(pp.morale + (pp.morale < 60 ? 2 : -0.5), 0, 100);
    if (pp.gold < 0) {
      pp.morale = Math.max(0, pp.morale - 10);
      this.addLog('You cannot pay your troops. Morale is falling.', 'bad');
      pp.gold = 0;
    }
    if (pp.morale < 25 && pp.roster.total > 0) {
      const id = pp.roster.randomHealthy(this.rng);
      if (id) {
        const n = pp.roster.remove(id, Math.max(1, Math.round(pp.roster.total * 0.05)));
        this.addLog(`${n} ${troop(id).name}${n > 1 ? 's' : ''} deserted your party.`, 'bad');
      }
    }
    pp.roster.heal(pp.inside ? 0.35 : 0.18);
    this.player.hp = Math.min(100, this.player.hp + (pp.inside ? 25 : 12));
    // settlements
    for (const s of this.settlements) {
      if (s.raidedUntil < this.time && this.rng.chance(0.7)) this.addVolunteer(s);
      s.prosperity = clamp(s.prosperity + (s.raidedUntil > this.time ? -1 : 0.4), 0, 100);
      if (s.kind !== 'village' && !s.siegeBy && s.owner !== 'player') {
        const cap = s.kind === 'town' ? 110 : 75;
        if (s.garrison.total < cap) this.fillArmy(s.garrison, s.culture, this.rng.int(1, 3), 1.8);
      }
      s.garrison.heal(0.3);
    }
    // lords heal + get income
    for (const p of this.parties) if (p.kind === 'lord') {
      p.roster.heal(0.25);
      p.gold += 80;
    }
    // bandits
    const nb = this.parties.filter((p) => p.kind === 'bandit' && !p.dead).length;
    for (let i = nb; i < 16; i += 2) if (this.rng.chance(0.6)) this.spawnBandits();
    // diplomacy
    this.diplomacy();
  }

  private diplomacy(): void {
    const ids = [...this.factions.values()].filter((f) => f.alive && f.id !== BANDIT && f.id !== PLAYER).map((f) => f.id);
    const atWar = (f: string) => ids.filter((o) => o !== f && this.rel(f, o) === 'war').length;
    for (const a of ids) {
      for (const b of ids) {
        if (a >= b) continue;
        if (this.rel(a, b) === 'war') {
          if (this.rng.chance(0.025)) this.makePeace(a, b);
        } else if (atWar(a) < 2 && atWar(b) < 3 && this.rng.chance(0.012)) {
          this.declareWar(a, b);
        }
      }
    }
    // player's liege wars propagate to the player automatically through playerFaction
  }

  // ---------------------------------------------------------- player actions
  /** Is the player's party at a settlement position? */
  near(s: Settlement): boolean {
    return dist(this.pp.x, this.pp.y, s.x, s.y) < 18;
  }

  enterSettlement(s: Settlement): void {
    this.pp.inside = s.id;
    this.pp.path = [];
  }

  /** Player attacks a neutral party: war with its faction. */
  playerAggression(target: Party | Settlement): void {
    const pf = this.playerFaction;
    if (target.faction !== BANDIT && !this.hostile(pf, target.faction)) {
      this.declareWar(pf, target.faction);
      if (pf !== PLAYER) this.declareWar(PLAYER, target.faction, true);
      this.player.renown = Math.max(0, this.player.renown - 5);
    }
  }

  joinKingdom(fid: string): void {
    this.player.vassalOf = fid;
    const f = this.factions.get(fid)!;
    // align relations of player faction with liege
    for (const o of this.factions.keys()) {
      if (o === PLAYER || o === fid) continue;
      this.setRel(PLAYER, o, this.rel(fid, o));
    }
    this.setRel(PLAYER, fid, 'peace');
    this.pp.faction = fid;
    for (const s of this.settlements) if (s.owner === 'player') s.faction = fid;
    this.addLog(`You swore fealty to ${f.name}. Their enemies are now yours.`, 'good');
  }

  leaveKingdom(): void {
    const f = this.player.vassalOf;
    if (!f) return;
    this.player.vassalOf = null;
    this.pp.faction = PLAYER;
    for (const s of this.settlements) if (s.owner === 'player') s.faction = PLAYER;
    this.addLog(`You renounced your oath to ${this.fname(f)}.`, 'bad');
  }

  // ---------------------------------------------------------- serialization
  toJSON(): unknown {
    return {
      v: 1, time: this.time, lastDay: this.lastDay, nextId: this.nextId, rng: this.rng.state,
      factions: [...this.factions.values()], settlements: this.settlements.map((s) => ({ ...s, garrison: s.garrison.stacks })),
      parties: this.parties.map((p) => ({ ...p, roster: p.roster.stacks, prisoners: p.prisoners.stacks })),
      relations: [...this.relations.entries()], log: this.log.slice(-60), player: this.player, playerSiege: this.playerSiege,
    };
  }

  static fromJSON(o: any): Campaign {
    const c = new Campaign();
    c.time = o.time;
    c.lastDay = o.lastDay;
    c.nextId = o.nextId;
    c.rng.state = o.rng;
    for (const f of o.factions) c.factions.set(f.id, f);
    c.settlements = o.settlements.map((s: any) => ({ ...s, garrison: new Roster(s.garrison) }));
    c.parties = o.parties.map((p: any) => ({ ...p, roster: new Roster(p.roster), prisoners: new Roster(p.prisoners), respawnAt: p.respawnAt ?? 0 }));
    for (const p of c.parties) if (p.dead && p.respawnAt === null) p.respawnAt = Infinity;
    c.relations = new Map(o.relations);
    c.log = o.log;
    c.player = o.player;
    c.playerSiege = o.playerSiege ?? null;
    return c;
  }
}

// ============================================================ auto resolve
export interface AutoResult {
  attackerWon: boolean;
  attLosses: Map<string, number>;
  defLosses: Map<string, number>;
}

/** Simulates rounds of attrition. defBonus multiplies defender power (sieges). Mutates rosters (kills/wounds). */
export function autoResolve(att: Roster[], def: Roster[], rng: Rng, defBonus = 1, woundRate = 0.5): AutoResult {
  const attLosses = new Map<string, number>(), defLosses = new Map<string, number>();
  const pw = (rs: Roster[]) => rs.reduce((a, r) => a + r.power(), 0);
  const healthy = (rs: Roster[]) => rs.reduce((a, r) => a + r.healthy, 0);
  for (let round = 0; round < 60; round++) {
    const pa = pw(att), pd = pw(def) * defBonus;
    if (healthy(att) === 0 || healthy(def) === 0) break;
    // casualties proportional to enemy power
    const ka = Math.max(1, Math.round((pd / Math.max(1, pa + pd)) * Math.max(2, healthy(att) * 0.12) * rng.range(0.7, 1.3)));
    const kd = Math.max(1, Math.round((pa / Math.max(1, pa + pd)) * Math.max(2, healthy(def) * 0.12) * rng.range(0.7, 1.3)));
    hit(att, ka, attLosses);
    hit(def, kd, defLosses);
    // morale break
    if (pa < pd * 0.3 || pd < pa * 0.3) break;
  }
  function hit(rs: Roster[], k: number, losses: Map<string, number>): void {
    for (let i = 0; i < k; i++) {
      const cand = rs.filter((r) => r.healthy > 0);
      if (!cand.length) return;
      const r = cand[Math.floor(rng.next() * cand.length)];
      const id = r.randomHealthy(rng)!;
      if (rng.next() < woundRate) r.wound(id, 1);
      else r.remove(id, 1);
      losses.set(id, (losses.get(id) ?? 0) + 1);
    }
  }
  const attackerWon = pw(att) > pw(def) * defBonus;
  return { attackerWon, attLosses, defLosses };
}
