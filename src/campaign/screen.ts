// Campaign screen: drives the simulation and all campaign UI panels.
import { bannerURL, portraitURL, sceneURL } from '../core/assets';
import { audio } from '../core/audio';
import { clamp, dist, fmt, formatDay, rand } from '../core/util';
import { troop, troopPower, CLASS_LABEL, type TroopDef } from '../data/troops';
import { btn, h, modal, toast, ui, bar } from '../ui/dom';
import type { Game } from '../game';
import { navToBiome, type BattleBiome } from '../battle/terrain';
import type { BattleOutcome, BattleSetup } from '../battle/scene';
import { findPath, terrainAt, passable } from './nav';
import { BANDIT, ENGAGE_R, PLAYER, Roster, autoResolve, type Campaign, type Party, type Settlement } from './model';
import { CampaignView } from './view';

const SPEEDS = [0, 1, 3, 7];
const BIOME_OF_WORLD: Record<number, BattleBiome> = { 1: 'grass', 2: 'forest', 3: 'hills', 4: 'hills', 5: 'desert', 6: 'steppe', 7: 'snow', 8: 'grass', 9: 'snow' };

export class CampaignScreen {
  game: Game;
  c: Campaign;
  view: CampaignView;
  el: HTMLElement;
  speed = 1;
  paused = false;
  modalOpen = 0;
  private top!: HTMLElement;
  private logEl!: HTMLElement;
  private tipEl: HTMLElement;
  private siegeEl: HTMLElement;
  private refreshT = 0;
  private chaseT = 0;
  private targetSettlement: string | null = null;
  private keyHandler: (e: KeyboardEvent) => void;
  private lastHour = -1;

  constructor(game: Game, c: Campaign) {
    this.game = game;
    this.c = c;
    this.view = new CampaignView(game.app, c);
    this.tipEl = h('div.maptip');
    this.siegeEl = h('div.siegebox');
    this.el = h('div.camp', null, this.buildTop(), this.buildLog(), this.buildButtons(), this.tipEl, this.siegeEl);
    ui().append(this.el);
    c.onLog = (e) => {
      this.pushLog(e.msg, e.kind);
      if (e.kind === 'war') toast(e.msg, 'war');
    };
    c.onEncounter = (o) => this.encounter(o);
    this.view.onPick = (x, y, t) => this.pick(x, y, t);
    this.view.onHover = (t, sx, sy) => this.hoverTip(t, sx, sy);
    for (const e of c.log.slice(-6)) this.pushLog(e.msg, e.kind);
    this.keyHandler = (e) => this.key(e);
    window.addEventListener('keydown', this.keyHandler);
    audio.music('campaign');
    this.refreshTop();
    if (c.pp.inside) {
      const s = c.settlement(c.pp.inside);
      if (s) setTimeout(() => this.settlementMenu(s), 50);
    }
  }

  // ------------------------------------------------------------------ chrome
  private buildTop(): HTMLElement {
    this.top = h('div.ctop');
    return this.top;
  }

  private refreshTop(): void {
    const c = this.c, pp = c.pp, P = c.player;
    const foodDays = pp.food / c.dailyFood();
    const fac = P.vassalOf ? c.factions.get(P.vassalOf)!.name : 'Independent';
    const speedBtns = ['❚❚', '▶', '▶▶', '▶▶▶'].map((l, i) => {
      const b = h('button.spd' + ((i === 0 ? this.paused : !this.paused && this.speed === i) ? '.on' : ''), { title: ['Pause (Space)', 'Play (1)', 'Fast (2)', 'Fastest (3)'][i] }, l);
      b.addEventListener('click', () => {
        if (i === 0) this.paused = !this.paused;
        else {
          this.paused = false;
          this.speed = i;
        }
        this.refreshTop();
      });
      return b;
    });
    const stat = (icon: string, val: string, tip: string, cls = '') => h('div.stat' + (cls ? '.' + cls : ''), { title: tip }, h('span.si', null, icon), h('span', null, val));
    this.top.innerHTML = '';
    this.top.append(
      h('div.cid', null,
        h('img.cban', { src: bannerURL(P.emblem, P.color, P.color2, 34, 46) }),
        h('div', null, h('div.cname', null, P.name), h('div.csub', null, `${fac} · Renown ${Math.floor(P.renown)}`))),
      h('div.stats', null,
        stat('⛁', fmt(pp.gold), `Gold. Daily: +${c.dailyIncome()} income, −${c.dailyWages()} wages`),
        stat('🍞', `${Math.floor(pp.food)}`, `Food: ${foodDays.toFixed(1)} days left (${c.dailyFood().toFixed(1)}/day)`, foodDays < 2 ? 'warn' : ''),
        stat('⚔', `${pp.roster.healthy}${pp.roster.wounded ? '+' + pp.roster.wounded : ''}/${c.partyLimit()}`, 'Troops: healthy + wounded / party limit'),
        stat('☺', `${Math.round(pp.morale)}`, 'Party morale', pp.morale < 35 ? 'warn' : ''),
        stat('⛓', `${pp.prisoners.total}`, 'Prisoners (ransom them in towns)'),
        stat('♥', `${Math.round(P.hp)}%`, 'Your health', P.hp < 40 ? 'warn' : '')),
      h('div.cdate', null, h('div', null, formatDay(c.time)), h('div.speeds', null, speedBtns)),
    );
  }

  private buildLog(): HTMLElement {
    this.logEl = h('div.clog');
    return this.logEl;
  }

  private pushLog(msg: string, kind: string): void {
    const e = h('div.le.' + kind, null, h('span.lt', null, formatDay(this.c.time).split(' · ')[0].replace(/, \d+$/, '')), ' ', msg);
    this.logEl.prepend(e);
    while (this.logEl.children.length > 7) this.logEl.lastChild?.remove();
  }

  private buildButtons(): HTMLElement {
    return h('div.cbtns', null,
      btn(h('span', null, '⚑ Party ', h('kbd', null, 'P')), () => this.partyScreen()),
      btn(h('span', null, '♛ Kingdoms ', h('kbd', null, 'K')), () => this.kingdomScreen()),
      btn(h('span', null, '◎ Find me ', h('kbd', null, 'C')), () => this.view.centerOnPlayer()),
      btn(h('span', null, '☰ Menu ', h('kbd', null, 'Esc')), () => this.menu()));
  }

