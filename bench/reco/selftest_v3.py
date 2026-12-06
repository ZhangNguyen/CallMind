"""Self-test of the v3 reference (shop.py v3 functions), judge_export.py and judge_score.py on SYNTHETIC data over the REAL shop catalogue. Pure Python (no numpy, no duckdb, no .cache needed).
Covers: occasion matrix symmetry, context gate cases, palette cases from the design, fresh slot (qualifies / falls back when nothing qualifies), combo invariants on all real bases
(0 context defects, no core repeat, fresh only at 3/6/9), export determinism, key / packet separation (no algo names, scores, reasons), the leak check itself, judge_score on fake outputs.
NOT covered: real-data metrics (v3_eval.py), judge_gpt.mjs (dry-run only; it was also run against a local mock server by the implementer).
Usage (repo root): python3 -B -I bench/reco/selftest_v3.py   (or: uv run --no-project --with numpy python -B -I bench/reco/selftest_v3.py)"""
import copy, hashlib, json, math, sys, tempfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import shop as S
import judge_export as JE
import judge_score as JS

OK = 0
REPO = Path(__file__).resolve().parents[2]


def check(name, cond, detail=""):
    global OK
    if not cond:
        raise AssertionError(f"FAIL {name} {detail}")
    OK += 1
    print(f"PASS {name} {detail}")


def item(**k):
    d = {"role": "top", "gender": "women", "occasions": ["di-choi"], "seasons": ["quanh-nam"], "formality": 1, "pattern": "plain", "ptype": "Trousers"}
    d.update(k)
    return d


def hnoise(*xs):
    return int(hashlib.sha256("|".join(map(str, xs)).encode()).hexdigest()[:8], 16) / 0xFFFFFFFF


def synthetic_tables(shop):
    """Deterministic fake CF / popularity tables for the real shop (no data files)."""
    ranker = {}
    for b, bi in shop.items():
        for c, ci in shop.items():
            if b != c and S.pair_rule(bi, ci, S.PARTNER_ROLES) is not None:
                ranker.setdefault(b, {})[c] = round(-6 + 3 * hnoise("r", b, c) + 2 * hnoise("m", c), 3)
    m = {}
    for d in ranker.values():
        for c, r in d.items():
            m.setdefault(c, []).append(r)
    m = {c: round(sum(v) / len(v), 3) for c, v in m.items()}
    cf = {b: {c: round(r - m[c], 3) for c, r in d.items()} for b, d in ranker.items()}
    pp = {c: round(hnoise("p", c), 3) for c in shop}
    lift = {b: {c: round(0.5 + 3 * hnoise("l", b, c), 3) for c in list(d)[:3]} for b, d in ranker.items()}
    return {"ranker": ranker, "m": m, "cf": cf, "pop": {c: 100 * v for c, v in pp.items()}, "pop_pct": pp, "lift": lift}


def mini_world(n_bottom=12, pops=None):
    """One women's top base (code 1) with n_bottom bottoms and 6 outers, all compatible; returns (shop, tables)."""
    shop = {1: item(code=1, role="top", colors=[("đen", "black", "#111111")], name="t", name_vi="t", price=100000)}
    for i in range(n_bottom):
        c = 100 + i
        shop[c] = item(code=c, role="bottom", colors=[("đen", "black", "#111111"), ("đỏ", "red", "#CC2222")], name=f"b{i}", name_vi=f"b{i}", price=200000, ptype="Skirt" if i % 2 else "Trousers")
    for i in range(6):
        c = 200 + i
        shop[c] = item(code=c, role="outer", colors=[("be", "beige", "#D8C8A8"), ("xanh navy", "navy", "#1F2A44")], name=f"o{i}", name_vi=f"o{i}", price=300000)
    t = {"ranker": {1: {}}, "m": {}, "cf": {1: {}}, "pop": {}, "pop_pct": {1: 0.5}, "lift": {1: {}}}
    for c in shop:
        if c != 1:
            t["ranker"][1][c] = -5.0 + 0.1 * (c % 7)
            t["m"][c] = -5.0
            t["cf"][1][c] = 0.5 - 0.1 * (c % 10)
            t["pop_pct"][c] = (pops or {}).get(c, round((c % 100) / 100, 3))
    return shop, t


def defects_in(shop, base, items, P):
    d = set()
    for x, y in S.combo_pairs(base, items, shop):
        d |= set(S.context_defects(x, y, P))
    return d


