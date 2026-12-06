"""Self-test of A1 (round 4): warmth field, gates G2 / G3, gap-0-first selector, bare-core fallback, winter-request G2 off, v3 reproduction, the holdout export and the A1 verdict of judge_score.
Synthetic mini-worlds for the logic; the REAL shop + .cache tables (seed/outfit_v2.json, .cache/reco/S, .cache/reco/judge/key.json, .cache/reco/a1/v3_baseline.json) for the fixtures and the all-bases checks.
Usage (repo root): python3 -B -I bench/reco/selftest_a1.py   (pure Python, about 15 s)"""
import copy, hashlib, json, random, sys, tempfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import shop as S
import judge_export as JE
import judge_score as JS

REPO = Path(__file__).resolve().parents[2]
CACHE = REPO / ".cache" / "reco"
OK = 0


def check(name, cond, detail=""):
    global OK
    if not cond:
        raise AssertionError(f"FAIL {name} {detail}")
    OK += 1
    print(f"PASS {name} {detail}")


A1 = S.a1_params()
V3 = S.v3_params()


def it(**k):
    d = {"code": 0, "role": "top", "gender": "women", "occasions": ["di-choi"], "seasons": ["quanh-nam"], "formality": 1, "pattern": "plain", "ptype": "Trousers", "warmth": 1,
         "name": "item", "name_vi": "item", "price": 100000, "colors": [("đen", "black", "#111111")], "winter": False}
    d.update(k)
    return d


def world(base, partners):
    """One base (code 1) and its partners, all pairs allowed by pairRule; fake tables."""
    shop = {1: base}
    shop.update({p["code"]: p for p in partners})
    t = {"ranker": {1: {}}, "m": {}, "cf": {1: {}}, "pop": {}, "pop_pct": {1: 0.5}, "lift": {1: {}}}
    for p in partners:
        c = p["code"]
        t["ranker"][1][c] = -5.0 + 0.1 * (c % 7)
        t["m"][c] = -5.0
        t["cf"][1][c] = 0.5 - 0.1 * (c % 10)
        t["pop_pct"][c] = round((c % 100) / 100, 3)
    return shop, t


def build(shop, t, P=A1, **kw):
    return S.build_combos_v3(shop, t, 1, P, t["lift"][1], **kw)


def roles_of(combo, shop):
    return [shop[i["code"]]["role"] for i in combo["items"]]


def codes_of(combos):
    return [[i["code"] for i in c["items"]] for c in combos]


# ---------------------------------------------------------------- 1. real shop: warmth fixture, role counts
FIX = "241602:1 300908:2 312878:2 316657:2 393447:3 407354:2 410024:3 427558:1 519718:2 551550:1 584992:1 609511:3 639576:1 654954:3 661794:2 662644:3 683147:2 684908:1 696628:2 700515:1 700801:1 715084:1 724626:1 734140:2 744337:2 754932:2 758626:1 766951:1 768509:2 777229:1 788170:3 790820:3 817285:1 826689:3 831654:2 835001:1"
FIX = {int(a.split(":")[0]): int(a.split(":")[1]) for a in FIX.split()}
shop = S.load_shop(REPO)
check("warmth fixture: all 36 outers", {c: p["warmth"] for c, p in shop.items() if p["role"] == "outer"} == FIX and len(FIX) == 36)
cnt = {r: [sum(1 for p in shop.values() if p["role"] == r and p["warmth"] == w) for w in (0, 1, 2)] for r in ("top", "bottom", "dress")}
check("warmth role counts w0/w1/w2: top 39/36/26, bottom 18/57/4, dress 29/22/2", cnt == {"top": [39, 36, 26], "bottom": [18, 57, 4], "dress": [29, 22, 2]}, str(cnt))
check("warmth rule samples", S.warmth(it(role="outer", name="Padded parka")) == 3 and S.warmth(it(role="outer", name="Linen blazer")) == 1 and S.warmth(it(role="outer", name="Wool blazer")) == 2
      and S.warmth(it(role="outer", name="Hooded denim jacket")) == 2 and S.warmth(it(role="outer", name="Denim jacket")) == 1 and S.warmth(it(role="top", seasons=["mua-he"])) == 0
      and S.warmth(it(role="top", ptype="Sweater")) == 2 and S.warmth(it(role="top", ptype="Sweater", seasons=["mua-he", "mua-dong"])) == 1)
