import { Application } from 'pixi.js';
import '@fontsource/cinzel/600.css';
import '@fontsource/cinzel/800.css';
import '@fontsource/crimson-pro/400.css';
import '@fontsource/crimson-pro/600.css';
import '@fontsource/crimson-pro/400-italic.css';
import './styles.css';
import { loadAll } from './core/assets';
import { audio } from './core/audio';
import { Game } from './game';
import { loadingScreen } from './ui/menus';
import { btn, h, ui } from './ui/dom';

async function boot(): Promise<void> {
  const app = new Application();
  await app.init({ resizeTo: window, antialias: true, background: 0x0d0b09, resolution: Math.min(2, window.devicePixelRatio || 1), autoDensity: true });
  document.getElementById('app')!.appendChild(app.canvas);
  // the game uses right-click for orders: never show the browser menu (except in text fields)
  window.addEventListener('contextmenu', (e) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    e.preventDefault();
  });
  const ls = loadingScreen();
  await Promise.all([
    loadAll((f, label) => ls.set(f * 0.95, `Loading ${label}…`)),
    document.fonts.load('600 20px Cinzel'),
    document.fonts.load('400 16px "Crimson Pro"'),
  ]);
  ls.set(1, 'Ready');
  const game = new Game(app);
  (window as unknown as { nizam: Game }).nizam = game;
  // audio needs a user gesture: show a click-to-start veil
  const start = h('div.start-veil', null, btn('Enter the realm', () => {
    audio.unlock();
    audio.preload(['ui_click', 'ui_open', 'hit', 'clang', 'bow', 'arrow_hit', 'arrow_shield', 'death', 'horn_charge', 'drums', 'coins']);
    start.remove();
    ls.el.remove();
    game.toTitle();
  }, 'gold big'));
  ui().append(start);
}

boot().catch((e) => {
  console.error(e);
  document.body.insertAdjacentHTML('beforeend', `<pre style="color:#f88;padding:20px">Failed to start: ${String(e)}</pre>`);
});
