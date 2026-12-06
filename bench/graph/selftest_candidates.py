"""Self-test for candidates.py. Run: $PY bench/graph/selftest_candidates.py"""
import json, math, sqlite3, sys, tempfile
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import bm25, candidates as C

REPO = Path(__file__).resolve().parents[2]
P = json.loads((Path(__file__).parent / "g_params.json").read_text(encoding="utf-8"))
P10, P25 = 0.3, 0.5


def vec(cos):
    return [cos, math.sqrt(1 - cos * cos)]


def item(code, role, gender="women", name="Item", price=1000, cols=("Black",), desc=""):
    return {"code": code, "name": name, "ptype": "", "role": role, "gender": gender, "price": price, "desc": desc,
            "colours": [{"name": c, "n": 100 - i} for i, c in enumerate(cols)]}


def toy(items, cos, nbr=None, pairs=None):
    """items: catalog list (item 1 = base, vec (1,0)); cos: {code: cos to base}."""
    vecs = {1: [1.0, 0.0], **{c: vec(v) for c, v in cos.items()}}
    path = Path(tempfile.mkdtemp()) / "fts.db"
    bm25.build_index(items, path)
    return C.Data(by_code={i["code"]: i for i in items}, nbr=nbr or {}, vec=vecs, p10=P10, p25=P25,
                  con=sqlite3.connect(path), pairs=pairs or {})


def base(role="top", gender="women", price=1000, cols=("Black",)):
    return item(1, role, gender, price=price, cols=cols)


def ctx(**kw):
    return C.parse_context(kw)


def test_slots():
    assert C.slots_for(base("top")) == (["bottom"], ["outer"], True)
    assert C.slots_for(base("bottom")) == (["top"], ["outer"], True)
    assert C.slots_for(base("dress"))[:2] == (["outer"], None)
    assert C.slots_for(base("outer")) == (["top", "dress"], ["bottom"], False)
    assert C.slots_for(base("outer", "men")) == (["top"], ["bottom"], False)


def test_same_gender_complementary():
    items = [base(), item(2, "bottom"), item(3, "bottom", "men"), item(4, "top"), item(5, "outer")]
    d = toy(items, {2: .9, 3: .9, 4: .9, 5: .9})
    out = C.slot_candidates(base(), "Black", ["bottom"], ctx(), d)
    assert [c["code"] for c in out] == [2]


def test_no_request_drops_below_p10():
    items = [base()] + [item(10 + i, "bottom") for i in range(30)]
    cos = {10 + i: 0.05 + i * 0.03 for i in range(30)}  # 0.05 .. 0.92
    d = toy(items, cos)
    out = C.slot_candidates(base(), "Black", ["bottom"], ctx(), d)
    assert len(out) == 20 and all(c["cos"] >= P10 for c in out)
    bands = [c["band"] for c in out]
    assert bands == sorted(bands, key=lambda b: b != "ok")
    assert [c["cos"] for c in out if c["band"] == "ok"] == sorted((c["cos"] for c in out if c["band"] == "ok"), reverse=True)


def test_explicit_request_keeps_far_items():
    items = [base()] + [item(10 + i, "outer", name="Winter coat") for i in range(4)] + [item(20, "outer", name="Blazer")]
    d = toy(items, {10: .05, 11: .2, 12: .1, 13: .15, 20: .9})
    out = C.slot_candidates(base(), "Black", ["outer"], ctx(request="winter coat", request_role="outer"), d)
    coats = [c for c in out if c["src"] == "bm25"]
    assert [c["code"] for c in coats] == [11, 13, 12, 10] and all(c["cos"] < P10 for c in coats)


def test_no_request_never_empty():
    items = [base()] + [item(10 + i, "bottom") for i in range(25)]
    d = toy(items, {10 + i: 0.1 for i in range(25)})
    out = C.slot_candidates(base(), "Black", ["bottom"], ctx(), d)
    assert len(out) == 20 and all(c["src"] == "fallback" for c in out)


def test_neighbours_always_in():
    items = [base()] + [item(10 + i, "bottom") for i in range(8)] + [item(50 + i, "bottom") for i in range(8)]
    cos = {**{10 + i: 0.05 for i in range(8)}, **{50 + i: 0.8 for i in range(8)}}
    nbr = {1: [(10 + i, 5.0 - i) for i in range(8)]}
    out = C.slot_candidates(base(), "Black", ["bottom"], ctx(), toy(items, cos, nbr))
    assert [c["code"] for c in out[:5]] == [10, 11, 12, 13, 14] and all(c["src"] == "neighbour" for c in out[:5])
    assert len({c["code"] for c in out}) == len(out)


def test_budget_filter():
    items = [base(price=1000)] + [item(10 + i, "bottom", price=500 * (i + 1)) for i in range(10)]
    d = toy(items, {10 + i: .9 for i in range(10)})
    out = C.slot_candidates(base(price=1000), "Black", ["bottom"], ctx(budget=3000), d)
    assert out and all(d.by_code[c["code"]]["price"] <= 2000 for c in out)