  private key(e: KeyboardEvent): void {
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
    if (this.modalOpen > 0) return;
    const k = e.key.toLowerCase();
    if (k === ' ') {
      e.preventDefault();
      this.paused = !this.paused;
      this.refreshTop();
    } else if (k === '1' || k === '2' || k === '3') {
      this.speed = +k;
      this.paused = false;
      this.refreshTop();
    } else if (k === 'p') this.partyScreen();
    else if (k === 'k') this.kingdomScreen();
    else if (k === 'c') this.view.centerOnPlayer();
    else if (k === 'escape') this.menu();
  }

  private openModal(content: HTMLElement, opts: { wide?: boolean; closable?: boolean; onClose?: () => void } = {}): () => void {
    this.modalOpen++;
    let closed = false;
    const close = modal(content, {
      ...opts,
      onClose: () => {
        if (closed) return;
        closed = true;
        this.modalOpen = Math.max(0, this.modalOpen - 1);
        opts.onClose?.();
        this.refreshTop();
      },
    });
    return close;
  }

  // ------------------------------------------------------------------ tick
  update(dtMs: number): void {
    const dt = Math.min(0.1, dtMs / 1000);
    const c = this.c;
    const running = !this.paused && this.modalOpen === 0 && !c.pendingEncounter && !document.querySelector('.modal-back');
    if (running) {
      // waiting inside a settlement advances time too
      c.tick(dt * SPEEDS[this.speed]);
      this.chasePlayerTarget(dt);
      this.checkArrival();
    }
    this.view.update(dt);
    this.refreshT -= dt;
    if (this.refreshT <= 0) {
      this.refreshT = 0.25;
      const hr = Math.floor(c.time);
      if (hr !== this.lastHour) {
        this.lastHour = hr;
        this.refreshTop();
        this.updateSiegeBox();
        if (hr % 24 === 0) this.game.autosave();
      }
    }
  }

  private chasePlayerTarget(dt: number): void {
    const pp = this.c.pp;
    if (!pp.ai.target) return;
    const t = this.c.party(pp.ai.target);
    if (!t || t.dead || t.inside || !this.view.visible(t)) {
      pp.ai.target = null;
      return;
    }
    this.chaseT -= dt;
    if (this.chaseT > 0) return;
    this.chaseT = 0.3;
    const d = dist(pp.x, pp.y, t.x, t.y);
    if (d < 60 && passable(t.x, t.y)) pp.path = [[t.x, t.y]];
    else {
      const p = findPath(pp.x, pp.y, t.x, t.y);
      if (p) pp.path = p;
    }
  }

  private checkArrival(): void {
    const id = this.targetSettlement;
    if (!id) return;
    const s = this.c.settlement(id)!;
    if (dist(this.c.pp.x, this.c.pp.y, s.x, s.y) < 14) {
      this.targetSettlement = null;
      this.c.pp.path = [];
      this.settlementMenu(s);
    } else if (!this.c.pp.path.length) this.targetSettlement = null;
  }

  // ------------------------------------------------------------------ map interaction
  private pick(x: number, y: number, t: Party | Settlement | null): void {
    const c = this.c, pp = c.pp;
    if (c.playerSiege) {
      toast('You are besieging. Lift the siege to move.', 'info');
      return;
    }
    if (pp.inside) c.leave(pp);
    pp.ai.target = null;
    this.targetSettlement = null;
    if (t && 'kind' in t && (t.kind === 'town' || t.kind === 'castle' || t.kind === 'village')) {
      const s = t as Settlement;
      if (dist(pp.x, pp.y, s.x, s.y) < 14) return this.settlementMenu(s);
      if (c.moveTo(pp, s.x, s.y + 4)) this.targetSettlement = s.id;
      return;
    }
    if (t) {
      const p = t as Party;
      if (p === pp) return;
      pp.ai.target = p.id;
      this.chaseT = 0;
      if (dist(pp.x, pp.y, p.x, p.y) <= ENGAGE_R) this.encounter(p);
      return;
    }
    if (!passable(x, y)) {
      toast('Your party cannot travel there.', 'info', 1500);
      return;
    }
    c.moveTo(pp, x, y);
    void audio.sfx('ui_click', 0.25, 1.3, 0, 2);
  }

  private hoverTip(t: Party | Settlement | null, sx: number, sy: number): void {
    const el = this.tipEl;
    if (!t || this.modalOpen) {
      el.style.display = 'none';
      return;
    }
    const c = this.c;
    el.style.display = 'block';
    el.style.left = sx + 16 + 'px';
    el.style.top = sy + 12 + 'px';
    const f = c.factions.get(t.faction)!;
    const my = c.pp.roster.power();
    if ('kind' in t && (t.kind === 'town' || t.kind === 'castle' || t.kind === 'village')) {
      const s = t as Settlement;
      const st = [s.siegeBy ? '⚠ Under siege' : '', s.raidedUntil > c.time ? '🔥 Raided' : ''].filter(Boolean).join(' ');
      el.innerHTML = `<b>${s.name}</b> <i>${s.kind}</i><br><span style="color:${f.color2}">■</span> ${f.name}<br>Owner: ${c.ownerName(s)}<br>` +
        (s.kind !== 'village' ? `Garrison: ${s.garrison.healthy}<br>` : '') + `Prosperity: ${Math.round(s.prosperity)} ${st ? '<br>' + st : ''}` +
        `<br><span class="rel ${c.hostile(c.playerFaction, s.faction) ? 'war' : ''}">${c.hostile(c.playerFaction, s.faction) ? 'Hostile' : 'Not hostile'}</span>`;
    } else {
      const p = t as Party;
      const their = p.roster.power();
      const ratio = their / Math.max(1, my);
      const est = ratio > 1.6 ? 'Much stronger' : ratio > 1.1 ? 'Stronger' : ratio > 0.8 ? 'Even' : ratio > 0.45 ? 'Weaker' : 'Much weaker';
      const comp = summarize(p.roster);
      el.innerHTML = `<b>${p.kind === 'lord' ? p.leader : p.name}</b><br><span style="color:${f.color}">■</span> ${f.name}<br>` +
        `${p.roster.healthy} troops${p.roster.wounded ? ` (+${p.roster.wounded} wounded)` : ''}<br><small>${comp}</small><br>` +
        `<span class="rel ${c.hostile(c.playerFaction, p.faction) ? 'war' : ''}">${c.hostile(c.playerFaction, p.faction) ? 'Hostile' : 'Not hostile'}</span> · ${est}` +
        (p.ai.mode !== 'idle' && p.kind === 'lord' ? `<br><small>${aiText(c, p)}</small>` : '');
    }
  }

