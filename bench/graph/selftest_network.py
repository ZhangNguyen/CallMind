"""Selftest for network.py (toy in-memory tables, no parquet). Run: $PY bench/graph/selftest_network.py"""
import sys, tempfile
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")  # -I ignores PYTHONIOENCODING
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import duckdb
import network as G
import graph_lib as L
import itertools, math


def test_stage_markers():
    con = duckdb.connect()
    con.execute("CREATE TABLE t(x INT)")
    with tempfile.TemporaryDirectory() as d:
        for _ in range(2):
            G.run_stage("toy", Path(d), lambda: con.execute("INSERT INTO t VALUES (1)"))
    assert con.execute("SELECT count(*) FROM t").fetchone()[0] == 1


def test_colour_rows_keep_basket_counts():
    con = duckdb.connect()
    con.execute("CREATE TABLE braw(c UBIGINT, d VARCHAR, code BIGINT, aid BIGINT)")
    con.execute("INSERT INTO braw VALUES (1,'2020-01-01',10,10001),(1,'2020-01-01',10,10002),(1,'2020-01-01',11,11001),(2,'2020-07-01',10,10001)")
    con.execute("CREATE TABLE nfile(i INT, nb BIGINT, nb_tr BIGINT)")
    con.execute("INSERT INTO nfile VALUES (0, 5, 3),(1, 4, 0)")
    G.basket(con)
    q = lambda s: con.execute(s).fetchone()[0]
    assert q("SELECT count(*) FROM b") == 3 and q("SELECT count(*) FROM bcol") == 4
    assert q("SELECT n FROM n WHERE code=10") == 2  # basket 1 (two colours) counts once + basket 2
    assert q("SELECT n_tr FROM n WHERE code=10") == 1  # basket 2 is after CUTOFF
    assert q("SELECT v FROM meta_n WHERE k='N'") == 9 and q("SELECT v FROM meta_n WHERE k='N_tr'") == 3
    assert q("SELECT count(*) FROM b2") == 2  # only basket 1 holds 2 products


def toy_pairs():
    con = duckdb.connect()
    con.execute("CREATE TABLE b2(c UBIGINT, d VARCHAR, code BIGINT)")
    rows = []
    for c, d in ((1, "2020-01-01"), (2, "2020-01-02"), (3, "2020-07-01")):  # 8,9 in 3 baskets, one after CUTOFF; 8 % 8 = 0
        rows += [(c, d, 8), (c, d, 9)]
    for c in (1, 2):  # 13,14 in only 2 baskets: below HAVING >= 3; 21 % 8 = 5, 22 in 3 baskets
        rows += [(c, "2020-01-01", 13), (c, "2020-01-01", 14)]
    for c in (4, 5, 6):
        rows += [(c, "2020-01-01", 21), (c, "2020-01-01", 22)]
    con.executemany("INSERT INTO b2 VALUES (?,?,?)", rows)
    return con


def test_pairs_partition_exact():
    con = toy_pairs()
    for k in range(G.PAIR_PARTS):
        G.pairs(con, k)
    got = sorted(con.execute("SELECT a, o, nab, ntr FROM p").fetchall())
    assert got == [(8, 9, 3, 2), (21, 22, 3, 3)], got  # 2-basket pair absent, ntr < nab, partition 5 used
    assert con.execute("SELECT count(*) FROM p WHERE a >= o").fetchone()[0] == 0


def test_rerun_without_marker_keeps_counts():
    con = toy_pairs()
    G.pairs(con, 0)  # crash before the marker: the stage runs again
    G.pairs(con, 0)
    assert con.execute("SELECT nab FROM p").fetchall() == [(3,)]

def test_edge_weight():
    assert abs(L.edge_weight(10, 1000, 1000, 9_080_182) - math.log(11 / (1000 * 1000 / 9_080_182 + 1))) < 1e-9


