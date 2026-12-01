# Nizam — War of the Five Crowns

A 2D medieval war-strategy sandbox in the spirit of the great "mount & blade" games: raise a warband, roam a living campaign map of five warring kingdoms, besiege castles, and command hundreds of soldiers in real-time battles.

Built with **PixiJS 8 + TypeScript + Vite**. Every sprite was rendered in **Blender**, the paintings were generated with **Codex**, and the soundtrack and sound effects are **synthesised procedurally**. It deploys to GitHub Pages.

**Play:** https://seaboiii.github.io/nizam/

---

## The game

### The campaign
- A hand-shaped continent rendered as a lit 3D terrain: forests, lakes, rivers, steppe, desert and snowy peaks, with a day/night cycle and drifting cloud shadows.
- **Five kingdoms**, each with their own culture, troop tree, heraldry and lords: the Kingdom of Valdren, the Aurelian Empire, the Sultanate of Qasr, the Tarkhan Khaganate and the Jarldom of Norrvik.
- **105 settlements** (towns, castles and villages) linked by roads. Lords recruit, patrol, raid villages, chase weaker parties, flee stronger ones and besiege enemy fortresses on their own. Kingdoms declare war and make peace. Bandits roam the wilds.
- **Your warband:** hire volunteers and tavern mercenaries, buy food, and pay wages. Troops gain experience and upgrade along culture-specific trees: levies become spearmen, men-at-arms, longbowmen, knights and horse archers.
- **Politics:** stay independent or, with enough renown, swear fealty to a ruler. Their wars become yours, and you draw a stipend. Capture a castle while independent to found your own realm.
- **Sieges:** camp outside enemy walls, build engines, then assault the breaches or auto-resolve. Captured fiefs pay daily taxes and need garrisons.
- **Fog of war:** you only see parties within your scouts' sight.

### Battles
- Hundreds of soldiers (the battle size is configurable), each with 8-direction animated sprites, team colours and blob shadows.
- **Four formations** (infantry, archers, cavalry and horse archers), ordered Bannerlord-style:
  - **Right-click** to move. **Right-drag** to draw a battle line; the line's length sets the frontage and its direction sets the facing.
  - **Right-click an enemy** to attack that formation.
  - **Q** hold · **E** charge · **G**/**B** advance/fall back · **R** retreat · **F** fire at will.
  - **Z** line · **X** shield wall · **C** loose · **V** square.
- **Combat model:** shields block from the front, flank and rear hits deal more damage, high ground helps, cavalry charges knock men down, braced spearmen wreck charging horses, and arrows are real ballistic projectiles.
- **Morale and routing,** reinforcement waves, a lord with a banner, a deployment phase and tactical pause.
- **Siege battles** with walls, towers, archers on the ramparts and breaches to storm.
- **Effects:** dust from galloping horses, blood, arrows that stick in the ground, corpses left on the field, a minimap, and an AI commander that kites with archers, hunts archers with cavalry and picks its moment to charge.
- **Custom Battle** mode from the title screen.

---

## Controls

| Campaign | |
|---|---|
| Left-click map | Travel there |
| Click party / settlement | Pursue / visit |
| Space · 1–3 | Pause · speed |
| Drag · wheel | Pan · zoom |
| P · K · C · Esc | Party · Kingdoms · find me · menu |

| Battle | |
|---|---|
| 1–4, 0 | Select formation, all |
| Click / drag box (Shift adds) | Select |
| Right-click / right-drag | Move / form a line |
| Right-click enemy | Attack |
| Q E G B R F | Hold, charge, advance, fall back, retreat, fire at will |
| Z X C V | Line, shield wall, loose, square |
| Space · Tab · T | Pause · speed · let captains (AI) lead |
| WASD · wheel · middle-drag | Camera |

---

## Development

```bash
npm install
npm run dev      # http://localhost:5173/nizam/
npm run build    # type-check + production build into dist/
```

Pushing to `main` deploys to GitHub Pages (`.github/workflows/deploy.yml`).

### Code layout
```
src/
  main.ts, game.ts          boot, loading, screen management, saving
  core/                     assets (atlases + runtime faction recolouring), audio, utils
  data/troops.ts            troop tree, culture flavour, stats
  campaign/                 model.ts (simulation, AI, economy, diplomacy), nav.ts (A*),
                            view.ts (map rendering), screen.ts (UI: menus, encounters, sieges)
  battle/                   sim.ts (soldiers, formations, combat, morale), ai.ts,
                            terrain.ts (procedural battlefields, walls), scene.ts (render/input), hud.ts
  ui/                       DOM helpers, title / new game / custom battle / help
```

---

## Asset pipeline

All generated assets live in `public/assets/`. To rebuild them:

| Asset | Source | Command |
|---|---|---|
| Troop sprites (8 units × 8 directions × idle/walk/run/attack/die) | `art/blender/render_units.py` + `quaternius_assets.blend` | `art/tools/render_all_units.sh` then `python art/tools/pack_sprites.py units` |
| Trees, rocks, houses, settlement icons | `art/blender/render_props.py` + `quaternius_props.blend` | `blender -b --factory-startup -P art/blender/render_props.py` then `python art/tools/pack_sprites.py props` |
| Campaign world (terrain, biomes, rivers, settlements, roads, nav grid) | `art/tools/gen_world.py` (numpy) | `python art/tools/gen_world.py 7` |
| World map render (displaced terrain + instanced trees) | `art/blender/render_world.py` | `blender -b --factory-startup -P art/blender/render_world.py -- 4096` |
| Title art, scene paintings, portraits, heraldry | Codex image generation → `art/codex/` | `python art/tools/process_codex.py` |
| Music & sound effects | `art/audio/synth.mjs` (offline synth: strings, brass, choir, oud, flute, war drums, reverb) | `node art/audio/synth.mjs && art/audio/encode.sh` |

Team colours are rendered as a magenta key colour and recoloured per faction in the browser at load time.

---

## Credits
- 3D models: **Quaternius** (CC0) via poly.pizza: characters, horse, weapons, trees, rocks and buildings.
- Rendering: Blender. Paintings, portraits and heraldry: Codex image generation.
- Music & SFX: procedural synthesis (`art/audio/synth.mjs`).
- Fonts: Cinzel and Crimson Pro (SIL OFL) via Fontsource.
