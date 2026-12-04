"""Build the frozen recommendation test set (spec docs/superpowers/specs/2026-12-04-reco-eval-design.md) from H&M data.
Usage (Windows, repo root, see README.md):
  $env:PYTHONIOENCODING='utf-8'
  uv run --no-project --with duckdb --with numpy python -I bench/reco/build_eval.py .cache/articles.parquet .cache/hm/*.parquet [--out .cache/reco] [--folds S,W] [--memory-limit 12GB] [--threads 8]
Parquet files are untrusted data: only DuckDB reads them. Output is deterministic (no wall clock, no unseeded randomness; all sampling is ORDER BY md5(seed|...)).
Writes .cache/reco/<fold>/{L1,L2}_{valid,test}_{queries,positives,items,lift}.csv, <fold>/manifest.json and .cache/reco/manifest.json."""
import argparse, datetime as dt, glob, hashlib, json, sys, time
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import duckdb
import common as C
import shop as S

ROLE_ID = {"top": 0, "bottom": 1, "dress": 2, "outer": 3}
GENDER_ID = {"women": 0, "men": 1}
T0 = time.time()


def log(*a):
    print(f"[{time.time() - T0:7.1f}s]", *a, flush=True)


def lit(s):
    return "'" + str(s).replace("'", "''") + "'"


def expand(paths):
    out = []
    for p in paths:
        hits = sorted(glob.glob(p)) if any(ch in p for ch in "*?[") else [p]
        out += hits
    for p in out:
        if not Path(p).exists():
            raise SystemExit(f"file not found: {p}")
    if not out:
        raise SystemExit("no input files")
    return out