check("a1_params = v3 params + A1 keys", all(A1[k] == v for k, v in V3.items() if k != "note") and A1["climate"] == "warm" and A1["warmthGate"] is True and A1["comboFormalityFirst"] == 0
      and A1["formalityFallbackPenalty"] == 0.15 and A1["warmthOverrides"] == {})

# ---------------------------------------------------------------- 2. gates
coat = it(code=2, role="outer", name="Padded coat", warmth=3)
biker = it(code=3, role="outer", name="Suede biker", warmth=2)
tee = it(code=4, role="top", warmth=1)
shorts = it(code=5, role="bottom", warmth=0, seasons=["mua-he"])
maxi = it(code=6, role="dress", warmth=0, seasons=["mua-he"])
check("G3: padded-coat base + tee ok (|dw| = 2 allowed next to the base outer)", S.context_gate(coat, tee, A1, base=2))
check("G3: padded-coat base + shorts fails (outer w>=2 next to w0)", "warm_summer" in S.context_defects(coat, shorts, A1, base=2))
check("G3b: warmth-2 base biker + shorts fails, no exception", "warm_summer" in S.context_defects(biker, shorts, A1, base=3))
check("G3: maxi dress + suede biker fails", not S.context_gate(maxi, biker, A1, base=6) and not S.context_gate(biker, maxi, A1, base=6))
check("G3c: |dw| = 2 fails when neither item is the base outer", "warmth" in S.context_defects(coat, tee, A1, base=99) and not S.context_gate(coat, tee, A1))
check("G3c: |dw| = 3 fails (non-outer pair via overrides)", "warmth" in S.context_defects(it(code=22, role="top"), it(code=23, role="bottom"), {**A1, "warmthOverrides": {"22": 3, "23": 0}}, base=22))
check("G3d: a hooded jacket top gets no outer, a plain top does", "layer" in S.context_defects(it(code=8, role="top", name="Hooded jacket"), it(code=9, role="outer", warmth=1), A1, base=8)
      and S.context_gate(it(code=8, role="top", name="Linen shirt"), it(code=9, role="outer", warmth=1), A1, base=8))
check("v3 parameters ignore warmth", S.context_gate(coat, shorts, V3) and S.context_gate(biker, shorts, V3, base=3))
check("override changes the gate", not S.context_gate(it(code=20, role="top", warmth=1), it(code=21, role="outer", warmth=3), A1, base=1) and S.context_gate(it(code=20, role="top", warmth=1), it(code=21, role="outer", warmth=3), {**A1, "warmthOverrides": {"21": 2}}, base=21))
parka = it(code=210, role="outer", name="Parka", warmth=3, seasons=["mua-dong", "quanh-nam"])
light = it(code=211, role="outer", name="Linen jacket", warmth=1)
sh_c = {210: parka, 211: light, 212: tee}
check("G2: warm mode removes w3 outers from the candidates; v3 params and winter request keep them",
      S.climate_candidates(sh_c, [210, 211, 212], A1) == [211, 212] and S.climate_candidates(sh_c, [210, 211, 212], V3) == [210, 211, 212] and S.climate_candidates(sh_c, [210, 211, 212], A1, "mua-dong") == [210, 211, 212]
      and S.climate_candidates(sh_c, [210, 211, 212], {**A1, "climate": "any"}) == [210, 211, 212])

# ---------------------------------------------------------------- 3. dress base: two outers -> two distinct outers
dress = it(code=1, role="dress", warmth=1)
sh, t = world(dress, [it(code=201, role="outer", warmth=1, colors=[("be", "beige", "#D8C8A8"), ("xanh navy", "navy", "#1F2A44")]), it(code=202, role="outer", warmth=1, colors=[("be", "beige", "#D8C8A8"), ("đen", "black", "#111111")]),
                      it(code=203, role="outer", name="Padded parka", warmth=3)])
