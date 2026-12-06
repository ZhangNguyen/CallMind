"""Pick 300 H&M products (2-3 colors each, spec 7.9) and save their photos as WebP + seed/catalog.json.

seed/catalog.json is the committed source of truth: on a re-run its products are the keep-list (same codes and colours stay,
only products that no longer pass the filters are replaced), so committed content and photos stay valid.
"""
import hashlib, http.client, io, json, os, re, sys, threading, time, urllib.error, urllib.request, zipfile
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import duckdb
from PIL import Image

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parent.parent
CACHE, OUT = ROOT / ".cache", ROOT / "public" / "products"
PARQUET_URL = "https://huggingface.co/datasets/dinhlnd1610/HM-Personalized-Fashion-Recommendations/resolve/main/articles/train-00000-of-00001.parquet"
ZIP_URL = "https://huggingface.co/datasets/Nonna123321/hm_images/resolve/main/images.zip"
ZIP_SIZE = 30039644052

CATEGORY = {"T-shirt": "ao-thun", "Top": "ao-thun", "Vest top": "ao-thun", "Polo shirt": "ao-thun", "Shirt": "ao-so-mi", "Blouse": "ao-so-mi",
            "Trousers": "quan", "Shorts": "quan", "Dress": "vay-dam", "Skirt": "vay-dam", "Jacket": "ao-khoac", "Coat": "ao-khoac", "Blazer": "ao-khoac",
            "Sweater": "ao-len", "Cardigan": "ao-len", "Hoodie": "ao-len", "Jumpsuit/Playsuit": "jumpsuit", "Dungarees": "jumpsuit",
            "Leggings/Tights": "legging", "Swimsuit": "do-boi", "Bikini top": "do-boi", "Swimwear bottom": "do-boi", "Pyjama set": "do-ngu"}
GENDER = {"Menswear": "men", "Ladieswear": "women", "Divided": "women"}
# (category, gender) -> how many products to take (spec 7.9, total 300)
TARGETS = {("ao-thun", "men"): 20, ("ao-thun", "women"): 25, ("ao-so-mi", "men"): 18, ("ao-so-mi", "women"): 17,
           ("quan", "men"): 28, ("quan", "women"): 27, ("vay-dam", "women"): 45, ("ao-khoac", "men"): 15, ("ao-khoac", "women"): 15,
           ("ao-len", "men"): 12, ("ao-len", "women"): 18, ("jumpsuit", "women"): 15, ("legging", "women"): 15,
           ("do-boi", "men"): 4, ("do-boi", "women"): 11, ("do-ngu", "men"): 5, ("do-ngu", "women"): 10}
# The "Men Underwear" section is excluded except for pyjama sets and swimwear (men's sleepwear/swimwear live only there).
FORMAL = re.compile(r"\b(chinos?|suit trousers)\b")  # keep in sync with check_catalog.py
MULTIPACK = re.compile(r"\b\d+\s*pk\b|\d+-pack|multipack", re.I)  # underwear/multipacks are not for a fashion shop
# (predicate, minimum count in the bucket), filled in order, then anything.
# Men's shirts: one White+Black, six white. Men's quan: 12 formal trousers/chinos.
STAGES = {("ao-so-mi", "men"): [(lambda p: {"White", "Black"} <= p["colors"].keys(), 1), (lambda p: "White" in p["colors"], 6)],
          ("quan", "men"): [(lambda p: p["productType"] == "Trousers" and FORMAL.search(f"{p['nameEn']} {p['descEn']}".lower()), 12)]}
MAX_COLORS = 3
WORKERS = 6
local = threading.local()