def test_keep_edge():
    assert L.keep_edge(9, 3.0, "women") is False and L.keep_edge(10, 2.0, "women") is True
    assert L.keep_edge(5, 2.0, "men") is True and L.keep_edge(50, 1.99, "men") is False


def test_complementary():
    for a, b in (("top", "bottom"), ("top", "outer"), ("bottom", "outer"), ("dress", "outer")):
        assert L.is_complementary(a, b) and L.is_complementary(b, a)
    assert not any(L.is_complementary(a, b) for a, b in (("top", "top"), ("dress", "top"), ("dress", "bottom")))


def test_prune_cascade():
    edges = [("X", "Y", 2.0), ("Y", "Z", 2.0), ("X", "Z", 2.0), ("Z", "C", 1.0), ("C", "D", 2.5)]
    for perm in itertools.permutations(edges):
        assert L.prune_by_strength({"X", "Y", "Z", "C", "D"}, list(perm)) == {"X", "Y", "Z"}


def test_lcc_per_gender():
    edges = [(1, 2, 1.0), (2, 3, 1.0), (4, 5, 1.0)]
    assert L.largest_component({1, 2, 3, 4, 5}, edges) == {1, 2, 3}


def test_same_line():
    df = {"bate": 2, "skinny": 900}
    assert L.same_line("Bate skinny blz", "Bate skinny trs", df) is True
    assert L.same_line("Basic tee", "Slim jeans", df) is False
    assert L.same_line("ED Lou top", "ED Kim skirt", df) is False


def test_colour_lift_ordering():
    con = duckdb.connect()
    for t in ("b2(c UBIGINT, d VARCHAR, code BIGINT)", "bcol(c UBIGINT, d VARCHAR, code BIGINT, aid BIGINT)", "cnode(code BIGINT, role VARCHAR, gender VARCHAR)", "art(aid BIGINT, colour VARCHAR, prod_name VARCHAR)"):
        con.execute(f"CREATE TABLE {t}")
    con.execute("INSERT INTO cnode VALUES (1,'top','women'),(2,'bottom','women')")
    con.execute("INSERT INTO art VALUES (10,'Black','Tee'),(11,'Black','Tee'),(20,'Beige','Trs'),(30,'Red','Trs'),(50,'Other','Trs'),(51,'Transparent','Trs'),(52,'Other Red','Trs'),(53,'Beige','Trs 2-pack')")
    rows = [(c, 10 if c % 2 else 11, 20) for c in range(30)] + [(c, 10, 30) for c in range(100, 105)]  # Black top (2 articles) + Beige / Red trousers
    for c, top, bot in rows:
        for code, aid in ((1, top), (2, bot)):
            con.execute("INSERT INTO b2 VALUES (?, '2020-01-01', ?)", [c, code])
            con.execute("INSERT INTO bcol VALUES (?, '2020-01-01', ?, ?)", [c, code, aid])
    con.execute("INSERT INTO bcol VALUES (0, '2020-01-01', 1, 10)")  # duplicate colour in basket 0 must not double count
    pairs, cn, _ = G.colour_sql(con)
    assert [r[0] for r in con.execute("SELECT aid FROM acol WHERE aid >= 50").fetchall()] == [52]  # Other, Transparent, multipack out; Other Red in
    bb = pairs["women|top|bottom"]["Black"]
    assert "Red" not in bb and bb["Beige"][0] == 30  # 5 baskets < floor 20
    assert bb["Beige"][1] > 0 and cn["1"]["Black"] == 35 and cn["2"]["Beige"] == 30
    # Red passes the floor (22 baskets) but is common with White tops, so its lift against Black is lower than Beige's
    con.execute("INSERT INTO cnode VALUES (3,'top','women')"); con.execute("INSERT INTO art VALUES (40,'White','Tee')")
    for c in list(range(200, 222)) + list(range(300, 600)):
        top = (1, 10) if c < 222 else (3, 40)
        con.execute("INSERT INTO b2 VALUES (?, '2020-01-01', ?), (?, '2020-01-01', 2)", [c, top[0], c])
        con.execute("INSERT INTO bcol VALUES (?, '2020-01-01', ?, ?), (?, '2020-01-01', 2, 30)", [c, top[0], top[1], c])
    pairs, _, _ = G.colour_sql(con)
    bb = pairs["women|top|bottom"]["Black"]
    assert bb["Red"][0] == 27 and bb["Beige"][1] > bb["Red"][1], bb
    assert pairs["women|bottom|top"]["Beige"]["Black"][0] == 30  # both orientations