def test_context_key_stable():
    b, k = base(), C.context_key
    c1 = ctx(season="winter", keywords=["wool", "knit"])
    c2 = ctx(season="winter", keywords=["knit", "WOOL"])
    s = ["Office", "Minimal", "Classic"]
    assert k(1, "Black", c1, s, False) == k(1, "Black", c2, s, False)
    ref = k(1, "Black", c1, s, False)
    assert ref != k(1, "Black", ctx(season="summer", keywords=["wool", "knit"]), s, False)
    assert ref != k(1, "White", c1, s, False)
    assert ref != k(1, "Black", c1, ["Office", "Classic", "Minimal"], False)
    assert ref != k(1, "Black", c1, ["Office", "Minimal", "Sporty"], False)
    assert ref != k(1, "Black", c1, s, True)
    assert k(1, "Black", c1, None, False) != ref
    assert C.style_key(1, "Black", c1) == C.style_key(1, "Black", c2) != C.style_key(1, "White", c1)


def test_parse_context_rejects():
    try:
        ctx(season="monsoon")
        assert False
    except ValueError:
        pass
    c = ctx(keywords=[f"w{i}" for i in range(13)], junk=1)
    assert len(c["keywords"]) == 12 and "junk" not in c


def test_parse_styles():
    ok = ["Smart casual", "Office", "Minimal"]
    assert C.parse_styles(ok, "women", P) == ok
    for bad, g in [(["Boho", "Office", "Minimal"], "men"), (ok[:2], "women"), (ok + ["Classic"], "women"), (["Office", "Office", "Minimal"], "women")]:
        try:
            C.parse_styles(bad, g, P)
            assert False, bad
        except ValueError as e:
            assert "Smart casual" in str(e)


def test_brain_model_from_wrangler():
    f = Path(tempfile.mkdtemp()) / "w.jsonc"
    f.write_text('{\n // brain below\n "vars": {\n  "BRAIN_MODEL": "m-1", /* x */\n }\n}', encoding="utf-8")
    assert C.brain_model(f) == "m-1"
    assert C.brain_model()
    try:
        C.brain_model(Path(tempfile.mkdtemp()) / "none.jsonc")
        assert False
    except (ValueError, OSError):
        pass


def test_resolve_colour():
    b = item(1, "top", cols=("Black", "White"))
    assert C.resolve_colour(b, None) == "Black" and C.resolve_colour(b, "white") == "White"
    try:
        C.resolve_colour(b, "Pink")
        assert False
    except ValueError as e:
        assert "Black" in str(e) and "White" in str(e)


def test_g_params_styles():
    assert len(P["styles"]["women"]) == 10 and len(P["styles"]["men"]) == 8
    for v in P["styles"].values():
        assert len(set(v)) == len(v) and all(v)


def pt(table):
    return {"women|top|bottom": table}


def test_pick_colour():
    b = item(1, "top", cols=("Black", "White"))
    cand = item(2, "bottom", cols=("Navy", "Red", "Silver"))
    # [n_ab, lift, w]; Silver: raw lift 6 on 20 baskets; Red: lift 3 on 2000 baskets
    d = toy([b, cand], {2: .9}, pairs=pt({"Black": {"Silver": [20, 6.0, 1], "Red": [2000, 3.0, 1], "Navy": [500, 1.2, 1]},
                                         "White": {"Navy": [800, 2.5, 1]}}))
    assert C.pick_colour(cand, b, "Black", d) == ("Red", "lift")
    assert C.pick_colour(cand, b, "White", d) == ("Navy", "lift")
    # no pair for the base colour, or lift below minLift -> most-sold (first) colour
    assert C.pick_colour(cand, b, "Pink", d) == ("Navy", "top")
    d2 = toy([b, cand], {2: .9}, pairs=pt({"Black": {"Red": [500, 0.8, 1]}}))
    assert C.pick_colour(cand, b, "Black", d2) == ("Navy", "top")
    # round 2: mean of the two lifts (both strongly evidenced)
    core = item(3, "outer")
    pr = {"women|top|bottom": {"Black": {"Navy": [10**6, 4.0, 1], "Red": [10**6, 2.0, 1]}},
          "women|outer|bottom": {"Grey": {"Navy": [10**6, 1.0, 1], "Red": [10**6, 5.0, 1]}}}
    d3 = toy([b, cand, core], {2: .9}, pairs=pr)
    assert C.pick_colour(cand, b, "Black", d3, core, "Grey")[0] == "Red"  # mean 3.5 vs 2.5
    pr["women|outer|bottom"] = {}
    assert C.pick_colour(cand, b, "Black", d3, core, "Grey")[0] == "Navy"  # base pair only
    pr["women|top|bottom"] = {}
    pr["women|outer|bottom"] = {"Grey": {"Red": [10**6, 5.0, 1]}}
    assert C.pick_colour(cand, b, "Black", d3, core, "Grey")[0] == "Red"  # core pair only
    pr["women|outer|bottom"] = {}
    assert C.pick_colour(cand, b, "Black", d3, core, "Grey") == ("Navy", "top")


def test_real_data():
    cache = REPO / ".cache" / "graph"
    if not (cache / "catalog.json").exists():
        return
    d = C.load_data(cache)
    assert abs(d.p10 - 0.3305) < 1e-3 and abs(d.p25 - 0.445) < 1e-3
    bs = [i for i in d.by_code.values() if i["role"] == "top" and i["gender"] == "women"][:30]
    for b in bs:
        out = C.slot_candidates(b, C.resolve_colour(b, None), ["bottom"], ctx(), d)
        assert out and len({c["code"] for c in out}) == len(out) and b["code"] not in {c["code"] for c in out}


if __name__ == "__main__":
    for n, f in list(globals().items()):
        if n.startswith("test_"):
            f()
            print("ok", n)
    print("ALL PASS")
