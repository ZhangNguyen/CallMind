"""Selftest for network.py (toy in-memory tables, no parquet). Run: $PY bench/graph/selftest_network.py"""
import sys, tempfile
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")  # -I ignores PYTHONIOENCODING
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import duckdb
import network as G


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


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
