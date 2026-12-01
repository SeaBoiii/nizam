// Troop definitions: one shared upgrade tree, flavoured per culture.

export type SpriteKind = 'inf_light' | 'inf_heavy' | 'spear' | 'archer' | 'cav_light' | 'cav_heavy' | 'horse_archer' | 'lord';
export type TroopClass = 'infantry' | 'archer' | 'cavalry' | 'horse_archer';
export type Culture = 'valdric' | 'aurelian' | 'qasri' | 'tarkhani' | 'norr' | 'bandit';

export interface RangedStats {
  range: number;
  dmg: number;
  ammo: number;
  acc: number;
}

export interface TroopDef {
  id: string;
  key: string;
  name: string;
  culture: Culture;
  tier: number;
  cls: TroopClass;
  sprite: SpriteKind;
  hp: number;
  atk: number;
  def: number;
  shield: number;
  reach: number;
  speed: number;
  mounted: boolean;
  ranged?: RangedStats;
  antiCav: number;
  charge: number;
  cost: number;
  wage: number;
  upgradeXp: number;
  upgrades: string[];
}

interface Template {
  tier: number;
  cls: TroopClass;
  sprite: SpriteKind;
  hp: number;
  atk: number;
  def: number;
  shield: number;
  reach: number;
  speed: number;
  ranged?: RangedStats;
  antiCav?: number;
  charge?: number;
  up: string[];
}

const T: Record<string, Template> = {
  recruit: { tier: 1, cls: 'infantry', sprite: 'inf_light', hp: 70, atk: 8, def: 2, shield: 0.15, reach: 1.3, speed: 4.4, up: ['footman', 'bowman'] },
  footman: { tier: 2, cls: 'infantry', sprite: 'inf_light', hp: 85, atk: 11, def: 5, shield: 0.35, reach: 1.35, speed: 4.4, up: ['spearman', 'maa'] },
  bowman: { tier: 2, cls: 'archer', sprite: 'archer', hp: 70, atk: 6, def: 2, shield: 0, reach: 1.2, speed: 4.6, ranged: { range: 105, dmg: 15, ammo: 24, acc: 0.5 }, up: ['archer', 'outrider'] },
  spearman: { tier: 3, cls: 'infantry', sprite: 'spear', hp: 96, atk: 12, def: 8, shield: 0.35, reach: 2.3, speed: 4.2, antiCav: 2.1, up: ['pikeman'] },
  maa: { tier: 3, cls: 'infantry', sprite: 'inf_heavy', hp: 112, atk: 15, def: 12, shield: 0.5, reach: 1.4, speed: 4.0, up: ['guard'] },
  archer: { tier: 3, cls: 'archer', sprite: 'archer', hp: 80, atk: 8, def: 4, shield: 0, reach: 1.2, speed: 4.6, ranged: { range: 120, dmg: 19, ammo: 26, acc: 0.6 }, up: ['marksman'] },
  outrider: { tier: 3, cls: 'cavalry', sprite: 'cav_light', hp: 105, atk: 13, def: 6, shield: 0.3, reach: 1.7, speed: 9.5, charge: 1.6, up: ['knight', 'horsearcher'] },
  pikeman: { tier: 4, cls: 'infantry', sprite: 'spear', hp: 112, atk: 15, def: 12, shield: 0.4, reach: 2.5, speed: 4.1, antiCav: 2.7, up: [] },
  guard: { tier: 4, cls: 'infantry', sprite: 'inf_heavy', hp: 132, atk: 19, def: 17, shield: 0.6, reach: 1.45, speed: 4.0, up: [] },
  marksman: { tier: 4, cls: 'archer', sprite: 'archer', hp: 90, atk: 9, def: 6, shield: 0, reach: 1.2, speed: 4.6, ranged: { range: 138, dmg: 23, ammo: 28, acc: 0.68 }, up: [] },
  knight: { tier: 4, cls: 'cavalry', sprite: 'cav_heavy', hp: 150, atk: 20, def: 17, shield: 0.45, reach: 2.4, speed: 8.6, charge: 2.6, up: [] },
  horsearcher: { tier: 4, cls: 'horse_archer', sprite: 'horse_archer', hp: 105, atk: 10, def: 6, shield: 0, reach: 1.6, speed: 10.2, ranged: { range: 95, dmg: 15, ammo: 22, acc: 0.5 }, charge: 1.1, up: [] },
};