def reader(files):
    ext = {Path(f).suffix.lower() for f in files}
    lst = "[" + ",".join(lit(Path(f).as_posix()) for f in files) + "]"
    if ext == {".parquet"}:
        return f"read_parquet({lst})"
    if ext == {".csv"}:
        return f"read_csv({lst}, auto_detect=true)"
    raise SystemExit(f"input files must be all .parquet or all .csv, got {ext}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("articles")
    ap.add_argument("transactions", nargs="+")
    ap.add_argument("--out", default=None)
    ap.add_argument("--folds", default="S,W")
    ap.add_argument("--memory-limit", default=None, help="e.g. 12GB (DuckDB spills to .cache/reco/duck_tmp beyond it)")
    ap.add_argument("--threads", type=int, default=None)
    a = ap.parse_args()
    cfg, repo = C.load_config(), C.repo_root()
    out = C.cache_dir(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "duck_tmp").mkdir(exist_ok=True)
    rolemap = json.loads((Path(__file__).resolve().parent / "role_map.json").read_text(encoding="utf-8"))
    default_role = rolemap.get("default_role", "exclude")
    ptype_role = {k: v["role"] for k, v in rolemap["product_type_role"].items() if not k.startswith("_")}
    igroup_gender = {k: v["gender"] for k, v in rolemap["index_group_gender"].items() if not k.startswith("_")}
    shop = S.load_shop(repo)
    for code, it in shop.items():
        if it["gender"] not in GENDER_ID:
            raise SystemExit(f"shop product {code}: gender {it['gender']!r} not supported (only women/men)")
    pr = cfg["partner_roles"]
    for r, ps in pr.items():
        for p in ps:
            if r not in pr.get(p, []):
                log(f"note: partner_roles is not symmetric ({r}->{p}); the pair is used in both directions")
    ms, seed, cap_c, cap_f, pool_days = cfg["lift_min_support"], cfg["seed"], cfg["max_queries_per_customer"], cfg["max_queries_per_fold"], 7 * cfg["pool_weeks"]

    con = duckdb.connect()
    con.execute(f"PRAGMA temp_directory={lit((out / 'duck_tmp').as_posix())}")
    if __import__('os').environ.get('DUCKDB_TMP'): con.execute("SET temp_directory = '" + __import__('os').environ['DUCKDB_TMP'].replace("'", "''") + "'")  # spill outside the repo when it is on a share
    if a.memory_limit:
        con.execute(f"SET memory_limit={lit(a.memory_limit)}")
    if a.threads:
        con.execute(f"SET threads={int(a.threads)}")
    q = lambda s: con.execute(s).fetchall()
    A, T = reader(expand([a.articles])), reader(expand(a.transactions))

    # ---- schema checks
    need_a = {"article_id", "product_code", "product_type_name", "index_group_name", "perceived_colour_master_name"}
    need_t = {"t_dat", "customer_id", "article_id"}
    have_a = {r[0] for r in q(f"DESCRIBE SELECT * FROM {A}")}
    have_t = {r[0] for r in q(f"DESCRIBE SELECT * FROM {T}")}
    if need_a - have_a:
        raise SystemExit(f"articles file lacks columns {sorted(need_a - have_a)}; has {sorted(have_a)}")
    if need_t - have_t:
        raise SystemExit(f"transactions file lacks columns {sorted(need_t - have_t)}; has {sorted(have_t)}")
    log("schema ok")

    # ---- products: type -> role, index group -> gender, dominant colour (all deterministic: min()/count desc then name)
    con.execute(f"CREATE TABLE art AS SELECT CAST(product_code AS BIGINT) pc, min(product_type_name) ptype, min(index_group_name) igroup, count(*) n_art, count(DISTINCT product_type_name) n_types FROM {A} GROUP BY 1")
    con.execute(f"""CREATE TABLE art_col AS SELECT pc, colour FROM (SELECT CAST(product_code AS BIGINT) pc, perceived_colour_master_name colour,
        row_number() OVER (PARTITION BY CAST(product_code AS BIGINT) ORDER BY count(*) DESC, perceived_colour_master_name) rn FROM {A} GROUP BY 1, 2) WHERE rn = 1""")
    bad_code = q(f"SELECT count(*) FROM {A} WHERE CAST(article_id AS BIGINT) // 1000 <> CAST(product_code AS BIGINT)")[0][0]
    multi_type = q("SELECT count(*) FROM art WHERE n_types > 1")[0][0]
    log(f"articles: {q('SELECT count(*) FROM art')[0][0]} product codes; article_id//1000 != product_code for {bad_code} articles; {multi_type} products with several types")
    if bad_code:
        log("WARNING: transactions use article_id//1000 as product code; articles disagree for some rows")
    con.execute("CREATE TABLE rmap(ptype VARCHAR, role VARCHAR)")
    con.executemany("INSERT INTO rmap VALUES (?, ?)", list(ptype_role.items()))
    con.execute("CREATE TABLE gmap(igroup VARCHAR, gender VARCHAR)")
    con.executemany("INSERT INTO gmap VALUES (?, ?)", list(igroup_gender.items()))
    con.execute("CREATE TABLE shop(pc BIGINT, role_s VARCHAR, gender_s VARCHAR, winter BOOLEAN, colour_s VARCHAR)")
    con.executemany("INSERT INTO shop VALUES (?, ?, ?, ?, ?)", [(c, it["role"], it["gender"], it["winter"], S.shop_colour_family(it)) for c, it in sorted(shop.items())])
    missing = q("SELECT count(*) FROM shop WHERE pc NOT IN (SELECT pc FROM art)")[0][0]
    if missing:
        raise SystemExit(f"{missing} shop products are not in the articles file (wrong articles.parquet?)")
    unmapped = q(f"SELECT ptype, sum(n_art) FROM art WHERE ptype NOT IN (SELECT ptype FROM rmap) GROUP BY 1 ORDER BY 2 DESC, 1")
    unmapped_g = q("SELECT igroup, sum(n_art) FROM art WHERE igroup NOT IN (SELECT igroup FROM gmap) GROUP BY 1 ORDER BY 2 DESC, 1")
    if unmapped:
        log(f"{len(unmapped)} product types are NOT in role_map.json (treated as '{default_role}'); top: {unmapped[:25]}")
    if unmapped_g:
        log(f"index groups not in role_map.json (gender exclude): {unmapped_g}")
    role_case = lambda col: "CASE " + " ".join(f"WHEN {col} = '{r}' THEN {i}" for r, i in ROLE_ID.items()) + " END"
    gender_case = lambda col: "CASE " + " ".join(f"WHEN {col} = '{g}' THEN {i}" for g, i in GENDER_ID.items()) + " END"
    con.execute(f"""CREATE TABLE prod AS WITH a1 AS (
        SELECT a.pc, coalesce(r.role, {lit(default_role)}) AS role_hm, coalesce(g.gender, 'exclude') AS gender_hm, coalesce(c.colour, 'Unknown') AS colour,
          s.role_s, s.gender_s, s.winter, s.colour_s, (s.pc IS NOT NULL) AS in_shop
        FROM art a LEFT JOIN rmap r ON r.ptype = a.ptype LEFT JOIN gmap g ON g.igroup = a.igroup LEFT JOIN art_col c ON c.pc = a.pc LEFT JOIN shop s ON s.pc = a.pc),
      a2 AS (SELECT *, {role_case('role_hm')} AS rid_hm, {gender_case('gender_hm')} AS gid_hm, {role_case('role_s')} AS rid_s, {gender_case('gender_s')} AS gid_s FROM a1)
      SELECT *, (rid_hm IS NOT NULL AND gid_hm IS NOT NULL) AS l1, (in_shop AND rid_s IS NOT NULL AND gid_s IS NOT NULL) AS l2 FROM a2""")
    con.execute("CREATE TABLE compat(r1 INT, r2 INT)")
    con.executemany("INSERT INTO compat VALUES (?, ?)", sorted({(ROLE_ID[r], ROLE_ID[p]) for r, ps in pr.items() for p in ps} | {(ROLE_ID[p], ROLE_ID[r]) for r, ps in pr.items() for p in ps}))
    n_l1, n_l2 = q("SELECT count(*) FILTER (WHERE l1), count(*) FILTER (WHERE l2) FROM prod")[0]
    log(f"products usable at L1: {n_l1}; at L2: {n_l2} (of {len(shop)} shop products)")

    # ---- baskets: one row per (customer, day, product code), only products usable at L1 or L2
    con.execute(f"CREATE TABLE cust AS SELECT customer_id, row_number() OVER (ORDER BY customer_id) AS cid FROM (SELECT DISTINCT customer_id FROM {T})")
    log(f"customers: {q('SELECT count(*) FROM cust')[0][0]}")
    con.execute(f"""CREATE TABLE b AS SELECT DISTINCT u.cid AS c, t.d AS d, t.pc AS pc
        FROM (SELECT customer_id, CAST(t_dat AS DATE) AS d, CAST(article_id AS BIGINT) // 1000 AS pc FROM {T}) t
        JOIN cust u ON u.customer_id = t.customer_id JOIN (SELECT pc FROM prod WHERE l1 OR l2) p ON p.pc = t.pc""")
    # all baskets per day (any product) for the lift's N, exactly as seed/cobuy.py counts N
    con.execute(f"CREATE TABLE daily AS SELECT CAST(t_dat AS DATE) AS d, count(DISTINCT customer_id) AS n, count(*) AS ntx FROM {T} GROUP BY 1")
    dmin, dmax, ntx, nb_all = q("SELECT min(d), max(d), sum(ntx), sum(n) FROM daily")[0]
    log(f"transactions {ntx}, baskets {nb_all}, dates {dmin}..{dmax}; usable basket rows {q('SELECT count(*) FROM b')[0][0]}")
    con.execute("""CREATE TABLE b2m AS SELECT b.c, b.d, b.pc, p.rid_hm AS rid, p.gid_hm AS gid FROM b JOIN prod p ON p.pc = b.pc
        JOIN (SELECT b.c, b.d FROM b JOIN prod p ON p.pc = b.pc WHERE p.l1 GROUP BY 1, 2 HAVING count(*) >= 2) k ON k.c = b.c AND k.d = b.d WHERE p.l1""")
    con.execute("""CREATE TABLE bp AS SELECT x.pc AS xp, y.pc AS yp, x.d AS d FROM b2m x JOIN b2m y ON x.c = y.c AND x.d = y.d AND x.pc < y.pc
        JOIN compat k ON k.r1 = x.rid AND k.r2 = y.rid WHERE x.gid = y.gid""")
    log(f"L1 complementary same-gender pair rows: {q('SELECT count(*) FROM bp')[0][0]}")

    # ---- folds
    folds = {}
    for name in a.folds.split(","):
        f = cfg["folds"][name]
        if f["mode"] == "last_weeks":
            te = dmax
            ts = te - dt.timedelta(days=7 * f["test_weeks"] - 1)
            ve = ts - dt.timedelta(days=1)
            vs = ve - dt.timedelta(days=7 * f["valid_weeks"] - 1)
        else:
            vs, ve = (dt.date.fromisoformat(x) for x in f["valid"])
            ts, te = (dt.date.fromisoformat(x) for x in f["test"])
        folds[name] = {"valid": (vs, ve), "test": (ts, te)}
        if ts < dmin or te > dmax or vs < dmin:
            log(f"WARNING fold {name}: dates {vs}..{te} are not inside the data {dmin}..{dmax}")
        log(f"fold {name}: valid {vs}..{ve}, test {ts}..{te}")

    def copy(sql, path):
        con.execute(f"COPY ({sql}) TO {lit(path.as_posix())} (FORMAT CSV, HEADER, DELIMITER ',')")

    cols = {"L1": ("rid_hm", "gid_hm", "role_hm", "gender_hm", "l1"), "L2": ("rid_s", "gid_s", "role_s", "gender_s", "l2")}
    top_manifest = {"config": cfg, "config_sha256": C.sha256_file(Path(__file__).resolve().parent / "config.json"),
                    "role_map_sha256": C.sha256_file(Path(__file__).resolve().parent / "role_map.json"), "duckdb": duckdb.__version__,
                    "data": {"transactions": int(ntx), "baskets": int(nb_all), "min_date": str(dmin), "max_date": str(dmax), "usable_products_L1": n_l1, "usable_products_L2": n_l2,
                             "article_id_vs_product_code_mismatches": bad_code, "unmapped_product_types": [[r[0], int(r[1])] for r in unmapped], "unmapped_index_groups": [[r[0], int(r[1])] for r in unmapped_g]},
                    "folds": {}}

    for fname, splits in folds.items():
        fdir = out / fname
        fdir.mkdir(parents=True, exist_ok=True)
        fman = {"fold": fname, "dates": {k: [str(v[0]), str(v[1])] for k, v in splits.items()}, "splits": {}}
        for sname, (s, e) in splits.items():
            cut = s
            cut_l = f"DATE '{cut}'"
            win_l = f"b.d BETWEEN DATE '{cut - dt.timedelta(days=pool_days)}' AND DATE '{cut - dt.timedelta(days=1)}'"
            log(f"--- fold {fname} {sname}: queries {s}..{e}, features from data before {cut}")
            con.execute(f"CREATE OR REPLACE TABLE ntrain AS SELECT pc, count(*) AS n FROM b WHERE d < {cut_l} GROUP BY pc")
            n_total = q(f"SELECT coalesce(sum(n), 0) FROM daily WHERE d < {cut_l}")[0][0]
            n_win_total = q(f"SELECT coalesce(sum(n), 0) FROM daily WHERE d < {cut_l} AND month(d) IN (11, 12, 1, 2)")[0][0]
            # L1 lift: seed/cobuy.py formula without the winter rule (all baskets before the cutoff), >= lift_min_support baskets
            con.execute(f"""CREATE OR REPLACE TABLE lift1 AS SELECT p.xp, p.yp, p.n, round(CAST(p.n AS DOUBLE) * {int(n_total)} / (CAST(nx.n AS DOUBLE) * ny.n), 4) AS lift
                FROM (SELECT xp, yp, count(*) AS n FROM bp WHERE d < {cut_l} GROUP BY 1, 2 HAVING count(*) >= {ms}) p JOIN ntrain nx ON nx.pc = p.xp JOIN ntrain ny ON ny.pc = p.yp""")
            # L2 lift: exactly seed/cobuy.py incl. the winter rule (a pair with a 'mua-dong' product is counted over Nov-Feb baskets only)
            con.execute(f"""CREATE OR REPLACE TABLE lift2 AS SELECT xp, yp, n, round(CAST(n AS DOUBLE) * nn / (CAST(nx AS DOUBLE) * ny), 4) AS lift FROM (
                SELECT sp.xp, sp.yp, CASE WHEN (px.winter OR py.winter) THEN sp.n_win ELSE sp.n_all END AS n, CASE WHEN (px.winter OR py.winter) THEN {int(n_win_total)} ELSE {int(n_total)} END AS nn,
                  CASE WHEN (px.winter OR py.winter) THEN cx.n_win ELSE cx.n_all END AS nx, CASE WHEN (px.winter OR py.winter) THEN cy.n_win ELSE cy.n_all END AS ny
                FROM (SELECT x.pc AS xp, y.pc AS yp, count(*) AS n_all, count(*) FILTER (WHERE month(x.d) IN (11, 12, 1, 2)) AS n_win
                      FROM (SELECT b.c, b.d, b.pc, p.rid_s AS rid, p.gid_s AS gid FROM b JOIN prod p ON p.pc = b.pc WHERE p.l2 AND b.d < {cut_l}) x
                      JOIN (SELECT b.c, b.d, b.pc, p.rid_s AS rid, p.gid_s AS gid FROM b JOIN prod p ON p.pc = b.pc WHERE p.l2 AND b.d < {cut_l}) y
                        ON x.c = y.c AND x.d = y.d AND x.pc < y.pc JOIN compat k ON k.r1 = x.rid AND k.r2 = y.rid WHERE x.gid = y.gid GROUP BY 1, 2) sp
                JOIN (SELECT pc, count(*) AS n_all, count(*) FILTER (WHERE month(d) IN (11, 12, 1, 2)) AS n_win FROM b WHERE d < {cut_l} AND pc IN (SELECT pc FROM prod WHERE l2) GROUP BY pc) cx ON cx.pc = sp.xp
                JOIN (SELECT pc, count(*) AS n_all, count(*) FILTER (WHERE month(d) IN (11, 12, 1, 2)) AS n_win FROM b WHERE d < {cut_l} AND pc IN (SELECT pc FROM prod WHERE l2) GROUP BY pc) cy ON cy.pc = sp.yp
                JOIN prod px ON px.pc = sp.xp JOIN prod py ON py.pc = sp.yp) WHERE n >= {ms} AND nx > 0 AND ny > 0""")
            # pools / items
            con.execute(f"""CREATE OR REPLACE TABLE items1 AS SELECT b.pc, p.role_hm AS role, p.gender_hm AS gender, p.colour, count(*) AS pop
                FROM b JOIN prod p ON p.pc = b.pc WHERE p.l1 AND {win_l} GROUP BY ALL""")
            con.execute(f"""CREATE OR REPLACE TABLE items2 AS SELECT p.pc, p.role_s AS role, p.gender_s AS gender, p.colour_s AS colour, coalesce(w.pop, 0) AS pop
                FROM prod p LEFT JOIN (SELECT b.pc, count(*) AS pop FROM b WHERE {win_l} GROUP BY 1) w ON w.pc = p.pc WHERE p.l2""")
            for level in cfg["levels"]:
                rid, gid, role, gender, flag = cols[level]
                pre = fdir / f"{level}_{sname}_"
                # positives: every other product of the same basket (customer, day) with a complementary role and the same gender
                con.execute(f"""CREATE OR REPLACE TABLE qpos AS WITH w AS (SELECT b.c, b.d, b.pc, p.{rid} AS rid, p.{gid} AS gid, p.{role} AS role, p.{gender} AS gender
                      FROM b JOIN prod p ON p.pc = b.pc WHERE p.{flag} AND b.d BETWEEN DATE '{s}' AND DATE '{e}')
                    SELECT x.c, x.d, x.pc AS base, x.role AS brole, x.gender AS bgender, y.pc AS pos FROM w x JOIN w y ON y.c = x.c AND y.d = x.d AND y.pc <> x.pc
                    JOIN compat k ON k.r1 = x.rid AND k.r2 = y.rid WHERE x.gid = y.gid""")
                con.execute("CREATE OR REPLACE TABLE qagg AS SELECT c, d, base, min(brole) AS brole, min(bgender) AS bgender, count(*) AS n_pos FROM qpos GROUP BY c, d, base")
                h = lambda tag: f"md5('{seed}|{tag}|' || CAST(c AS VARCHAR) || '|' || CAST(d AS VARCHAR) || '|' || CAST(base AS VARCHAR))"
                con.execute(f"CREATE OR REPLACE TABLE qcap AS SELECT * EXCLUDE (rk) FROM (SELECT *, row_number() OVER (PARTITION BY c ORDER BY {h('cust')}) AS rk FROM qagg) WHERE rk <= {cap_c}")
                con.execute(f"CREATE OR REPLACE TABLE qsel AS SELECT * EXCLUDE (rk) FROM (SELECT *, row_number() OVER (ORDER BY {h('fold')}) AS rk FROM qcap) WHERE rk <= {cap_f}")
                con.execute("""CREATE OR REPLACE TABLE qfin AS SELECT row_number() OVER (ORDER BY u.customer_id, s.d, s.base) - 1 AS qid, u.customer_id, s.c, s.d, s.base, s.brole, s.bgender, s.n_pos
                    FROM qsel s JOIN cust u ON u.cid = s.c""")
                n_raw, n_c, n_f = q("SELECT (SELECT count(*) FROM qagg), (SELECT count(*) FROM qcap), (SELECT count(*) FROM qfin)")[0]
                log(f"{level}: queries {n_raw} -> {n_c} after the {cap_c}/customer cap -> {n_f} after the {cap_f}/fold cap")
                lt, items = ("lift1", "items1") if level == "L1" else ("lift2", "items2")
                con.execute(f"CREATE OR REPLACE TABLE cob AS SELECT x AS pc, count(*) AS m FROM (SELECT xp AS x FROM {lt} UNION ALL SELECT yp FROM {lt}) GROUP BY x")
                copy(f"""SELECT f.qid, f.customer_id, f.d, f.base, f.brole, f.bgender, f.n_pos, coalesce(nt.n, 0) AS base_train_n, coalesce(cb.m, 0) AS base_cobuy_n
                         FROM qfin f LEFT JOIN ntrain nt ON nt.pc = f.base LEFT JOIN cob cb ON cb.pc = f.base ORDER BY f.qid""", Path(f"{pre}queries.csv"))
                copy("SELECT f.qid, p.pos AS pc FROM qfin f JOIN qpos p ON p.c = f.c AND p.d = f.d AND p.base = f.base ORDER BY f.qid, p.pos", Path(f"{pre}positives.csv"))
                copy(f"SELECT pc, role, gender, pop, colour FROM {items} ORDER BY pc", Path(f"{pre}items.csv"))
                # directed lift rows, only (base appears in a query) x (candidate is in the pool): all a baseline can use
                copy(f"""SELECT x, y, n, lift FROM (SELECT xp AS x, yp AS y, n, lift FROM {lt} UNION ALL SELECT yp, xp, n, lift FROM {lt})
                         WHERE x IN (SELECT base FROM qfin) AND y IN (SELECT pc FROM {items}) ORDER BY x, y""", Path(f"{pre}lift.csv"))
                fman["splits"][f"{level}_{sname}"] = {"queries_before_caps": n_raw, "queries_after_customer_cap": n_c, "queries_final": n_f, "dates": [str(s), str(e)],
                                                       "features_before": str(cut), "pool_window": [str(cut - dt.timedelta(days=pool_days)), str(cut - dt.timedelta(days=1))],
                                                       "baskets_before_cutoff": int(n_total), "baskets_before_cutoff_nov_feb": int(n_win_total)}
        # ---- manifest: file hashes + counts computed from the files themselves (same loader the baselines use)
        fman["files"] = {p.name: {"bytes": p.stat().st_size, "rows": sum(1 for _ in open(p, encoding="utf-8")) - 1, "sha256": C.sha256_file(p)}
                         for p in sorted(fdir.glob("L[12]_*.csv"))}
        for key in list(fman["splits"]):
            level, sname = key.split("_")
            sp = C.load_split(out, fname, level, sname, cfg)
            fman["splits"][key]["stats"] = sp.describe() if sp.nq else {"queries": 0}
            st = fman["splits"][key]["stats"]
            if sp.nq:
                log(f"{fname} {key}: {st['queries']} queries, {st['positives_per_query']['mean']:.2f} pos/query, {st['candidates_per_query']['mean']:.0f} cand/query, "
                    f"{st['positives_in_pool_share']:.1%} positives in pool, cold-start {st['cold_start_no_train_sale_share']:.1%} (no sale) / {st['cold_start_no_cobuy_share']:.1%} (no cobuy)")
        (fdir / "manifest.json").write_text(json.dumps(fman, indent=1) + "\n", encoding="utf-8")
        top_manifest["folds"][fname] = {"dates": fman["dates"], "queries_sha256": {k: v["sha256"] for k, v in fman["files"].items() if k.endswith("_queries.csv")}}
    (out / "manifest.json").write_text(json.dumps(top_manifest, indent=1) + "\n", encoding="utf-8")
    log("done; manifests written")


if __name__ == "__main__":
    main()
