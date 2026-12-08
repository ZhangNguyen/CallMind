"""List the product photos that are detail shots (a cuff, a knit close-up, a label) rather than the whole garment.

Usage: python -I seed/detail_photos.py <dir of <code>-<slug>.webp>  ->  seed/detail_photos.json (sorted served keys g-<code>-<slug>.webp).
A whole-garment flat-lay has light, neutral paper along the border; a detail shot is fabric to the edge.
Score = share of the 2-px border ring (image resized to 48x72) with min(r,g,b) > 200 and max-min < 18; below 0.85 = detail shot.
Checked by eye on contact sheets: below 0.85 nearly every photo is a detail shot.
Known miss: some close-ups of white garments pass (white fabric looks like the paper).
"""
import json
import sys
from pathlib import Path

from PIL import Image

W, H, RING, THRESHOLD = 48, 72, 2, 0.85
src = Path(sys.argv[1])
out = Path(__file__).resolve().parent / "detail_photos.json"
keys = []
for f in sorted(src.glob("*.webp")):
    with Image.open(f) as im:
        px = im.convert("RGB").resize((W, H)).load()
    ring = [px[x, y] for x in range(W) for y in range(H) if x < RING or y < RING or x >= W - RING or y >= H - RING]
    paper = sum(1 for r, g, b in ring if min(r, g, b) > 200 and max(r, g, b) - min(r, g, b) < 18)
    if paper / len(ring) < THRESHOLD:
        keys.append(f"g-{f.name}")
out.write_text(json.dumps(sorted(keys), indent=1) + "\n", encoding="utf-8")
print(len(keys), "detail photos ->", out)
