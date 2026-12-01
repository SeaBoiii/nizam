"""Make a contact sheet of rendered frames: python contact.py <dir> <out.png> [scale]"""
import sys, os, re
from PIL import Image, ImageDraw

src, out = sys.argv[1], sys.argv[2]
scale = float(sys.argv[3]) if len(sys.argv) > 3 else 0.5
files = sorted(f for f in os.listdir(src) if f.endswith(".png"))
def key(f):
    m = re.match(r"(\w+?)_(\d+)_(\d+)\.png", f)
    return (m.group(1), int(m.group(2)), int(m.group(3))) if m else (f, 0, 0)
files.sort(key=key)
ims = [Image.open(os.path.join(src, f)).convert("RGBA") for f in files]
w, h = ims[0].size
w2, h2 = int(w * scale), int(h * scale)
rows = {}
for f, im in zip(files, ims):
    k = key(f)
    rows.setdefault((k[0], k[1]), []).append(im)
cols = max(len(v) for v in rows.values())
sheet = Image.new("RGBA", (cols * w2 + 90, len(rows) * h2), (96, 110, 80, 255))
d = ImageDraw.Draw(sheet)
for r, (k, lst) in enumerate(rows.items()):
    d.text((4, r * h2 + 4), f"{k[0]} d{k[1]}", fill=(255, 255, 255, 255))
    for c, im in enumerate(lst):
        sheet.alpha_composite(im.resize((w2, h2), Image.LANCZOS), (90 + c * w2, r * h2))
sheet.save(out)
print(sheet.size)