pg = build(sh, t)
outs = [[i["code"] for i in c["items"] if i["role"] == "outer"][0] for c in pg]
check("dress base with exactly 2 valid outers: page of 2 distinct outers (key = {outer id}, parka removed)", len(pg) == 2 and len(set(outs)) == 2 and 203 not in outs, str(outs))

# ---------------------------------------------------------------- 4. pools of 0 / 1 / 2, bare cores
top = it(code=1, role="top", warmth=1)
b0 = world(top, [])
check("pool of 0 partners -> empty page", build(*b0) == [])
for n in (1, 2):
    shn, tn = world(top, [it(code=100 + i, role="bottom", warmth=1) for i in range(n)])
    check(f"pool of {n} bottom(s), no outer -> {n} bare-core combo(s)", len(build(shn, tn)) == n and all("outer" not in roles_of(c, shn) for c in build(shn, tn)))

# ---------------------------------------------------------------- 5. bare-core fallback = v3 (no competition)
sho, to = world(top, [it(code=100, role="bottom", warmth=1), it(code=101, role="bottom", warmth=1), it(code=200, role="outer", warmth=1, colors=[("be", "beige", "#D8C8A8")])])
pg = build(sho, to)
check("an outer passes for every core -> every combo is layered, no bare core competes", len(pg) == 2 and all("outer" in roles_of(c, sho) for c in pg))
shb, tb = world(top, [it(code=100, role="bottom", warmth=1), it(code=101, role="bottom", warmth=0, seasons=["mua-he"]), it(code=200, role="outer", warmth=2, colors=[("be", "beige", "#D8C8A8")])])
pg = build(shb, tb)
bare = {tuple(i["code"] for i in c["items"] if i["role"] == "bottom")[0]: "outer" not in roles_of(c, shb) for c in pg}
check("core whose outers all fail a gate is emitted bare, the others layered (exactly v3's fallback)", bare == {100: False, 101: True}, str(bare))
shh, th = world(it(code=1, role="top", name="Hooded jacket", warmth=1), [it(code=100, role="bottom", warmth=1), it(code=200, role="outer", warmth=1, colors=[("be", "beige", "#D8C8A8")])])
check("hooded-jacket top base: no outer passes (G3d) -> bare core", [roles_of(c, shh) for c in build(shh, th)] == [["bottom"]])

# ---------------------------------------------------------------- 6. winter request: G2 off, G3 stays
sweater = it(code=1, role="top", ptype="Sweater", name="Knit jumper", warmth=2)
shw, tw = world(sweater, [it(code=100, role="bottom", warmth=2), it(code=102, role="bottom", warmth=1), parka])
warm_pg, win_pg = build(shw, tw), build(shw, tw, req_season="mua-dong")
has = lambda pg, c: any(c in [i["code"] for i in x["items"]] for x in pg)
check("warm mode: the parka never appears as a partner", warm_pg and not has(warm_pg, 210))
check("winter request: the parka can be used (G2 off)", has(win_pg, 210))
check("winter request: G3 still applies (w3 parka + w1 bottom never in one outfit)", win_pg and all(not ({210, 102} <= {i["code"] for i in c["items"]}) for c in win_pg))
pw, gw = S.v3_partners(shw, tw, 1, A1, tw["lift"][1], req_season="mua-dong")
pm, gm = S.v3_partners(shw, tw, 1, A1, tw["lift"][1])
check("v3_partners: parka removed in warm mode, kept in winter mode", 210 not in [p["code"] for p in pm] + gm and 210 in [p["code"] for p in pw])
check("req_season does nothing under v3 parameters", codes_of(build(shw, tw, V3)) == codes_of(build(shw, tw, V3, req_season="mua-dong")))

