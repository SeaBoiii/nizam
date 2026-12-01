"""Convert Codex-generated art (art/codex/*.png) into web assets under public/assets."""
import os
from PIL import Image, ImageOps, ImageFilter

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SRC = os.path.join(ROOT, "art", "codex")
OUT = os.path.join(ROOT, "public", "assets")


def save(im, rel, q=80):
    p = os.path.join(OUT, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    im.save(p, "WEBP", quality=q, method=6)
    print(rel, im.size, os.path.getsize(p) // 1024, "KB")


# title + scenes
title = Image.open(os.path.join(SRC, "title_keyart.png")).convert("RGB")
save(title, "ui/title.webp", 84)
for f in sorted(os.listdir(SRC)):
    if f.startswith("scene_"):
        im = Image.open(os.path.join(SRC, f)).convert("RGB")
        im = im.resize((1280, int(1280 * im.height / im.width)), Image.LANCZOS)
        save(im, "scenes/" + f.replace("scene_", "").replace(".png", ".webp"), 78)

# portraits: 5x2 grid with thin dark gutters -> detect gutters by column/row darkness
pt = Image.open(os.path.join(SRC, "portraits.png")).convert("RGB")
W, H = pt.size
g = pt.convert("L")


def gutters(length, axis):
    import numpy as np
    a = np.asarray(g, dtype=float)
    prof = a.mean(axis=axis)
    return prof


import numpy as np
cols_prof = gutters(W, 0)
rows_prof = gutters(H, 1)


def split(prof, n):
    L = len(prof)
    cuts = [0]
    for k in range(1, n):
        c = int(L * k / n)
        win = range(max(0, c - L // (n * 4)), min(L, c + L // (n * 4)))
        cuts.append(min(win, key=lambda i: prof[i]))
    cuts.append(L)
    return cuts


cx = split(cols_prof, 5)
cy = split(rows_prof, 2)
i = 0
for r in range(2):
    for c in range(5):
        box = (cx[c] + 6, cy[r] + 6, cx[c + 1] - 6, cy[r + 1] - 6)
        im = pt.crop(box)
        s = min(im.size)
        im = ImageOps.fit(im, (s, s), Image.LANCZOS, centering=(0.5, 0.3)).resize((256, 256), Image.LANCZOS)
        save(im, f"portraits/p{i}.webp", 82)
        i += 1

# heraldry: white silhouettes on black -> alpha masks, 3x2 layout
hr = Image.open(os.path.join(SRC, "heraldry.png")).convert("L")
HW, HH = hr.size
strip = Image.new("RGBA", (6 * 128, 128), (0, 0, 0, 0))
k = 0
for r in range(2):
    for c in range(3):
        cell = hr.crop((c * HW // 3, r * HH // 2, (c + 1) * HW // 3, (r + 1) * HH // 2))
        bb = cell.point(lambda v: 255 if v > 80 else 0).getbbox()
        cell = cell.crop(bb)
        s = max(cell.size)
        sq = Image.new("L", (s, s), 0)
        sq.paste(cell, ((s - cell.width) // 2, (s - cell.height) // 2))
        sq = sq.resize((116, 116), Image.LANCZOS)
        a = Image.new("L", (128, 128), 0)
        a.paste(sq, (6, 6))
        em = Image.new("RGBA", (128, 128), (255, 255, 255, 0))
        em.putalpha(a)
        strip.paste(em, (k * 128, 0))
        k += 1
p = os.path.join(OUT, "ui", "emblems.png")
strip.save(p)
print("ui/emblems.png", strip.size)
