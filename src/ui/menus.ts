// Title, new campaign, quick battle and help screens.
import { bannerURL, emblemURL, portraitURL, url, WORLD } from '../core/assets';
import { audio } from '../core/audio';
import { pick, rand } from '../core/util';
import { TROOPS, type Culture } from '../data/troops';
import type { Game } from '../game';
import type { BattleBiome } from '../battle/terrain';
import { btn, h, ui } from './dom';

const COLORS: [string, string][] = [
  ['#8c1c22', '#f0d27a'], ['#1f3f8a', '#e8e2d0'], ['#2c6b35', '#f2e9c4'], ['#5a2a78', '#f1d27a'], ['#20262e', '#d8b456'],
  ['#c26a18', '#2a1a0c'], ['#127a86', '#f4f0e2'], ['#7b6a4e', '#1c1410'], ['#a83a6a', '#fbe7c0'], ['#e8e2d0', '#7a1a1a'],
];

export function showTitle(game: Game): HTMLElement {
  const el = h('div.title', null,
    h('div.title-art', { style: { backgroundImage: `url(${url('ui/title.webp')})` } }),
    h('div.title-shade'),
    h('div.title-panel', null,
      h('div.logo', null, h('div.logo-main', null, 'NIZAM'), h('div.logo-sub', null, 'War of the Five Crowns')),
      h('div.title-menu', null,
        game.hasSave() ? btn('Continue Campaign', () => game.continueCampaign(), 'gold big') : null,
        btn('New Campaign', () => game.newGameScreen(), game.hasSave() ? 'big' : 'gold big'),
        btn('Custom Battle', () => game.quickBattleScreen(), 'big'),
        btn('How to Play', () => showHelp(false), 'big'),
        btn('Credits', () => showCredits(), 'big')),
      h('div.title-foot', null, 'A sandbox of kingdoms, sieges and pitched battle')));
  ui().append(el);
  return el;
}

export function showNewGame(game: Game): void {
  let emblem = 2;
  let col = 0;
  const name = h('input.inp', { value: pick(['Aldren', 'Kaveh', 'Seraphine', 'Tamar', 'Ruslan', 'Ysolde', 'Darius', 'Ilka']), maxlength: '18' }) as HTMLInputElement;
  const preview = h('img.ng-banner');
  const ems = h('div.ng-ems');
  const cols = h('div.ng-cols');
  const render = () => {
    const [c1, c2] = COLORS[col];
    preview.setAttribute('src', bannerURL(emblem, c1, c2, 120, 160));
    ems.innerHTML = '';
    for (let i = 0; i < 6; i++) {
      const b = h('button.em' + (i === emblem ? '.on' : ''), null, h('img', { src: emblemURL(i, '#f3e6c4', 48) }));
      b.addEventListener('click', () => {
        emblem = i;
        render();
      });
      ems.append(b);
    }
    cols.innerHTML = '';
    COLORS.forEach(([a, b], i) => {
      const s = h('button.sw' + (i === col ? '.on' : ''), { style: { background: `linear-gradient(135deg, ${a} 60%, ${b} 60%)` } });
      s.addEventListener('click', () => {
        col = i;
        render();
      });
      cols.append(s);
    });
  };
  render();
  const back = h('div.modal-back');
  const box = h('div.modal.newgame', null,
    h('h2', null, 'Raise your banner'),
    h('div.ng', null,
      h('div.ng-left', null, preview),
      h('div.ng-right', null,
        h('label', null, 'Your name'), name,
        h('label', null, 'Emblem'), ems,
        h('label', null, 'Colours'), cols,
        h('p.note', null, 'You begin as an independent captain with a small warband near the heart of the Aurelian Empire. Recruit, fight, earn renown, and carve out a realm of your own — or bend the knee to one of the five crowns.'))),
    h('div.actions', null,
      btn('Back', () => back.remove()),
      btn('Begin Campaign ⚔', () => {
        const [c1, c2] = COLORS[col];
        back.remove();
        game.newCampaign({ name: name.value.trim() || 'Aldren', color: c1, color2: c2, emblem });
      }, 'gold')));
  back.append(box);
  ui().append(back);
  name.focus();
}

