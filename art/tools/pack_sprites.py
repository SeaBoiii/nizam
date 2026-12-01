"""
Pack rendered frames into WebP atlases + JSON for the game.

  python art/tools/pack_sprites.py units   # art/render/<unit>/  -> public/assets/units/<unit>.webp/.json
  python art/tools/pack_sprites.py props   # art/render/props/   -> public/assets/props.webp/.json
"""
import os, sys, json, math, re
from PIL import Image, ImageFilter, ImageChops

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
RENDER = os.path.join(ROOT, "art", "render")
OUT = os.path.join(ROOT, "public", "assets")
PAD = 3
MAXW = 2048

UNIT_TARGET_Z = {True: 1.3, False: 0.95}   # camera target height (m) for cav / foot
PITCH = math.radians(45)


def outline(im, strength=150):
    """Add a soft 1px dark outline around the silhouette (helps readability on grass)."""
    a = im.getchannel("A")
    grown = a.filter(ImageFilter.MaxFilter(3))
    ring = ImageChops.subtract(grown, a)
    ring = ring.point(lambda v: v * strength // 255)
    dark = Image.new("RGBA", im.size, (22, 18, 14, 0))
    dark.putalpha(ring)
    out = Image.alpha_composite(dark, im)
    return out


def trim(im):
    bbox = im.getchannel("A").point(lambda v: 255 if v > 6 else 0).getbbox()
    if not bbox:
        return im.crop((0, 0, 1, 1)), (0, 0)
    return im.crop(bbox), (bbox[0], bbox[1])


def shelf_pack(items):
    """items: list of (key, img). returns (W, H, {key: (x, y)})"""
    items = sorted(items, key=lambda t: -t[1].height)
    total_area = sum((i.width + PAD) * (i.height + PAD) for _, i in items)
    W = min(MAXW, max(256, 2 ** math.ceil(math.log2(math.sqrt(total_area) * 1.15))))
    x = y = PAD
    shelf_h = 0
    pos = {}
    for k, im in items:
        if x + im.width + PAD > W:
            x = PAD
            y += shelf_h + PAD
            shelf_h = 0
        pos[k] = (x, y)
        x += im.width + PAD
        shelf_h = max(shelf_h, im.height)
    H = y + shelf_h + PAD
    return W, H, pos


def save_atlas(name, frames, meta, outdir):
    """frames: {key: (img, (ax, ay))}"""
    W, H, pos = shelf_pack([(k, v[0]) for k, v in frames.items()])
    atlas = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    out = {}
    for k, (im, (ax, ay)) in frames.items():
        x, y = pos[k]
        atlas.paste(im, (x, y))
        out[k] = [x, y, im.width, im.height, round(ax, 1), round(ay, 1)]
    os.makedirs(outdir, exist_ok=True)
    path = os.path.join(outdir, name + ".webp")
    atlas.save(path, "WEBP", quality=90, alpha_quality=100, method=6)
    meta = dict(meta)
    meta["frames"] = out
    meta["size"] = [W, H]
    with open(os.path.join(outdir, name + ".json"), "w") as fh:
        json.dump(meta, fh, separators=(",", ":"))
    print(f"{name}: {W}x{H}  {os.path.getsize(path) // 1024} KB  ({len(frames)} frames)")


def pack_unit(unit):
    d = os.path.join(RENDER, unit)
    man = json.load(open(os.path.join(d, "manifest.json")))
    ss = man["ss"]
    ppm = man["px_per_m"]
    cav = man["cav"]
    frames = {}
    for f in sorted(os.listdir(d)):
        m = re.match(r"(\w+?)_(\d)_(\d+)\.png$", f)
        if not m:
            continue
        im = Image.open(os.path.join(d, f)).convert("RGBA")
        cell = im.width // ss
        im = im.resize((cell, cell), Image.LANCZOS)
        im = outline(im)
        t, (ox, oy) = trim(im)
        ax = cell / 2 - ox
        ay = cell / 2 + UNIT_TARGET_Z[cav] * math.cos(PITCH) * ppm - oy
        frames[f[:-4]] = (t, (ax, ay))
    save_atlas(unit, frames, dict(unit=unit, cav=cav, ppm=ppm, anims=man["anims"]), os.path.join(OUT, "units"))


def pack_props():
    d = os.path.join(RENDER, "props")
    man = json.load(open(os.path.join(d, "manifest.json")))
    groups = {"props": {}, "map_icons": {}}
    ppms = {}
    for k, v in man.items():
        im = Image.open(os.path.join(d, v["file"])).convert("RGBA")
        t, (ox, oy) = trim(im)
        g = "map_icons" if k.startswith("map_") else "props"
        groups[g][k] = (t, (v["anchor"][0] - ox, v["anchor"][1] - oy))
        ppms[k] = v["ppm"]
    for g, fr in groups.items():
        save_atlas(g, fr, dict(ppm={k: ppms[k] for k in fr}), OUT)


if __name__ == "__main__":
    what = sys.argv[1] if len(sys.argv) > 1 else "units"
    if what == "units":
        units = sys.argv[2:] or [u for u in os.listdir(RENDER) if os.path.exists(os.path.join(RENDER, u, "manifest.json")) and u != "props"]
        for u in units:
            pack_unit(u)
    elif what == "props":
        pack_props()
