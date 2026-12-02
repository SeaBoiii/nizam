// DOM heads-up display for battles.
import { bannerURL } from '../core/assets';
import { audio } from '../core/audio';
import { troop, CLASS_LABEL } from '../data/troops';
import { btn, h, ui } from '../ui/dom';
import type { BattleOutcome, BattleScene } from './scene';
import type { Formation, Shape } from './sim';
import { FY } from './terrain';

const ORDER_LABEL: Record<string, string> = { hold: 'Holding', move: 'Moving', charge: 'Charging', retreat: 'Retreating', follow: 'Following' };
const SHAPE_LABEL: Record<Shape, string> = { line: 'Line', shieldwall: 'Shield Wall', loose: 'Loose', square: 'Square' };
const CLS_GLYPH = ['⚔', '➶', '♞', '⇶'];

export class BattleHUD {
  scene: BattleScene;
  el: HTMLElement;
  selected = new Set<Formation>();
  private cards: HTMLElement[] = [];
  private bars: HTMLElement[] = [];
  private counts: HTMLElement[] = [];
  private msgs: HTMLElement;
  private mini: HTMLCanvasElement;
  private deploy: HTMLElement;
  private clock: HTMLElement;
  private speedBtns: HTMLElement[] = [];
  private orderFlash: HTMLElement;
  private menuOpen: HTMLElement | null = null;
  private t = 0;
  private aiBtn!: HTMLButtonElement;

