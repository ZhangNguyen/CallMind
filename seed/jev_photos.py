"""JPEG copies of public/products/*.webp for Jev (it takes only base64 PNG/JPEG): public/products/jev/<name>.jpg, 384 px wide, q75."""
import sys
from pathlib import Path

from PIL import Image

sys.stdout.reconfigure(encoding="utf-8")
src = Path(__file__).resolve().parent.parent / "public" / "products"
out = src / "jev"
out.mkdir(exist_ok=True)
made = skipped = 0
for f in sorted(src.glob("*.webp")):
    dst = out / f"{f.stem}.jpg"
    if dst.exists() and dst.stat().st_mtime >= f.stat().st_mtime:
        skipped += 1
        continue
    with Image.open(f) as im:
        im = im.convert("RGB")
        im.resize((384, round(im.height * 384 / im.width)), Image.LANCZOS).save(dst, "JPEG", quality=75)
    made += 1
sizes = [p.stat().st_size for p in out.glob("*.jpg")]
print(f"jev photos: {made} written, {skipped} up to date, {len(sizes)} files, {sum(sizes) / 1e6:.2f} MB total, {sum(sizes) // max(len(sizes), 1) / 1e3:.1f} kB average")
