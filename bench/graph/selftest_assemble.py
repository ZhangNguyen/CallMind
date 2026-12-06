"""Self-test for assemble.py and g_run.py. Run: $PY bench/graph/selftest_assemble.py"""
import json, sys, tempfile, threading
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import assemble as A, candidates as C, g_run as G, jev as J
from jev import JevError, MockJev, MockStyler
from selftest_candidates import item, toy

P = C.PARAMS
NOCTX = C.parse_context({})
n_checks = 0


def check(cond, msg):
    global n_checks
    n_checks += 1
    assert cond, msg


class Fixed:
    """Every chain ranks the options the same way (by id order); records the bodies."""
    def __init__(self, none_p=0.001):
        self.bodies, self.none_p, self.lock = [], none_p, threading.Lock()

    def call(self, body, *a, **k):
        with self.lock:
            self.bodies.append(body)
        ids = sorted(i for i in body["questions"]["pick"]["criteria"] if i != "none")
        p = {i: (len(ids) - n) / 100 for n, i in enumerate(ids)}
        if "none" in body["questions"]["pick"]["criteria"]:
            p["none"] = self.none_p
        return p, None, 0.0


class RecStyler(MockStyler):
    def __init__(self):
        super().__init__()
        self.calls = []

    def pick_styles(self, base, colour, ctx, labels, **k):
        self.calls.append(colour)
        return super().pick_styles(base, colour, ctx, labels)


def fresh_cache():
    J.CACHE_DIRS = {"jev": Path(tempfile.mkdtemp()) / "a", "style": Path(tempfile.mkdtemp()) / "b"}


def world(role="top", gender="women", n_core=5, n_next=5, cols=("Black",), pairs=None, extra=()):
    """Base 1; core candidates 10.., next-slot candidates 20.. (all well above p10)."""
    cr, nr = {"top": ("bottom", "outer"), "bottom": ("top", "outer"), "dress": ("outer", "outer"), "outer": ("top", "bottom")}[role]
    items = [item(1, role, gender, name="Base", cols=cols)]
    items += [item(10 + i, cr, gender, name=f"Core{10 + i}") for i in range(n_core)]
    items += [item(20 + i, nr, gender, name=f"Next{20 + i}") for i in range(n_next)] if role != "dress" else []
    items += list(extra)
    cos = {i["code"]: 0.9 - 0.01 * i["code"] / 10 for i in items[1:]}
    return toy(items, cos, pairs=pairs)


def rec(d, jev=None, styler=None, **kw):
    fresh_cache()
    return A.recommend(1, NOCTX, d, jev or MockJev(), styler or MockStyler(), P, **kw)


def calls(r):
    return sum(x["calls"] for x in r["rounds"])


def test_three_distinct_cores():
    r = rec(world())
    cores = [o["core"] for o in r["outfits"]]
    check(len(r["outfits"]) == 3 and len(set(cores)) == 3, "3 distinct cores")
    check([o["rank"] for o in r["outfits"]] == [1, 2, 3] and [o["style"] for o in r["outfits"]] == r["styles"], "style order")
    check(r["styles_src"] == "step0" and calls(r) == 7 and [x["name"] for x in r["rounds"]] == ["style", "core", "layer"], "1 style + 3 core + 3 layer")
    check(all(o["items"][0] == {"code": 1, "role": "top", "colour": "Black"} and len(o["items"]) in (2, 3) for o in r["outfits"]), "items")


def test_duplicate_takes_next_option():
    j = Fixed()
    r = rec(world(), j)
    o = r["outfits"]
    check([x["core"] for x in o] == [10, 11, 12] and [x["dup"] for x in o] == [False, True, True], "cores 10,11,12 and dup flags")
    check([x["layer"] for x in o] == [20, 21, 22], "outers distinct too")
    check(len(j.bodies) == 6 and r["dups"] == {"core": 2, "layer": 2}, "no extra call, dups counted")
    check(r["gave_up"]["core"] > 0, "gave-up probability recorded")


