"""Self-test for bm25.py. Run: $PY bench/graph/selftest_bm25.py"""
import json, sqlite3, sys, tempfile
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import bm25

REPO = Path(__file__).resolve().parents[2]


def item(code, name, role="top", gender="women", desc="", ptype="", colours=()):
    return {"code": code, "name": name, "ptype": ptype, "role": role, "gender": gender, "desc": desc, "colours": [{"name": c} for c in colours]}


def build(items):
    p = Path(tempfile.mkdtemp()) / "fts.db"
    bm25.build_index(items, p)
    return sqlite3.connect(p)


def test_fts5_available():
    sqlite3.connect(":memory:").execute("CREATE VIRTUAL TABLE t USING fts5(a)")


def test_title_weighs_more():
    con = build([item(1, "Plain tee", desc="soft linen feel"), item(2, "Linen shirt")])
    assert [c for c, _ in bm25.search(con, "linen", ["top"], "women")][0] == 2


def test_role_gender_filter():
    con = build([item(1, "Wool coat", "outer"), item(2, "Wool top", "top"), item(3, "Wool coat", "outer", "men")])
    assert [c for c, _ in bm25.search(con, "wool", ["outer"], "women")] == [1]


def test_fts_injection_is_quoted():
    con = build([item(1, "Coat")])
    for q in ['coat" OR NEAR(a b) *', "AND", '"', "a" * 3 + " NOT"]:
        bm25.search(con, q, ["top"], "women")
    assert bm25.fts_query('coat" x') == '"coat""" OR "x"' and bm25.fts_query("!! ?") == ""
    assert bm25.fts_query("Café  Ño") == '"cafe" OR "no"'
    assert bm25.fts_query("a b c d e f g h i j").count("OR") == 7


def test_empty_desc_row_indexes():
    con = build([item(1, "Coat", desc="")])
    assert con.execute("SELECT count(*) FROM products_fts").fetchone()[0] == 1
    assert bm25.search(con, "", ["top"], "women") == []


def test_real_data():
    f = REPO / ".cache" / "graph" / "catalog.json"
    if not f.exists():
        return
    con = build(json.loads(f.read_text(encoding="utf-8")))
    r = bm25.search(con, "winter coat padded", ["outer"], "women")
    assert len(r) >= 10 and all(x for x in r[:10])


if __name__ == "__main__":
    for n, f in list(globals().items()):
        if n.startswith("test_"):
            f()
            print("ok", n)
    print("ALL PASS")
