"""Search benchmark: runs bench/search/cases.json against the local catalog and the local API.

Modes:
  bm25_raw  - the whole sentence through BM25 only (same SQL as worker/db/catalog.ts), read straight from local D1
  api_raw   - GET /api/products?q=<whole sentence>            (BM25 + Jev rerank, no filters)
  api_ideal - GET /api/products with the case's `ideal` args  (what a good tool call sends)
  model     - GET /api/products with the args the voice model really sent (--model-args <file>, default bench/search/model-args.json, optional)

Usage: python bench/search/run.py [--base http://localhost:5199] [--modes bm25_raw,api_raw,api_ideal,model] [--model-args file.json]
Writes .cache/bench/results.json and prints a summary table.
"""
import argparse, glob, json, os, re, sqlite3, time, unicodedata, urllib.parse, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
D1 = [p for p in glob.glob(os.path.join(ROOT, ".wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite")) if "metadata" not in p][0]


def norm(s: str) -> str:  # same as shared/rules.ts normalizeVi
    s = unicodedata.normalize("NFD", (s or "").lower())
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn").replace("đ", "d")
    return re.sub(r"\s+", " ", s).strip()


def load_catalog(db):
    rows = db.execute(
        "SELECT p.id, p.name, p.gender, p.price, p.seasons, p.occasions, p.tags, c.slug,"
        " (SELECT group_concat(DISTINCT v.color) FROM variants v WHERE v.product_id = p.id)"
        " FROM products p JOIN categories c ON c.id = p.category_id WHERE p.is_active = 1"
    ).fetchall()
    out = {}
    for id_, name, gender, price, seasons, occasions, tags, cat, colors in rows:
        t = json.loads(tags or "{}") if tags else {}
        out[id_] = dict(id=id_, name=name, n=norm(name), text=norm(" ".join([name, *t.get("vi", []), *t.get("en", [])])), gender=gender, price=price,
                        seasons=json.loads(seasons), occasions=json.loads(occasions), cat=cat, colors=[norm(c) for c in (colors or "").split(",") if c])
    return out


def relevant(p, t) -> bool:
    if t.get("none"):
        return False
    if "cat" in t and p["cat"] not in t["cat"]:
        return False
    if "gender" in t and p["gender"] not in (t["gender"], "unisex"):
        return False
    if "colors" in t and not any(c.startswith(f) for c in p["colors"] for f in t["colors"]):
        return False
    if "occasion" in t and t["occasion"] not in p["occasions"]:
        return False
    if "max_price" in t and p["price"] > t["max_price"]:
        return False
    if "season" in t:
        warm = p["cat"] in ("ao-khoac", "ao-len")
        if t["season"] == "winter" and not ("mua-dong" in p["seasons"] or ("quanh-nam" in p["seasons"] and warm)):
            return False
        if t["season"] == "summer" and not ("mua-he" in p["seasons"] or ("quanh-nam" in p["seasons"] and not warm)):
            return False
    if "name_any" in t and not any(w in p["text"] for w in t["name_any"]):
        return False
    if "name_none" in t and any(w in p["n"] for w in t["name_none"]):
        return False
    return True


def bm25(db, q):  # mirrors listProducts' FTS path with no filters; Jev off -> top 12 (FALLBACK)
    words = [w for w in norm(q).split(" ") if re.search(r"[a-z0-9]", w)][:8]
    if not words:
        return []
    match = " OR ".join('"' + w.replace('"', '""') + '"' for w in words)
    rows = db.execute(
        "SELECT p.id FROM products_fts JOIN products p ON p.id = products_fts.rowid WHERE products_fts MATCH ? AND p.is_active = 1"
        " ORDER BY bm25(products_fts, 10, 1) LIMIT 30", (match,)).fetchall()
    return [r[0] for r in rows][:12]


def api(base, args, lang):
    params = {"limit": 12, "page": 1}
    for k, v in args.items():
        if v is not None:
            params["q" if k == "query" else k] = v
    if lang:
        params["lang"] = lang
    url = f"{base}/api/products?{urllib.parse.urlencode(params)}"
    with urllib.request.urlopen(url, timeout=30) as r:
        return [it["id"] for it in json.load(r)["items"]]