  // ------------------------------------------------------------------ encounters
  private alliesNear(x: number, y: number, faction: string, exclude: Party[]): Party[] {
    return this.c.parties.filter((p) => !p.dead && !p.inside && p.kind !== 'player' && !exclude.includes(p) && p.faction === faction && dist(p.x, p.y, x, y) < 70);
  }

  encounter(other: Party): void {
    const c = this.c, pp = c.pp;
    this.paused = false;
    const hostile = c.hostile(c.playerFaction, other.faction);
    const f = c.factions.get(other.faction)!;
    const enemies = [other, ...(hostile ? this.alliesNear(other.x, other.y, other.faction, [other]) : [])];
    const friends = c.playerFaction !== PLAYER ? this.alliesNear(pp.x, pp.y, c.playerFaction, enemies) : [];
    const ePow = enemies.reduce((a, p) => a + p.roster.power(), 0);
    const mPow = pp.roster.power() + friends.reduce((a, p) => a + p.roster.power(), 0);
    const eN = enemies.reduce((a, p) => a + p.roster.healthy, 0);
    const mN = pp.roster.healthy + friends.reduce((a, p) => a + p.roster.healthy, 0);
    const canFlee = c.partySpeed(pp) > c.partySpeed(other) * 0.95 || !(other.ai.mode === 'chase' && other.ai.target === pp.id);
    let close: () => void = () => {};
    const done = () => {
      c.pendingEncounter = null;
      pp.ai.target = null;
      close();
    };
    const body = h('div.enc');
    const portrait = other.kind === 'lord' ? h('img.portrait', { src: portraitURL(other.portrait) }) : h('img.portrait.ban', { src: bannerURL(f.emblem, f.color, f.color2, 72, 96) });
    body.append(
      h('div.scene', { style: { backgroundImage: `url(${sceneURL('encounter')})` } }, h('div.scene-fade')),
      h('div.enc-head', null, portrait,
        h('div', null,
          h('h2', null, other.kind === 'lord' ? other.leader : other.name),
          h('div.sub', null, h('img', { src: bannerURL(f.emblem, f.color, f.color2, 18, 24) }), ' ', f.name),
          h('div.quote', null, encounterLine(c, other, hostile)))),
      h('div.forces', null,
        forceBox('Your forces', mN, friends.length ? `${friends.length} allied ${friends.length > 1 ? 'parties' : 'party'} will join` : '', c.player.color),
        h('div.vs', null, 'VS'),
        forceBox(hostile ? 'Enemy forces' : 'Their forces', eN, enemies.length > 1 ? `${enemies.length - 1} more ${enemies.length > 2 ? 'parties' : 'party'} nearby` : '', f.color)),
      h('div.odds', null, 'Strength: ', bar(mPow / Math.max(1, mPow + ePow), '#6fb050', 'odds')),
    );
    const acts = h('div.actions');
    if (hostile) {
      acts.append(
        btn('⚔ Attack!', () => {
          done();
          this.fight([pp, ...friends], enemies, false);
        }, 'gold', { disabled: pp.roster.healthy === 0 }),
        btn('Send troops (auto-resolve)', () => {
          done();
          this.autoFight([pp, ...friends], enemies);
        }, '', { disabled: pp.roster.healthy === 0 }),
      );
      if (canFlee) acts.append(btn('Leave', () => {
        done();
        this.escape(other);
      }));
      else acts.append(btn('Surrender', () => {
        done();
        this.captured();
      }, 'danger'));
    } else {
      if (other.faction !== BANDIT) {
        acts.append(btn(`Attack (war with ${f.short})`, () => {
          if (!confirm(`Attacking ${other.kind === 'lord' ? other.leader : other.name} means war with ${f.name}. Continue?`)) return;
          c.playerAggression(other);
          done();
          this.fight([pp], [other, ...this.alliesNear(other.x, other.y, other.faction, [other])], false);
        }, 'danger'));
      }
      if (other.kind === 'lord' && !c.player.vassalOf && f.leader === other.leader) {
        const ok = c.player.renown >= 50;
        acts.append(btn(`Swear fealty to ${f.short}`, () => {
          c.joinKingdom(f.id);
          done();
          toast(`You are now a vassal of ${f.name}.`, 'good');
        }, '', { disabled: !ok, title: ok ? '' : 'Requires 50 renown' }));
      }
      acts.append(btn('Leave', () => {
        done();
        this.escape(other);
      }));
    }
    body.append(acts);
    close = this.openModal(body, { wide: true, closable: false });
    void audio.sfx(hostile ? 'drums' : 'ui_open', hostile ? 0.5 : 0.4, 1, 0, 1);
  }

  private escape(other: Party): void {
    const pp = this.c.pp;
    // move a little away to avoid immediate re-engage
    const a = Math.atan2(pp.y - other.y, pp.x - other.x);
    const tx = pp.x + Math.cos(a) * 25, ty = pp.y + Math.sin(a) * 25;
    if (passable(tx, ty)) {
      pp.x = tx;
      pp.y = ty;
    }
    other.waitUntil = this.c.time + 1.5;
  }

  // ------------------------------------------------------------------ battles
  private sideSetup(parties: Party[], extra: Roster | null, playerSide: boolean, factionId?: string): BattleSetup['sides'][0] {
    const c = this.c;
    const counts = new Map<string, number>();
    const addR = (r: Roster) => {
      for (const s of r.stacks) if (s.n - s.wounded > 0) counts.set(s.id, (counts.get(s.id) ?? 0) + s.n - s.wounded);
    };
    parties.forEach((p) => addR(p.roster));
    if (extra) addR(extra);
    const lead = parties[0];
    // garrison-only sides (siege assaults) have no lead party: take the faction from the caller
    const fid = playerSide ? c.playerFaction : factionId ?? lead?.faction ?? BANDIT;
    const fac = c.factions.get(fid) ?? c.factions.get(BANDIT)!;
    const P = c.player;
    return {
      name: playerSide ? P.name + (parties.length > 1 ? ' & allies' : '') : lead ? (lead.kind === 'lord' ? lead.leader : lead.name) : 'Garrison',
      color: playerSide ? P.color : fac.color,
      color2: playerSide ? P.color2 : fac.color2,
      emblem: playerSide ? P.emblem : fac.emblem,
      troops: [...counts.entries()].map(([id, n]) => ({ id, n })),
      lord: playerSide ? (P.hp > 25 ? P.name : null) : lead && lead.kind === 'lord' ? lead.leader : null,
    };
  }