class HttpRange(io.RawIOBase):
    """Seekable read-only view of a remote file; every read() is one HTTP Range request."""
    def __init__(self, url, size): self.url, self.size, self.pos = url, size, 0
    def seekable(self): return True
    def readable(self): return True
    def tell(self): return self.pos
    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else self.pos + off if whence == 1 else self.size + off
        return self.pos
    def read(self, k=-1):
        k = self.size - self.pos if k < 0 else min(k, self.size - self.pos)
        if k <= 0: return b""
        req = urllib.request.Request(self.url, headers={"Range": f"bytes={self.pos}-{self.pos + k - 1}"})
        for attempt in range(5):
            try:
                with urllib.request.urlopen(req, timeout=120) as r:
                    if r.status != 206: raise RuntimeError(f"server ignored Range (HTTP {r.status})")  # never read a whole 30 GB body
                    data = r.read()
                if len(data) != k: raise http.client.IncompleteRead(data, k - len(data))
                break
            except urllib.error.HTTPError as e:
                if not (e.code == 429 or e.code >= 500) or attempt == 4: raise
            except (http.client.IncompleteRead, OSError):
                if attempt == 4: raise
            time.sleep(2 ** attempt)
        self.pos += len(data)
        return data


def pick(cands, n, stages, keep):
    """Existing products first, then each stage up to its minimum, then anything; cands are in a fixed hash order."""
    chosen = [p for p in cands if p["productCode"] in keep][:n]
    for want, minimum in [*stages, (lambda p: True, n)]:
        for p in cands:
            if len(chosen) >= n or sum(bool(want(c)) for c in chosen) >= minimum: break
            if p not in chosen and want(p): chosen.append(p)
    return chosen


def pick_colors(colors):
    """colors: name -> (article id, perceived colour). White and Black first, then new perceived colours, then the rest; max 3."""
    names = sorted(colors, key=lambda c: (c not in ("White", "Black"), c))
    out, seen = [], set()
    for c in names:
        if len(out) < MAX_COLORS and (colors[c][1] not in seen or c in ("White", "Black")): out.append(c); seen.add(colors[c][1])
    return out + [c for c in names if c not in out][:MAX_COLORS - len(out)]


def fetch(aid, file):
    """Download one photo (3 tries); True if it is a usable, non-blank image."""
    if file.exists(): return True
    for _ in range(3):
        try:
            if not hasattr(local, "zf"): local.zf = zipfile.ZipFile(HttpRange(ZIP_URL, ZIP_SIZE))
            img = Image.open(io.BytesIO(local.zf.read(f"images/{aid[:3]}/{aid}.jpg"))).convert("RGB")
            if min(hi - lo for lo, hi in img.getextrema()) < 8 or img.width < 100: return False
            tmp = file.with_name(file.name + ".tmp")  # write then rename: a killed run never leaves a truncated webp
            img.resize((800, round(img.height * 800 / img.width)), Image.LANCZOS).save(tmp, "WEBP", quality=80)
            os.replace(tmp, file)
            return True
        except Exception as e:
            print(f"retry {aid}: {e!r}", flush=True)
            if hasattr(local, "zf"): del local.zf
    file.unlink(missing_ok=True)
    return False


