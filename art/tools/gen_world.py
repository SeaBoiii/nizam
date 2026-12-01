"""
Generate the campaign world of Nizam: heightmap, biomes, rivers, factions,
settlements, roads and a navigation grid.

Outputs (art/world/):
  height.png   16-bit heightmap (for Blender displacement)
  color.png    albedo texture (biomes, fields, roads, water depth)
  trees_*.png  tree density masks (pine / oak / palm)
  rough.png    roughness mask (water glossy)
and public/assets/world/world.json (settlements, factions, nav grid).

python art/tools/gen_world.py [seed]
"""
import os, sys, json, math, heapq, random
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUTA = os.path.join(ROOT, "art", "world")
OUTP = os.path.join(ROOT, "public", "assets", "world")
os.makedirs(OUTA, exist_ok=True)
os.makedirs(OUTP, exist_ok=True)

SEED = int(sys.argv[1]) if len(sys.argv) > 1 else 7
rng = np.random.default_rng(SEED)
random.seed(SEED)

WW, WH = 2400, 1800          # world units
HW, HH = 1200, 900           # heightmap res (2 units / px)
CW, CH = 2400, 1800          # colour texture res (1 unit / px)
NAV = 10                     # nav cell size (units)
NW, NH = WW // NAV, WH // NAV


# ------------------------------------------------------------------ noise
def fbm(w, h, octaves=6, base=4, persistence=0.5, seed_off=0):
    r = np.random.default_rng(SEED * 31 + seed_off)
    out = np.zeros((h, w), np.float32)
    amp, tot = 1.0, 0.0
    for o in range(octaves):
        gw = base * 2 ** o + 1
        gh = max(2, int(gw * h / w) + 1)
        g = r.random((gh, gw)).astype(np.float32)
        im = Image.fromarray(g, "F").resize((w, h), Image.BICUBIC)
        out += np.asarray(im) * amp
        tot += amp
        amp *= persistence
    out /= tot
    return (out - out.mean()) / (out.std() + 1e-6)


def blur(a, r):
    """Approximate gaussian blur (3 box passes) for float arrays."""
    a = a.astype(np.float32)
    r = max(1, int(r))
    for _ in range(3):
        for ax in (0, 1):
            c = np.cumsum(np.pad(a, [(r + 1, r) if i == ax else (0, 0) for i in range(2)], mode="edge"), axis=ax)
            if ax == 0:
                a = (c[2 * r + 1:] - c[:-2 * r - 1]) / (2 * r + 1)
            else:
                a = (c[:, 2 * r + 1:] - c[:, :-2 * r - 1]) / (2 * r + 1)
    return a


def gauss(xx, yy, cx, cy, r):
    return np.exp(-((xx - cx) ** 2 + (yy - cy) ** 2) / (2 * r * r))


def seg_dist(xx, yy, pts):
    d = np.full(xx.shape, 1e9, np.float32)
    for (x1, y1), (x2, y2) in zip(pts[:-1], pts[1:]):
        dx, dy = x2 - x1, y2 - y1
        L2 = dx * dx + dy * dy
        t = np.clip(((xx - x1) * dx + (yy - y1) * dy) / L2, 0, 1)
        px, py = x1 + t * dx, y1 + t * dy
        d = np.minimum(d, np.hypot(xx - px, yy - py))
    return d


ys, xs = np.mgrid[0:HH, 0:HW].astype(np.float32)
X = xs * (WW / HW)
Y = ys * (WH / HH)