  constructor(scene: BattleScene) {
    this.scene = scene;
    const s = scene.setup;
    const sideBox = (i: number) => {
      const ss = s.sides[i];
      const bar = h('div.sbar', null, h('div', { style: { background: ss.color } }));
      const cnt = h('span.scount');
      this.bars.push(bar);
      this.counts.push(cnt);
      return h('div.bside' + (i ? '.right' : ''), null,
        h('img.bban', { src: bannerURL(ss.emblem, ss.color, ss.color2, 40, 54) }),
        h('div.binfo', null, h('div.bname', null, ss.name), bar, cnt));
    };
    this.clock = h('div.bclock', null, '0:00');
    const speeds = ['❚❚', '½', '▶', '▶▶'].map((l, i) => {
      const b = h('button.spd', { title: ['Pause (Space)', 'Slow motion', 'Normal speed', 'Fast'][i] }, l);
      b.addEventListener('click', () => {
        if (i === 0) scene.paused = !scene.paused;
        else {
          scene.paused = false;
          scene.speedIdx = i;
        }
        this.refresh();
      });
      this.speedBtns.push(b);
      return b;
    });
    const top = h('div.btop', null, sideBox(0), h('div.bmid', null, h('div.btitle', null, s.title), this.clock, h('div.speeds', null, speeds)), sideBox(1));
    this.msgs = h('div.bmsgs');
    this.orderFlash = h('div.oflash');

    // formation cards
    const fcards = h('div.fcards');
    for (let i = 0; i < 4; i++) {
      const c = h('div.fcard', { title: `Select (${i + 1})` });
      c.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        this.select(scene.sim.formations[0][i], e.shiftKey);
      });
      this.cards.push(c);
      fcards.append(c);
    }
    const ob = (label: string, key: string, kind: Parameters<BattleScene['orderSelected']>[0], tip: string) =>
      btn(h('span', null, h('b', null, label), h('kbd', null, key)), () => scene.orderSelected(kind), 'obtn', { title: tip });
    const orders = h('div.orders', null,
      h('div.ogroup', null, h('label', null, 'Orders'),
        ob('Hold', 'Q', 'hold', 'Hold position'),
        ob('Charge', 'E', 'charge', 'Charge the nearest enemy'),
        ob('Advance', 'G', 'advance', 'Advance 15m'),
        ob('Fall back', 'B', 'fallback', 'Fall back 15m'),
        ob('Retreat', 'R', 'retreat', 'Leave the field'),
        ob('Fire at will', 'F', 'fire', 'Toggle fire at will (ranged)')),
      h('div.ogroup', null, h('label', null, 'Formation'),
        ob('Line', 'Z', 'line', 'Standard line'),
        ob('Shield wall', 'X', 'shieldwall', 'Tight shield wall: strong vs arrows & charges, slow'),
        ob('Loose', 'C', 'loose', 'Spread out: fewer arrow casualties'),
        ob('Square', 'V', 'square', 'Hollow square: all-round defence')));
    this.aiBtn = btn('Captains lead: off', () => {
      const on = !scene.sim.formations[0].some((f) => f.ai);
      scene.delegate(on);
      this.refresh();
    }, 'aibtn', { title: 'Let the AI command your formations (T)' }) as HTMLButtonElement;
    const bottom = h('div.bbottom', null, orders, fcards);

    this.mini = h('canvas.minimap', { width: 220, height: Math.round(220 * (scene.sim.H / scene.sim.W) * FY) + 0 }) as HTMLCanvasElement;
    this.mini.addEventListener('mousedown', (e) => this.miniClick(e));
    this.mini.addEventListener('mousemove', (e) => e.buttons === 1 && this.miniClick(e));

    this.deploy = h('div.deploy', null,
      h('div.dtitle', null, 'Deploy your army'),
      h('div.dtext', null, 'Select formations (1–4, click, or drag a box). Right-click to move, right-drag to draw a battle line. Press Enter when ready.'),
      btn('Begin Battle ⚔', () => scene.begin(), 'gold big'));
    const help = h('div.bhelp', null,
      h('details', null, h('summary', null, 'Controls'),
        h('div', { html: '<b>Camera</b>: WASD / arrows, wheel zoom, middle-drag<br><b>Select</b>: 1–4, 0 all, click units or banners, drag box (Shift adds)<br><b>Move</b>: right-click; right-drag to set a line & facing<br><b>Attack</b>: right-click an enemy<br><b>Pause</b>: Space · <b>Speed</b>: Tab · <b>Menu</b>: Esc' })));
    const menuBtn = btn('☰', () => this.toggleMenu(), 'menubtn', { title: 'Menu (Esc)' });
    this.el = h('div.bhud', null, top, this.msgs, this.orderFlash, bottom, h('div.bright', null, this.aiBtn, this.mini), this.deploy, help, menuBtn);
    ui().append(this.el);
    // default selection: all
    for (const f of scene.sim.formations[0]) if (f.count) this.selected.add(f);
    this.refresh();
  }

  select(f: Formation, add: boolean): void {
    if (!f.count) return;
    if (add) {
      if (this.selected.has(f)) this.selected.delete(f);
      else this.selected.add(f);
    } else {
      this.selected.clear();
      this.selected.add(f);
    }
    void audio.sfx('ui_click', 0.35, 1.2, 0, 2);
    this.refresh();
  }

  key(e: KeyboardEvent): void {
    const sc = this.scene;
    const k = e.key.toLowerCase();
    if (this.menuOpen && k !== 'escape') return;
    // use the physical key so Shift+1..4 still works (Shift turns '1' into '!' etc.)
    const digit = /^(?:Digit|Numpad)([0-9])$/.exec(e.code)?.[1] ?? (k >= '0' && k <= '9' ? k : null);
    if (digit && digit >= '1' && digit <= '4') {
      this.select(sc.sim.formations[0][+digit - 1], e.shiftKey);
    } else if (digit === '0' || e.code === 'Backquote' || k === '`') {
      this.selected.clear();
      for (const f of sc.sim.formations[0]) if (f.count) this.selected.add(f);
      this.refresh();
    } else if (k === 'q') sc.orderSelected('hold');
    else if (k === 'e') sc.orderSelected('charge');
    else if (k === 'r') sc.orderSelected('retreat');
    else if (k === 'f') sc.orderSelected('fire');
    else if (k === 'g') sc.orderSelected('advance');
    else if (k === 'b') sc.orderSelected('fallback');
    else if (k === 'z') sc.orderSelected('line');
    else if (k === 'x') sc.orderSelected('shieldwall');
    else if (k === 'c') sc.orderSelected('loose');
    else if (k === 'v') sc.orderSelected('square');
    else if (k === 't') this.aiBtn.click();
    else if (k === ' ') {
      e.preventDefault();
      sc.paused = !sc.paused;
      this.refresh();
    } else if (k === 'tab') {
      e.preventDefault();
      sc.speedIdx = sc.speedIdx >= 3 ? 1 : sc.speedIdx + 1;
      sc.paused = false;
      this.refresh();
    } else if (k === 'enter' && !sc.started) sc.begin();
    else if (k === 'escape') this.toggleMenu();
  }

  private toggleMenu(): void {
    if (this.menuOpen) {
      this.menuOpen.remove();
      this.menuOpen = null;
      this.scene.paused = false;
      this.refresh();
      return;
    }
    this.scene.paused = true;
    this.menuOpen = h('div.modal-back', null,
      h('div.modal.small', null,
        h('h2', null, 'Battle paused'),
        h('div.col', null,
          btn('Resume', () => this.toggleMenu(), 'gold'),
          btn('Sound: ' + Math.round(audio.settings.master * 100) + '%', () => {
            audio.settings.master = audio.settings.master > 0.05 ? 0 : 0.8;
            audio.applyVolumes();
            this.toggleMenu();
            this.toggleMenu();
          }),
          btn('Retreat from battle', () => {
            this.toggleMenu();
            this.scene.retreat();
          }, 'danger', { title: 'Abandon the field. Some men will be lost covering the retreat.' }))));
    ui().append(this.menuOpen);
  }

  flashOrder(text: string): void {
    this.orderFlash.textContent = text;
    this.orderFlash.classList.remove('show');
    void this.orderFlash.offsetWidth;
    this.orderFlash.classList.add('show');
  }

  message(text: string, kind: 'good' | 'bad' | 'info' = 'info'): void {
    const m = h('div.bmsg.' + kind, null, text);
    this.msgs.prepend(m);
    while (this.msgs.children.length > 4) this.msgs.lastChild?.remove();
    setTimeout(() => m.classList.add('out'), 4000);
    setTimeout(() => m.remove(), 4600);
  }

  refresh(): void {
    const sc = this.scene;
    for (const f of [...this.selected]) if (!f.count) this.selected.delete(f);
    for (let i = 0; i < 4; i++) {
      const f = sc.sim.formations[0][i];
      const c = this.cards[i];
      const n = f.count;
      c.className = 'fcard' + (this.selected.has(f) ? ' sel' : '') + (n ? '' : ' empty') + (f.routed ? ' routed' : '');
      c.innerHTML = '';
      const unitName = n ? troop(f.alive[0].stackId).name : '';
      c.append(
        h('div.fk', null, String(i + 1)),
        h('div.fg', null, CLS_GLYPH[i]),
        h('div.fn', null, CLASS_LABEL[f.cls]),
        h('div.fc', null, n ? `${n}` : '—'),
        h('div.fmor', { title: 'Morale' }, h('div', { style: { width: `${Math.max(0, f.morale)}%`, background: f.morale > 60 ? '#7bc96f' : f.morale > 35 ? '#e0b84a' : '#d0583c' } })),
        h('div.fo', null, n ? (f.routed ? 'Routed' : `${ORDER_LABEL[f.order] ?? f.order} · ${SHAPE_LABEL[f.shape]}${f.ranged && !f.fireAtWill ? ' · Hold fire' : ''}${f.ai ? ' · AI' : ''}`) : ''),
      );
      c.title = n ? `${unitName} — ${CLASS_LABEL[f.cls]} (${i + 1})` : '';
    }
    this.speedBtns.forEach((b, i) => b.classList.toggle('on', i === 0 ? sc.paused : !sc.paused && sc.speedIdx === i));
    this.deploy.style.display = sc.started ? 'none' : '';
    this.aiBtn.textContent = 'Captains lead: ' + (sc.sim.formations[0].some((f) => f.ai) ? 'on' : 'off');
    this.el.classList.toggle('paused', sc.paused);
  }

  update(dt: number): void {
    this.t += dt;
    const sc = this.scene;
    if (Math.floor(this.t * 4) !== Math.floor((this.t - dt) * 4)) {
      for (let s = 0; s < 2; s++) {
        const info = sc.sim.sides[s];
        const n = sc.sim.sideCount(s);
        (this.bars[s].firstChild as HTMLElement).style.width = `${(n / Math.max(1, info.initial)) * 100}%`;
        this.counts[s].textContent = `${n} / ${info.initial}`;
      }
      const tm = Math.floor(sc.sim.time);
      this.clock.textContent = `${Math.floor(tm / 60)}:${String(tm % 60).padStart(2, '0')}`;
      this.refreshCardsLight();
      this.drawMini();
    }
  }

  private refreshCardsLight(): void {
    const sc = this.scene;
    for (let i = 0; i < 4; i++) {
      const f = sc.sim.formations[0][i];
      const c = this.cards[i];
      const fc = c.querySelector('.fc');
      if (fc) fc.textContent = f.count ? String(f.count) : '—';
      const m = c.querySelector('.fmor > div') as HTMLElement | null;
      if (m) {
        m.style.width = `${Math.max(0, f.morale)}%`;
        m.style.background = f.morale > 60 ? '#7bc96f' : f.morale > 35 ? '#e0b84a' : '#d0583c';
      }
      if ((f.count === 0) !== c.classList.contains('empty') || f.routed !== c.classList.contains('routed')) this.refresh();
    }
  }

  private drawMini(): void {
    const sc = this.scene;
    const cv = this.mini;
    const g = cv.getContext('2d')!;
    const kx = cv.width / sc.sim.W, ky = cv.height / sc.sim.H;
    g.fillStyle = 'rgba(28,32,22,0.92)';
    g.fillRect(0, 0, cv.width, cv.height);
    if (sc.sim.wall) {
      g.fillStyle = '#9a917f';
      g.fillRect(0, sc.sim.wall.y * ky - 1, cv.width, 2);
      g.fillStyle = 'rgba(28,32,22,1)';
      for (const [a, b] of sc.sim.wall.breaches) g.fillRect(a * kx, sc.sim.wall.y * ky - 2, (b - a) * kx, 4);
    }
    const cols = [sc.setup.sides[0].color, sc.setup.sides[1].color];
    for (const s of sc.sim.soldiers) {
      if (s.state !== 'ok' && s.state !== 'rout') continue;
      g.fillStyle = s.state === 'rout' ? '#999' : cols[s.side];
      g.fillRect(s.x * kx - 1, s.y * ky - 1, s.t.mounted ? 2.5 : 2, s.t.mounted ? 2.5 : 2);
    }
    // camera frame
    const [x0, y0] = sc.toWorld(0, 0), [x1, y1] = sc.toWorld(sc.app.screen.width, sc.app.screen.height);
    g.strokeStyle = 'rgba(255,240,200,0.8)';
    g.lineWidth = 1;
    g.strokeRect(x0 * kx, y0 * ky, (x1 - x0) * kx, (y1 - y0) * ky);
  }

  private miniClick(e: MouseEvent): void {
    const sc = this.scene;
    const r = this.mini.getBoundingClientRect();
    sc.camX = ((e.clientX - r.left) / r.width) * sc.sim.W;
    sc.camY = ((e.clientY - r.top) / r.height) * sc.sim.H;
  }

  showResults(o: BattleOutcome, onContinue: () => void): void {
    const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
    const side = (i: number) => {
      const c = o.cas[i];
      const ss = this.scene.setup.sides[i];
      const rows = new Map<string, [number, number, number]>();
      for (const [k, v] of c.killed) rows.set(k, [v, 0, 0]);
      for (const [k, v] of c.wounded) rows.set(k, [rows.get(k)?.[0] ?? 0, v, 0]);
      for (const [k, v] of c.routed) {
        const r = rows.get(k) ?? [0, 0, 0];
        rows.set(k, [r[0], r[1], v]);
      }
      return h('div.rside', null,
        h('div.rhead', null, h('img', { src: bannerURL(ss.emblem, ss.color, ss.color2, 30, 40) }), h('b', null, ss.name)),
        h('div.rsum', null, `${sum(c.killed)} killed · ${sum(c.wounded)} wounded · ${sum(c.routed)} fled`),
        h('table.rtable', null, h('tr', null, h('th', null, 'Troop'), h('th', null, '☠'), h('th', null, '✚'), h('th', null, '⚑')),
          [...rows.entries()].sort((a, b) => b[1][0] + b[1][1] - a[1][0] - a[1][1]).slice(0, 9).map(([k, [kl, w, r]]) =>
            h('tr', null, h('td', null, troop(k).name), h('td', null, kl || ''), h('td', null, w || ''), h('td', null, r || '')))));
    };
    const title = o.retreated ? 'You withdrew from the field' : o.won ? 'Victory!' : 'Defeat';
    const box = h('div.results' + (o.won ? '.won' : '.lost'), null,
      h('h1', null, title),
      h('div.rsub', null, o.won ? 'The enemy is broken and the field is yours.' : 'Your army has been driven from the field.'),
      h('div.rsides', null, side(0), side(1)),
      btn('Continue', () => {
        back.remove();
        onContinue();
      }, 'gold big'));
    const back = h('div.modal-back.results-back', null, box);
    ui().append(back);
  }

  destroy(): void {
    this.el.remove();
    this.menuOpen?.remove();
  }
}