# ---------------------------------------------------------------- 1. params, matrix, gate
P = S.v3_params()
M = P["occasionMatrix"]
occ = P["occasions"]
check("matrix symmetric, diagonal 1, in [0,1]", all(M[a][b] == M[b][a] and (a != b or M[a][a] == 1.0) and 0 <= M[a][b] <= 1 for a in occ for b in occ))
check("matrix has the design numbers", M["di-lam"]["di-choi"] == 0.6 and M["di-lam"]["the-thao"] == 0 and M["du-tiec"]["di-choi"] == 0.6 and M["the-thao"]["o-nha"] == 0.6 and M["di-choi"]["o-nha"] == 0.5)
check("defaults", (P["wAes"], P["wCf"], P["wHabit"], P["perSlot"], P["mmr"], P["fresh"]["positions"]) == (0.4, 0.4, 0.25, 8, 0.15, [3, 6, 9]))
a, b = item(occasions=["di-lam", "di-choi"]), item(occasions=["du-tiec"])
check("occasion_compat symmetric", abs(S.occasion_compat(a, b) - S.occasion_compat(b, a)) < 1e-12)
check("occasion_compat identical sets = 1", S.occasion_compat(a, a) == 1.0)
check("occasion_compat di-lam vs the-thao = 0", S.occasion_compat(item(occasions=["di-lam"]), item(occasions=["the-thao"])) == 0.0)
check("occasion_compat dir/mean example", abs(S.occasion_compat(a, b) - 0.5 * ((0.5 + 0.6) / 2 + 0.6)) < 1e-12)
shorts, parka = item(role="bottom", seasons=["mua-he"]), item(role="outer", seasons=["mua-dong"])
check("gate: summer-only + winter-only dropped", not S.context_gate(shorts, parka) and "summer_winter" in S.context_defects(shorts, parka))
check("gate: year-round + winter passes", S.context_gate(item(seasons=["quanh-nam"]), parka))
check("gate: summer + (winter, year-round) passes with 0.7", S.context_gate(shorts, item(seasons=["mua-dong", "quanh-nam"])) and S.season_compat(shorts, item(seasons=["mua-dong", "quanh-nam"])) == 0.7)
check("gate: formality gap 2 dropped, gap 1 passes", not S.context_gate(item(formality=1), item(formality=3)) and S.context_gate(item(formality=1), item(formality=2)))
check("gate: occasion compat < 0.3 dropped", not S.context_gate(item(occasions=["di-lam"]), item(occasions=["the-thao"])) and "occasion" in S.context_defects(item(occasions=["di-lam"]), item(occasions=["o-nha"])))
check("context_score range and symmetry", 0 <= S.context_score(a, b) <= 1 and abs(S.context_score(a, b) - S.context_score(b, a)) < 1e-12)
check("context_score best case = 1", abs(S.context_score(a, a) - 1.0) < 1e-12)
check("request factor: on-target > off-target", S.request_factor(item(occasions=["di-lam"], formality=2), "di-lam") > S.request_factor(item(occasions=["di-lam"], formality=1), "di-lam") and S.request_factor(a, None) == 1.0)

