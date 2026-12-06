"""Graph recommender stage 3: English catalog export. Run: $PY bench/graph/catalog.py articles|build
articles: DuckDB over .cache/articles.parquet (untrusted) -> .cache/graph/articles.json. build: -> catalog.json + catalog_report.md
(needs the photos from images.py)."""
import json, re, sys
from collections import Counter
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import graph_lib as L

REPO = Path(__file__).resolve().parents[2]
OUT = REPO / ".cache" / "graph"
BAD_COLOURS = {"Other", "Unknown", "Transparent"}
MAX_COLOURS = 3

# Display-only USD ranges in whole dollars (owner reviews them in this task); price = lo + fnv % (hi-lo+1), minus 1 cent.
USD_RANGES = {"top": (9, 25), "shirt": (20, 45), "knit": (25, 60), "trousers": (25, 50), "shorts": (15, 35), "skirt": (20, 45),
              "dress": (30, 80), "jumpsuit": (40, 90), "jacket": (40, 100), "coat": (60, 150)}
PTYPE_CATEGORY = {"T-shirt": "top", "Top": "top", "Vest top": "top", "Polo shirt": "top", "Bodysuit": "top", "Shirt": "shirt", "Blouse": "shirt",
                  "Sweater": "knit", "Cardigan": "knit", "Hoodie": "knit", "Trousers": "trousers", "Leggings/Tights": "trousers",
                  "Shorts": "shorts", "Skirt": "skirt", "Dress": "dress", "Jumpsuit/Playsuit": "jumpsuit", "Jacket": "jacket", "Blazer": "jacket",
                  "Outdoor Waistcoat": "jacket", "Tailored Waistcoat": "jacket", "Coat": "coat"}


def fnv1a(s):
    h = 0x811C9DC5
    for ch in str(s):
        h = ((h ^ ord(ch)) * 0x01000193) & 0xFFFFFFFF
    return h


def usd_price(code, category):
    lo, hi = USD_RANGES[category]
    return (lo + fnv1a(code) % (hi - lo + 1)) * 100 - 1


def slugify(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def slug_of(name, code):
    return f"{slugify(name)}-{code}"


def colours_by_sales(arts, colour_n, name, has_photo, limit=MAX_COLOURS):
    """Eligible colours of a product by basket sales desc (ties: article order); first MAX_COLOURS with a good photo -> [(colour, article)]."""
    if L.MULTIPACK.search(name):
        return []
    first = {}
    for a in sorted(arts, key=lambda a: a[0]):
        if a[1] not in BAD_COLOURS:
            first.setdefault(a[1], a[0])
    out = []
    for c in sorted(first, key=lambda c: -colour_n.get(c, 0)):  # stable: ties keep article order
        if len(out) < limit and has_photo(c, first[c]):
            out.append((c, first[c]))
    return out


def keep_nodes(nodes, descs, colours_of):
    keep, drops = [], Counter()
    for n in nodes:
        if not (descs.get(n["code"]) or "").strip():
            drops["no description"] += 1
        elif not colours_of(n):
            drops["no photo"] += 1
        else:
            keep.append(n)
    return keep, dict(drops)


def articles_stage():
    import duckdb
    nodes = json.loads((OUT / "network.json").read_text(encoding="utf-8"))["nodes"]
    codes = [n["code"] for n in nodes]
    rows = duckdb.connect().execute(
        """select product_code, article_id, colour_group_name, perceived_colour_master_name, graphical_appearance_name, detail_desc
           from read_parquet(?) where product_code in (select unnest(?)) order by article_id""", [str(REPO / ".cache" / "articles.parquet"), codes]).fetchall()
    out = {}
    for code, aid, colour, master, app, desc in rows:
        out.setdefault(str(code), []).append([f"{aid:010d}", colour, master, app, desc])
    (OUT / "articles.json").write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    print(f"articles: {len(rows)} articles of {len(out)}/{len(codes)} products")


def load():
    net = json.loads((OUT / "network.json").read_text(encoding="utf-8"))["nodes"]
    arts = json.loads((OUT / "articles.json").read_text(encoding="utf-8"))
    cn = json.loads((OUT / "colour_pairs.json").read_text(encoding="utf-8"))["colour_n"]
    return net, arts, cn


def photo_file(code, colour):
    return f"{code}-{slugify(colour)}"


def build_stage():
    net, arts, cn = load()
    hexes = json.loads((Path(__file__).parent / "colour_hex.json").read_text(encoding="utf-8"))
    good = lambda n: (lambda colour, aid: (OUT / "img" / f"{photo_file(n['code'], colour)}.webp").exists())
    chosen = {n["code"]: colours_by_sales(arts.get(str(n["code"]), []), cn.get(str(n["code"]), {}), n["pname"], good(n)) for n in net}
    descs = {n["code"]: next((a[4] for a in arts.get(str(n["code"]), []) if a[4]), "") for n in net}
    keep, drops = keep_nodes(net, descs, lambda n: chosen[n["code"]])
    cat, first_best = [], 0
    for n in sorted(keep, key=lambda n: n["code"]):
        code, a = n["code"], arts[str(n["code"])]
        cols = [{"name": c, "hex": hexes[c], "article": aid, "image": f"g-{photo_file(code, c)}.webp",
                 "jev_image": f"jev/g-{photo_file(code, c)}.jpg", "n": cn.get(str(code), {}).get(c, 0)} for c, aid in chosen[code]]
        elig = {x[1]: cn.get(str(code), {}).get(x[1], 0) for x in a if x[1] not in BAD_COLOURS}
        first_best += cols[0]["n"] == max(elig.values())
        cat.append({"code": code, "slug": slug_of(n["pname"], code), "name": n["pname"], "ptype": n["pt"], "role": n["role"], "gender": n["gender"],
                    "section": n["sec"], "department": n["dep"], "appearance": a[0][3], "desc": descs[code], "colours": cols,
                    "price": usd_price(code, PTYPE_CATEGORY.get(n["pt"], "top")), "n": n["n"], "colour_group": cols[0]["name"]})
    (OUT / "catalog.json").write_text(json.dumps(cat, ensure_ascii=False, indent=1), encoding="utf-8")
    report(net, cat, drops, first_best)


def report(net, cat, drops, first_best):
    mean = sum(len(p["colours"]) for p in cat) / len(cat)
    ranges = {}
    for p in cat:
        k = PTYPE_CATEGORY.get(p["ptype"], "top")
        lo, hi = ranges.get(k, (10**9, 0))
        ranges[k] = (min(lo, p["price"]), max(hi, p["price"]))
    lines = [f"# Catalog report", "", f"- network nodes: {len(net)}", f"- catalog: {len(cat)} products ({100 * len(cat) / len(net):.1f}% of the network)",
             *[f"- dropped, {k}: {v}" for k, v in drops.items()], f"- mean colours per product: {mean:.2f}",
             f"- first colour is the best eligible seller: {first_best}/{len(cat)} ({100 * first_best / len(cat):.1f}%)", "",
             "| category | table range $ | observed $ | products |", "|---|---|---|---|"]
    cnt = Counter(PTYPE_CATEGORY.get(p["ptype"], "top") for p in cat)
    lines += [f"| {k} | {USD_RANGES[k][0]}-{USD_RANGES[k][1]} | {lo / 100 + 0.01:.2f}-{(hi + 1) / 100:.2f} | {cnt[k]} |" for k, (lo, hi) in sorted(ranges.items())]
    (OUT / "catalog_report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))


if __name__ == "__main__":
    {"articles": articles_stage, "build": build_stage}[sys.argv[1]]()