  fight(mine: Party[], theirs: Party[], siege: Settlement | false, garrison: Roster | null = null): void {
    const c = this.c;
    const biome = siege ? BIOME_OF_WORLD[siege.biome] ?? 'grass' : navToBiome(terrainAt(c.pp.x, c.pp.y));
    const enemySide = this.sideSetup(theirs, garrison, false, siege ? siege.faction : undefined);
    if (siege) enemySide.name = siege.name;
    const setup: BattleSetup = {
      biome, seed: Math.floor(rand(1, 1e9)), siege: !!siege, defender: 1,
      sides: [this.sideSetup(mine, null, true), enemySide],
      title: siege ? `Siege of ${siege.name}` : `Battle near ${nearestName(c, c.pp.x, c.pp.y)}`,
      maxOnField: this.game.settings.battleSize,
    };
    this.game.autosave();
    this.game.startBattle(setup, (o) => this.afterBattle(o, mine, theirs, siege, garrison));
  }

  private afterBattle(o: BattleOutcome, mine: Party[], theirs: Party[], siege: Settlement | false, garrison: Roster | null): void {
    const c = this.c, pp = c.pp;
    // apply casualties to rosters (player first)
    const applyCas = (rosters: Roster[], killed: Map<string, number>, wounded: Map<string, number>) => {
      for (const [id, n0] of killed) {
        let n = n0;
        for (const r of rosters) n -= r.remove(id, n);
      }
      for (const [id, n0] of wounded) {
        let n = n0;
        for (const r of rosters) {
          const s = r.stacks.find((q) => q.id === id);
          if (!s) continue;
          const k = Math.min(n, s.n - s.wounded);
          s.wounded += k;
          n -= k;
        }
      }
    };
    const myR = mine.map((p) => p.roster);
    const theirR = [...theirs.map((p) => p.roster), ...(garrison ? [garrison] : [])];
    applyCas(myR, o.cas[0].killed, o.cas[0].wounded);
    applyCas(theirR, o.cas[1].killed, o.cas[1].wounded);
    if (o.lordDown[0]) c.player.hp = Math.min(c.player.hp, 15);
    c.player.kills += o.kills;
    if (o.won) {
      this.victory(theirs, o.kills, o.cas[1], siege, garrison);
    } else {
      c.player.battlesLost++;
      if (o.retreated) {
        this.summary('You escaped', 'Your men fell back in disorder, but most made it out alive.', 'defeat', []);
        for (const t of theirs) t.waitUntil = c.time + 3;
        this.escape(theirs[0]);
      } else this.captured();
    }
    void pp;
  }

  private victory(theirs: Party[], kills: number, cas: { killed: Map<string, number>; wounded: Map<string, number>; routed: Map<string, number> } | null, siege: Settlement | false, garrison: Roster | null): void {
    const c = this.c, pp = c.pp;
    c.player.battlesWon++;
    const ePow = theirs.reduce((a, p) => a + p.roster.power(false), 0) + (garrison?.power(false) ?? 0);
    const lordBeaten = theirs.some((p) => p.kind === 'lord');
    let renown = Math.max(2, Math.round(kills / 4 + (lordBeaten ? 10 : 0) + (siege ? 25 : 0)));
    if (theirs.every((p) => p.kind === 'bandit')) renown = Math.max(1, Math.round(renown * 0.6));
    c.player.renown += renown;
    let loot = Math.round(ePow * 8 + theirs.reduce((a, p) => a + p.gold * 0.25, 0) + kills * 4);
    // prisoners from routed / wounded
    let caught = 0;
    if (cas) {
      for (const [id, n] of cas.routed) {
        const k = Math.round(n * 0.45);
        pp.prisoners.add(id, k);
        caught += k;
      }
    }
    for (const p of theirs) {
      for (const s of p.roster.stacks) {
        const k = Math.round(s.wounded * 0.6);
        if (k) {
          pp.prisoners.add(s.id, k);
          caught += k;
        }
      }
      if (p.kind === 'lord') c.addLog(`You defeated ${p.leader} of ${c.fname(p.faction)}!`, 'good');
      c.defeatParty(p, null);
    }
    pp.gold += loot;
    // XP for survivors
    const xp = kills * 14 + ePow * 6;
    const healthy = pp.roster.healthy;
    for (const s of pp.roster.stacks) s.xp += Math.round((xp * (s.n - s.wounded)) / Math.max(1, healthy));
    pp.morale = clamp(pp.morale + 8, 0, 100);
    const lines = [`+${fmt(loot)} gold`, `+${renown} renown`, caught ? `${caught} prisoners taken` : '', `Your troops gained ${fmt(xp)} experience`];
    if (siege) {
      c.capture(siege, 'player');
      siege.garrison = new Roster();
      c.playerSiege = null;
      this.updateSiegeBox();
      loot += 0;
      this.summary(`${siege.name} is yours!`, `Your banner flies over ${siege.name}. Leave a garrison to hold it.`, 'victory', lines, () => this.settlementMenu(siege));
      if (!c.player.vassalOf) {
        const pf = c.factions.get(PLAYER)!;
        pf.name = `Realm of ${c.player.name}`;
      }
      return;
    }
    this.summary('Victory', 'The enemy has been scattered.', 'victory', lines);
  }

  private autoFight(mine: Party[], theirs: Party[], siege: Settlement | false = false, garrison: Roster | null = null): void {
    const c = this.c;
    const myR = mine.map((p) => p.roster), theirR = [...theirs.map((p) => p.roster), ...(garrison ? [garrison] : [])];
    const before = theirR.reduce((a, r) => a + r.healthy, 0);
    const res = autoResolve(myR, theirR, c.rng, siege ? 1.4 : 1, 0.55);
    const myLoss = [...res.attLosses.values()].reduce((a, b) => a + b, 0);
    const kills = before - theirR.reduce((a, r) => a + r.healthy, 0);
    if (res.attackerWon) {
      c.player.kills += kills;
      this.victory(theirs, kills, null, siege, garrison);
      toast(`Victory! You lost ${myLoss} men.`, 'good');
    } else {
      c.player.battlesLost++;
      toast(`Defeat. You lost ${myLoss} men.`, 'bad');
      this.captured();
    }
  }