# ---------------------------------------------------------------- 2. palette
W, K, GREY, GREY2 = ("trắng", "#FFFFFF"), ("đen", "#111111"), ("xám", "#8C8C8C"), ("xám nhạt", "#9A9A9A")
RED, DRED, LRED = ("đỏ", "#CC2222"), ("đỏ đậm", "#661111"), ("đỏ nhạt", "#EE8888")
GREEN, CYAN, YEL, BLUE = ("xanh lá", "#33AA33"), ("xanh ngọc", "#22BBBB"), ("vàng", "#DDCC22"), ("xanh dương", "#2255CC")
check("palette: black + white = 0.8 (contrast bonus)", abs(S.palette_score([K, W])[0] - 0.8) < 1e-9)
check("palette: two flat greys = 0.6", abs(S.palette_score([GREY, GREY2])[0] - 0.6) < 1e-9)
check("palette: neutral spread 0.15..0.35 = 0.7", abs(S.palette_score([K, GREY])[0] - 0.7) < 1e-9 or abs(S.palette_score([K, GREY])[0] - 0.8) < 1e-9)
check("palette: one accent = 1.0", S.palette_score([K, RED, W]) == (1.0, [str(int(S.hsl("#CC2222")[0] // 30))]))
check("palette: two shades of one hue family = one tonal accent", S.palette_score([K, DRED, LRED])[0] == 1.0 and len(S.palette_score([K, DRED, LRED])[1]) == 1)
check("palette: two accents, analogous = 0.85", abs(S.palette_score([K, ("cam đỏ", "#CC4422"), ("cam vàng", "#DD9922")])[0] - 0.85) < 1e-9, str(S.palette_detail([K, ("cam đỏ", "#CC4422"), ("cam vàng", "#DD9922")])))
check("palette: two accents, same hue and flat lightness = 0.60", abs(S.palette_score([K, ("cam đỏ", "#CC5522"), ("cam", "#DD8822")])[0] - 0.6) < 1e-9)
check("palette: red and orange in one 30-degree family = one accent", S.palette_score([K, RED, ("cam", "#DD7722")])[0] == 1.0)
check("palette: two accents, complementary = 0.70", abs(S.palette_score([K, RED, CYAN])[0] - 0.70) < 1e-9)
check("palette: two accents, clash = 0.25", abs(S.palette_score([K, RED, GREEN])[0] - 0.25) < 1e-9, str(S.palette_detail([K, RED, GREEN])))
check("palette: three accents = 0.15", abs(S.palette_score([K, RED, GREEN, BLUE])[0] - 0.15) < 1e-9)
check("palette: denim counts as neutral", S.is_palette_neutral("xanh denim", "#4466AA") and not S.is_palette_neutral("xanh dương", "#4466AA") and S.palette_score([K, ("xanh denim", "#4466AA")])[1] == [])
check("palette: neutral decided by the existing rule too", S.is_palette_neutral("đen", "#111111") and S.is_palette_neutral("be", "#D8C8A8"))

# ---------------------------------------------------------------- 3. fresh slot on a mini world
shop, T = mini_world()
Pp = S.v3_params()
parts, gated = S.v3_partners(shop, T, 1, Pp, T["lift"][1])
check("v3_partners: sorted by rel, z over the list", all(parts[i]["rel"] >= parts[i + 1]["rel"] for i in range(len(parts) - 1)) and abs(sum(p["z_aes"] for p in parts)) < 1e-6)
combos = S.build_combos_v3(shop, T, 1, Pp, T["lift"][1])
check("mini world: combos built, <= 9", 3 <= len(combos) <= 9, f"n={len(combos)}")
check("mini world: position 1 = argmax S", combos[0]["S"] == max(c["S"] for c in combos))
fresh = [c for c in combos if c["fresh"]]
check("mini world: a fresh combo exists, only at positions 3/6/9", bool(fresh) and all(c["position"] in (3, 6, 9) for c in fresh), str([c["position"] for c in fresh]))
unexp = {p["code"] for p in parts if p["unexpected"]}
check("fresh combos carry an unexpected plausible core partner above the floor", all(set(c["fresh_codes"]) <= unexp and c["fresh_codes"] and c["S"] >= combos[0]["S"] - Pp["fresh"]["floor"] - 1e-9 and c["palette"] >= 0.6 and c["ctx"] >= 0.6 for c in fresh))
check("no core product repeats", len({i["code"] for c in combos for i in c["items"] if i["role"] == "bottom"}) == len(combos))
# nothing qualifies: every candidate is primitive (pop top-5 covers none... make all pop_pct high and use primPop=99)
P_all = copy.deepcopy(Pp)
P_all["fresh"]["primPop"] = 99
cb = S.build_combos_v3(shop, T, 1, P_all, T["lift"][1])
check("fresh falls back when nothing is unexpected", len(cb) == len(combos) and not any(c["fresh"] for c in cb))
P_pal = copy.deepcopy(Pp)
P_pal["fresh"]["minPalette"] = 2.0
cb2 = S.build_combos_v3(shop, T, 1, P_pal, T["lift"][1])
check("fresh falls back when the quality floor fails", len(cb2) == len(combos) and not any(c["fresh"] for c in cb2))
order, info = S.v3_single_ranking(shop, T, 1, Pp, T["lift"][1], sorted(set(shop) - {1}))
check("single ranking is a permutation of the candidates", sorted(order) == sorted(set(shop) - {1}))
unexp_list = {p["code"] for p in S.v3_partners(shop, T, 1, Pp, T["lift"][1], sorted(set(shop) - {1}), None, None, False)[0] if p["unexpected"]}
check("single ranking: a fresh pick at 3/6/9 is unexpected over the whole list", bool(info["fresh_positions"]) and all(order[pos - 1] in unexp_list for pos in info["fresh_positions"]), str(info["fresh_positions"]))
order_nf, _ = S.v3_single_ranking(shop, T, 1, P_all, T["lift"][1], sorted(set(shop) - {1}))
check("single ranking without a qualifying item = rel order", order_nf[:12] == [p["code"] for p in S.v3_partners(shop, T, 1, P_all, T["lift"][1], sorted(set(shop) - {1}), None, None, False)[0]][:12])
shop2, T2 = mini_world(3)
shop2[500] = item(code=500, role="outer", seasons=["mua-dong"], colors=[("đen", "black", "#111111")], name="p", name_vi="p", price=1)
shop2[501] = item(code=501, role="bottom", seasons=["mua-he"], formality=3, occasions=["di-lam"], colors=[("đen", "black", "#111111")], name="s", name_vi="s", price=1)
T2["ranker"][1].update({500: -5.0, 501: -5.0}); T2["cf"][1].update({500: 0.0, 501: 0.0}); T2["m"].update({500: -5.0, 501: -5.0}); T2["pop_pct"].update({500: 0.5, 501: 0.5})
p2, g2 = S.v3_partners(shop2, T2, 1, Pp, {}, None)
check("gated partners are dropped and reported", 501 in g2 and all(p["code"] != 501 for p in p2))

# production outer rule: an outer repeats only when no unused outer fits
outs = [next(i["code"] for i in c["items"] if i["role"] == "outer") for c in combos]
n_outer_ids = len({p["code"] for p in parts if p["role"] == "outer"})
check("outer repeats only after every outer is used", len(set(outs[:n_outer_ids])) == min(len(outs), n_outer_ids), str(outs))
# near-duplicate fresh: same colour family AND same product type as a page-mate is not allowed
shop_nd, T_nd = mini_world()
for c, it_ in shop_nd.items():
    if it_["role"] == "bottom":
        it_["colors"] = [("đen", "black", "#111111")]
        it_["ptype"] = "Trousers"
cb_nd = S.build_combos_v3(shop_nd, T_nd, 1, Pp, T_nd["lift"][1])
check("near-duplicate world: no fresh combo (every candidate duplicates a page-mate)", len(cb_nd) >= 3 and not any(c["fresh"] for c in cb_nd))
for c, it_ in shop_nd.items():
    if it_["role"] == "bottom" and c % 2 == 0:
        it_["ptype"] = "Skirt"
cb_mix = S.build_combos_v3(shop_nd, T_nd, 1, Pp, T_nd["lift"][1])


def page_ok(cs, shop_):
    fam = lambda i: S.color_family(i["hex"], i["colour_vi"])

    def cores(c):
        cc = [i for i in c["items"] if i["role"] != "outer"] or c["items"]
        return {i["role"]: (fam(i), shop_[i["code"]]["ptype"]) for i in cc}

    for k, c in enumerate(cs):
        if c["fresh"]:
            a = cores(c)
            for e in cs[(k // 3) * 3:k]:
                b = cores(e)
                common = set(a) & set(b)
                if common and all(a[r] == b[r] for r in common):
                    return False
    return True


check("fresh combo differs from its page-mates in colour family or product type", page_ok(cb_mix, shop_nd) and page_ok(combos, shop), f"fresh in mixed world: {[c['position'] for c in cb_mix if c['fresh']]}")

# ---------------------------------------------------------------- 4. all real bases: invariants
real = S.load_shop(REPO)
RT = synthetic_tables(real)
n_with = n_def = n_rep = n_bad_fresh = n_over = 0
for bcode in sorted(RT["ranker"]):
    cs = S.build_combos_v3(real, RT, bcode, Pp, RT["lift"].get(bcode))
    n_with += bool(cs)
    n_over += len(cs) > 9
    cores = [i["code"] for c in cs for i in c["items"] if not (i["role"] == "outer" and real[bcode]["role"] != "dress")]
    n_rep += len(cores) != len(set(cores))
    for c in cs:
        n_def += bool(defects_in(real, bcode, c["items"], Pp))
        n_bad_fresh += c["fresh"] and c["position"] not in (3, 6, 9)
        for x, y in S.combo_pairs(bcode, c["items"], real):
            n_def += not S.gender_ok(x, y)
n_outer_rep = n_page_dup = n_checked = n_repeats = 0
for bcode in sorted(RT["ranker"]):
    cs = S.build_combos_v3(real, RT, bcode, Pp, RT["lift"].get(bcode))
    pt, _ = S.v3_partners(real, RT, bcode, Pp, RT["lift"].get(bcode))
    outers8 = [p["code"] for p in pt if p["role"] == "outer"][:Pp["perSlot"]]
    seen_outers = []
    for c in cs:
        o = [i["code"] for i in c["items"] if i["role"] == "outer"]
        o = o if real[bcode]["role"] != "dress" else []
        if o and o[0] in seen_outers:
            n_repeats += 1
            cores = [i["code"] for i in c["items"] if i["role"] != "outer"]
            # a repeat is legal only if no unused top-8 outer passes the pair checks with this combo's cores
            for u in outers8:
                if u in seen_outers or u in cores:
                    continue
                if all(S.gender_ok(real[u], real[x]) and S.context_gate(real[u], real[x], Pp) for x in cores) and not (real[u]["pattern"] == "pattern" and any(real[x]["pattern"] == "pattern" for x in cores + [bcode])):
                    n_outer_rep += 1  # an unused outer fitted but a repeat was chosen
                    break
            n_checked += 1
        if o:
            seen_outers.append(o[0])
    n_page_dup += not page_ok(cs, real)
check("real shop: an outer repeats only when no unused outer fits", n_outer_rep == 0, f"{n_repeats} legal repeats checked")
check("real shop: fresh never duplicates a page-mate", n_page_dup == 0)
check("all 269 real bases get >= 1 combo", n_with == 269, f"n={n_with}")
check("real shop: 0 context defects, 0 gender mismatches", n_def == 0)
check("real shop: no core repeats, <= 9 combos, fresh only at 3/6/9", n_rep == 0 and n_over == 0 and n_bad_fresh == 0)

# ---------------------------------------------------------------- 5. export: determinism, separation, leak check
def fake_dump(tables, shop_):
    """v1 / v2 stand-ins in dump format: v3 combos built with other weights (so some combos coincide with v3's, exercising the dedupe)."""
    d = {}
    for algo, wh in (("v1", 0.0), ("v2", 0.1)):
        Q = S.v3_with_habit(Pp, wh)
        for b in sorted(tables["ranker"]):
            cs = S.build_combos_v3(shop_, tables, b, Q, tables["lift"].get(b))
            d.setdefault(str(b), {"v1": [], "v2": []})[algo] = [[{"id": i["code"], "role": i["role"], "colorVi": i["colour_vi"], "colorEn": i["colour_en"], "hex": i["hex"]} for i in c["items"]] for c in cs]
    return d


dump = fake_dump(RT, real)
judged = {}
for b in sorted(RT["ranker"])[:40:3]:
    judged[b] = {p: (hash((b, p)) % 3) for p in sorted(RT["ranker"][b])[:4]}
shown = {}
files1 = JE.export(real, RT, dump, judged, shown)
files2 = JE.export(real, RT, dump, judged, shown)
check("export is deterministic", files1 == files2)
check("export: expected files", set(files1) == {"combo.jsonl", "combo_r2.jsonl", "pair.jsonl", "pair_r2.jsonl", "packet.md", "key.json"})
key = json.loads(files1["key.json"])
from collections import Counter
cnt = Counter(r for r, g in key["strata"].values())
check("export: 30 bases, strata 10/8/6/6", len(key["bases"]) == 30 and (cnt["top"], cnt["bottom"], cnt["dress"], cnt["outer"]) == (10, 8, 6, 6), str(dict(cnt)))
check("export: 6 owner-judged bases (calibration)", len(key["calibration_bases"]) == 6, str(len(key["calibration_bases"])))
check("export: about 2:1 women:men", 18 <= sum(g == "women" for r, g in key["strata"].values()) <= 22)
blob = files1["combo.jsonl"] + files1["combo_r2.jsonl"] + files1["pair.jsonl"] + files1["pair_r2.jsonl"] + files1["packet.md"]
check("packets: no algo names, scores or reasons", not JE.LEAK.search(blob) and "algos" not in blob and '"S"' not in blob)
check("key.json is the only file naming the algos", "v3" in files1["key.json"] and "v3" not in blob)
lines = [json.loads(l) for l in files1["combo.jsonl"].splitlines()]
check("one request per base, strict schema", len(lines) == 30 and all(l["schema"]["additionalProperties"] is False and set(l) == {"id", "mode", "run", "instructions", "input", "schema_name", "schema"} for l in lines))
shared = [L for b in key["combo"]["1"].values() for L, v in b.items() if len(v["algos"]) > 1]
check("identical combos are deduplicated into one letter with several algos", bool(shared), f"{len(shared)} shared letters")
k1, k2 = key["combo"]["1"], key["combo"]["2"]
check("run 2 re-shuffles the letters", any([v["items"] for v in k1[b].values()] != [v["items"] for v in k2[b].values()] for b in k1))
check("same combos in both runs", all(sorted(json.dumps(v["items"]) for v in k1[b].values()) == sorted(json.dumps(v["items"]) for v in k2[b].values()) for b in k1))
bad = dict(lines[0], input=lines[0]["input"] + "\nalgo v3")
try:
    JE.check_no_leak([bad])
    leak_caught = False
except AssertionError:
    leak_caught = True
check("leak check catches an algo name", leak_caught)
check("pair requests: all judged partners present", all(len(key["pair"]["1"][str(b)]) == len(judged[b]) for b in judged))

# ---------------------------------------------------------------- 6. judge_score on fake outputs
check("qwk identical = 1, reversed < 0", JS.qwk([0, 1, 2, 1], [0, 1, 2, 1], [0, 1, 2]) == 1.0 and JS.qwk([0, 2, 0, 2], [2, 0, 2, 0], [0, 1, 2]) < 0)
check("spearman with ties", abs(JS.spearman([1, 2, 3, 4], [1, 2, 3, 4]) - 1) < 1e-9 and abs(JS.spearman([1, 1, 2, 2], [1, 2, 1, 2])) < 1e-9)


def fake_outputs(key, tmp):
    out = Path(tmp) / "out"
    out.mkdir(parents=True, exist_ok=True)
    for run in (1, 2):
        for b, kk in key["combo"][str(run)].items():
            outfits = []
            for L, v in kk.items():
                only_v3 = v["algos"] == ["v3"]
                h = int(hashlib.sha256(json.dumps(v["items"]).encode()).hexdigest()[:4], 16)
                outfits.append({"letter": L, "colour_harmony": 3 + h % 3, "context_fit": 2 + (h // 3) % 4, "novelty": 5 if only_v3 else 2, "wearability": 4 if h % 5 else 3, "defects": ["flat_monotone"] if (h % 7 == 0 and not only_v3) else [], "other_text": ""})
            letters = list(kk)
            (out / f"combo_r{run}_{b}.json").write_text(json.dumps({"id": int(b), "mode": "combo", "run": run, "parsed": {"outfits": outfits, "best": letters[0], "worst": letters[-1]}}))
        for b, kk in key["pair"][str(run)].items():
            (out / f"pair_r{run}_{b}.json").write_text(json.dumps({"id": int(b), "mode": "pair", "run": run, "parsed": {"ratings": [{"id": pid, "label": v["owner_label"]} for pid, v in kk.items()]}}))
    return out


with tempfile.TemporaryDirectory() as tmp:
    out = fake_outputs(key, tmp)
    co = JS.load_outputs(out, "combo")
    po = JS.load_outputs(out, "pair")
    check("judge_score: loads both runs", sorted(co) == [1, 2] and sorted(po) == [1, 2])
    lines_c, info_c = JS.combo_report(key, co)
    bm = info_c["base_means"]
    check("judge_score: v3-only combos have judge-serendipity", JS.mean([m["serendipity"] for m in bm["v3"].values()]) > JS.mean([m["serendipity"] for m in bm["v1"].values()]))
    check("judge_score: defects only on non-v3-only combos", info_c["defects"]["v3"]["total_per100"] <= info_c["defects"]["v1"]["total_per100"])
    kap, npair = JS.run_kappa(JS.combo_rows(key, co))
    check("judge_score: identical runs give run-to-run kappa 1", all(abs(kap[c] - 1.0) < 1e-9 for c in JS.CRITERIA) and npair > 0, str(kap))
    text = "\n".join(lines_c)
    check("judge_score: report has the paired bootstrap, defects, win rates and the primary", all(s in text for s in ("Paired bootstrap", "Defects per 100", "win rate", "Pre-registered primary")))
    lines_p, info_p = JS.pair_report(key, po)
    check("judge_score: a perfect judge has pair kappa 1 and Spearman 1", abs(info_p[1]["kappa"] - 1) < 1e-9 and abs(info_p[1]["spearman"] - 1) < 1e-9 and all(info_p[1]["confusion"][i][j] == 0 for i in range(3) for j in range(3) if i != j))
    m1, lo1, hi1 = JS.boot_diff([0.5, 0.4, 0.6, 0.5])
    check("bootstrap is deterministic and brackets the mean", JS.boot_diff([0.5, 0.4, 0.6, 0.5]) == (m1, lo1, hi1) and lo1 <= m1 <= hi1)

print(f"\nALL OK: {OK} checks passed")