const NAMES: Record<Exclude<Culture, 'bandit'>, Record<string, string>> = {
  valdric: {
    recruit: 'Valdric Levy', footman: 'Valdric Footman', bowman: 'Valdric Bowman', spearman: 'Valdric Spearman', maa: 'Man-at-Arms',
    archer: 'Longbowman', outrider: 'Valdric Outrider', pikeman: 'Halberdier', guard: 'Lion Guard', marksman: 'Yeoman Marksman',
    knight: 'Knight of the Lion', horsearcher: 'Mounted Ranger',
  },
  aurelian: {
    recruit: 'Aurelian Recruit', footman: 'Hastatus', bowman: 'Sagittarius', spearman: 'Triarius', maa: 'Legionary',
    archer: 'Imperial Archer', outrider: 'Eques', pikeman: 'Imperial Pikeman', guard: 'Praetorian', marksman: 'Imperial Marksman',
    knight: 'Cataphract', horsearcher: 'Imperial Horse Archer',
  },
  qasri: {
    recruit: 'Qasri Volunteer', footman: 'Ghazi', bowman: 'Desert Bowman', spearman: 'Rumhi Spearman', maa: 'Jandar',
    archer: 'Qasri Archer', outrider: 'Faris', pikeman: 'Asad Pikeman', guard: "Sultan's Guard", marksman: 'Falcon Archer',
    knight: 'Mamluk', horsearcher: 'Desert Horse Archer',
  },
  tarkhani: {
    recruit: 'Tarkhan Herder', footman: 'Tarkhan Warrior', bowman: 'Tarkhan Hunter', spearman: 'Spear Warrior', maa: 'Tarkhan Guard',
    archer: 'Steppe Archer', outrider: 'Steppe Rider', pikeman: "Khan's Spear", guard: "Khan's Guard", marksman: 'Eagle Archer',
    knight: 'Tarkhan Lancer', horsearcher: 'Kheshig Horse Archer',
  },
  norr: {
    recruit: 'Norr Thrall', footman: 'Norr Warrior', bowman: 'Norr Hunter', spearman: 'Spear Brother', maa: 'Huscarl',
    archer: 'Norr Archer', outrider: 'Norr Rider', pikeman: 'Shieldwall Veteran', guard: "Jarl's Huscarl", marksman: 'Raven Archer',
    knight: "Jarl's Rider", horsearcher: 'Norr Skirmisher',
  },
};

// culture stat flavour
function flavour(c: Culture, key: string, t: Template): Partial<Template> {
  const out: Partial<Template> = {};
  if (c === 'valdric' && key === 'knight') out.charge = (t.charge ?? 1) * 1.2;
  if (c === 'valdric' && t.cls === 'archer' && t.ranged) out.ranged = { ...t.ranged, range: t.ranged.range * 1.08 };
  if (c === 'aurelian' && (key === 'maa' || key === 'guard' || key === 'spearman')) out.def = t.def * 1.15;
  if (c === 'qasri' && t.cls === 'cavalry') out.speed = t.speed * 1.08;
  if (c === 'qasri' && t.ranged) out.ranged = { ...t.ranged, acc: t.ranged.acc + 0.05 };
  if (c === 'tarkhani' && t.cls === 'horse_archer') out.ranged = { ...t.ranged!, acc: t.ranged!.acc + 0.08 };
  if (c === 'tarkhani' && (t.cls === 'cavalry' || t.cls === 'horse_archer')) out.speed = t.speed * 1.08;
  if (c === 'norr' && t.cls === 'infantry') {
    out.hp = t.hp * 1.12;
    out.atk = t.atk * 1.08;
  }
  if (c === 'norr' && t.cls === 'cavalry') out.charge = (t.charge ?? 1) * 0.8;
  return out;
}

// tarkhani get horse archers straight from hunters
const UPGRADE_OVERRIDE: Partial<Record<Culture, Record<string, string[]>>> = {
  tarkhani: { bowman: ['archer', 'outrider'], outrider: ['horsearcher', 'knight'] },
};