  private captured(): void {
    const c = this.c, pp = c.pp;
    const lostGold = Math.round(pp.gold * 0.35);
    pp.gold -= lostGold;
    // lose most healthy troops
    for (const s of [...pp.roster.stacks]) pp.roster.remove(s.id, Math.ceil((s.n - s.wounded) * 0.7));
    pp.prisoners = new Roster();
    c.playerSiege = null;
    this.updateSiegeBox();
    c.time += 48;
    c.player.hp = 40;
    // wake up near a non-hostile town
    const towns = c.settlements.filter((s) => s.kind === 'town' && !c.hostile(c.playerFaction, s.faction));
    const t = towns.sort((a, b) => dist(a.x, a.y, pp.x, pp.y) - dist(b.x, b.y, pp.x, pp.y))[0] ?? c.settlements[0];
    pp.x = t.x + 14;
    pp.y = t.y + 10;
    pp.path = [];
    this.view.centerOnPlayer();
    c.addLog(`You were taken captive and escaped after two days, losing ${fmt(lostGold)} gold and most of your men.`, 'bad');
    this.summary('Taken captive', `Your army was routed. After two days in chains you slipped away and made your way to ${t.name}.`, 'defeat', [`−${fmt(lostGold)} gold`, 'Most of your troops were lost']);
  }

  private summary(title: string, text: string, scene: string, lines: string[], then?: () => void): void {
    let close: () => void = () => {};
    const body = h('div.summary', null,
      h('div.scene.tall', { style: { backgroundImage: `url(${sceneURL(scene)})` } }, h('div.scene-fade')),
      h('h2', null, title), h('p', null, text),
      h('ul', null, lines.filter(Boolean).map((l) => h('li', null, l))),
      h('div.actions', null, btn('Continue', () => {
        close();
        then?.();
      }, 'gold')));
    close = this.openModal(body, { closable: false });
  }

  // ------------------------------------------------------------------ settlements
  settlementMenu(s: Settlement): void {
    const c = this.c, pp = c.pp;
    const f = c.factions.get(s.faction)!;
    const hostile = c.hostile(c.playerFaction, s.faction);
    c.enterSettlement(s);
    if (hostile) c.leave(pp);
    let close: () => void = () => {};
    const sceneName = s.culture === 'qasri' && s.kind !== 'village' ? 'desert' : s.culture === 'tarkhani' && s.kind !== 'town' ? 'steppe' : s.culture === 'norr' && s.kind !== 'castle' ? 'north' : s.kind;
    const body = h('div.smenu');
    const render = () => {
      body.innerHTML = '';
      const owned = s.owner === 'player';
      const status = [s.siegeBy ? `⚠ Under siege by ${c.party(s.siegeBy)?.leader ?? 'enemies'}` : '', s.raidedUntil > c.time ? '🔥 Recently raided' : ''].filter(Boolean);
      body.append(
        h('div.scene', { style: { backgroundImage: `url(${sceneURL(sceneName)})` } }, h('div.scene-fade'),
          h('div.scene-title', null, h('img', { src: bannerURL(f.emblem, f.color, f.color2, 36, 48) }),
            h('div', null, h('h2', null, s.name), h('div.sub', null, `${cap(s.kind)} of ${f.name} · held by ${c.ownerName(s)}`)))),
        h('div.sinfo', null,
          h('span', null, `Prosperity ${Math.round(s.prosperity)}`),
          s.kind !== 'village' ? h('span', null, `Garrison ${s.garrison.healthy}`) : null,
          h('span', null, `Your gold ${fmt(pp.gold)}`),
          ...status.map((t) => h('span.warn', null, t))),
      );
      const acts = h('div.sacts');
      if (hostile) {
        acts.append(h('p.note', null, `${s.name} belongs to ${f.name}, who are at war with you.`));
        if (s.kind !== 'village') {
          acts.append(btn(`⚒ Besiege ${s.name}`, () => {
            close();
            this.startSiege(s);
          }, 'gold', { disabled: pp.roster.healthy < 10, title: pp.roster.healthy < 10 ? 'You need at least 10 healthy troops' : '' }));
        } else {
          acts.append(btn('🔥 Raid the village', () => {
            close();
            this.raid(s);
          }, 'danger', { disabled: s.raidedUntil > c.time || pp.roster.healthy < 5 }));
        }
      } else {
        // recruit
        const vols = s.volunteers;
        const rec = h('div.recruits', null, h('h3', null, 'Volunteers'));
        if (s.raidedUntil > c.time) rec.append(h('p.note', null, 'The people are too frightened to join anyone.'));
        else if (!vols.length) rec.append(h('p.note', null, 'No one is willing to join today. Come back later.'));
        vols.forEach((id, i) => {
          const t = troop(id);
          const room = pp.roster.total < c.partyLimit();
          rec.append(h('div.vol', null, troopBadge(t), h('span.vn', null, t.name), h('span.vc', null, `${t.cost} ⛁`),
            btn('Hire', () => {
              if (pp.gold < t.cost) return toast('Not enough gold.', 'bad');
              pp.gold -= t.cost;
              pp.roster.add(id, 1);
              vols.splice(i, 1);
              void audio.sfx('coins', 0.5);
              render();
              this.refreshTop();
            }, 'small', { disabled: pp.gold < t.cost || !room })));
        });
        if (vols.length > 1 && s.raidedUntil <= c.time) {
          const total = vols.reduce((a, id) => a + troop(id).cost, 0);
          rec.append(btn(`Hire all (${total} ⛁)`, () => {
            for (const id of [...vols]) {
              const t = troop(id);
              if (pp.gold < t.cost || pp.roster.total >= c.partyLimit()) break;
              pp.gold -= t.cost;
              pp.roster.add(id, 1);
              vols.splice(vols.indexOf(id), 1);
            }
            void audio.sfx('coins', 0.6);
            render();
            this.refreshTop();
          }, 'small'));
        }
        acts.append(rec);
        // market
        const price = s.kind === 'village' ? 4 : 6;
        const market = h('div.market', null, h('h3', null, 'Market'),
          h('div.row', null, h('span', null, `Grain & salted meat — ${price} ⛁ per unit (you have ${Math.floor(pp.food)})`)),
          h('div.row', null,
            ...[10, 30, 60].map((n) => btn(`Buy ${n}`, () => {
              if (pp.gold < n * price) return toast('Not enough gold.', 'bad');
              pp.gold -= n * price;
              pp.food += n;
              void audio.sfx('coins', 0.5);
              render();
              this.refreshTop();
            }, 'small', { disabled: pp.gold < n * price }))));
        acts.append(market);
        // tavern
        if (s.kind === 'town') {
          if (!s.mercs || c.time - s.lastMercRefresh > 24 * 7) {
            s.lastMercRefresh = c.time;
            const keys = ['footman', 'archer', 'spearman', 'maa', 'outrider'];
            const id = `${s.culture}_${keys[Math.floor(Math.random() * keys.length)]}`;
            const n = 6 + Math.floor(Math.random() * 10);
            s.mercs = { id, n, price: Math.round(troop(id).cost * 1.6 * n) };
          }
          const m = s.mercs;
          const ransom = pp.prisoners.stacks.reduce((a, st) => a + st.n * troop(st.id).tier * 28, 0);
          const tav = h('div.tavern', null, h('h3', null, 'Tavern'));
          if (m && m.n > 0) {
            const t = troop(m.id);
            tav.append(h('div.vol', null, troopBadge(t), h('span.vn', null, `${m.n} × ${t.name} (mercenaries)`), h('span.vc', null, `${fmt(m.price)} ⛁`),
              btn('Hire band', () => {
                if (pp.gold < m.price) return toast('Not enough gold.', 'bad');
                pp.gold -= m.price;
                pp.roster.add(m.id, m.n);
                m.n = 0;
                void audio.sfx('coins', 0.7);
                render();
                this.refreshTop();
              }, 'small', { disabled: pp.gold < m.price })));
          } else tav.append(h('p.note', null, 'No sellswords are looking for work this week.'));
          tav.append(h('div.row', null, h('span', null, `Ransom broker: ${pp.prisoners.total} prisoners for ${fmt(ransom)} ⛁`),
            btn('Ransom all', () => {
              pp.gold += ransom;
              pp.prisoners = new Roster();
              void audio.sfx('coins', 0.8);
              render();
              this.refreshTop();
            }, 'small', { disabled: !ransom })));
          acts.append(tav);
        }
        // garrison management for own fiefs
        if (owned && s.kind !== 'village') acts.append(this.garrisonPanel(s, render));
        // politics
        const pol = h('div.politics');
        if (s.kind === 'town' && !c.player.vassalOf && s.faction !== PLAYER && s.faction !== BANDIT) {
          const ok = c.player.renown >= 50;
          pol.append(btn(`Swear fealty to ${f.name}`, () => {
            c.joinKingdom(f.id);
            render();
            this.refreshTop();
          }, '', { disabled: !ok, title: ok ? 'Join this kingdom as a vassal. Their wars become yours; you receive a stipend.' : 'Requires 50 renown' }));
        }
        if (s.kind !== 'village' && s.owner !== 'player' && s.faction !== c.playerFaction && s.faction !== BANDIT) {
          pol.append(btn(`⚔ Declare war on ${f.short} & besiege`, () => {
            if (!confirm(`Besieging ${s.name} means war with ${f.name}. Continue?`)) return;
            close();
            this.startSiege(s);
          }, 'danger small', { disabled: pp.roster.healthy < 10, title: pp.roster.healthy < 10 ? 'You need at least 10 healthy troops' : '' }));
        }
        if (c.player.vassalOf && c.player.vassalOf === s.faction) {
          pol.append(btn('Renounce your oath', () => {
            if (!confirm('Leave the kingdom? Your fiefs will become independent.')) return;
            c.leaveKingdom();
            render();
            this.refreshTop();
          }, 'danger small'));
        }
        if (pol.childElementCount) acts.append(pol);
      }
      const rest = btn(this.paused ? 'Wait here' : 'Wait here', () => {
        close();
        c.enterSettlement(s);
        this.paused = false;
        toast(`Resting at ${s.name}. Click the map to leave.`, 'info');
      }, '', { disabled: hostile });
      acts.append(h('div.actions', null, rest, btn('Leave', () => {
        c.leave(pp);
        close();
      }, 'gold')));
      body.append(acts);
    };
    render();
    close = this.openModal(body, { wide: true, onClose: () => this.refreshTop() });
    void audio.sfx('ui_open', 0.4, 1, 0, 1);
  }

