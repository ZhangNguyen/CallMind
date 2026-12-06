"""Graph outfit recommender, stages 1: baskets + pair counts. Run: $PY bench/graph/network.py <stage>|all
Stages: file0..file6, basket, pairs0..pairs7, meta. Reads (untrusted, DuckDB only) .cache/articles.parquet, .cache/hm/*.parquet,
bench/reco/role_map.json. Writes .cache/graph/g.db and <stage>.done markers; a stage with a marker is a no-op."""
import json, sys, time
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")  # -I ignores PYTHONIOENCODING; Windows console would be cp1252
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import duckdb

REPO = Path(__file__).resolve().parents[2]
OUT = REPO / ".cache" / "graph"
CUTOFF = "2020-06-24"
PAIR_PARTS = 8
NFILES = 7
ROLES = ("top", "bottom", "dress", "outer")
T0 = time.time()


def log(m):
    print(f"[{time.time() - T0:4.0f}s] {m}", flush=True)


def run_stage(name, out, fn):
    done = Path(out) / f"{name}.done"
    if done.exists():
        log(f"{name}: already done")
        return
    r = fn()
    done.write_text("ok")
    log(f"{name}: {r}" if r is not None else name)


def connect():
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "tmp").mkdir(exist_ok=True)
    con = duckdb.connect(str(OUT / "g.db"))
    con.execute(f"SET memory_limit='1800MB'; SET threads=4; SET temp_directory='{(OUT / 'tmp').as_posix()}'; SET preserve_insertion_order=false")
    return con


def file_stage(con, i):
    """Outfit-role + gender products of one H&M file -> braw; nb / nb_tr = distinct baskets (all / before CUTOFF)."""
    rm = json.load(open(REPO / "bench/reco/role_map.json"))
    ptr = {k: v["role"] for k, v in rm["product_type_role"].items() if isinstance(v, dict) and "role" in v}
    igg = {k: v["gender"] for k, v in rm["index_group_gender"].items() if isinstance(v, dict) and "gender" in v}
    art = con.execute(f"SELECT product_code, any_value(product_type_name), any_value(index_group_name) FROM read_parquet('{(REPO / '.cache/articles.parquet').as_posix()}') GROUP BY 1").fetchall()
    codes = [(c,) for c, pt, ig in art if ptr.get(pt) in ROLES and igg.get(ig) in ("men", "women")]
    con.execute("CREATE OR REPLACE TABLE m(code BIGINT)")
    con.executemany("INSERT INTO m VALUES (?)", codes)
    con.execute("CREATE TABLE IF NOT EXISTS braw(c UBIGINT, d VARCHAR, code BIGINT, aid BIGINT)")
    con.execute("CREATE TABLE IF NOT EXISTS nfile(i INT, nb BIGINT, nb_tr BIGINT)")
    f = (REPO / f".cache/hm/train-{i:05d}-of-00007.parquet").as_posix()
    nb, nb_tr = con.execute(f"SELECT count(*), count(*) FILTER (WHERE d < '{CUTOFF}') FROM (SELECT DISTINCT customer_id, t_dat::VARCHAR d FROM read_parquet('{f}'))").fetchone()
    con.execute(f"INSERT INTO braw SELECT DISTINCT hash(customer_id), t_dat::VARCHAR, article_id // 1000, article_id FROM read_parquet('{f}') WHERE article_id // 1000 IN (SELECT code FROM m)")
    con.execute("DELETE FROM nfile WHERE i = ?", [i])  # rerun after a crash before the marker must not double-count N (braw dups vanish in DISTINCT)
    con.execute("INSERT INTO nfile VALUES (?, ?, ?)", [i, nb, nb_tr])
    return f"baskets {nb}, before cutoff {nb_tr}"