export const TROOPS: Record<string, TroopDef> = {};

const COST = [0, 10, 40, 110, 260];
const WAGE = [0, 1, 2, 4, 7];
const UPXP = [0, 60, 170, 420, 0];

for (const culture of Object.keys(NAMES) as Exclude<Culture, 'bandit'>[]) {
  for (const [key, t0] of Object.entries(T)) {
    const t = { ...t0, ...flavour(culture, key, t0) } as Template;
    const mounted = t.cls === 'cavalry' || t.cls === 'horse_archer';
    const ups = UPGRADE_OVERRIDE[culture]?.[key] ?? t.up;
    TROOPS[`${culture}_${key}`] = {
      id: `${culture}_${key}`,
      key,
      name: NAMES[culture][key],
      culture,
      tier: t.tier,
      cls: t.cls,
      sprite: t.sprite,
      hp: Math.round(t.hp),
      atk: Math.round(t.atk),
      def: Math.round(t.def),
      shield: t.shield,
      reach: t.reach,
      speed: t.speed,
      mounted,
      ranged: t.ranged,
      antiCav: t.antiCav ?? 1,
      charge: t.charge ?? 1,
      cost: Math.round(COST[t.tier] * (mounted ? 1.4 : 1)),
      wage: Math.round(WAGE[t.tier] * (mounted ? 1.5 : 1)),
      upgradeXp: UPXP[t.tier],
      upgrades: ups.map((u) => `${culture}_${u}`),
    };
  }
}

// bandits
const B: [string, string, Template][] = [
  ['looter', 'Looter', { ...T.recruit, hp: 60, atk: 7, def: 1, shield: 0.05, up: [] }],
  ['bandit', 'Brigand', { ...T.footman, hp: 80, atk: 11, def: 4, up: [] }],
  ['bandit_archer', 'Bandit Archer', { ...T.bowman, up: [] }],
  ['raider', 'Raider Horseman', { ...T.outrider, hp: 95, atk: 12, up: [] }],
  ['steppe_raider', 'Steppe Raider', { ...T.horsearcher, tier: 3, hp: 90, up: [] }],
  ['bandit_chief', 'Bandit Chief', { ...T.maa, hp: 140, atk: 17, def: 10, up: [] }],
];
for (const [key, name, t] of B) {
  const mounted = t.cls === 'cavalry' || t.cls === 'horse_archer';
  TROOPS[key] = {
    id: key, key, name, culture: 'bandit', tier: t.tier, cls: t.cls, sprite: t.sprite, hp: t.hp, atk: t.atk, def: t.def,
    shield: t.shield, reach: t.reach, speed: t.speed, mounted, ranged: t.ranged, antiCav: t.antiCav ?? 1, charge: t.charge ?? 1,
    cost: COST[t.tier], wage: WAGE[t.tier], upgradeXp: 0, upgrades: [],
  };
}

export const troop = (id: string): TroopDef => {
  const t = TROOPS[id];
  if (!t) throw new Error('unknown troop ' + id);
  return t;
};

/** Rough fighting value used by auto-resolve and AI strength estimates. */
export function troopPower(t: TroopDef): number {
  const r = t.ranged ? t.ranged.dmg * 1.6 * t.ranged.acc * 2 : 0;
  return ((t.hp * 0.45 + t.atk * 3 + t.def * 2.2 + r) * (t.mounted ? 1.3 : 1)) / 50;
}

export const CLASS_LABEL: Record<TroopClass, string> = {
  infantry: 'Infantry',
  archer: 'Archers',
  cavalry: 'Cavalry',
  horse_archer: 'Horse Archers',
};

export const CLASS_ICON: Record<TroopClass, string> = {
  infantry: '⚔',
  archer: '➶',
  cavalry: '♞',
  horse_archer: '🏹',
};

export const ALL_SPRITES: SpriteKind[] = ['inf_light', 'inf_heavy', 'spear', 'archer', 'cav_light', 'cav_heavy', 'horse_archer', 'lord'];

export const recruitFor = (c: Culture): string => (c === 'bandit' ? 'looter' : `${c}_recruit`);
