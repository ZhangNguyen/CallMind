"""Check seed/catalog.json and its photos; list every problem and exit 1 if there are any."""
import json, sys
from pathlib import Path

from PIL import Image

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parent.parent
problems = []

catalog = json.loads((ROOT / "seed" / "catalog.json").read_text(encoding="utf-8"))
for p in catalog:
    who = f"{p['productCode']} ({p['nameEn']})"
    if len(p["colors"]) < 2: problems.append(f"{who}: fewer than 2 colors")
    if not (p["descEn"] or "").strip(): problems.append(f"{who}: empty descEn")
    for c in p["colors"]:
        file = ROOT / "public" / c["image"].lstrip("/")
        if not file.is_file() or file.stat().st_size == 0:
            problems.append(f"{who}: missing or empty image {c['image']}")
            continue
        with Image.open(file) as img:
            if img.width < 600: problems.append(f"{who}: {c['image']} is only {img.width}px wide")

print(f"{len(catalog)} products checked, {len(problems)} problems")
for line in problems: print(" -", line)
sys.exit(1 if problems else 0)
