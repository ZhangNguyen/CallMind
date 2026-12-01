"""Check seed/catalog.json and its photos; list every problem and exit 1 if there are any."""
import json, re, sys
from collections import Counter
from pathlib import Path

from PIL import Image

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parent.parent
problems = []
# Spec 7.9 quotas per (category, gender); keep in sync with TARGETS in pick_catalog.py.
QUOTAS = {("ao-thun", "men"): 20, ("ao-thun", "women"): 25, ("ao-so-mi", "men"): 18, ("ao-so-mi", "women"): 17,
          ("quan", "men"): 28, ("quan", "women"): 27, ("vay-dam", "women"): 45, ("ao-khoac", "men"): 15, ("ao-khoac", "women"): 15,
          ("ao-len", "men"): 12, ("ao-len", "women"): 18, ("jumpsuit", "women"): 15, ("legging", "women"): 15,
          ("do-boi", "men"): 4, ("do-boi", "women"): 11, ("do-ngu", "men"): 5, ("do-ngu", "women"): 10}
FORMAL = re.compile(r"\b(chinos?|suit trousers)\b")  # keep in sync with pick_catalog.py

catalog = json.loads((ROOT / "seed" / "catalog.json").read_text(encoding="utf-8"))
for p in catalog:
    who = f"{p['productCode']} ({p['nameEn']})"
    for k in ("productTypeName", "sectionName", "graphicalAppearance"):
        if not p.get(k): problems.append(f"{who}: missing {k}")
    if not 2 <= len(p["colors"]) <= 4: problems.append(f"{who}: {len(p['colors'])} colors, want 2-4")
    if not (p["descEn"] or "").strip(): problems.append(f"{who}: empty descEn")
    for c in p["colors"]:
        file = ROOT / "public" / c["image"].lstrip("/")
        if not file.is_file() or file.stat().st_size == 0:
            problems.append(f"{who}: missing or empty image {c['image']}")
            continue
        with Image.open(file) as img:
            if img.width < 600: problems.append(f"{who}: {c['image']} is only {img.width}px wide")
            try: img.load()  # full decode, not just the header
            except Exception as e: problems.append(f"{who}: {c['image']} does not decode: {e!r}")

have = Counter((p["category"], p["gender"]) for p in catalog)
for key, n in QUOTAS.items():
    if have[key] != n: problems.append(f"quota {key}: {have[key]} products, want {n}")
for key in have.keys() - QUOTAS.keys(): problems.append(f"unexpected bucket {key}: {have[key]}")
if len(catalog) != 300: problems.append(f"{len(catalog)} products, want 300")
codes = [p["productCode"] for p in catalog]
if len(set(codes)) != len(codes): problems.append("duplicate productCode")
if codes != [c for _, c in sorted((p["category"], p["productCode"]) for p in catalog)]: problems.append("catalog not sorted by category, productCode")
formal = [p for p in catalog if p["category"] == "quan" and p["gender"] == "men" and p["productType"] == "Trousers"
          and FORMAL.search(f"{p['nameEn']} {p['descEn']}".lower())]
if len(formal) < 8: problems.append(f"only {len(formal)} men's formal trousers/chinos, want >= 8")
white = [p for p in catalog if p["category"] == "ao-so-mi" and p["gender"] == "men" and any(c["nameEn"] == "White" for c in p["colors"])]
if len(white) < 4: problems.append(f"only {len(white)} white men's shirts, want >= 4")
used = {c["image"].rsplit("/", 1)[-1] for p in catalog for c in p["colors"]}
for f in (ROOT / "public" / "products").glob("*.webp"):
    if f.name not in used: problems.append(f"orphan photo {f.name}")

print(f"{len(catalog)} products checked, {len(problems)} problems")
for line in problems: print(" -", line)
sys.exit(1 if problems else 0)
