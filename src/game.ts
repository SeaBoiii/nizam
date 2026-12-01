// Top-level game controller: screens, saving, battle hand-off.
import type { Application } from 'pixi.js';
import { audio } from './core/audio';
import { clearUnitCache } from './core/assets';
import { hexToNum } from './core/util';
import { Campaign } from './campaign/model';
import { CampaignScreen } from './campaign/screen';
import { initNav } from './campaign/nav';
import { BattleScene, type BattleOutcome, type BattleSetup } from './battle/scene';
import { showTitle, showHelp, showNewGame, showQuickBattle } from './ui/menus';
import { toast } from './ui/dom';

const SAVE_KEY = 'nizam.save.v1';

export interface Settings {
  battleSize: number;
}

export class Game {
  app: Application;
  campaign: Campaign | null = null;
  screen: CampaignScreen | null = null;
  battle: BattleScene | null = null;
  settings: Settings = { battleSize: 250 };
  private titleEl: HTMLElement | null = null;

  constructor(app: Application) {
    this.app = app;
    try {
      Object.assign(this.settings, JSON.parse(localStorage.getItem('nizam.settings') || '{}'));
    } catch {
      /* ignore */
    }
    initNav();
    app.ticker.add((t) => {
      if (this.battle) this.battle.update(t.deltaMS);
      else if (this.screen) this.screen.update(t.deltaMS);
    });
  }

  saveSettings(): void {
    localStorage.setItem('nizam.settings', JSON.stringify(this.settings));
  }

  hasSave(): boolean {
    return !!localStorage.getItem(SAVE_KEY);
  }

  autosave(): void {
    if (!this.campaign) return;
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(this.campaign));
    } catch (e) {
      console.warn('save failed', e);
    }
  }

  toTitle(): void {
    this.screen?.destroy();
    this.screen = null;
    this.battle?.destroy();
    this.battle = null;
    this.campaign = null;
    this.titleEl = showTitle(this);
    audio.music('title');
  }

  newCampaign(opts: { name: string; color: string; color2: string; emblem: number }): void {
    this.titleEl?.remove();
    this.campaign = Campaign.create(opts, Math.floor(Math.random() * 1e9));
    this.screen = new CampaignScreen(this, this.campaign);
    this.autosave();
    showHelp(true);
  }

  continueCampaign(): void {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return;
    try {
      this.titleEl?.remove();
      this.campaign = Campaign.fromJSON(JSON.parse(raw));
      this.screen = new CampaignScreen(this, this.campaign);
    } catch (e) {
      console.error(e);
      toast('The save file could not be loaded.', 'bad');
      this.toTitle();
    }
  }

  newGameScreen(): void {
    showNewGame(this);
  }

  quickBattleScreen(): void {
    showQuickBattle(this);
  }

  showHelp(): void {
    showHelp(false);
  }

  startBattle(setup: BattleSetup, done: (o: BattleOutcome) => void): void {
    this.titleEl?.remove();
    if (this.screen) {
      this.screen.view.root.visible = false;
      this.screen.el.style.display = 'none';
    }
    // free textures for colours not in this battle
    clearUnitCache(setup.sides.map((s) => hexToNum(s.color)));
    this.battle = new BattleScene(this.app, setup, (o) => {
      this.battle?.destroy();
      this.battle = null;
      if (this.screen) {
        this.screen.view.root.visible = true;
        this.screen.el.style.display = '';
        audio.music('campaign');
      }
      done(o);
      this.autosave();
    });
  }
}
