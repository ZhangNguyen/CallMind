"""Graph outfit recommender, stages 1-2: baskets, pair counts, network, colour pairs. Run: $PY bench/graph/network.py <stage>|all
Stages: file0..file6, basket, pairs0..pairs7, meta, net, colours. Reads (untrusted, DuckDB only) .cache/articles.parquet, .cache/hm/*.parquet,
bench/reco/role_map.json. Writes .cache/graph/g.db and <stage>.done markers; a stage with a marker is a no-op."""
import json, sys, time
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")  # -I ignores PYTHONIOENCODING; Windows console would be cp1252
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import duckdb
import graph_lib as L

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

EXCLUDED = ("H&M+", "Mama", "Womens Nightwear, Socks & Tigh", "Men Underwear", "Womens Swimwear, beachwear")
EXAMPLES = 10
COLOUR_FLOOR = 20
TOP_COLOURS = ("Black", "White", "Beige", "Dark Blue")


def net(con, out=OUT):
    N, N_tr = [con.execute(f"SELECT v FROM meta_n WHERE k='{k}'").fetchone()[0] for k in ("N", "N_tr")]
    meta_rows = con.execute(f"SELECT code, role, gender, n, n_tr, pt, sec, dep, pname FROM meta WHERE n >= 100 AND sec NOT IN {EXCLUDED}").fetchall()
    info = {r[0]: r for r in meta_rows}
    p = con.execute("SELECT a, o, nab, ntr FROM p").fetchall()
    cand = []  # (a, b, nab, ntr, w, lift)
    for a, o, nab, ntr in p:
        if a in info and o in info and info[a][2] == info[o][2] and L.is_complementary(info[a][1], info[o][1]):
            na, nb = info[a][3], info[o][3]
            lift = nab * N / (na * nb)
            if L.keep_edge(nab, lift, info[a][2]):
                cand.append((a, o, nab, ntr, L.edge_weight(nab, na, nb, N), lift))
    kept, comps = set(), {}
    for g in ("women", "men"):
        ge = [(a, b, w) for a, b, _, _, w, _ in cand if info[a][2] == g]
        nodes = {x for e in ge for x in e[:2]}
        lcc = L.largest_component(nodes, ge)
        pr = L.prune_by_strength(lcc, [e for e in ge if e[0] in lcc and e[1] in lcc])
        comps[g] = (len(nodes), len(lcc), len(pr), nx_components(pr, ge))
        kept |= pr
    df = {}
    for c in kept:
        for t in set(L.name_tokens(info[c][8])):
            df[t] = df.get(t, 0) + 1
    edges = [[a, b, nab, ntr, w, lift, L.same_line(info[a][8], info[b][8], df)] for a, b, nab, ntr, w, lift in cand if a in kept and b in kept]
    train_edges, test_pairs = [], []
    for a, o, nab, ntr in p:
        if a in kept and o in kept and info[a][2] == info[o][2] and L.is_complementary(info[a][1], info[o][1]):
            na, nb = info[a][4], info[o][4]
            if na and nb and ntr:
                lt = ntr * N_tr / (na * nb)
                if L.keep_edge(ntr, lt, info[a][2]):
                    train_edges.append([a, o, ntr, lt, L.edge_weight(ntr, na, nb, N_tr)])
            if nab - ntr >= 3:
                test_pairs.append([a, o, nab - ntr])
    nodes_out = [{"code": c, "role": info[c][1], "gender": info[c][2], "n": info[c][3], "n_tr": info[c][4], "pt": info[c][5], "sec": info[c][6], "dep": info[c][7], "pname": info[c][8]} for c in sorted(kept)]
    json.dump({"N": N, "N_tr": N_tr, "cutoff": CUTOFF, "nodes": nodes_out, "edges": edges, "train_edges": train_edges, "test_pairs": test_pairs}, open(out / "network.json", "w"))
    report(nodes_out, edges, train_edges, test_pairs, comps, info, out)
    return f"nodes {len(kept)} edges {len(edges)} train {len(train_edges)} test {len(test_pairs)}"