def score(ids, rel, none):
    top3 = ids[:3]
    if none:
        return dict(n=len(ids), pass_=len(ids) == 0, p3=None, hit3=None, r12=None)
    good3 = sum(i in rel for i in top3)
    p3 = good3 / 3 if ids else 0.0  # the stage shows 3 cards; fewer than 3 shown counts as empty slots
    r12 = sum(i in rel for i in ids[:12]) / min(12, len(rel)) if rel else None
    return dict(n=len(ids), pass_=good3 >= 2 or (0 < len(rel) < 2 and good3 == len(rel)), p3=round(p3, 3), hit3=good3 > 0, r12=None if r12 is None else round(r12, 3))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://localhost:5199")
    ap.add_argument("--modes", default="bm25_raw,api_raw,api_ideal,model")
    ap.add_argument("--model-args", default=os.path.join(ROOT, "bench/search/model-args.json"), help="JSON { caseId: [search_products args] } for the model mode")
    a = ap.parse_args()
    modes = a.modes.split(",")
    cases = json.load(open(os.path.join(ROOT, "bench/search/cases.json"), encoding="utf-8"))["cases"]
    model_path = a.model_args
    model_args = json.load(open(model_path, encoding="utf-8")) if os.path.exists(model_path) else {}
    db = sqlite3.connect(f"file:{D1}?mode=ro", uri=True)
    cat = load_catalog(db)
    results = []
    for c in cases:
        rel = {i for i, p in cat.items() if relevant(p, c["truth"])}
        none = bool(c["truth"].get("none"))
        row = dict(id=c["id"], level=c["level"], say=c["say"], relevant=len(rel), modes={})
        for m in modes:
            if m == "model" and c["id"] not in model_args:
                continue
            t0 = time.time()
            try:
                if m == "bm25_raw":
                    ids = bm25(db, c["say"])
                elif m == "api_raw":
                    ids = api(a.base, {"query": c["say"]}, c.get("lang"))
                elif m == "api_ideal":
                    ids = api(a.base, c["ideal"], c.get("lang"))
                else:
                    calls = model_args[c["id"]]  # list of search_products args the model sent; the last one is what stays on screen
                    ids = api(a.base, calls[-1], c.get("lang")) if calls else []
                err = None
            except Exception as e:  # keep going; a failed call scores as nothing shown
                ids, err = [], str(e)[:120]
            s = score(ids, rel, none)
            s.update(ms=round((time.time() - t0) * 1000), top3=[cat[i]["name"] for i in ids[:3] if i in cat], err=err)
            row["modes"][m] = s
        results.append(row)
        print(c["id"], {m: ("PASS" if v["pass_"] else "fail") + f" n={v['n']} {v['ms']}ms" for m, v in row["modes"].items()}, flush=True)
    os.makedirs(os.path.join(ROOT, ".cache/bench"), exist_ok=True)
    json.dump(results, open(os.path.join(ROOT, ".cache/bench/results.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("\nmode       pass  P@3   Hit@3  R@12  zero-when-exists  median-ms")
    for m in modes:
        rs = [r["modes"][m] for r in results if m in r["modes"]]
        if not rs:
            continue
        real = [(r, r2) for r, r2 in ((r, r["modes"][m]) for r in results if m in r["modes"]) if r2["p3"] is not None]
        p3 = sum(x[1]["p3"] for x in real) / len(real)
        hit = sum(x[1]["hit3"] for x in real) / len(real)
        r12s = [x[1]["r12"] for x in real if x[1]["r12"] is not None]
        zero = sum(1 for r, s in real if s["n"] == 0 and r["relevant"] > 0)
        ms = sorted(s["ms"] for s in rs)[len(rs) // 2]
        print(f"{m:10} {sum(s['pass_'] for s in rs):2}/{len(rs):<2} {p3:.2f}  {hit:.2f}   {sum(r12s) / len(r12s):.2f}  {zero:2}                {ms}")


if __name__ == "__main__":
    main()