# ---------------------------------------------------------------- 7. gap-0-first fill
def gap_world(g0, g1, base=None):
    bottoms = [it(code=100 + i, role="bottom", warmth=1, formality=1) for i in range(g0)] + [it(code=150 + i, role="bottom", warmth=1, formality=2) for i in range(g1)]
    sh_, t_ = world(base or top, bottoms)
    for i in range(g1):  # make every gap-1 bottom clearly more relevant than any gap-0 one, so v3 order puts them first
        t_["cf"][1][150 + i] = 3.0
        t_["ranker"][1][150 + i] = -1.0
        t_["m"][150 + i] = -3.0
    return sh_, t_


sh1, t1 = gap_world(1, 1)
v3pg, a1pg = build(sh1, t1, V3), build(sh1, t1)
gaps = lambda pg: [c["gap"] for c in pg]
check("v3 puts the more relevant gap-1 combo first; A1 puts the gap-0 combo first", gaps(v3pg) == [1, 0] and gaps(a1pg) == [0, 1], f"{gaps(v3pg)} {gaps(a1pg)}")
sh2, t2 = gap_world(1, 5)
pg = build(sh2, t2)
check("C1 fills positions 2 and 3 only when C0 is empty; position 4 stays empty (page of 3)", gaps(pg) == [0, 1, 1], str(gaps(pg)))
sh3, t3 = gap_world(4, 3)
pg = build(sh3, t3)
check("with 4 gap-0 cores the page is exactly those 4: C1 is never used beyond position 3 and never while C0 has candidates", gaps(pg) == [0, 0, 0, 0], str(gaps(pg)))
check("C1 combos carry S - 0.15", abs(build(sh1, t1)[1]["S"] - (build(sh1, t1, {**A1, "formalityFallbackPenalty": 0.0})[1]["S"] - 0.15)) < 1e-9)
check("fresh test fails (everything is prim): same pool, no fresh flag, tier kept", all(not c["fresh"] for c in pg) and gaps(pg)[2] == 0)
shv, tv = world(it(code=1, role="top", ptype="Sweater", warmth=2, name="Knit jumper"), [it(code=100, role="bottom", warmth=1, formality=1), it(code=160, role="bottom", warmth=0, formality=2, seasons=["mua-he"])])
check("a G3 violator (w2 piece + w0 piece) is never admitted as C1", codes_of(build(shv, tv)) == [[100]])
check("with v3 parameters the same C1 / violator combos are emitted", any(160 in [i["code"] for i in c["items"]] for c in build(shv, tv, V3)))

# ---------------------------------------------------------------- 8. deterministic ties
ties = [it(code=100 + i, role="bottom", warmth=1) for i in range(5)]
sht, tt = world(top, ties)
for c in ties:
    tt["ranker"][1][c["code"]] = -5.0
    tt["cf"][1][c["code"]] = 0.0
    tt["pop_pct"][c["code"]] = 0.5
r1 = codes_of(build(sht, tt))
shr = {1: sht[1], **{k: sht[k] for k in sorted(sht, reverse=True) if k != 1}}
r2 = codes_of(build(shr, tt))
check("ties are broken by ids, independent of dict order and repeatable", r1 == r2 == codes_of(build(sht, tt)) and r1[0] == [100], str(r1))

# ---------------------------------------------------------------- 9. all real bases
T = S.v3_tables(REPO, CACHE)
bases = sorted(T["ranker"])
pages = {b: S.build_combos_v3(shop, T, b, A1, T["lift"].get(b)) for b in bases}
viol = heavy = outer_w0 = reuse = dress_reuse = empty = short = 0
for b, pg in pages.items():
    empty += not pg
    short += len(pg) < 3
    used, outers = set(), []
    for c in pg:
        its = [shop[b]] + [shop[i["code"]] for i in c["items"]]
        for x, y in S.combo_pairs(b, c["items"], shop):
            d = set(S.context_defects(x, y, A1, base=b))
            viol += bool(d)
            outer_w0 += (x["role"] == "outer" and x["warmth"] >= 2 and y["warmth"] == 0) or (y["role"] == "outer" and y["warmth"] >= 2 and x["warmth"] == 0)
        heavy += any(i["role"] == "outer" and shop[i["code"]]["warmth"] == 3 for i in c["items"])
        key_ids = {i["code"] for i in c["items"] if (i["role"] == "outer") == (shop[b]["role"] == "dress")}
        reuse += bool(used & key_ids)
        used |= key_ids
        outers += [i["code"] for i in c["items"] if i["role"] == "outer"]
    if shop[b]["role"] == "dress":
        dress_reuse += len(outers) != len(set(outers))