def nx_components(nodes, edges):
    import networkx as nx
    g = nx.Graph(); g.add_nodes_from(nodes); g.add_edges_from((a, b) for a, b, _ in edges if a in nodes and b in nodes)
    return nx.number_connected_components(g)


def report(nodes, edges, train_edges, test_pairs, comps, info, out_dir=OUT):
    import statistics
    by = {}
    for x in nodes:
        by[(x["gender"], x["role"])] = by.get((x["gender"], x["role"]), 0) + 1
    sets = [e for e in edges if e[6]]
    nm = lambda c: f"{info[c][8]} ({info[c][1]}, {info[c][2]})"
    out = ["# Network report", "", f"nodes {len(nodes)} (women {sum(v for (g, r), v in by.items() if g == 'women')}, men {sum(v for (g, r), v in by.items() if g == 'men')})", "", "| gender | role | nodes |", "|---|---|---|"]
    out += [f"| {g} | {r} | {v} |" for (g, r), v in sorted(by.items())]
    out += ["", f"median baskets per node {statistics.median(x['n'] for x in nodes):.0f}", f"edges {len(edges)}; set edges {len(sets)} ({100 * len(sets) / len(edges):.1f}%)",
            f"train edges {len(train_edges)}; test pairs {len(test_pairs)}", "", "| gender | candidate nodes | LCC | after prune | components after prune |", "|---|---|---|---|---|"]
    out += [f"| {g} | {a} | {b} | {c} | {d} |" for g, (a, b, c, d) in comps.items()]
    out += ["", "## Set edges (first 10 by weight)"] + [f"- {nm(a)} + {nm(b)}: n_ab {n}, w {w:.2f}" for a, b, n, _, w, _, _ in sorted(sets, key=lambda e: -e[4])[:EXAMPLES]]
    out += ["", "## Top non-set edges"] + [f"- {nm(a)} + {nm(b)}: n_ab {n}, w {w:.2f}" for a, b, n, _, w, _, s in sorted([e for e in edges if not e[6]], key=lambda e: -e[4])[:EXAMPLES]]
    (out_dir / "network_report.md").write_text("\n".join(out) + "\n", encoding="utf-8")


def colour_sql(con, floor=COLOUR_FLOOR):
    """Needs tables cnode(code, role, gender), art(aid, colour, prod_name), b2, bcol. Returns (pairs, colour_n, cells)."""
    # eligibility (Global Constraints): known colour (exact strings), product name not a multipack
    con.execute("""CREATE OR REPLACE TABLE acol AS SELECT aid, colour FROM art
        WHERE colour NOT IN ('Other', 'Unknown', 'Transparent') AND NOT regexp_matches(prod_name, ?)""", ["(?i)" + L.MULTIPACK.pattern])
    con.execute("""CREATE OR REPLACE TEMP TABLE items AS SELECT DISTINCT x.c, x.d, n.gender g, n.role, a.colour col
        FROM bcol x JOIN b2 USING (c, d, code) JOIN cnode n USING (code) JOIN acol a ON a.aid = x.aid""")
    con.execute("CREATE OR REPLACE TEMP TABLE rp(ra VARCHAR, rb VARCHAR)")
    con.executemany("INSERT INTO rp VALUES (?,?)", [(a, b) for a in ROLES for b in ROLES if L.is_complementary(a, b)])
    con.execute("""CREATE OR REPLACE TEMP TABLE pr AS SELECT DISTINCT x.c, x.d, x.g, rp.ra, rp.rb, x.col ca, y.col cb
        FROM items x JOIN rp ON x.role = rp.ra JOIN items y ON y.c = x.c AND y.d = x.d AND y.g = x.g AND y.role = rp.rb""")
    M = {(g, a, b): m for g, a, b, m in con.execute("SELECT g, ra, rb, count(DISTINCT (c, d)) FROM pr GROUP BY ALL").fetchall()}
    na = {(g, a, b, c): m for g, a, b, c, m in con.execute("SELECT g, ra, rb, ca, count(DISTINCT (c, d)) FROM pr GROUP BY ALL").fetchall()}
    nb = {(g, a, b, c): m for g, a, b, c, m in con.execute("SELECT g, ra, rb, cb, count(DISTINCT (c, d)) FROM pr GROUP BY ALL").fetchall()}
    pairs = {}
    for g, a, b, ca, cb, nab in con.execute("SELECT g, ra, rb, ca, cb, count(*) FROM pr GROUP BY ALL HAVING count(*) >= ?", [floor]).fetchall():
        m = M[(g, a, b)]
        lift, w = L.colour_lift(nab, na[(g, a, b, ca)], nb[(g, a, b, cb)], m)
        pairs.setdefault(f"{g}|{a}|{b}", {}).setdefault(ca, {})[cb] = [nab, lift, w]
    cn = {}
    for code, col, n in con.execute("SELECT x.code, a.colour, count(DISTINCT (x.c, x.d)) FROM bcol x JOIN cnode USING (code) JOIN acol a ON a.aid = x.aid GROUP BY ALL").fetchall():
        cn.setdefault(str(code), {})[col] = n
    return pairs, cn, sorted({(g, a, b, ca) for (g, a, b, ca) in na})