# ------------------------------------------------------------------ continent
base = fbm(HW, HH, 7, 3, 0.52, 1)
detail = fbm(HW, HH, 5, 24, 0.5, 2)
edge = np.minimum.reduce([X / 260, (WW - X) / 200, Y / 200, (WH - Y) / 240])
mask = np.clip(edge, 0, 1) ** 0.7
# seas & bays
mask -= 1.25 * gauss(X, Y, 1180, 1080, 165)                # Middle Sea
mask -= 0.9 * gauss(X, Y, 1420, 1160, 110)
mask -= 1.1 * gauss(X, Y, 720, 170, 130)                   # Northern fjord bay
mask -= 0.9 * gauss(X, Y, 120, 900, 160)                   # western gulf
mask -= 0.8 * gauss(X, Y, 2350, 1650, 260)                 # SE ocean
mask -= 0.7 * gauss(X, Y, 1900, 80, 170)                   # NE sea
mask -= 0.55 * gauss(X, Y, 440, 1690, 200)                 # SW coast
h = 0.44 * np.clip(mask, -2, 0.75) / 0.75 + 0.15 * base + 0.05 * detail - 0.2

# mountain ranges (ridged noise along polylines)
ridge = 1 - np.abs(fbm(HW, HH, 6, 6, 0.55, 3))
ridge = np.clip(ridge, 0, None) ** 2.2
ranges = [
    ([(260, 520), (560, 470), (900, 430), (1180, 470), (1430, 420)], 80, 1.0),   # Frostspine (north)
    ([(1600, 260), (1560, 520), (1540, 760), (1610, 1000)], 70, 0.95),            # Iron Teeth (east)
    ([(560, 1250), (820, 1300), (1000, 1330)], 60, 0.75),                         # Ember Hills (south)
    ([(300, 780), (330, 1000)], 55, 0.6),                                         # Greywold (west)
]
mount = np.zeros_like(h)
for pts, width, strength in ranges:
    d = seg_dist(X, Y, pts)
    m = np.clip(1 - d / width, 0, 1) ** 1.3
    # passes: break the range with low-frequency noise
    passes = np.clip(fbm(HW, HH, 2, 3, 0.5, 11 + int(width)) * 0.9 + 0.75, 0, 1)
    mount = np.maximum(mount, m * strength * passes)
h += mount * (0.35 + 0.75 * ridge)
# gentle hills elsewhere
h += 0.07 * np.clip(fbm(HW, HH, 4, 10, 0.5, 4), 0, None) * (h > 0)

SEA = 0.0
land = h > SEA

# ------------------------------------------------------------------ climate
temp = 1.0 - Y / WH * 0.0  # placeholder
lat = Y / WH                                  # 0 north .. 1 south
temp = lat * 1.32 - 0.12 + 0.1 * fbm(HW, HH, 3, 4, 0.5, 5) - np.clip(h - 0.2, 0, None) * 0.8
moist = 0.55 + 0.25 * fbm(HW, HH, 4, 4, 0.5, 6) - np.clip((X - 1500) / 900, 0, 1) * 0.45 \
    - np.clip((Y - 1150) / 500, 0, 1) * 0.6 + np.clip((700 - X) / 700, 0, 1) * 0.2

# biome ids
B_WATER, B_PLAIN, B_FOREST, B_HILLS, B_MOUNT, B_DESERT, B_STEPPE, B_SNOW, B_BEACH, B_TUNDRA = range(10)
biome = np.full(h.shape, B_PLAIN, np.int8)
biome[(temp > 0.88) & (moist < 0.4)] = B_DESERT
biome[(moist < 0.38) & (temp <= 0.88) & (temp > 0.25)] = B_STEPPE
biome[temp < 0.14] = B_TUNDRA
biome[temp < 0.0] = B_SNOW
forest_noise = fbm(HW, HH, 5, 8, 0.55, 7)
forest = (forest_noise > 0.45 - (moist - 0.5) * 1.6) & (biome != B_DESERT) & (biome != B_SNOW)
forest &= ~((biome == B_STEPPE) & (forest_noise < 1.3))
biome[forest & (biome != B_STEPPE)] = B_FOREST
biome[(h > 0.33) & (h <= 0.5)] = B_HILLS
biome[h > 0.5] = B_MOUNT
coast = land & (h < 0.025)
biome[coast & (biome != B_SNOW)] = B_BEACH
biome[~land] = B_WATER