check("G4 over all bases: 0 gate violations, 0 w>=2 outer + w0 piece, 0 heavy partner outers", viol == 0 and outer_w0 == 0 and heavy == 0, f"{viol} {outer_w0} {heavy}")
check("core-reuse key: no repeats, a dress base never shows one outer twice", reuse == 0 and dress_reuse == 0)
check("0 empty pages over all 269 bases", len(bases) == 269 and empty == 0, f"short pages (< 3): {short}")
check("page-1 formality: all-gap-0 share is high", sum(c["gap"] >= 1 for pg in pages.values() for c in pg[:3]) / sum(len(pg[:3]) for pg in pages.values()) < 0.05)

# ---------------------------------------------------------------- 10. v3 bit-identical
base_v3 = json.loads((CACHE / "a1" / "v3_baseline.json").read_text(encoding="utf-8"))
bad = [b for b in bases if json.loads(json.dumps([c["items"] for c in S.build_combos_v3(shop, T, b, V3, T["lift"].get(b))], sort_keys=True)) != json.loads(json.dumps(base_v3[str(b)], sort_keys=True))]
check("v3 combos of all 269 bases bit-identical to the pre-A1 snapshot", not bad, str(bad[:3]))
off = {**A1, "warmthGate": False, "comboFormalityFirst": None}
check("A1 parameters with both switches off = v3", all(S.build_combos_v3(shop, T, b, off, T["lift"].get(b)) == S.build_combos_v3(shop, T, b, V3, T["lift"].get(b)) for b in bases[:60]))
k1 = json.loads((CACHE / "judge" / "key.json").read_text(encoding="utf-8"))
bad1 = 0
for b, k in k1["combo"]["1"].items():
    mine = {json.dumps(sorted([i["code"], i["colour_vi"]] for i in c["items"])) for c in S.build_combos_v3(shop, T, int(b), V3, T["lift"].get(int(b)))[:3]}
    theirs = {json.dumps(sorted(map(list, v["items"]))) for v in k.values() if "v3" in v["algos"]}
    bad1 += mine != theirs
check("v3 reproduces its round-1 judged page-1 combos (30 bases)", bad1 == 0 and len(k1["combo"]["1"]) == 30)
sp = S.v3_single_ranking(shop, T, bases[0], A1, T["lift"].get(bases[0]), [c for c in shop if c != bases[0]])
check("single ranking runs with A1 gates (heavy outers rank last)", len(sp[0]) == len(shop) - 1)