  private garrisonPanel(s: Settlement, rerender: () => void): HTMLElement {
    const c = this.c, pp = c.pp;
    const el = h('div.garrison', null, h('h3', null, `Garrison (${s.garrison.healthy})`));
    const ids = new Set([...pp.roster.stacks.map((q) => q.id), ...s.garrison.stacks.map((q) => q.id)]);
    for (const id of ids) {
      const t = troop(id);
      const inP = pp.roster.stacks.find((q) => q.id === id);
      const inG = s.garrison.stacks.find((q) => q.id === id);
      const pn = inP ? inP.n - inP.wounded : 0, gn = inG ? inG.n - inG.wounded : 0;
      el.append(h('div.vol', null, troopBadge(t), h('span.vn', null, t.name),
        h('span.vc', null, `party ${pn} · garrison ${gn}`),
        btn('→', () => {
          const k = pp.roster.remove(id, 1);
          s.garrison.add(id, k);
          rerender();
          this.refreshTop();
        }, 'small', { disabled: pn < 1, title: 'Leave one in the garrison (Shift: 10)' }),
        btn('←', () => {
          if (pp.roster.total >= c.partyLimit()) return toast('Your party is full.', 'bad');
          const k = s.garrison.remove(id, 1);
          pp.roster.add(id, k);
          rerender();
          this.refreshTop();
        }, 'small', { disabled: gn < 1 })));
    }
    return el;
  }

  private raid(v: Settlement): void {
    const c = this.c, pp = c.pp;
    c.playerAggression(v);
    const militia = new Roster();
    c.fillArmy(militia, v.culture, 8 + Math.floor(v.prosperity / 6), 1.2);
    const res = autoResolve([pp.roster], [militia], c.rng, 1, 0.6);
    if (!res.attackerWon) {
      toast('The villagers drove you off!', 'bad');
      return;
    }
    const gold = 150 + Math.round(v.prosperity * 4);
    pp.gold += gold;
    pp.food += 35;
    v.raidedUntil = c.time + 24 * 5;
    v.prosperity = Math.max(5, v.prosperity - 20);
    v.volunteers = [];
    c.time += 4;
    c.player.renown = Math.max(0, c.player.renown - 2);
    c.addLog(`You raided ${v.name}, taking ${gold} gold and supplies.`, 'war');
    this.summary(`${v.name} raided`, 'Your men plundered the village and set the barns alight.', 'village', [`+${gold} gold`, '+35 food', '−2 renown']);
  }

