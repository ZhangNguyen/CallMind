"""Offline evaluation of A1 (round 4: v3 + warmth gates + gap-0-first fill) against v3. Pure numpy, no duckdb. Reuses v3_eval.py's scorers and combo metrics.
 * Regression guard (fold S, level L2, TEST split, single-partner ranking with the A1 gates in shop.v3_single_ranking): HR@3 of A1 must stay >= 0.455 (a1_decisions.md decision 2); v3's HR@3 is reported next to it. NOT a confirmation.
 * Combo metrics over ALL 269 bases for v3 and A1 (full builder, warm mode, no request occasion / season): G4 asserts (A1 = 0 gate violations, 0 outer w >= 2 + w0 piece, 0 heavy partner outers, 0 empty pages),
   season-pair defects per 100 combos (the A1 gates applied as a COUNTER to both arms, base-outer exception included), formality gap-1 share, bare-core rate, page fill, palette, distinct partners, outer repetition, overlap of the two page 1s.
Outputs: .cache/reco/a1_eval.md and .cache/reco/results/a1_eval.json.
Usage (repo root): uv run --no-project --with numpy python -B -I bench/reco/a1_eval.py [--cache DIR] [--max-queries N]   (python3 -B -I works when numpy is installed)"""
import argparse, json, sys, time
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")  # -I ignores PYTHONIOENCODING; Windows console would be cp1252
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import common as C
import shop as S
import v3_eval as E
from run_baselines import verify

HR3_GUARD = 0.455


def pair_defect_flags(shop, b, combo_items, A):
    """Flags of one outfit under the A1 gates (used as a counter for both arms): warm_summer / warmth / layer (G3 b-d), heavy partner outer (G2), any."""
    d = set()
    for x, y in S.combo_pairs(b, combo_items, shop):
        d |= set(S.warmth_defects(x, y, A, b))
    heavy = any(i["role"] == "outer" and S.item_warmth(shop[i["code"]], A) >= 3 for i in combo_items)
    outer_w0 = any((x["role"] == "outer" and S.item_warmth(x, A) >= 2 and S.item_warmth(y, A) == 0) or (y["role"] == "outer" and S.item_warmth(y, A) >= 2 and S.item_warmth(x, A) == 0) for x, y in S.combo_pairs(b, combo_items, shop))
    return {"warm_summer": "warm_summer" in d, "warmth": "warmth" in d, "layer": "layer" in d, "heavy_outer": heavy, "outer_w0": outer_w0, "any": bool(d) or heavy}