export function showQuickBattle(game: Game): void {
  const facs = WORLD.factions;
  const sel = { a: 0, b: 2, na: 120, nb: 120, biome: 'grass' as BattleBiome, siege: false };
  const back = h('div.modal-back');
  const facSelect = (key: 'a' | 'b') => {
    const s = h('select') as HTMLSelectElement;
    facs.forEach((f, i) => s.append(h('option', { value: String(i), selected: sel[key] === i }, f.name)));
    s.addEventListener('change', () => (sel[key] = +s.value));
    return s;
  };
  const num = (key: 'na' | 'nb') => {
    const s = h('input', { type: 'range', min: '20', max: '400', step: '10', value: String(sel[key]) }) as HTMLInputElement;
    const lbl = h('span.num', null, String(sel[key]));
    s.addEventListener('input', () => {
      sel[key] = +s.value;
      lbl.textContent = s.value;
    });
    return h('div.row', null, s, lbl);
  };
  const biome = h('select') as HTMLSelectElement;
  (['grass', 'forest', 'hills', 'steppe', 'desert', 'snow'] as BattleBiome[]).forEach((b) => biome.append(h('option', { value: b }, b[0].toUpperCase() + b.slice(1))));
  biome.addEventListener('change', () => (sel.biome = biome.value as BattleBiome));
  const siege = h('input', { type: 'checkbox' }) as HTMLInputElement;
  siege.addEventListener('change', () => (sel.siege = siege.checked));
  const box = h('div.modal.qb', null,
    h('h2', null, 'Custom Battle'),
    h('div.qbgrid', null,
      h('div', null, h('label', null, 'Your army'), facSelect('a'), num('na')),
      h('div.vs', null, 'VS'),
      h('div', null, h('label', null, 'Enemy army'), facSelect('b'), num('nb'))),
    h('div.row', null, h('label', null, 'Terrain '), biome, h('label', null, ' Siege (you attack) '), siege),
    h('div.actions', null,
      btn('Back', () => back.remove()),
      btn('Fight! ⚔', () => {
        back.remove();
        const army = (f: (typeof facs)[0], n: number) => {
          const c = f.culture as Culture;
          const keys = Object.values(TROOPS).filter((t) => t.culture === c && t.tier >= 2);
          const m = new Map<string, number>();
          for (let i = 0; i < n; i++) {
            const t = pick(keys);
            m.set(t.id, (m.get(t.id) ?? 0) + 1);
          }
          return [...m.entries()].map(([id, n2]) => ({ id, n: n2 }));
        };
        const A = facs[sel.a], B = facs[sel.b];
        const pal = A.id === B.id ? ['#3a3a3a', '#e8e2d0'] : [A.color, A.color2];
        game.startBattle({
          biome: sel.biome, seed: Math.floor(rand(1, 1e9)), siege: sel.siege, defender: 1,
          sides: [
            { name: A.name, color: pal[0], color2: pal[1], emblem: A.emblem, troops: army(A, sel.na), lord: A.short + ' Commander' },
            { name: B.name, color: B.color, color2: B.color2, emblem: B.emblem, troops: army(B, sel.nb), lord: B.short + ' Commander' },
          ],
          title: sel.siege ? 'Siege Assault' : 'Custom Battle',
          maxOnField: game.settings.battleSize,
        }, () => game.toTitle());
      }, 'gold')));
  back.append(box);
  ui().append(back);
}