  private startSiege(s: Settlement): void {
    const c = this.c;
    c.playerAggression(s);
    c.playerSiege = { target: s.id, progress: 0 };
    c.pp.path = [];
    if (s.siegeBy && c.party(s.siegeBy)?.faction !== c.playerFaction) {
      // someone else is besieging: leave it
    }
    s.siegeBy = s.siegeBy ?? 'player';
    c.addLog(`You laid siege to ${s.name}. Your engineers begin building ladders and a ram.`, 'war');
    this.updateSiegeBox();
  }

  private updateSiegeBox(): void {
    const c = this.c;
    const ps = c.playerSiege;
    const el = this.siegeEl;
    if (!ps) {
      el.style.display = 'none';
      return;
    }
    const s = c.settlement(ps.target)!;
    if (!c.hostile(c.playerFaction, s.faction)) {
      c.playerSiege = null;
      if (s.siegeBy === 'player') s.siegeBy = null;
      el.style.display = 'none';
      return;
    }
    const need = 14;
    const ready = ps.progress >= need;
    el.style.display = 'block';
    el.innerHTML = '';
    el.append(
      h('div.sb-title', null, `Siege of ${s.name}`),
      h('div.sb-sub', null, `Garrison: ${s.garrison.healthy} · Your troops: ${c.pp.roster.healthy}`),
      bar(Math.min(1, ps.progress / need), '#d8a54a'),
      h('div.sb-sub', null, ready ? 'Siege engines are ready.' : `Building siege engines… ${Math.ceil(need - ps.progress)}h`),
      h('div.row', null,
        btn('⚔ Assault', () => this.fight([c.pp], [], s, s.garrison), 'gold small', { disabled: !ready }),
        btn('Auto-resolve', () => this.autoFight([c.pp], [], s, s.garrison), 'small', { disabled: !ready }),
        btn('Lift siege', () => {
          c.playerSiege = null;
          if (s.siegeBy === 'player') s.siegeBy = null;
          this.updateSiegeBox();
        }, 'small')));
  }

  // ------------------------------------------------------------------ party screen
  partyScreen(): void {
    const c = this.c, pp = c.pp;
    let close: () => void = () => {};
    const body = h('div.pscreen');
    const render = () => {
      body.innerHTML = '';
      const rows = pp.roster.stacks.map((s) => {
        const t = troop(s.id);
        const ups = t.upgrades.map((u) => {
          const ut = troop(u);
          const can = Math.min(s.n - s.wounded, Math.floor(s.xp / Math.max(1, t.upgradeXp)));
          const cost = ut.tier * 25;
          return btn(h('span', null, '▲ ', ut.name, h('small', null, ` ${cost}⛁`)), () => {
            if (pp.gold < cost) return toast('Not enough gold.', 'bad');
            pp.gold -= cost;
            s.xp -= t.upgradeXp;
            pp.roster.remove(s.id, 1);
            pp.roster.add(u, 1);
            void audio.sfx('upgrade', 0.5);
            render();
            this.refreshTop();
          }, 'small up', { disabled: can < 1 || pp.gold < cost, title: `${ut.name}: HP ${ut.hp} · Atk ${ut.atk} · Def ${ut.def}${ut.ranged ? ` · Range ${ut.ranged.range}m` : ''}` });
        });
        const xpFrac = t.upgradeXp ? (s.xp % t.upgradeXp) / t.upgradeXp : 0;
        const ready = t.upgradeXp ? Math.min(s.n - s.wounded, Math.floor(s.xp / t.upgradeXp)) : 0;
        return h('div.trow', null,
          troopBadge(t),
          h('div.tname', null, h('b', null, t.name), h('small', null, `Tier ${t.tier} ${CLASS_LABEL[t.cls]} · HP ${t.hp} · Atk ${t.atk} · Def ${t.def}${t.ranged ? ` · Bow ${t.ranged.range}m` : ''} · ${t.wage}⛁/day`)),
          h('div.tcount', null, `${s.n - s.wounded}`, s.wounded ? h('span.wd', null, ` +${s.wounded}✚`) : null),
          h('div.txp', { title: `${Math.floor(s.xp)} XP${ready ? ` — ${ready} ready to upgrade` : ''}` }, bar(ready ? 1 : xpFrac, ready ? '#e0b84a' : '#6f9bd0', 'xp'), ready ? h('small', null, `${ready} ready`) : null),
          h('div.tups', null, ups),
          btn('✕', () => {
            if (!confirm(`Dismiss one ${t.name}?`)) return;
            pp.roster.remove(s.id, 1);
            render();
            this.refreshTop();
          }, 'small ghost', { title: 'Dismiss one' }));
      });
      const pris = pp.prisoners.stacks.map((s) => h('div.prow', null, `${s.n} × ${troop(s.id).name}`));
      body.append(
        h('h2', null, `${c.player.name}'s Party`),
        h('div.psum', null,
          h('span', null, `Troops ${pp.roster.total}/${c.partyLimit()}`),
          h('span', null, `Wages ${c.dailyWages()}⛁/day`),
          h('span', null, `Food ${c.dailyFood().toFixed(1)}/day`),
          h('span', null, `Speed ${c.partySpeed(pp).toFixed(1)}`),
          h('span', null, `Battles won ${c.player.battlesWon} · Kills ${c.player.kills}`)),
        h('div.tlist', null, rows.length ? rows : h('p.note', null, 'Your party has no troops. Recruit volunteers in villages and towns.')),
        h('h3', null, `Prisoners (${pp.prisoners.total})`),
        h('div.plist', null, pris.length ? pris : h('p.note', null, 'None. Defeated enemies may be taken prisoner and ransomed in towns.')),
        h('div.actions', null, btn('Close', () => close(), 'gold')));
    };
    render();
    close = this.openModal(body, { wide: true });
  }