def test_none_option_gives_no_layer():
    r = rec(world(), MockJev(none_p=0.99))
    check(len(r["outfits"]) == 3 and all(o["layer"] is None and len(o["items"]) == 2 for o in r["outfits"]), "no layer in all 3 (none may repeat)")
    check(all(o["p_layer"] > 0.9 for o in r["outfits"]), "p_layer = none probability")


def test_dress_base_none_once():
    r = rec(world("dress", n_core=5), MockJev(none_p=0.99))
    lay = [o["layer"] for o in r["outfits"]]
    check(len(r["outfits"]) == 3 and lay.count(None) == 1 and len(set(lay)) == 3, f"none once on a dress base: {lay}")
    check(all(o["core"] is None for o in r["outfits"]), "core None on a dress base")


def test_dress_base_one_round():
    r = rec(world("dress"))
    check(calls(r) == 4 and r["rounds"][2]["calls"] == 0, "3 Jev calls (+ step 0), no layer round")
    j = Fixed()
    rec(world("dress"), j)
    check(len(j.bodies) == 3 and all("none" in b["state"]["options"] for b in j.bodies), "none option offered on a dress base")


def test_short_candidate_list():
    r = rec(world(n_core=2))
    check(len(r["outfits"]) == 2 and len({o["core"] for o in r["outfits"]}) == 2, "2 candidates -> 2 outfits")
    r = rec(world(n_core=0))
    check(r["outfits"] == [] and r["rounds"][1]["calls"] == 0, "no candidate, no crash")


def test_optional_slot_empty_keeps_outfits():
    r = rec(world(n_next=0))
    check(len(r["outfits"]) == 3 and all(o["layer"] is None and len(o["items"]) == 2 for o in r["outfits"]) and calls(r) == 4, "no outers: 3 outfits without layer, no layer call")
    r = rec(world("outer", n_next=0))
    check(r["outfits"] == [], "required bottom missing: chains drop")


def test_outer_base_bottom_required():
    j = Fixed(none_p=0.5)
    r = rec(world("outer"), j)
    check(len(r["outfits"]) == 3 and all(o["layer"] is not None and o["items"][2]["role"] == "bottom" for o in r["outfits"]), "top core gets a bottom")
    lay = [b for b in j.bodies if "core" in b["state"]]
    check(len(lay) == 3 and all("none" not in b["state"]["options"] for b in lay), "no none option for a required bottom")


def test_outer_base_dress_core():
    d = world("outer", n_core=0, extra=[item(10 + i, "dress", name=f"Dress{10 + i}") for i in range(3)])
    j = Fixed()
    r = rec(d, j)
    check(len(r["outfits"]) == 3 and all(o["layer"] is None and len(o["items"]) == 2 for o in r["outfits"]) and len(j.bodies) == 3, "dress core: no round 2")


def test_round2_colours_per_chain():
    pairs = {"women|top|bottom": {"Black": {"Red": [200, 3.0], "Blue": [200, 3.0], "Green": [200, 3.0]}},
             "women|bottom|outer": {"Red": {"Black": [200, 3.0]}, "Blue": {"White": [200, 3.0]}}}
    d = world(n_core=0, n_next=0, extra=[item(10, "bottom", name="Core10", cols=("Red",)), item(11, "bottom", name="Core11", cols=("Blue",)),
                               item(12, "bottom", name="Core12", cols=("Green",))] + [item(20 + i, "outer", name=f"Next{20 + i}", cols=("Black", "White")) for i in range(4)],
              pairs=pairs)
    j = Fixed()
    rec(d, j)
    lay = {b["state"]["core"]["details"].split(" | ")[0]: b for b in j.bodies if "core" in b["state"]}
    check(set(lay) == {"Core10", "Core11", "Core12"}, "one layer call per chain")
    ids = {k: sorted(b["state"]["options"]) for k, b in lay.items()}
    check(ids["Core10"] == ids["Core11"] == ids["Core12"], "same round-2 codes")
    d20 = lambda k: lay[k]["state"]["options"]["o20"]["details"]
    check("colour: Black" in d20("Core10").split(" + ")[2] and "colour: White" in d20("Core11").split(" + ")[2], "colours follow each core")
    check("colour: Black" in d20("Core12").split(" + ")[2], "no table -> most sold")