def basket(con):
    con.execute("CREATE OR REPLACE TABLE b AS SELECT DISTINCT c, d, code FROM braw")
    con.execute("CREATE OR REPLACE TABLE bcol AS SELECT DISTINCT c, d, code, aid FROM braw")
    con.execute(f"CREATE OR REPLACE TABLE n AS SELECT code, count(*) AS n, count(*) FILTER (WHERE d < '{CUTOFF}') AS n_tr FROM b GROUP BY 1")
    con.execute("CREATE OR REPLACE TABLE meta_n(k VARCHAR, v BIGINT)")
    con.execute("INSERT INTO meta_n SELECT 'N', sum(nb) FROM nfile UNION ALL SELECT 'N_tr', sum(nb_tr) FROM nfile")
    # baskets holding 2..30 outfit products (as the graph studies)
    con.execute("CREATE OR REPLACE TABLE b2 AS SELECT b.c, b.d, b.code FROM b JOIN (SELECT c, d FROM b GROUP BY 1, 2 HAVING count(*) BETWEEN 2 AND 30) USING (c, d)")
    con.execute("DROP TABLE braw")
    con.execute("CHECKPOINT")
    N, N_tr = [con.execute(f"SELECT v FROM meta_n WHERE k='{k}'").fetchone()[0] for k in ("N", "N_tr")]
    return f"N {N} N_tr {N_tr} b {con.execute('SELECT count(*) FROM b').fetchone()[0]} bcol {con.execute('SELECT count(*) FROM bcol').fetchone()[0]} b2 {con.execute('SELECT count(*) FROM b2').fetchone()[0]}"


def pairs(con, k):
    """Partition by the first product: each pair lives in one partition, so HAVING is exact. nab >= 3 keeps test-window pairs for G5."""
    con.execute("CREATE TABLE IF NOT EXISTS p(a BIGINT, o BIGINT, nab INT, ntr INT)")
    con.execute(f"DELETE FROM p WHERE a % {PAIR_PARTS} = {k}")  # rerun after a crash before the marker must not double nab
    con.execute(f"""INSERT INTO p SELECT x.code, y.code, count(*), count(*) FILTER (WHERE x.d < '{CUTOFF}')
        FROM b2 x JOIN b2 y ON x.c=y.c AND x.d=y.d AND x.code<y.code WHERE x.code % {PAIR_PARTS} = {k} GROUP BY 1,2 HAVING count(*) >= 3""")
    return f"p rows {con.execute('SELECT count(*) FROM p').fetchone()[0]}"


def meta(con):
    rm = json.load(open(REPO / "bench/reco/role_map.json"))
    ptr = {k: v["role"] for k, v in rm["product_type_role"].items() if isinstance(v, dict) and "role" in v}
    igg = {k: v["gender"] for k, v in rm["index_group_gender"].items() if isinstance(v, dict) and "gender" in v}
    con.execute("CREATE OR REPLACE TABLE rmap(pt VARCHAR, role VARCHAR)"); con.executemany("INSERT INTO rmap VALUES (?,?)", list(ptr.items()))
    con.execute("CREATE OR REPLACE TABLE gmap(ig VARCHAR, g VARCHAR)"); con.executemany("INSERT INTO gmap VALUES (?,?)", list(igg.items()))
    con.execute(f"""CREATE OR REPLACE TABLE art AS SELECT product_code AS code, any_value(prod_name) AS pname, any_value(product_type_name) pt, any_value(index_group_name) ig,
        any_value(section_name) sec, any_value(garment_group_name) gg, any_value(department_name) dep, mode(graphical_appearance_name) app, mode(perceived_colour_master_name) pcol
        FROM read_parquet('{(REPO / '.cache/articles.parquet').as_posix()}') GROUP BY 1""")
    con.execute("""CREATE OR REPLACE TABLE meta AS SELECT a.code, a.pname, a.pt, a.sec, a.dep, a.gg, a.app, a.pcol, r.role, g.g gender, n.n, n.n_tr
        FROM art a JOIN rmap r ON a.pt=r.pt JOIN gmap g ON a.ig=g.ig JOIN n ON n.code=a.code WHERE r.role IN ('top','bottom','dress','outer') AND g.g IN ('men','women')""")
    con.execute("DROP TABLE art"); con.execute("CHECKPOINT")
    return f"meta rows {con.execute('SELECT count(*) FROM meta').fetchone()[0]}"


STAGES = [f"file{i}" for i in range(NFILES)] + ["basket"] + [f"pairs{k}" for k in range(PAIR_PARTS)] + ["meta"]


def run(stage):
    con = connect()
    if stage.startswith("file"):
        fn = lambda: file_stage(con, int(stage[4:]))
    elif stage == "basket":
        fn = lambda: basket(con)
    elif stage.startswith("pairs"):
        fn = lambda: pairs(con, int(stage[5:]))
    elif stage == "meta":
        fn = lambda: meta(con)
    else:
        sys.exit(f"unknown stage {stage}")
    run_stage(stage, OUT, fn)
    con.close()


if __name__ == "__main__":
    arg = sys.argv[1]
    for s in STAGES if arg == "all" else [arg]:
        run(s)