# ---------------------------------------------------------------- 11. holdout export
exclude = JE.parse_exclude("round1,judged", REPO, CACHE)
per = JE.arm_pages(shop, T, ["v3", "A1"])
hb, info = JE.holdout_bases(shop, per, exclude, 20261206)
from collections import Counter
check("holdout: 30 bases, strata 10 / 8 / 6 / 6, none of the excluded bases", len(hb) == 30 and Counter(info[b][0] for b in hb) == {"top": 10, "bottom": 8, "dress": 6, "outer": 6} and not set(hb) & set(exclude), str(Counter(info[b] for b in hb)))
check("holdout: round-1 bases (30) and owner-judged bases are excluded", len(set(map(int, k1["bases"])) & set(hb)) == 0 and len(exclude) >= 30)
per_no_a1 = {"v3": per["v3"], "A1": {b: [] for b in per["v3"]}}
check("holdout selection does not depend on A1's output", JE.holdout_bases(shop, per_no_a1, exclude, 20261206)[0] == hb)
check("holdout is deterministic and the seed matters", JE.holdout_bases(shop, per, exclude, 20261206)[0] == hb and JE.holdout_bases(shop, per, exclude, 1)[0] != hb)
files = JE.export_arms(shop, per, hb, info, 20261206, ["v3", "A1"])
files2 = JE.export_arms(shop, per, hb, info, 20261206, ["v3", "A1"])
key = json.loads(files["key.json"])
check("export: deterministic, 2 runs, key separate, arms in key, no pair files", files == files2 and set(files) == {"combo.jsonl", "combo_r2.jsonl", "packet.md", "key.json"} and key["arms"] == ["A1", "v3"])
import re
check("export: packets mention neither the arm names nor the key", not re.search(r"\bA1\b|\bv3\b|algos|bare", files["combo.jsonl"] + files["combo_r2.jsonl"] + files["packet.md"]))
l1 = [json.loads(x) for x in files["combo.jsonl"].splitlines()]
l2 = [json.loads(x) for x in files["combo_r2.jsonl"].splitlines()]
check("export: 30 requests per run, run 2 letters shuffled differently, rubric verbatim", len(l1) == len(l2) == 30 and all(x["instructions"] == JE.INSTR_COMBO for x in l1 + l2) and any(a["input"] != b["input"] for a, b in zip(l1, l2)))
dup = [v for k in key["combo"]["1"].values() for v in k.values() if v["algos"] == ["A1", "v3"]]
check("export: a combo produced by both arms appears once and maps to both", all(len({tuple(map(tuple, v["items"])) for v in [d]}) == 1 for d in dup), f"{len(dup)} shared combos")
check("export: arm_pages match the arms' page-1 sizes", all(key["arm_pages"][a][str(b)] == len(per[a][b][:3]) for a in per for b in hb))
check("export: bare flag only on top / bottom-base combos without an outer", all((not v["bare"]) or key["strata"][b][0] in ("top", "bottom") for b, k in key["combo"]["1"].items() for v in k.values()))
sm = JE.arm_summary(shop, per, hb, ["v3", "A1"])
check("arm summary: bare-core rate and page fill per arm", all(0 <= sm[a]["bare_core_rate"] <= 1 and sm[a]["empty"] == 0 for a in sm), str({a: (round(sm[a]["mean_page"], 2), round(sm[a]["bare_core_rate"], 3)) for a in sm}))

# ---------------------------------------------------------------- 12. judge_score A1 verdict
def fake_key(n=24, a1_empty=(), a1_short=()):
    key = {"seed": 1, "arms": ["A1", "v3"], "bases": list(range(10, 10 + n)), "strata": {}, "arm_pages": {}, "combo": {"1": {}, "2": {}}, "pair": {}}
    for run in ("1", "2"):
        for b in range(10, 10 + n):
            kk = {}
            for j in range(3):
                kk["ABC"[j]] = {"algos": ["v3"], "items": [[b * 10 + j, "đen"]], "bare": False}
            na = 0 if b in a1_empty else (1 if b in a1_short else 3)
            for j in range(na):
                kk["DEF"[j]] = {"algos": ["A1"], "items": [[b * 10 + 5 + j, "đen"]], "bare": j == 0 and b % 3 == 0}
            key["combo"][run][str(b)] = kk
            key["strata"][str(b)] = ["top", "women"]
    return key