def test_given_styles_skip_step0():
    s = RecStyler()
    d = world()
    r0 = rec(d, styler=s)
    given = ["Office", "Minimal", "Classic"]
    r1 = rec(d, styler=s, styles=given)
    check(len(s.calls) == 1 and r1["styles_src"] == "given" and r1["styles"] == given and r1["key"] != r0["key"], "step 0 skipped, key differs")
    check(r1["rounds"][0]["calls"] == 0 and calls(r1) == 6, "6 Jev calls")
    try:
        rec(d, styles=["Office", "Office", "Classic"])
        check(False, "bad styles")
    except ValueError:
        check(True, "bad styles rejected")


def test_colour_flows_through():
    d = world(cols=("Black", "Red"))
    s, j = RecStyler(), Fixed()
    r_a = rec(d, j, s)
    j2 = Fixed()
    r_b = rec(d, j2, s, colour="red")
    check(r_a["key"] != r_b["key"] and s.calls == ["Black", "Red"], "key and style colour differ")
    check(all("colour: Red" in b["state"]["base"]["details"] for b in j2.bodies) and all("colour: Black" in b["state"]["base"]["details"] for b in j.bodies), "base colour in every body")
    check(all(o["items"][0]["colour"] == "Red" for o in r_b["outfits"]), "base colour in outfits")
    try:
        rec(d, colour="Pink")
        check(False, "unknown colour")
    except ValueError:
        check(True, "unknown colour rejected")


def test_deterministic():
    d = world()
    a, b = rec(d), rec(d)
    strip = lambda r: {k: v for k, v in r.items() if k not in ("seconds", "rounds", "step0_seconds")}
    check(strip(a) == strip(b), "same result twice")


def test_cache_hit_makes_no_call():
    fresh_cache()
    d, j, s = world(), Fixed(), RecStyler()
    a = A.recommend(1, NOCTX, d, j, s, P)
    n = len(j.bodies)
    b = A.recommend(1, NOCTX, d, j, s, P)
    check(len(j.bodies) == n and len(s.calls) == 1 and b["outfits"] == a["outfits"] and b["cached"], "hit: no step 0, no Jev")
    k = C.context_key(1, "Black", NOCTX, None, True)
    check(k != a["key"], "images flag in the key")
    # a new context with the same step-0 key reuses the style cache
    c2 = C.parse_context({"keywords": ["x"]})
    check(C.style_key(1, "Black", c2) != C.style_key(1, "Black", NOCTX), "style key follows the context")


def test_reasons_fixed_copy():
    d = world()
    d.sets = frozenset({frozenset((1, 10))})
    r = rec(d, Fixed())
    for o in r["outfits"]:
        check(o["reason"] == ("Matching set" if 10 in (o["core"], o["layer"]) else o["style"]) and (o["reason"] == "Matching set" or o["reason"] in P["styles"]["women"]), "reason copy")
    check(any(o["reason"] == "Matching set" for o in r["outfits"]), "set flagged")
    m = rec(world(gender="men"))
    check(all(o["reason"] in P["styles"]["men"] for o in m["outfits"]), "men labels")


def test_select_pilot():
    cat = [item(c, role, g) for c, (role, g) in enumerate([(r, g) for g in ("women", "men") for r in ("top", "bottom", "dress", "outer") for _ in range(12)], 1000)]
    p = G.select_pilot(cat)
    by = {i["code"]: i for i in cat}
    from collections import Counter
    cnt = Counter((by[c]["gender"], by[c]["role"]) for c in p)
    check(len(p) == 20 and cnt[("women", "top")] == 4 and cnt[("women", "dress")] == 3 and cnt[("men", "outer")] == 2 and ("men", "dress") not in cnt, f"strata {cnt}")
    check(p == G.select_pilot(cat) and p != G.select_pilot(cat, seed=1), "deterministic, seeded")