  // ------------------------------------------------------------------ kingdoms
  kingdomScreen(): void {
    const c = this.c;
    let close: () => void = () => {};
    const list = [...c.factions.values()].filter((f) => f.id !== BANDIT && (f.id !== PLAYER || c.settlements.some((s) => s.faction === PLAYER)));
    const rows = list.map((f) => {
      const towns = c.settlements.filter((s) => s.faction === f.id && s.kind === 'town').length;
      const castles = c.settlements.filter((s) => s.faction === f.id && s.kind === 'castle').length;
      const villages = c.settlements.filter((s) => s.faction === f.id && s.kind === 'village').length;
      const lords = c.parties.filter((p) => p.faction === f.id && p.kind === 'lord' && !p.dead);
      const str = Math.round(lords.reduce((a, p) => a + p.roster.power(), 0) + c.settlements.filter((s) => s.faction === f.id).reduce((a, s) => a + s.garrison.power(), 0));
      const wars = [...c.factions.values()].filter((o) => o.id !== f.id && o.id !== BANDIT && o.alive && c.rel(f.id, o.id) === 'war' && (o.id !== PLAYER || c.playerFaction === PLAYER));
      const relToMe = f.id === c.playerFaction ? 'Your realm' : c.hostile(c.playerFaction, f.id) ? 'At war with you' : 'At peace with you';
      return h('div.krow' + (f.alive ? '' : '.dead'), null,
        h('img', { src: bannerURL(f.emblem, f.color, f.color2, 40, 54) }),
        f.portraits.length ? h('img.kp', { src: portraitURL(f.portraits[0]) }) : null,
        h('div.kinfo', null,
          h('b', null, f.name), h('small', null, f.alive ? `Ruled by ${f.leader}` : 'Destroyed'),
          h('div.kst', null, `${towns} towns · ${castles} castles · ${villages} villages · ${lords.length} lords · strength ${fmt(str)}`),
          h('div.kwar', null, wars.length ? 'At war with: ' + wars.map((w) => w.short).join(', ') : 'At peace')),
        h('div.krel' + (relToMe.startsWith('At war') ? '.war' : ''), null, relToMe));
    });
    const body = h('div.kscreen', null, h('h2', null, 'The Realms of Nizam'),
      h('p.note', null, c.player.vassalOf ? `You are a vassal of ${c.fname(c.player.vassalOf)}.` : 'You are independent. Reach 50 renown to swear fealty to a ruler (visit one of their towns), or seize a castle to found your own realm.'),
      h('div.klist', null, rows), h('div.actions', null, btn('Close', () => close(), 'gold')));
    close = this.openModal(body, { wide: true });
  }

  // ------------------------------------------------------------------ menu
  private menu(): void {
    let close: () => void = () => {};
    const s = this.game.settings;
    const vol = (label: string, key: 'master' | 'music' | 'sfx') => {
      const inp = h('input', { type: 'range', min: '0', max: '1', step: '0.05', value: String(audio.settings[key]) }) as HTMLInputElement;
      inp.addEventListener('input', () => {
        audio.settings[key] = +inp.value;
        audio.applyVolumes();
      });
      return h('label.slider', null, h('span', null, label), inp);
    };
    const bs = h('select', null, ...[150, 250, 350, 500].map((n) => h('option', { value: String(n), selected: s.battleSize === n }, `${n} soldiers`))) as HTMLSelectElement;
    bs.addEventListener('change', () => {
      s.battleSize = +bs.value;
      this.game.saveSettings();
    });
    const body = h('div.menu', null, h('h2', null, 'Menu'),
      h('div.col', null,
        btn('Resume', () => close(), 'gold'),
        btn('Save game', () => {
          this.game.autosave();
          toast('Game saved.', 'good');
        }),
        vol('Master volume', 'master'), vol('Music', 'music'), vol('Effects', 'sfx'),
        h('label.slider', null, h('span', null, 'Battle size'), bs),
        btn('How to play', () => this.game.showHelp()),
        btn('Save & quit to title', () => {
          this.game.autosave();
          close();
          this.game.toTitle();
        }, 'danger')));
    close = this.openModal(body);
  }

  destroy(): void {
    window.removeEventListener('keydown', this.keyHandler);
    this.view.destroy();
    this.el.remove();
    this.c.onLog = null;
    this.c.onEncounter = null;
  }
}

// ---------------------------------------------------------------------- helpers
function cap(s: string): string {
  return s[0].toUpperCase() + s.slice(1);
}

function troopBadge(t: TroopDef): HTMLElement {
  const glyph = { infantry: '⚔', archer: '➶', cavalry: '♞', horse_archer: '⇶' }[t.cls];
  return h('span.tbadge.t' + t.tier, { title: `${CLASS_LABEL[t.cls]}, tier ${t.tier}` }, glyph);
}

function forceBox(title: string, n: number, sub: string, color: string): HTMLElement {
  return h('div.force', { style: { borderColor: color } }, h('div.ft', null, title), h('div.fnum', null, String(n)), h('div.fs', null, sub));
}

function summarize(r: Roster): string {
  const m = new Map<string, number>();
  for (const s of r.stacks) {
    const k = CLASS_LABEL[troop(s.id).cls];
    m.set(k, (m.get(k) ?? 0) + s.n - s.wounded);
  }
  return [...m.entries()].filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k.toLowerCase()}`).join(', ');
}

function aiText(c: Campaign, p: Party): string {
  const t = c.settlement(p.ai.target);
  switch (p.ai.mode) {
    case 'besiege':
      return `Besieging ${t?.name ?? ''}`;
    case 'raid':
      return `Raiding ${t?.name ?? ''}`;
    case 'recruit':
      return 'Gathering recruits';
    case 'chase':
      return 'Pursuing an enemy';
    case 'flee':
      return 'Retreating';
    case 'patrol':
      return 'Patrolling';
    default:
      return '';
  }
}

function encounterLine(c: Campaign, p: Party, hostile: boolean): string {
  if (p.kind === 'bandit') return pickS(['"Your purse or your life, traveller!"', '"Look lads, fresh meat on the road."', '"Drop your weapons and we might let you live."']);
  const f = c.factions.get(p.faction)!;
  if (hostile) return pickS([`"You march under a hostile banner. Yield, or face the wrath of ${f.short}!"`, '"Turn back now, or be cut down where you stand."', '"So, we meet on the field at last."']);
  return pickS([`"Greetings, ${c.player.name}. The roads are dangerous these days."`, '"Well met. What business brings you here?"', `"May your swords stay sharp. ${f.short} remembers its friends."`]);
}

function pickS(a: string[]): string {
  return a[Math.floor(Math.random() * a.length)];
}

function nearestName(c: Campaign, x: number, y: number): string {
  let best = c.settlements[0], bd = 1e9;
  for (const s of c.settlements) {
    const d = dist(s.x, s.y, x, y);
    if (d < bd) {
      bd = d;
      best = s;
    }
  }
  return best.name;
}

export { troopPower };