export function showHelp(first: boolean): void {
  const back = h('div.modal-back');
  const box = h('div.modal.help', null,
    h('h2', null, first ? 'Welcome to Nizam' : 'How to Play'),
    h('div.helpgrid', null,
      h('section', null, h('h3', null, 'The Campaign Map'),
        h('ul', null,
          h('li', null, 'Left-click the map to march there. Click a town, castle or village to visit it.'),
          h('li', null, 'Click another party to pursue it. Hostile parties are labelled in red.'),
          h('li', null, 'Space pauses; 1–3 sets the speed. Drag to pan, wheel to zoom, C to find your party.'),
          h('li', null, 'P opens your party (upgrade veterans), K shows the kingdoms and their wars.'))),
      h('section', null, h('h3', null, 'Building an Army'),
        h('ul', null,
          h('li', null, 'Hire volunteers in villages and towns, and mercenaries in town taverns.'),
          h('li', null, 'Troops cost daily wages and eat food — keep both stocked or morale collapses.'),
          h('li', null, 'Survivors gain experience. Upgrade them into spearmen, knights, archers or horse archers.'),
          h('li', null, 'Renown raises your party limit. At 50 renown you may swear fealty to a ruler.'))),
      h('section', null, h('h3', null, 'Battle'),
        h('ul', null,
          h('li', null, 'Select formations with 1–4 (0 for all), by clicking their banners or by dragging a box.'),
          h('li', null, 'Right-click to move. Right-drag to draw a battle line — its length sets the frontage.'),
          h('li', null, 'Right-click an enemy to attack it. Q hold, E charge, X shield wall, C loose order, F fire at will.'),
          h('li', null, 'Spearmen braced in place shatter cavalry charges. Flank and rear attacks hit far harder.'),
          h('li', null, 'Space pauses the battle so you can give orders calmly.'))),
      h('section', null, h('h3', null, 'Conquest'),
        h('ul', null,
          h('li', null, 'Visit an enemy castle or town to lay siege. Once your engines are built, assault the walls.'),
          h('li', null, 'Defenders hold the breaches and their archers rain arrows from the walls.'),
          h('li', null, 'Captured fiefs pay taxes every day. Leave a garrison or the enemy will take them back.'),
          h('li', null, 'Lords of the five crowns raid, besiege and wage war on their own — use it to your advantage.')))),
    h('div.actions', null, btn(first ? 'To war! ⚔' : 'Close', () => back.remove(), 'gold')));
  back.append(box);
  ui().append(back);
}

function showCredits(): void {
  const back = h('div.modal-back');
  const box = h('div.modal.help', null,
    h('h2', null, 'Credits'),
    h('p', null, 'Nizam — a 2D war-strategy sandbox inspired by the great medieval sandbox games.'),
    h('ul', null,
      h('li', null, '3D models: Quaternius (CC0) via poly.pizza — characters, horse, weapons, trees, rocks, buildings.'),
      h('li', null, 'Sprites, world map and battlefields rendered with Blender; title art, scene paintings, portraits and heraldry generated with Codex.'),
      h('li', null, 'Music and sound effects synthesised procedurally.'),
      h('li', null, 'Built with PixiJS, TypeScript and Vite.')),
    h('div.portrait-strip', null, [0, 2, 4, 6, 8].map((i) => h('img', { src: portraitURL(i) }))),
    h('div.actions', null, btn('Close', () => back.remove(), 'gold')));
  back.append(box);
  ui().append(back);
}

export function loadingScreen(): { el: HTMLElement; set: (f: number, label: string) => void } {
  const fill = h('div.lfill');
  const label = h('div.llabel', null, 'Preparing the realm…');
  const el = h('div.loading', null, h('div.logo', null, h('div.logo-main', null, 'NIZAM'), h('div.logo-sub', null, 'War of the Five Crowns')), h('div.lbar', null, fill), label);
  ui().append(el);
  return {
    el,
    set: (f, l) => {
      fill.style.width = `${Math.round(f * 100)}%`;
      label.textContent = l;
    },
  };
}

export { audio };