def arm_stats(shop, pages, A, bases):
    """pages: {base: [combo dicts with items, gap]} -> metrics for page 1 (first 3) and pages 1-3 (all)."""
    out = {}
    for label, n in (("page1", 3), ("pages1_3", 9)):
        tot = {"combos": 0, "gap1": 0, "bare": 0, "tb": 0, "warm_summer": 0, "warmth": 0, "layer": 0, "heavy_outer": 0, "outer_w0": 0, "any": 0, "short": 0, "empty": 0}
        for b in bases:
            cs = pages[b][:n]
            tot["empty"] += not cs
            tot["short"] += len(cs) < n if label == "page1" else 0
            for c in cs:
                tot["combos"] += 1
                tot["gap1"] += c["gap"] >= 1
                if shop[b]["role"] in ("top", "bottom"):
                    tot["tb"] += 1
                    tot["bare"] += not any(i["role"] == "outer" for i in c["items"])
                f = pair_defect_flags(shop, b, c["items"], A)
                for k in ("warm_summer", "warmth", "layer", "heavy_outer", "outer_w0", "any"):
                    tot[k] += f[k]
        N = max(1, tot["combos"])
        out[label] = {**tot, "mean_size": tot["combos"] / len(bases), "gap1_share": tot["gap1"] / N, "bare_rate": tot["bare"] / max(1, tot["tb"]),
                      **{f"{k}_per100": 100 * tot[k] / N for k in ("warm_summer", "warmth", "layer", "heavy_outer", "outer_w0", "any")}}
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", default=None)
    ap.add_argument("--max-queries", type=int, default=None, help="smoke test only")
    a = ap.parse_args()
    t0 = time.time()
    repo, cfg, cache = C.repo_root(), C.load_config(), C.cache_dir(a.cache)
    V3, A1 = S.v3_params(), S.a1_params()
    man = verify(cache, E.CFG_FOLD)
    shop, T = S.load_shop(repo), S.v3_tables(repo, cache)
    split = C.load_split(cache, E.CFG_FOLD, "L2", "test", cfg, a.max_queries)
    prim = E.prim_per_query(split, T, V3)
    single = {}
    for name, P in (("v3", V3), ("A1", A1)):
        t1 = time.time()
        single[name] = E.evaluate_scorer(split, E.V3Scorer(shop, T, P, name=name), prim, cfg)
        single[name]["seconds"] = time.time() - t1
        print(f"{name}: HR@3 {single[name]['hr3']['mean']:.4f} ({single[name]['seconds']:.0f}s)", flush=True)
    bases = sorted(T["ranker"])
    pages, ms = {}, {}
    for name, P in (("v3", V3), ("A1", A1)):
        t1 = time.time()
        pages[name] = {b: S.build_combos_v3(shop, T, b, P, T["lift"].get(b)) for b in bases}
        ms[name] = 1000 * (time.time() - t1) / len(bases)
    stats = {n: arm_stats(shop, pages[n], A1, bases) for n in pages}
    cm = {n: E.combo_metrics(n, {b: [c["items"] for c in pages[n][b]] for b in bases}, shop, T, V3, {b: [c["fresh"] for c in pages[n][b]] for b in bases}) for n in pages}
    # G4: hard asserts on A1
    g4 = stats["A1"]["pages1_3"]
    assert g4["any"] == 0 and g4["outer_w0"] == 0 and g4["heavy_outer"] == 0, f"G4 violated: {g4}"
    assert g4["empty"] == 0 and stats["A1"]["page1"]["empty"] == 0, "A1 produced an empty page"
    ident = sum(1 for b in bases if {json.dumps(sorted((i["code"], i["hex"]) for i in c["items"])) for c in pages["v3"][b][:3]} == {json.dumps(sorted((i["code"], i["hex"]) for i in c["items"])) for c in pages["A1"][b][:3]} )
    jac = []
    for b in bases:
        s3 = {json.dumps(sorted((i["code"], i["hex"]) for i in c["items"])) for c in pages["v3"][b][:3]}
        s1 = {json.dumps(sorted((i["code"], i["hex"]) for i in c["items"])) for c in pages["A1"][b][:3]}
        jac.append(len(s3 & s1) / max(1, len(s3 | s1)))
    h3 = single["A1"]["hr3"]["mean"]
    guard_ok = h3 >= HR3_GUARD
    L = ["# A1 evaluation (offline regression guard + combo metrics, v3 vs A1)", "",
         "A1 = v3 + warmth field + warmth / layering gates + formality gap-0-first fill (bench/reco/a1_params.json). The guard is a regression check, NOT a confirmation; the confirmatory test is the blind judge holdout (judge_export.py --arms v3,A1).", "",
         "## Fold S, level L2, TEST: single-partner ranking (A1 gates G2 / G3 applied)", "", "| model | HR@3 | HR@10 | NDCG@10 | MRR | coverage@3 | unexpected@3 | serendipitous HR@3 |", "|---|---|---|---|---|---|---|---|"]
    for n in ("v3", "A1"):
        r = single[n]
        L.append(f"| {n} | {E.ci(r['hr3'])} | {E.ci(r['hr10'])} | {E.ci(r['ndcg10'])} | {E.ci(r['mrr'])} | {r['cov3']} | {E.ci(r['unexpected3'])} | {E.ci(r['sere_hr3'])} |")
    L += ["", f"Guard: A1 HR@3 {h3:.4f} vs the floor {HR3_GUARD} -> **{'OK' if guard_ok else 'FAIL'}** (v3 {single['v3']['hr3']['mean']:.4f}).", "",
          f"## Combos over all {len(bases)} bases (full builder, warm mode, no request occasion / season)", "",
          "Season-pair defects are the A1 gates used as a COUNTER on both arms (warm_summer: outer w >= 2 next to a w0 piece; warmth: |dw| >= 3, or 2 without the base-outer exception; layer: a jacket / hoodie / overshirt top next to an outer; heavy outer: a w3 partner outer).", ""]
    for label, title in (("page1", "Page 1 (first 3 combos per base)"), ("pages1_3", "Pages 1-3 (up to 9 combos per base)")):
        L += [f"### {title}", "", "| metric | v3 | A1 |", "|---|---|---|"]
        def row(lbl, f):
            L.append(f"| {lbl} | {f('v3')} | {f('A1')} |")
        pc = lambda x: f"{100 * x:.1f}%"
        st = lambda n: stats[n][label]
        row("combos", lambda n: str(st(n)["combos"]))
        row("mean combos per base (page fill)", lambda n: f"{st(n)['mean_size']:.2f}")
        if label == "page1":
            row("bases with a short page (< 3)", lambda n: str(st(n)["short"]))
        row("bases with an empty page", lambda n: str(st(n)["empty"]))
        row("season-pair defects: any (per 100 combos)", lambda n: f"{st(n)['any_per100']:.1f}")
        row("  warm_summer (outer w>=2 + w0 piece)", lambda n: f"{st(n)['warm_summer_per100']:.1f}")
        row("  warmth gap", lambda n: f"{st(n)['warmth_per100']:.1f}")
        row("  layer (jacket / hoodie top + outer)", lambda n: f"{st(n)['layer_per100']:.1f}")
        row("  heavy partner outer (w3)", lambda n: f"{st(n)['heavy_outer_per100']:.1f}")
        row("formality gap-1 share of combos", lambda n: pc(st(n)["gap1_share"]))
        row("bare-core rate (top / bottom-base combos without an outer)", lambda n: f"{pc(st(n)['bare_rate'])} ({st(n)['bare']}/{st(n)['tb']})")
        m = lambda n: cm[n][label]
        row("mean palette score", lambda n: f"{m(n)['mean_palette']:.3f}")
        row("clash rate / flat monotone", lambda n: f"{pc(m(n)['clash_rate'])} / {pc(m(n)['flat_rate'])}")
        row("v3 context defect (gate level)", lambda n: pc(m(n)["defect_any"]))
        row("distinct core colour families per base page", lambda n: f"{m(n)['core_colour_families_per_page']:.2f}")
        row("outer repetition (repeats / outers, same base)", lambda n: pc(m(n)["outer_repeat_rate"]))
        row("most frequent outer: share of all combos", lambda n: pc(m(n)["top_outer_share"]))
        row("distinct partner products", lambda n: str(m(n)["distinct_partners"]))
        row("top-5 products' share of partner slots", lambda n: pc(m(n)["top5_partner_slot_share"]))
        row("mean partner popularity percentile", lambda n: f"{m(n)['mean_partner_pop_pct']:.3f}")
        row("fresh-flagged combos", lambda n: pc(m(n)["fresh_share"]))
        L.append("")
    L += [f"Page-1 overlap v3 vs A1: {ident} of {len(bases)} bases have the identical page-1 set; mean Jaccard {sum(jac) / len(jac):.3f}.", "",
          "G4 asserts on A1 (all 9 slots, all bases): 0 gate violations, 0 outer w >= 2 + w0 piece, 0 heavy partner outers, 0 empty pages: PASSED.", "",
          f"Runtime: v3 {ms['v3']:.1f} ms/base, A1 {ms['A1']:.1f} ms/base (builder only); total {time.time() - t0:.0f} s.", ""]
    (cache / "a1_eval.md").write_text("\n".join(L) + "\n", encoding="utf-8")
    (cache / "results").mkdir(parents=True, exist_ok=True)
    (cache / "results" / "a1_eval.json").write_text(json.dumps({"fold": E.CFG_FOLD, "n": split.nq, "queries_sha256": man["files"]["L2_test_queries.csv"]["sha256"], "single": single, "stats": stats, "combo_metrics": cm,
                                                                 "hr3_guard": {"floor": HR3_GUARD, "a1": h3, "ok": guard_ok}, "identical_page1_bases": ident, "mean_jaccard": sum(jac) / len(jac), "ms_per_base": ms}, indent=1, default=float) + "\n", encoding="utf-8")
    print("\n".join(L))
    print(f"\nwritten: a1_eval.md, results/a1_eval.json ({time.time() - t0:.0f}s)")
    if not guard_ok:
        print("WARNING: A1 HR@3 below the guard", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
