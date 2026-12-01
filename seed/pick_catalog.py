"""Pick ~45 H&M products (2-4 colors each) and save their photos as WebP + seed/catalog.json."""
import io, json, re, sys, urllib.request, zipfile
from collections import defaultdict
from pathlib import Path

import duckdb
from PIL import Image

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parent.parent
CACHE, OUT = ROOT / ".cache", ROOT / "public" / "products"
PARQUET_URL = "https://huggingface.co/datasets/dinhlnd1610/HM-Personalized-Fashion-Recommendations/resolve/main/articles/train-00000-of-00001.parquet"
ZIP_URL = "https://huggingface.co/datasets/Nonna123321/hm_images/resolve/main/images.zip"
ZIP_SIZE = 30039644052

CATEGORY = {"Shirt": "ao-so-mi", "T-shirt": "ao-thun", "Trousers": "quan", "Shorts": "quan",
            "Dress": "vay-dam", "Skirt": "vay-dam", "Jacket": "ao-khoac", "Blazer": "ao-khoac", "Coat": "ao-khoac"}
GENDER = {"Menswear": "men", "Ladieswear": "women", "Divided": "women"}
# (category, gender) -> how many products to take
TARGETS = {("ao-so-mi", "men"): 8, ("ao-so-mi", "women"): 3, ("ao-thun", "men"): 4, ("ao-thun", "women"): 4,
           ("quan", "men"): 5, ("quan", "women"): 4, ("vay-dam", "women"): 9,
           ("ao-khoac", "men"): 4, ("ao-khoac", "women"): 4}
# Men's shirts: >=1 White+Black first, then White ones up to 4 in total, then anything.
STAGES = {("ao-so-mi", "men"): [(lambda c: {"White", "Black"} <= c.keys(), 1), (lambda c: "White" in c, 4)]}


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
        for attempt in range(3):
            try:
                data = urllib.request.urlopen(req, timeout=120).read()
                break
            except OSError:
                if attempt == 2: raise
        self.pos += len(data)
        return data


def pick(cands, n, stages):
    chosen = []
    for want, upto in [*stages, (lambda c: True, n)]:
        for p in cands:
            if len(chosen) >= upto: break
            if p not in chosen and want(p["colors"]): chosen.append(p)
    return chosen


def main():
    CACHE.mkdir(exist_ok=True); OUT.mkdir(parents=True, exist_ok=True)
    parquet = CACHE / "articles.parquet"
    if not parquet.exists(): urllib.request.urlretrieve(PARQUET_URL, parquet)

    zf = zipfile.ZipFile(HttpRange(ZIP_URL, ZIP_SIZE))
    in_zip = set(zf.namelist())
    path = lambda aid: f"images/{aid[:3]}/{aid}.jpg"

    rows = duckdb.connect().execute(
        """select article_id, product_code, prod_name, product_type_name, index_group_name, colour_group_name, detail_desc
           from read_parquet(?) where graphical_appearance_name in ('Solid', 'Melange', 'Denim')
             and colour_group_name not in ('Other', 'Unknown', 'Transparent') and section_name <> 'Mama' order by article_id""", [str(parquet)]).fetchall()

    products = {}  # product_code -> product; colors maps colour name -> article id (first one wins)
    for aid, code, name, ptype, group, colour, desc in rows:
        aid = f"{aid:010d}"
        if ptype not in CATEGORY or group not in GENDER or path(aid) not in in_zip: continue
        p = products.setdefault(code, {"productCode": code, "category": CATEGORY[ptype], "gender": GENDER[group],
                                       "nameEn": name, "productType": ptype, "descEn": desc, "colors": {}})
        if len(p["colors"]) < 4: p["colors"].setdefault(colour, aid)

    by_bucket = defaultdict(list)
    for code in sorted(products):
        p = products[code]
        if len(p["colors"]) >= 2: by_bucket[p["category"], p["gender"]].append(p)

    catalog, photos = [], []
    for key, n in TARGETS.items():
        for p in pick(by_bucket[key], n, STAGES.get(key, [])):
            colors = []
            for colour, aid in p["colors"].items():
                file = f"{p['productCode']}-{re.sub(r'[^a-z0-9]+', '-', colour.lower())}.webp"
                colors.append({"nameEn": colour, "image": f"/products/{file}"})
                photos.append((aid, OUT / file))
            catalog.append({**p, "colors": colors})
    catalog.sort(key=lambda p: (p["category"], p["productCode"]))

    for i, (aid, file) in enumerate(photos, 1):
        if file.exists(): continue
        img = Image.open(io.BytesIO(zf.read(path(aid)))).convert("RGB")
        img.resize((800, round(img.height * 800 / img.width)), Image.LANCZOS).save(file, "WEBP", quality=80)
        print(f"photo {i}/{len(photos)} {file.name}", flush=True)

    (ROOT / "seed" / "catalog.json").write_text(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(f"\n{'category':<10}{'men':>5}{'women':>7}")
    for cat in sorted({c for c, _ in TARGETS}):
        print(f"{cat:<10}{sum(p['category'] == cat and p['gender'] == 'men' for p in catalog):>5}"
              f"{sum(p['category'] == cat and p['gender'] == 'women' for p in catalog):>7}")
    mb = sum(f.stat().st_size for _, f in photos) / 1e6
    print(f"products {len(catalog)}, photos {len(photos)}, {mb:.1f} MB")


main()