def main():
    t0 = time.time()
    CACHE.mkdir(exist_ok=True); OUT.mkdir(parents=True, exist_ok=True)
    for f in OUT.glob("*.tmp"): f.unlink()
    parquet = CACHE / "articles.parquet"
    if not parquet.exists(): urllib.request.urlretrieve(PARQUET_URL, parquet)
    catalog_file = ROOT / "seed" / "catalog.json"
    # products already in the catalog stay, with their colors, so committed content stays valid
    keep = {p["productCode"]: [c["nameEn"] for c in p["colors"]] for p in json.loads(catalog_file.read_text(encoding="utf-8"))} if catalog_file.exists() else {}

    zf = zipfile.ZipFile(HttpRange(ZIP_URL, ZIP_SIZE))
    in_zip = set(zf.namelist())
    path = lambda aid: f"images/{aid[:3]}/{aid}.jpg"

    rows = duckdb.connect().execute(
        """select article_id, product_code, prod_name, product_type_name, index_group_name, colour_group_name, detail_desc,
                  section_name, graphical_appearance_name, perceived_colour_master_name
           from read_parquet(?) where graphical_appearance_name in ('Solid', 'Melange', 'Denim')
             and colour_group_name not in ('Other', 'Unknown', 'Transparent') and section_name <> 'Mama' and (section_name not ilike '%underwear%' or product_type_name in ('Pyjama set', 'Swimwear bottom', 'Swimsuit')) order by article_id""", [str(parquet)]).fetchall()

    products = {}  # product_code -> product; colors maps colour name -> (article id, perceived colour), first one wins
    for aid, code, name, ptype, group, colour, desc, section, appearance, master in rows:
        aid = f"{aid:010d}"
        if ptype not in CATEGORY or group not in GENDER or MULTIPACK.search(name) or path(aid) not in in_zip: continue
        p = products.setdefault(code, {"productCode": code, "category": CATEGORY[ptype], "gender": GENDER[group],
                                       "nameEn": name, "productType": ptype, "productTypeName": ptype, "sectionName": section,
                                       "graphicalAppearance": appearance, "descEn": desc, "colors": {}})
        p["colors"].setdefault(colour, (aid, master))
    print(f"articles scanned {len(rows)}, candidate products {len(products)}, {time.time() - t0:.0f}s", flush=True)

    by_bucket = defaultdict(list)
    for code in sorted(products, key=lambda c: hashlib.md5(str(c).encode()).hexdigest()):
        p = products[code]
        if len(p["colors"]) >= 2 or code in keep: by_bucket[p["category"], p["gender"]].append(p)

    catalog, bad, downloaded = [], set(), 0
    for key, n in TARGETS.items():
        while True:
            chosen = pick([p for p in by_bucket[key] if p["productCode"] not in bad], n, STAGES.get(key, []), keep)
            jobs = {}  # productCode -> [(colour, article id, file)]
            for p in chosen:
                names = keep.get(p["productCode"]) or pick_colors(p["colors"])
                jobs[p["productCode"]] = [(c, p["colors"][c][0], OUT / f"{p['productCode']}-{re.sub(r'[^a-z0-9]+', '-', c.lower())}.webp") for c in names]
            todo = [(aid, f) for js in jobs.values() for _, aid, f in js if not f.exists()]
            with ThreadPoolExecutor(WORKERS) as ex: ok = dict(zip([f for _, f in todo], ex.map(lambda t: fetch(*t), todo)))
            failed = {code for code, js in jobs.items() if sum(ok.get(f, True) for _, _, f in js) < 2}
            if len(chosen) < n: raise SystemExit(f"{key}: only {len(chosen)} candidates, want {n}")
            if not failed: break
            print(f"{key}: replacing {sorted(failed)} (fewer than 2 good photos)", flush=True)
            bad |= failed
        downloaded += sum(ok.values())
        for p in chosen:
            good = [(c, f) for c, _, f in jobs[p["productCode"]] if ok.get(f, True)]
            catalog.append({**p, "colors": [{"nameEn": c, "image": f"/products/{f.name}"} for c, f in good]})
        print(f"{key}: {len(chosen)} done, {time.time() - t0:.0f}s", flush=True)
    catalog.sort(key=lambda p: (p["category"], p["productCode"]))
    used = {c["image"].rsplit("/", 1)[-1] for p in catalog for c in p["colors"]}
    stale = [f for f in OUT.glob("*.webp") if f.name not in used]
    for f in stale: f.unlink()

    catalog_file.write_text(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(f"\n{'category':<10}{'men':>5}{'women':>7}")
    for cat in dict.fromkeys(c for c, _ in TARGETS):
        print(f"{cat:<10}{sum(p['category'] == cat and p['gender'] == 'men' for p in catalog):>5}"
              f"{sum(p['category'] == cat and p['gender'] == 'women' for p in catalog):>7}")
    mb = sum(f.stat().st_size for f in OUT.glob("*.webp")) / 1e6
    print(f"articles scanned {len(rows)}, products {len(catalog)}, photos {len(used)} ({downloaded} downloaded, {len(stale)} deleted), {mb:.1f} MB, {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