class FailOn:
    """Jev that raises on the request whose base is named `name`."""
    def __init__(self, name):
        self.name = name

    def call(self, body, *a, **k):
        if body["state"]["base"]["details"].startswith(self.name):
            raise JevError(500, "boom")
        return MockJev().call(body)


class DupStyler:
    def pick_styles(self, base, colour, ctx, labels, **k):
        return ["Office", "Office", "Minimal"], {}, 0.0


def _run(d, bases, jev, styler):
    fresh_cache()
    out = Path(tempfile.mkdtemp())
    rc = G.run_requests("t", bases, [False], d, jev, styler, out)
    return rc, out


def _bases_world():
    items = [item(c, "top", name=f"B{c}") for c in (1, 2, 3, 4)] + [item(10 + i, "bottom") for i in range(6)] + [item(20 + i, "outer") for i in range(6)]
    return toy(items, {i["code"]: 0.8 for i in items[4:]} | {2: .1, 3: .1, 4: .1})


def test_run_stops_on_first_error():
    d = _bases_world()
    d.vec.update({2: [1.0, 0.0], 3: [1.0, 0.0], 4: [1.0, 0.0]})
    rc, out = _run(d, [1, 2, 3, 4], FailOn("B3"), MockStyler())
    rows = [json.loads(x) for x in (out / "results.jsonl").read_text(encoding="utf-8").splitlines()]
    rep = (out / "report.md").read_text(encoding="utf-8")
    check(rc == 3 and len(rows) == 2, f"exit 3, 2 results written ({rc}, {len(rows)})")
    check("3/text" in rep and "500" in rep and "boom" in rep and "core:" in rep, "report names request, call, status, excerpt")
    rc, out = _run(d, [1, 2], MockJev(), DupStyler())
    rep = (out / "report.md").read_text(encoding="utf-8")
    check(rc == 3 and not (out / "results.jsonl").read_text(encoding="utf-8") and "- request: 1/text" in rep and "- call: style" in rep and "malformed" in rep, "step-0 duplicate fails the run")
    check(not list(J.CACHE_DIRS["jev"].glob("*.json")) if J.CACHE_DIRS["jev"].exists() else True, "nothing cached for the failure")
    rc, out = _run(d, [1], FailOn("B1"), MockStyler())
    check(rc == 3 and not any(x.exists() and list(x.glob("*.json")) for x in J.CACHE_DIRS.values()), "core failure: both caches empty")
    rc, out = _run(d, [1, 2], MockJev(), MockStyler())
    check(rc == 0 and "duplicate cores 0" in (out / "report.md").read_text(encoding="utf-8"), "clean run exits 0")


def test_context_requests():
    d = _bases_world()
    raw = {"1": {"season": "winter", "request": "a coat", "request_role": "outer", "colour": "Black"}}
    ctxs = G.load_contexts({"none": {}, "contexts": raw}, d, [1, 2])
    check(list(ctxs) == ["1"] and ctxs["1"][1] == "Black" and ctxs["1"][0]["season"] == "winter", "context parsed, colour split off")
    for bad in ({"9": {}}, {"1": {"season": "monsoon"}}, {"1": {"colour": "Pink"}}):
        try:
            G.load_contexts({"contexts": bad}, d, [1, 2])
            check(False, f"rejected {bad}")
        except ValueError:
            check(True, "bad context rejected")
    fresh_cache()
    out = Path(tempfile.mkdtemp())
    rc = G.run_requests("t", [1, 2], [False], d, MockJev(), MockStyler(), out, contexts=ctxs)
    ids = [json.loads(x)["id"] for x in (out / "results.jsonl").read_text(encoding="utf-8").splitlines()]
    check(rc == 0 and ids == ["1/text", "1+ctx/text", "2/text"], f"order {ids}")


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
    print(f"selftest_assemble: {n_checks} checks passed")