# ------------------------------------------------------------------ rivers
def trace_river(sx, sy):
    path = []
    x, y = sx, sy
    hs = blur(h, 3)
    seen = set()
    for _ in range(2500):
        path.append((x, y))
        if hs[y, x] <= SEA:
            return path
        seen.add((x, y))
        best = None
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                nx, ny = x + dx, y + dy
                if (dx or dy) and 0 <= nx < HW and 0 <= ny < HH and (nx, ny) not in seen:
                    v = hs[ny, nx] + rng.random() * 0.002
                    if best is None or v < best[0]:
                        best = (v, nx, ny)
        if best is None:
            return None
        if best[0] > hs[y, x] + 0.004:
            # local minimum: carve through
            pass
        x, y = best[1], best[2]
    return None


rivers = []
sources = [(700, 470), (1000, 450), (1250, 470), (1570, 640), (1560, 880), (460, 520), (850, 1290), (320, 880)]
for (wx, wy) in sources:
    sx, sy = int(wx / WW * HW), int(wy / WH * HH)
    # step off the ridge
    p = trace_river(sx, sy)
    if p and len(p) > 40:
        rivers.append(p)
river_mask_hm = np.zeros(h.shape, bool)
for p in rivers:
    for i, (x, y) in enumerate(p):
        w = 1 + int(min(3, i / 120))
        river_mask_hm[max(0, y - w // 2):y + w // 2 + 1, max(0, x - w // 2):x + w // 2 + 1] = True
# carve rivers slightly into terrain
hb = h.copy()
h = np.where(river_mask_hm & land, np.minimum(h, SEA + 0.004), h)

# ------------------------------------------------------------------ factions
FACTIONS = [
    dict(id="valdren", name="Kingdom of Valdren", short="Valdren", culture="valdric", color="#2f5fb3", color2="#e8c766",
         emblem=0, seed=(520, 900), portraits=[0, 1]),
    dict(id="aurelion", name="Aurelian Empire", short="Aurelion", culture="aurelian", color="#7a3fa3", color2="#f1d27a",
         emblem=1, seed=(1150, 760), portraits=[8, 9]),
    dict(id="qasr", name="Sultanate of Qasr", short="Qasr", culture="qasri", color="#b8322a", color2="#f4e2b0",
         emblem=3, seed=(1300, 1450), portraits=[2, 3]),
    dict(id="tarkhan", name="Tarkhan Khaganate", short="Tarkhan", culture="tarkhani", color="#1e8a7a", color2="#f2f0e6",
         emblem=5, seed=(1950, 750), portraits=[4, 5]),
    dict(id="norrvik", name="Jarldom of Norrvik", short="Norrvik", culture="norr", color="#5b6f7d", color2="#e9eef2",
         emblem=4, seed=(900, 250), portraits=[6, 7]),
]
NAMES = {
    "valdric": dict(town=["Ashford", "Valdenburg", "Wyndmere", "Kingsbridge"], castle=["Caer Hollin", "Greymantle", "Thornwatch", "Redcliff", "Hawksmoor", "Ironhold"],
                    village=["Elmbrook", "Harrowdale", "Mossgate", "Briarwood", "Coldwell", "Fennick", "Oakhollow", "Larkspur", "Dunmere", "Ravenford", "Millbrook", "Ashdown", "Holloway", "Wrenfield", "Stonebridge", "Thistledown", "Barrowmere", "Kelderby", "Goldmead", "Fernhill"],
                    lords=["King Aldric", "Ser Rowan", "Lady Maren", "Ser Godric", "Lord Edwin", "Ser Tamsin"]),
    "aurelian": dict(town=["Aurelia", "Valentia", "Castra Nova", "Lucerna"], castle=["Fort Severa", "Arx Lumen", "Turris Alba", "Castellum", "Arx Ferrea", "Praesidium"],
                    village=["Vinea", "Pratum", "Fontana", "Silvara", "Olivet", "Campana", "Rivus", "Aquila", "Sorrento", "Lavinia", "Tusca", "Borea", "Cerulea", "Flavia", "Nemora", "Ostia", "Picena", "Rubra", "Serena", "Verona"],
                     lords=["Emperor Cassian", "Strategos Varro", "Lady Livia", "General Tullus", "Dux Marcellus", "Domina Aurea"]),
    "qasri": dict(town=["Qasr al-Nur", "Sabira", "Zahrabad", "Dar Saba"], castle=["Dar Hamun", "Burj Saffar", "Qal'at Rimal", "Hisn Kafir", "Burj Nasr", "Qal'at Ayn"],
                    village=["Wahat", "Ain Sukkar", "Bir Hasa", "Nakhla", "Tamra", "Rihana", "Suq Tawil", "Jannah", "Haffa", "Ras Amal", "Bir Zahra", "Wadi Sahm", "Kafr Nur", "Ain Talha", "Dhafra", "Rimaal", "Saffa", "Tell Ward", "Nabk", "Hamra"],
                  lords=["Sultan Rashid", "Emir Khalil", "Sayyida Nur", "Emir Tariq", "Amira Leyla", "Emir Yusuf"]),
    "tarkhani": dict(town=["Ordu Khan", "Kara Balik", "Altunbek", "Kuchum"], castle=["Tuzkala", "Bori Tepe", "Kurgan Ak", "Sarai Kum", "Temir Kala", "Kok Orda"],
                    village=["Yurtal", "Koshbel", "Tengir", "Ayaz", "Chagan", "Ulaan", "Kumys", "Erdene", "Tolgoi", "Bayan", "Sarybel", "Kokjar", "Altai", "Esen", "Tamir", "Jalair", "Borjin", "Mergen", "Uzun", "Saryk"],
                     lords=["Khagan Temur", "Noyan Batu", "Khatun Ilaya", "Noyan Subai", "Bek Arslan", "Khatun Sora"]),
    "norr": dict(town=["Kaldvik", "Ravnsholm", "Isafjord", "Hvitby"], castle=["Ulfborg", "Skjoldvarde", "Hrimgard", "Jarnstead", "Stormhold", "Fenrisvarde"],
                    village=["Snaerdal", "Bjornby", "Fjellheim", "Mosvik", "Halsted", "Grimsey", "Tunbakk", "Lyngvik", "Askeby", "Ormvik", "Kalmsund", "Hrafnby", "Skarvik", "Eidfjord", "Tindvik", "Svartdal", "Ljosby", "Frostvik", "Haugsby", "Ulvik"],
                 lords=["Jarl Haakon", "Sigrun Ironhand", "Thane Bjorn", "Astrid the Fair", "Thane Ulf", "Hilda Grey"]),
}

nav_land = np.asarray(Image.fromarray(land.astype(np.uint8) * 255).resize((NW, NH), Image.BOX)) > 160
nav_h = np.asarray(Image.fromarray(h, "F").resize((NW, NH), Image.BILINEAR))
nav_b = np.asarray(Image.fromarray(biome.astype(np.uint8)).resize((NW, NH), Image.NEAREST))


# preliminary nav passability for site selection (largest connected land component)
_pre = nav_land & (nav_h <= 0.5)
from collections import deque as _dq
_lab = np.zeros(_pre.shape, np.int32)
_best, _bestn, _cur = 0, 0, 0
for _y in range(NH):
    for _x in range(NW):
        if _pre[_y, _x] and not _lab[_y, _x]:
            _cur += 1
            _n = 0
            _q = _dq([(_x, _y)])
            _lab[_y, _x] = _cur
            while _q:
                _a, _b = _q.popleft()
                _n += 1
                for _dx, _dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    _nx, _ny = _a + _dx, _b + _dy
                    if 0 <= _nx < NW and 0 <= _ny < NH and _pre[_ny, _nx] and not _lab[_ny, _nx]:
                        _lab[_ny, _nx] = _cur
                        _q.append((_nx, _ny))
            if _n > _bestn:
                _best, _bestn = _cur, _n
MAINLAND = _lab == _best


def hm_at(wx, wy):
    return h[min(HH - 1, int(wy / WH * HH)), min(HW - 1, int(wx / WW * HW))]


def biome_at(wx, wy):
    return int(biome[min(HH - 1, int(wy / WH * HH)), min(HW - 1, int(wx / WW * HW))])


def good_site(wx, wy):
    if not (60 < wx < WW - 60 and 60 < wy < WH - 60):
        return False
    hv = hm_at(wx, wy)
    if hv < 0.03 or hv > 0.36:
        return False
    nx_, ny_ = min(NW - 1, int(wx // NAV)), min(NH - 1, int(wy // NAV))
    if not MAINLAND[max(0, ny_ - 1):ny_ + 2, max(0, nx_ - 1):nx_ + 2].all():
        return False
    # flat enough & not in river
    gx, gy = int(wx / WW * HW), int(wy / WH * HH)
    if river_mask_hm[max(0, gy - 3):gy + 4, max(0, gx - 3):gx + 4].any():
        return False
    return True


# faction territory: weighted voronoi with noise
terr_noise = fbm(HW, HH, 4, 5, 0.5, 9) * 120
dists = np.stack([np.hypot(X - f["seed"][0], Y - f["seed"][1]) + terr_noise for f in FACTIONS])
territory = np.argmin(dists, axis=0)

settlements = []


def place(kind, fi, n, min_sep, near=None, rad=None):
    placed = 0
    tries = 0
    while placed < n and tries < 6000:
        tries += 1
        if near is not None:
            a = rng.random() * math.tau
            r = rad[0] + rng.random() * (rad[1] - rad[0])
            wx, wy = near[0] + math.cos(a) * r, near[1] + math.sin(a) * r
        else:
            wx, wy = rng.random() * WW, rng.random() * WH
        if not good_site(wx, wy):
            continue
        gx, gy = min(HW - 1, int(wx / WW * HW)), min(HH - 1, int(wy / WH * HH))
        if territory[gy, gx] != fi:
            continue
        if any(math.hypot(wx - s["x"], wy - s["y"]) < (min_sep if s["kind"] != "village" or kind != "village" else 55) for s in settlements):
            continue
        settlements.append(dict(kind=kind, faction=FACTIONS[fi]["id"], x=round(wx), y=round(wy)))
        placed += 1
    return placed


for fi, f in enumerate(FACTIONS):
    place("town", fi, 1, 240, near=f["seed"], rad=(0, 90))
    place("town", fi, 2, 300)
    place("castle", fi, 3, 190)
# villages bound to towns/castles
for s in list(settlements):
    fi = [f["id"] for f in FACTIONS].index(s["faction"])
    k = 3 if s["kind"] == "town" else 2
    before = len(settlements)
    place("village", fi, k, 120, near=(s["x"], s["y"]), rad=(70, 160))
    for v in settlements[before:]:
        v["bound"] = None  # filled after ids
        v["_parent"] = s

# names & ids
used = {}
for f in FACTIONS:
    nm = NAMES[f["culture"]]
    used[f["id"]] = {k: list(v) for k, v in nm.items()}
for i, s in enumerate(settlements):
    s["id"] = f"s{i}"
for s in settlements:
    f = next(f for f in FACTIONS if f["id"] == s["faction"])
    pool = used[f["id"]][s["kind"]]
    s["name"] = pool.pop(0) if pool else f"{s['kind'].title()} {s['id']}"
    s["biome"] = biome_at(s["x"], s["y"])
    if "_parent" in s:
        s["bound"] = s.pop("_parent")["id"]

# ------------------------------------------------------------------ nav grid & roads
# terrain cost per nav cell
T_WATER, T_PLAIN, T_FOREST, T_HILLS, T_MOUNT, T_DESERT, T_STEPPE, T_SNOW, T_ROAD, T_RIVER = range(10)
bmap = {B_WATER: T_WATER, B_PLAIN: T_PLAIN, B_FOREST: T_FOREST, B_HILLS: T_HILLS, B_MOUNT: T_MOUNT,
        B_DESERT: T_DESERT, B_STEPPE: T_STEPPE, B_SNOW: T_SNOW, B_BEACH: T_PLAIN, B_TUNDRA: T_SNOW}
nav = np.vectorize(lambda b: bmap[int(b)])(nav_b).astype(np.int8)
nav[~nav_land] = T_WATER
nav[(nav_h > 0.56)] = T_MOUNT
riv_nav = np.asarray(Image.fromarray(river_mask_hm.astype(np.uint8) * 255).resize((NW, NH), Image.BOX)) > 40
nav[riv_nav & nav_land] = T_RIVER
COST = {T_WATER: None, T_PLAIN: 1.0, T_FOREST: 1.5, T_HILLS: 1.6, T_MOUNT: None, T_DESERT: 1.3,
        T_STEPPE: 1.0, T_SNOW: 1.5, T_ROAD: 0.7, T_RIVER: 2.4}


def astar(a, b, road_bonus=True):
    (ax, ay), (bx, by) = a, b
    openq = [(0, ax, ay)]
    g = {(ax, ay): 0}
    came = {}
    while openq:
        _, x, y = heapq.heappop(openq)
        if (x, y) == (bx, by):
            path = [(x, y)]
            while (x, y) in came:
                x, y = came[(x, y)]
                path.append((x, y))
            return path[::-1]
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)):
            nx, ny = x + dx, y + dy
            if not (0 <= nx < NW and 0 <= ny < NH):
                continue
            c = COST[int(nav[ny, nx])]
            if c is None:
                continue
            if road_bonus and roadmask[ny, nx]:
                c = 0.45
            step = c * (1.414 if dx and dy else 1)
            ng = g[(x, y)] + step
            if ng < g.get((nx, ny), 1e18):
                g[(nx, ny)] = ng
                came[(nx, ny)] = (x, y)
                heapq.heappush(openq, (ng + math.hypot(bx - nx, by - ny) * 0.45, nx, ny))
    return None


roadmask = np.zeros((NH, NW), bool)
roads = []
cells = {s["id"]: (min(NW - 1, s["x"] // NAV), min(NH - 1, s["y"] // NAV)) for s in settlements}
# make sure settlement cells are passable
for s in settlements:
    cx, cy = cells[s["id"]]
    if COST[int(nav[cy, cx])] is None:
        nav[cy, cx] = T_PLAIN
major = [s for s in settlements if s["kind"] != "village"]
edges = set()
for s in major:
    near = sorted(major, key=lambda o: math.hypot(o["x"] - s["x"], o["y"] - s["y"]))[1:4]
    for o in near:
        if math.hypot(o["x"] - s["x"], o["y"] - s["y"]) < 520:
            edges.add(tuple(sorted((s["id"], o["id"]))))
for s in settlements:
    if s["kind"] == "village" and s.get("bound"):
        edges.add(tuple(sorted((s["id"], s["bound"]))))
for a, b in sorted(edges):
    p = astar(cells[a], cells[b])
    if p:
        roads.append([[x * NAV + NAV // 2, y * NAV + NAV // 2] for x, y in p])
        for x, y in p:
            roadmask[y, x] = True
nav[roadmask & (nav != T_RIVER)] = T_ROAD

# connectivity check: flood fill from first town, report unreachable settlements
from collections import deque
start = cells[major[0]["id"]]
seen = np.zeros((NH, NW), bool)
dq = deque([start])
seen[start[1], start[0]] = True
while dq:
    x, y = dq.popleft()
    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        nx, ny = x + dx, y + dy
        if 0 <= nx < NW and 0 <= ny < NH and not seen[ny, nx] and COST[int(nav[ny, nx])] is not None:
            seen[ny, nx] = True
            dq.append((nx, ny))
unreach = [s["name"] for s in settlements if not seen[cells[s["id"]][1], cells[s["id"]][0]]]
print("settlements", len(settlements), "unreachable:", unreach)
# drop unreachable land pockets from nav (mark as mountain so no one spawns there)
nav[(~seen) & (nav != T_WATER)] = T_MOUNT

# ------------------------------------------------------------------ colour texture
def up(a, res=(CW, CH), mode=Image.BILINEAR):
    return np.asarray(Image.fromarray(a.astype(np.float32), "F").resize(res, mode))


Hc = up(h)
Bc = np.asarray(Image.fromarray(biome.astype(np.uint8)).resize((CW, CH), Image.NEAREST))
# soften biome borders by blending colours with blurred one-hot maps
PAL = {
    B_PLAIN: (0.36, 0.47, 0.20), B_FOREST: (0.20, 0.33, 0.13), B_HILLS: (0.42, 0.45, 0.25),
    B_MOUNT: (0.47, 0.44, 0.40), B_DESERT: (0.82, 0.68, 0.43), B_STEPPE: (0.60, 0.60, 0.33),
    B_SNOW: (0.90, 0.92, 0.95), B_BEACH: (0.80, 0.72, 0.52), B_TUNDRA: (0.55, 0.58, 0.50), B_WATER: (0.10, 0.25, 0.36),
}
col = np.zeros((CH, CW, 3), np.float32)
wsum = np.zeros((CH, CW), np.float32)
for b, c in PAL.items():
    m = (biome == b).astype(np.float32)
    m = blur(np.asarray(Image.fromarray(m, "F").resize((CW, CH), Image.BILINEAR)), 3)
    col += m[..., None] * np.array(c, np.float32)
    wsum += m
col /= np.maximum(wsum, 1e-4)[..., None]
# texture noise
n1 = fbm(CW, CH, 6, 40, 0.55, 21)
n2 = fbm(CW, CH, 3, 10, 0.5, 22)
col *= (1 + 0.06 * n1[..., None] + 0.05 * n2[..., None])
# high mountains get snowy caps, rock
rock = np.clip((Hc - 0.46) / 0.14, 0, 1)
snowcap = np.clip((Hc - 0.74) / 0.1, 0, 1) + np.clip((Hc - 0.5) / 0.15, 0, 1) * (up(temp) < 0.25)
col = col * (1 - rock[..., None] * 0.5) + np.array([0.45, 0.43, 0.41]) * rock[..., None] * 0.5
col = col * (1 - np.clip(snowcap, 0, 1)[..., None]) + np.array([0.93, 0.95, 0.98]) * np.clip(snowcap, 0, 1)[..., None]
# water colour by depth
depth = np.clip(-Hc / 0.35, 0, 1)
water = Hc <= SEA
wcol = np.stack([0.16 - 0.10 * depth, 0.42 - 0.24 * depth, 0.50 - 0.16 * depth], -1)
wcol *= (1 + 0.04 * n2[..., None])
col = np.where(water[..., None], wcol, col)
# shoreline foam / wet sand
shore = (np.abs(Hc - SEA) < 0.006)
col[shore] = col[shore] * 0.6 + np.array([0.85, 0.85, 0.8]) * 0.4

img = Image.fromarray((np.clip(col, 0, 1) * 255).astype(np.uint8), "RGB")
dr = ImageDraw.Draw(img, "RGBA")
# rivers
for p in rivers:
    pts = [(x * CW / HW, y * CH / HH) for x, y in p]
    for i in range(1, len(pts)):
        w = 2 + min(5, i / 90)
        dr.line([pts[i - 1], pts[i]], fill=(38, 92, 112, 255), width=int(w + 1))
# farm fields around villages
for s in settlements:
    if s["kind"] != "village" or s["biome"] in (B_SNOW,):
        continue
    for k in range(34):
        a = rng.random() * math.tau
        r = 12 + rng.random() * 40
        cx, cy = s["x"] + math.cos(a) * r, s["y"] + math.sin(a) * r
        if hm_at(cx, cy) < 0.02 or hm_at(cx, cy) > 0.4:
            continue
        ang = rng.random() * math.pi
        fw, fh = 4 + rng.random() * 6, 2.5 + rng.random() * 4
        ca, sa = math.cos(ang), math.sin(ang)
        poly = [(cx + ca * dx - sa * dy, cy + sa * dx + ca * dy) for dx, dy in ((-fw, -fh), (fw, -fh), (fw, fh), (-fw, fh))]
        if s["biome"] == B_DESERT:
            c = random.choice([(118, 140, 60), (150, 150, 70), (96, 120, 50)])
        else:
            c = random.choice([(186, 160, 78), (150, 150, 66), (120, 140, 60), (170, 135, 70), (98, 124, 52)])
        dr.polygon(poly, fill=c + (95,))
# roads
for p in roads:
    pts = [(x, y) for x, y in p]
    # smooth
    sm = []
    for i in range(len(pts)):
        a = pts[max(0, i - 2):i + 3]
        sm.append((sum(q[0] for q in a) / len(a), sum(q[1] for q in a) / len(a)))
    dr.line(sm, fill=(120, 96, 60, 150), width=4, joint="curve")
    dr.line(sm, fill=(176, 148, 102, 200), width=2, joint="curve")
img.save(os.path.join(OUTA, "color.png"))

# heightmap for Blender: water flat at sea level
hdisp = np.where(Hc <= SEA, SEA, Hc)
hd = np.clip((hdisp + 0.05) / 1.25, 0, 1)
Image.fromarray((hd * 65535).astype(np.uint16)).save(os.path.join(OUTA, "height.png"))
Image.fromarray((np.where(water, 0.12, 0.85) * 255).astype(np.uint8)).save(os.path.join(OUTA, "rough.png"))

# tree density masks
Tc = up(temp)
forest_c = np.asarray(Image.fromarray((biome == B_FOREST).astype(np.float32), "F").resize((CW, CH), Image.BILINEAR))
pine = forest_c * (Tc < 0.55) + (Bc == B_TUNDRA) * 0.15 + (Bc == B_HILLS) * 0.12 * (Tc < 0.6)
oak = forest_c * (Tc >= 0.55) + (Bc == B_PLAIN) * 0.035 + (Bc == B_STEPPE) * 0.01
palm = (Bc == B_DESERT) * 0.0 + ((Bc == B_BEACH) & (Tc > 0.9)) * 0.25
# oases near desert rivers
riv_c = blur(np.asarray(Image.fromarray(river_mask_hm.astype(np.float32), "F").resize((CW, CH), Image.BILINEAR)), 6)
palm = palm + riv_c * (Tc > 0.9) * 1.5
for nm, m in (("pine", pine), ("oak", oak), ("palm", palm)):
    m = np.clip(m, 0, 1) * (Hc > 0.02) * (Hc < 0.6)
    # keep settlements & roads clear
    Image.fromarray((m * 255).astype(np.uint8)).save(os.path.join(OUTA, f"trees_{nm}.png"))

# ------------------------------------------------------------------ export
world = dict(
    seed=SEED, width=WW, height=WH, nav=dict(cell=NAV, w=NW, h=NH, data="".join(str(int(v)) for v in nav.flatten())),
    terrainNames=["water", "plains", "forest", "hills", "mountain", "desert", "steppe", "snow", "road", "river"],
    factions=FACTIONS, names={k: dict(lords=v["lords"]) for k, v in NAMES.items()},
    settlements=settlements, roads=[[[int(a), int(b)] for a, b in r[::3]] for r in roads],
)
with open(os.path.join(OUTP, "world.json"), "w") as fh:
    json.dump(world, fh, separators=(",", ":"))
# preview
prev = img.copy().resize((1200, 900))
pd = ImageDraw.Draw(prev)
for s in settlements:
    f = next(f for f in FACTIONS if f["id"] == s["faction"])
    r = {"town": 7, "castle": 5, "village": 3}[s["kind"]]
    x, y = s["x"] / 2, s["y"] / 2
    pd.ellipse((x - r, y - r, x + r, y + r), fill=f["color"], outline="white")
prev.save(os.path.join(OUTA, "preview.png"))
print("done", len(rivers), "rivers", len(roads), "roads")