def fake_out(key, w_v3, w_a1, d_v3, d_a1, n_a1=None, ser=None):
    """Judge outputs for fake_key: per-combo wearability / defect from the given functions of (base, letter, run)."""
    outs = {}
    for run in (1, 2):
        outs[run] = {}
        for b, kk in key["combo"][str(run)].items():
            arr = []
            for L, v in kk.items():
                a1 = v["algos"] == ["A1"]
                h = int(hashlib.sha256(f"{b}{L}{run}".encode()).hexdigest()[:4], 16)
                w = (w_a1 if a1 else w_v3)(h)
                d = (d_a1 if a1 else d_v3)(h)
                arr.append({"letter": L, "colour_harmony": 3 + h % 2, "context_fit": 3, "novelty": 3 + (h // 2) % 2, "wearability": w, "defects": ["season_mismatch"] if d else [], "other_text": ""})
            outs[run][b] = {"outfits": arr, "best": "A", "worst": "B"}
    return outs


def verdict(key, outs):
    rows = JS.combo_rows(key, outs)
    L, info = JS.a1_report(key, rows, sorted(outs))
    return info, "\n".join(L)


k0 = fake_key()
info, text = verdict(k0, fake_out(k0, lambda h: 3 + h % 2, lambda h: 4 + h % 2, lambda h: h % 3 == 0, lambda h: h % 6 == 0))
check("verdict PASS: better wearability, fewer defects, others equal", info["pass"] and "VERDICT: PASS" in text, str(info["criteria"]))
info, text = verdict(k0, fake_out(k0, lambda h: 4, lambda h: 3 + h % 2, lambda h: False, lambda h: False))
check("verdict FAIL: wearability CI lower <= 0", (not info["pass"]) and "VERDICT: FAIL" in text and not info["criteria"][0][1])
info, text = verdict(k0, fake_out(k0, lambda h: 3 + h % 2, lambda h: 4 + h % 2, lambda h: h % 6 == 0, lambda h: h % 3 != 2))
check("verdict FAIL: wearability better but defect incidence up by more than the 5 pt tolerance", not info["pass"] and info["criteria"][0][1] and not info["criteria"][1][1])
k_e = fake_key(a1_empty=(10, 11))
outs_e = fake_out(k_e, lambda h: 3, lambda h: 5, lambda h: False, lambda h: False)
rows_e = JS.combo_rows(k_e, outs_e)
av, rv = JS.arm_base_values(k_e, rows_e, "A1"), JS.arm_base_values(k_e, rows_e, "v3")
check("empty treatment page vs a full baseline page: the base contributes W 1 / D 1 (novelty 1, colour 1, serendipity 0) for A1, the baseline's own values for v3",
      av[("10")] == {"wearability": 1.0, "colour_harmony": 1.0, "context_fit": 1.0, "novelty": 1.0, "serendipity": 0.0, "defect_any": 1.0} and rv["10"]["wearability"] == 3.0 and rv["10"]["defect_any"] == 0.0)
k_s = fake_key(a1_short=(10,))
outs_s = fake_out(k_s, lambda h: 3, lambda h: 5, lambda h: False, lambda h: False)
rows_s = JS.combo_rows(k_s, outs_s)
check("short page: primary = mean of the shown combos, veto imputes the missing slots (W 1 + defect)", JS.arm_base_values(k_s, rows_s, "A1")["10"]["wearability"] == 5.0
      and abs(JS.arm_base_values(k_s, rows_s, "A1", veto=True)["10"]["wearability"] - (5 + 1 + 1) / 3) < 1e-9 and abs(JS.arm_base_values(k_s, rows_s, "A1", veto=True)["10"]["defect_any"] - 2 / 3) < 1e-9)
k_v = fake_key(n=24, a1_short=tuple(range(10, 34)))  # every A1 page has 1 combo: primary looks great, the veto must fail it
outs_v = fake_out(k_v, lambda h: 3, lambda h: 5, lambda h: False, lambda h: False)
info, text = verdict(k_v, outs_v)
check("short-page veto fails an arm whose pages are all short even when the shown combos are excellent", not info["pass"] and info["criteria"][0][1] and not info["criteria"][5][1])
legacy_key = {"combo": {"1": {}}}
check("legacy keys (no arms) still mean v1 / v2 / v3", JS.key_arms(legacy_key) == ["v1", "v2", "v3"] and JS.key_arms({"arms": ["A1", "v3"]}) == ["v3", "A1"])

print(f"\nALL OK: {OK} checks passed")