def colours(con):
    nodes = json.load(open(OUT / "network.json"))["nodes"]
    con.execute("CREATE OR REPLACE TABLE cnode(code BIGINT, role VARCHAR, gender VARCHAR)")
    con.executemany("INSERT INTO cnode VALUES (?,?,?)", [(x["code"], x["role"], x["gender"]) for x in nodes])
    con.execute(f"CREATE OR REPLACE TABLE art AS SELECT article_id aid, colour_group_name colour, prod_name FROM read_parquet('{(REPO / '.cache/articles.parquet').as_posix()}')")
    pairs, cn, cells = colour_sql(con)
    known, total = con.execute("SELECT count(a.aid), count(*) FROM bcol x JOIN cnode USING (code) LEFT JOIN acol a ON a.aid = x.aid").fetchone()
    json.dump({"floor": COLOUR_FLOOR, "pairs": pairs, "colour_n": cn}, open(OUT / "colour_pairs.json", "w"))
    covered = sum(1 for g, a, b, ca in cells if ca in pairs.get(f"{g}|{a}|{b}", {}))
    npairs = sum(len(v) for d in pairs.values() for v in d.values())
    out = ["", "## Colour pairs", "", f"pairs above floor {COLOUR_FLOOR}: {npairs}; coverage {100 * covered / len(cells):.1f}% of {len(cells)} (gender, role pair, base colour) cells; bcol rows with known colour {100 * known / total:.1f}%", ""]
    for key in sorted(pairs):
        for c in TOP_COLOURS:
            top = sorted(pairs[key].get(c, {}).items(), key=lambda kv: -kv[1][1])[:5]
            out.append(f"- {key} / {c}: " + (", ".join(f"{k} (n {v[0]}, lift {v[1]:.2f})" for k, v in top) or "none"))
    rep = OUT / "network_report.md"
    txt = rep.read_text(encoding="utf-8").split("\n## Colour pairs")[0].rstrip("\n") + "\n"  # rerun replaces the section
    rep.write_text(txt + "\n".join(out) + "\n", encoding="utf-8")
    return f"colour pairs {npairs} coverage {100 * covered / len(cells):.1f}% known {100 * known / total:.1f}%"


STAGES = [f"file{i}" for i in range(NFILES)] + ["basket"] + [f"pairs{k}" for k in range(PAIR_PARTS)] + ["meta", "net", "colours"]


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
    elif stage == "net":
        fn = lambda: net(con)
    elif stage == "colours":
        fn = lambda: colours(con)
    else:
        sys.exit(f"unknown stage {stage}")
    run_stage(stage, OUT, fn)
    con.close()


if __name__ == "__main__":
    arg = sys.argv[1]
    for s in STAGES if arg == "all" else [arg]:
        run(s)
