"""Co-purchase lift for outfit pairs (spec 7.8 part 3) from H&M transactions.
Usage: python -I seed/cobuy.py <out.json> <min_support> <transactions.parquet>...
Transactions are untrusted data: only DuckDB reads them. Output is deterministic (no wall clock)."""
import json, sys, time, pathlib
import duckdb

out, min_support, files = sys.argv[1], int(sys.argv[2]), sys.argv[3:]
here = pathlib.Path(__file__).parent
catalog = json.loads((here / "catalog.json").read_text(encoding="utf-8"))
meta = {}  # productCode -> (role, winter, gender, name)
for f in ["products.vi.json", *sorted(p.name and f"content/{p.name}" for p in (here / "content").glob("part-*.json"))]:
    meta.update({int(k): v for k, v in json.loads((here / f).read_text(encoding="utf-8")).items()})
prod = {}
for p in catalog:
    c = meta[p["productCode"]]
    prod[p["productCode"]] = (c["role"], "mua-dong" in c["seasons"], p["gender"], c["nameEn"])
# Same hard filters as pairRule in shared/outfit.ts: complementary roles, compatible gender, never role "other".
PARTNERS = {"top": {"bottom", "outer"}, "bottom": {"top", "outer"}, "dress": {"outer"}, "outer": {"top", "bottom", "dress"}, "other": set()}
def ok(a, b):
    (ra, _, ga, _), (rb, _, gb, _) = prod[a], prod[b]
    return rb in PARTNERS[ra] and (ga == gb or "unisex" in (ga, gb))

t0 = time.time()
con = duckdb.connect()
con.execute("CREATE TABLE cat(code BIGINT, winter BOOLEAN)")
con.executemany("INSERT INTO cat VALUES (?, ?)", [(k, v[1]) for k, v in prod.items()])
src = "read_parquet([" + ",".join("'" + f.replace("'", "''") + "'" for f in files) + "])"
total, last = con.execute(f"SELECT count(*), max(t_dat) FROM {src}").fetchone()
# basket = customer_id + t_dat; a product counts once per basket; nov_feb marks the winter population
con.execute(f"""CREATE TABLE b AS SELECT DISTINCT customer_id AS c, t_dat AS d, article_id // 1000 AS code,
  substr(t_dat, 6, 2) IN ('11','12','01','02') AS nf FROM {src} WHERE article_id // 1000 IN (SELECT code FROM cat)""")
print(f"scanned {total} transactions in {time.time() - t0:.1f}s")
# N = ALL (customer_id, t_dat) baskets, not only those with a catalog product, so lift < 1 means "less than chance".
nb, nb_w = con.execute(f"SELECT count(*), count(*) FILTER (WHERE substr(d, 6, 2) IN ('11','12','01','02')) FROM (SELECT DISTINCT customer_id, t_dat AS d FROM {src})").fetchone()
cnt = {(r[0], r[1]): r[2] for r in con.execute("SELECT code, nf, count(*) FROM b GROUP BY ALL").fetchall()}  # (code, nf) -> baskets
n_all = {k: cnt.get((k, True), 0) + cnt.get((k, False), 0) for k in prod}
n_win = {k: cnt.get((k, True), 0) for k in prod}
pc = con.execute("""SELECT x.code, y.code, count(*), count(*) FILTER (WHERE x.nf) FROM b x JOIN b y ON x.c = y.c AND x.d = y.d AND x.code < y.code GROUP BY 1, 2""").fetchall()
pairs = []
for a, b, n_a_b, n_a_b_w in pc:
    if not ok(a, b) and not ok(b, a): continue
    winter = prod[a][1] or prod[b][1]
    n, na, nbk, nab = (nb_w, n_win[a], n_win[b], n_a_b_w) if winter else (nb, n_all[a], n_all[b], n_a_b)
    if nab and na and nbk: pairs.append({"a": a, "b": b, "count": nab, "lift": round(nab * n / (na * nbk), 4)})
print(f"all baskets: {nb} (Nov-Feb: {nb_w}); candidate pairs: {len(pairs)}")

# Coverage table: products with >=1 partner at each candidate N (printed before choosing; N is the argument).
print("support N | products with >=1 partner | pairs")
for n in (1, 2, 3, 5, 8, 10, 15, 20):
    ps = [p for p in pairs if p["count"] >= n]
    print(f"{n:>9} | {len({p[k] for p in ps for k in 'ab'}):>3} ({len({p[k] for p in ps for k in 'ab'}) / len(prod):.0%}) | {len(ps)}")
kept = sorted((p for p in pairs if p["count"] >= min_support), key=lambda p: (p["a"], p["b"]))
print("product | role | baskets | partners@N")
pn = {k: sum(1 for p in kept if k in (p["a"], p["b"])) for k in prod}
for k in sorted(prod): print(f"{k} | {prod[k][0]} | {n_all[k]} | {pn[k]}")
pathlib.Path(out).write_text(json.dumps({"generatedAt": last, "transactionsScanned": total, "minSupport": min_support, "pairs": kept}, indent=1) + "\n", encoding="utf-8")
ls = sorted(p["lift"] for p in kept)
print(f"lift min {ls[0]} median {ls[len(ls)//2]} max {ls[-1]}; share < 1: {sum(x < 1 for x in ls)}/{len(ls)} ({sum(x < 1 for x in ls)/len(ls):.0%})")
print(f"kept {len(kept)} pairs, {sum(1 for v in pn.values() if v)} products with a partner")
print("top 15 by lift")
for p in sorted(kept, key=lambda p: -p["lift"])[:15]: print(p["lift"], p["count"], p["a"], prod[p["a"]][3], "+", p["b"], prod[p["b"]][3])
print(f"total {time.time() - t0:.1f}s")