def test_net_toy():
    import json
    con = duckdb.connect()
    con.execute("CREATE TABLE meta_n(k VARCHAR, v BIGINT)"); con.execute("INSERT INTO meta_n VALUES ('N', 1000000), ('N_tr', 800000)")
    con.execute("CREATE TABLE meta(code BIGINT, pname VARCHAR, pt VARCHAR, sec VARCHAR, dep VARCHAR, gg VARCHAR, app VARCHAR, pcol VARCHAR, role VARCHAR, gender VARCHAR, n INT, n_tr INT)")
    con.execute("CREATE TABLE p(a BIGINT, o BIGINT, nab INT, ntr INT)")
    M, P = [], {}
    def node(code, name, role, g, n=1000, n_tr=800, sec="Ladieswear"):
        M.append((code, name, "pt", sec, "dep", "gg", "app", "pcol", role, g, n, n_tr))
    for c, r in ((1, "top"), (2, "top"), (3, "top"), (4, "bottom"), (5, "bottom"), (6, "bottom")):  # women main component
        node(c, {1: "Zed top", 4: "Zed skirt"}.get(c, f"Plain{c}"), r, "women")
    for t in (1, 2, 3):
        for b in (4, 5, 6):
            P[(t, b)] = (200, 160)
    node(7, "Lone top", "top", "women"); node(8, "Lone skirt", "bottom", "women"); P[(7, 8)] = (200, 160)  # small component
    node(9, "Excl top", "top", "women", sec="Mama"); P[(1, 9)] = (200, 160)  # excluded section
    node(10, "Rare top", "top", "women", n=99); P[(10, 4)] = (200, 160)  # n < 100
    P[(1, 5)] = (200, 4)  # passes on all counts, fails on train (ntr 4 < 10)
    P[(2, 4)] = (200, 198)  # nab - ntr = 2: not a test pair
    for c, r in ((21, "top"), (22, "top"), (23, "bottom"), (24, "bottom")):  # men main component
        node(c, f"Men{c}", r, "men")
    for t in (21, 22):
        for b in (23, 24):
            P[(t, b)] = (100, 80)
    node(25, "Mtop", "top", "men"); node(26, "Mbot", "bottom", "men"); P[(25, 26)] = (100, 80)
    con.executemany("INSERT INTO meta VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", M)
    con.executemany("INSERT INTO p VALUES (?,?,?,?)", [(a, b, x, y) for (a, b), (x, y) in P.items()])
    with tempfile.TemporaryDirectory() as d:
        G.net(con, Path(d))
        net = json.load(open(Path(d) / "network.json"))
    assert {x["code"] for x in net["nodes"]} == {1, 2, 3, 4, 5, 6, 21, 22, 23, 24}  # 7,8,25,26 small components; 9 excluded; 10 n < 100
    edge = {(e[0], e[1]): e for e in net["edges"]}
    assert edge[(1, 4)][6] is True and edge[(2, 5)][6] is False  # "Zed" is a rare shared token
    te = {(e[0], e[1]): e for e in net["train_edges"]}
    assert (1, 5) in edge and (1, 5) not in te and (2, 5) in te
    assert abs(te[(2, 5)][3] - 160 * 800000 / (800 * 800)) < 1e-9
    tp = {(a, b): n for a, b, n in net["test_pairs"]}
    assert tp[(1, 4)] == 40 and (2, 4) not in tp


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
