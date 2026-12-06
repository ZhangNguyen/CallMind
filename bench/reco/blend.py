# NOTE: runtime v2 (worker/db/outfit.ts) dropped the lambda/popularity term by owner decision 2026-12-04; this grid is the record of the experiment.
"""
v2 outfit recommender: a blend of the learned ranker, the production rule score and a popularity penalty, evaluated against v1 (= production) on level L2.
    score(base, c) = alpha * z(ranker) + (1 - alpha) * z(production) - lambda * z(log1p(popularity)),   z = standardised (mean 0, population std 1) inside the query's candidate list.
Candidate list of a query = the shop products with a complementary role + same gender (common.Group) minus the pairs the production hard rules drop (pattern clash...); dropped pairs rank last.
ranker = the logistic ranker (--ranker lgbm for LightGBM) of that fold, scored on the WHOLE candidate list (at runtime every passing pair has a ranker score; the offline two-stage
stage-1 filter is not applied, L2 pools are small). production = features' production_score (== shop.py). popularity = log1p of the pool-window sales (feature log_pop).
Usage (repo root; the controller runs it AFTER run_models.py): uv run --no-project --with numpy --with lightgbm python -B -I bench/reco/blend.py [--ranker logreg|lgbm] [--folds S,W] [--select-fold S] [--cache DIR] [--max-queries N]
Selection (no peeking at test): among configs whose offline L2 HitRate@3 on the fold-S VALID split is >= the popularity baseline's valid HitRate@3, pick the one with the best human NDCG@3 on the
owner's judged pairs (judgments.json + pool.json, fold-S test-cutoff features, like run_models.py --human). Honest estimate = leave-one-base-out (LOBO) over the judged bases. Test metrics are
computed for ALL configs (descriptive grid) but never used for the choice; the chosen config's TEST result is written in the baseline result format.
Outputs: .cache/reco/results/v2_blend_<fold>_L2.json, .cache/reco/v2_blend.md, .cache/reco/v2_blend_grid.json, .cache/reco/v2_blend_choice.json (read by export_v2.py).
Caveat: the ranker is trained on the VALID queries of its fold, so valid HitRate@3 is in-sample for the ranker (only used for the feasibility constraint). 18 judged bases / one rater: noisy."""
import argparse, json, sys, time
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import numpy as np
import common as C
import features as Fe
import models as Mo
import metrics as M
import baselines as B
import run_models as Rm

ALPHAS = [i / 10 for i in range(11)]
LAMBDAS = [0.0, 0.1, 0.2, 0.3, 0.5]
EPS, NEG = 1e-9, -1e9
CONFIGS = [(a, l) for a in ALPHAS for l in LAMBDAS]


def zmask(x, ok):
    """Row-wise z-score over the entries where ok is True (population std); 0 outside ok and for a constant row. Same definition as worker/db/outfit.ts zscores()."""
    x, ok = np.asarray(x, dtype=np.float64), np.asarray(ok, dtype=bool)
    n = np.maximum(ok.sum(axis=-1, keepdims=True), 1)
    mu = np.where(ok, x, 0.0).sum(axis=-1, keepdims=True) / n
    d = np.where(ok, x - mu, 0.0)
    sd = np.sqrt((d * d).sum(axis=-1, keepdims=True) / n)
    return np.where(sd > EPS, d / np.maximum(sd, EPS), 0.0)


def blend_z(zr, zp, zpop, alpha, lam):
    return alpha * zr + (1.0 - alpha) * zp - lam * zpop


def make_predictor(cache, fold, kind):
    md = Mo.model_dir(cache, fold, "L2")
    p = md / ("logreg.json" if kind == "logreg" else "lgbm.txt")
    if not p.exists():
        raise SystemExit(f"{p} missing: run train_ranker.py first")
    return Mo.LogReg.load(p) if kind == "logreg" else Mo.LGBMPredictor(p)


class BlendInputs:
    """Standardised components for every query of a split, stored per group as (n_queries_of_group, n_candidates) arrays; `rowof[query index]` = row inside its group."""
    def __init__(self, ctx, predictor, chunk=128):
        sp, F = ctx.split, ctx.fidx
        self.split, self.rowof, self.data = sp, np.full(sp.nq, -1, dtype=np.int64), {}
        for g in sp.groups:
            if g.nc == 0:
                continue
            nq = len(g.qidx)
            d = {k: np.zeros((nq, g.nc)) for k in ("zr", "zp", "zpop")}
            d["ok"] = np.zeros((nq, g.nc), dtype=bool)
            for s in range(0, nq, chunk):
                qi = g.qidx[s:s + chunk]
                T = ctx.tensor(g, qi)
                X = np.ascontiguousarray(T.reshape(T.shape[0], -1).T)  # rows: query-major, candidate-minor
                r = np.asarray(predictor.predict(X), dtype=np.float64).reshape(len(qi), g.nc)
                ok = T[F["rule_dropped"]] == 0
                d["ok"][s:s + len(qi)] = ok
                d["zr"][s:s + len(qi)] = zmask(r, ok)
                d["zp"][s:s + len(qi)] = zmask(T[F["production_score"]], ok)
                d["zpop"][s:s + len(qi)] = zmask(T[F["log_pop"]], ok)
            self.data[g.key] = d
            self.rowof[g.qidx] = np.arange(nq)


class BlendScorer:
    """Scorer interface of baselines.py / models.py (common.evaluate runs it)."""
    def __init__(self, inputs, alpha, lam, name="v2_blend"):
        self.inp, self.alpha, self.lam, self.name = inputs, float(alpha), float(lam), name
    def score(self, split, g, qidx):
        d, r = self.inp.data[g.key], self.inp.rowof[qidx]
        return np.where(d["ok"][r], blend_z(d["zr"][r], d["zp"][r], d["zpop"][r], self.alpha, self.lam), NEG)


def quick(split, scorer, cfg):
    """Cheap offline metrics (HitRate@3, NDCG@10 with bootstrap CIs, health) for the grid; the chosen config gets the full common.evaluate."""
    pos_ranks, top_item, top_pct, _ = C.rank_queries(split, scorer, topk=10)
    pq = M.per_query_metrics(pos_ranks, split.q["n_pos"], cfg["k_list"])
    h = M.health(top_item, top_pct, split.items["colour"], split.universe_size)
    bs = cfg["bootstrap"]
    m, lo, hi = M.bootstrap_ci(np.column_stack([pq["hit@3"], pq["ndcg@10"]]), bs["resamples"], bs["seed"], bs["ci"])
    return {"hit3": [float(m[0]), float(lo[0]), float(hi[0])], "ndcg10": [float(m[1]), float(lo[1]), float(hi[1])], "coverage": h["coverage"], "pop_pct": h["mean_pop_percentile"]}


def human_inputs(cache, cfg, ctx, predictor, shop):
    """Raw + standardised components of the judged pairs. z is taken over each base's FULL candidate list (as at runtime), then the judged partners are re-ranked (as in run_models.py --human)."""
    import json as _json
    here = Path(__file__).resolve().parent
    J = _json.loads((here / "judgments.json").read_text(encoding="utf-8"))["judgments"]
    P = _json.loads((here / "pool.json").read_text(encoding="utf-8"))
    sp, F = ctx.split, ctx.fidx
    lab = {(j["base"], j["partner"]): j["label"] for j in J}
    base_n = dict(zip(sp.q["base"].tolist(), sp.q["base_train_n"].tolist()))
    out = {}
    for b in P["bases"]:
        pc = b["baseProductId"]
        role, gender = shop[pc]["role"], shop[pc]["gender"]
        okg = np.isin(sp.items["role"], cfg["partner_roles"].get(role, [])) & (sp.items["gender"] == gender)
        g = C.Group((role, gender), np.nonzero(okg)[0], sp.items, [])
        partners = sorted(p for (bb, p) in lab if bb == pc)
        pos = g.position_of(partners)
        keep = [(p, j) for p, j in zip(partners, pos.tolist()) if j >= 0]
        if not keep:
            continue
        T = ctx.tensor_bases(g, [pc], [base_n.get(pc, 0)])
        r = np.asarray(predictor.predict(np.ascontiguousarray(T[:, 0, :].T)), dtype=np.float64)
        ok = T[F["rule_dropped"], 0] == 0
        cols = np.array([j for _, j in keep])
        out[pc] = {"partners": [p for p, _ in keep], "labels": {p: lab[(pc, p)] for p, _ in keep}, "cols": cols, "ok": ok[cols],
                   "raw": {"ranker": r[cols], "production": T[F["production_score"], 0, cols].astype(np.float64), "popularity": T[F["log_pop"], 0, cols].astype(np.float64)},
                   "zr": zmask(r[None], ok[None])[0][cols], "zp": zmask(T[F["production_score"], 0][None], ok[None])[0][cols], "zpop": zmask(T[F["log_pop"], 0][None], ok[None])[0][cols]}
    return out


def human_for(H, alpha=None, lam=None, raw=None):
    """(per-base NDCG@3 dict, per-base P@1 dict) of a blend config, or of a raw component ('ranker' | 'production' | 'popularity')."""
    labels, scores = {}, {}
    for b, h in H.items():
        s = h["raw"][raw] if raw else np.where(h["ok"], blend_z(h["zr"], h["zp"], h["zpop"], alpha, lam), NEG)
        labels[b] = h["labels"]
        scores[b] = dict(zip(h["partners"], s.tolist()))
    return Rm.human_metrics(labels, scores)


def select_config(configs, valid_hr3, pop_hr3, nd, p1, ev):
    """Constrained choice + leave-one-base-out estimate. nd[cfg][base] (bases in `ev` only), p1[cfg][base] (all bases).
    Feasible = valid HitRate@3 >= pop_hr3 (if none: the configs with the best valid HitRate@3, flagged). Objective = mean human NDCG@3; ties: higher valid HitRate@3, smaller lambda, smaller alpha."""
    feas = [c for c in configs if valid_hr3[c] >= pop_hr3]
    met = bool(feas)
    if not feas:
        top = max(valid_hr3[c] for c in configs)
        feas = [c for c in configs if valid_hr3[c] >= top - 1e-12]
    def best(bases):
        return max(feas, key=lambda c: (float(np.mean([nd[c][b] for b in bases])), valid_hr3[c], -c[1], -c[0]))
    chosen = best(ev)
    lobo_nd, lobo_p1, picks = {}, {}, {}
    for h in ev:
        c = best([b for b in ev if b != h])
        lobo_nd[h], picks[h] = nd[c][h], c
    for h in p1[chosen]:
        c = best([b for b in ev if b != h])
        lobo_p1[h] = p1[c][h]
    return {"chosen": chosen, "constraint_met": met, "feasible": feas, "lobo_nd": lobo_nd, "lobo_p1": lobo_p1, "lobo_picks": picks}


def pareto(points):
    """points: {cfg: (x, y)} both maximised -> list of non-dominated configs."""
    out = []
    for c, (x, y) in points.items():
        if not any((x2 >= x and y2 >= y) and (x2 > x or y2 > y) for c2, (x2, y2) in points.items() if c2 != c):
            out.append(c)
    return sorted(out, key=lambda c: -points[c][0])


def ci_cell(v, p=3):
    return f"{v[0]:.{p}f} [{v[1]:.{p}f}, {v[2]:.{p}f}]"


def fmt(x, p=3):
    return "n/a" if x is None else f"{x:.{p}f}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", default=None)
    ap.add_argument("--folds", default="S,W", help="folds whose TEST split gets metrics")
    ap.add_argument("--select-fold", default="S", help="fold used for the feasibility constraint (valid split) and the human labels")
    ap.add_argument("--ranker", default="logreg", choices=["logreg", "lgbm"])
    ap.add_argument("--max-queries", type=int, default=None, help="smoke test only")
    a = ap.parse_args()
    from run_baselines import verify
    import shop as S
    cfg, cache = C.load_config(), C.cache_dir(a.cache)
    (cache / "results").mkdir(parents=True, exist_ok=True)
    shop = S.load_shop(C.repo_root())
    sf = a.select_fold
    folds = a.folds.split(",")
    if sf not in folds:
        folds = [sf] + folds
    t0 = time.time()
    # ---- selection fold, VALID split: feasibility constraint ----
    verify(cache, sf)
    spv = C.load_split(cache, sf, "L2", "valid", cfg, a.max_queries)
    if spv.nq == 0:
        raise SystemExit("no L2 valid queries")
    ctxv = Fe.FeatureContext(spv, Fe.Artifacts(cache, sf, "valid", cfg), cfg, shop)
    inv = BlendInputs(ctxv, make_predictor(cache, sf, a.ranker))
    valid = {c: quick(spv, BlendScorer(inv, *c), cfg) for c in CONFIGS}
    pop_valid = quick(spv, B.PopularityScorer(), cfg)
    print(f"[{sf} valid] {spv.nq} queries, grid of {len(CONFIGS)} configs, popularity HitRate@3 {pop_valid['hit3'][0]:.4f}  ({time.time() - t0:.0f}s)", flush=True)
    # ---- TEST splits: features, grid (descriptive), human labels ----
    test, inputs, ctxs, splits, man = {}, {}, {}, {}, {}
    for f in folds:
        try:
            man[f] = verify(cache, f)
            pred = make_predictor(cache, f, a.ranker)
        except SystemExit as e:
            print(f"[{f}] SKIPPED ({e})")
            continue
        sp = C.load_split(cache, f, "L2", "test", cfg, a.max_queries)
        if sp.nq == 0:
            print(f"[{f}] no L2 test queries, skipped")
            continue
        ctxs[f] = Fe.FeatureContext(sp, Fe.Artifacts(cache, f, "test", cfg), cfg, shop)
        splits[f], inputs[f] = sp, BlendInputs(ctxs[f], pred)
        test[f] = {c: quick(sp, BlendScorer(inputs[f], *c), cfg) for c in CONFIGS}
        print(f"[{f} test] {sp.nq} queries, grid done ({time.time() - t0:.0f}s)", flush=True)
    if sf not in ctxs:
        raise SystemExit(f"fold {sf} test split unavailable")
    H = human_inputs(cache, cfg, ctxs[sf], make_predictor(cache, sf, a.ranker), shop)
    hm = {c: human_for(H, *c) for c in CONFIGS}
    nd = {c: hm[c][0] for c in CONFIGS}
    p1 = {c: hm[c][1] for c in CONFIGS}
    ev = sorted(nd[CONFIGS[0]])
    if len(ev) < 3:
        raise SystemExit(f"only {len(ev)} judged bases with a 'hop' item: cannot select")
    valid_hr3 = {c: valid[c]["hit3"][0] for c in CONFIGS}
    sel = select_config(CONFIGS, valid_hr3, pop_valid["hit3"][0], nd, p1, ev)
    ch = sel["chosen"]
    mean = lambda d: float(np.mean(list(d.values())))
    lo_nd, hi_nd = Rm.boot(list(sel["lobo_nd"].values()), cfg)
    ins_nd, ins_p1 = nd[ch], p1[ch]
    ref = {"production": human_for(H, raw="production"), "ranker": human_for(H, raw="ranker"), "popularity": human_for(H, raw="popularity")}
    print(f"\nChosen (alpha, lambda) = {ch} (constraint met: {sel['constraint_met']}); in-sample human NDCG@3 {mean(ins_nd):.3f}, LOBO estimate {mean(sel['lobo_nd']):.3f} [{lo_nd:.3f}, {hi_nd:.3f}]  "
          f"(production {mean(ref['production'][0]):.3f}, ranker {mean(ref['ranker'][0]):.3f}); feasible configs {len(sel['feasible'])}/{len(CONFIGS)}")
    # ---- full evaluation of the chosen config on both TEST folds ----
    full = {}
    for f in splits:
        extra = {"queries_sha256": man[f]["files"]["L2_test_queries.csv"]["sha256"], "positives_sha256": man[f]["files"]["L2_test_positives.csv"]["sha256"], "subsample_max_queries": a.max_queries,
                 "alpha": ch[0], "lambda": ch[1], "ranker": a.ranker, "selected_on": f"fold {sf} valid HitRate@3 >= popularity and LOBO human NDCG@3 (never on test)",
                 "components": "alpha*z(ranker)+(1-alpha)*z(production)-lambda*z(log1p pop), z within the query's candidate list"}
        res = C.evaluate(splits[f], BlendScorer(inputs[f], *ch), chunk=128, extra=extra)
        (cache / "results" / f"v2_blend_{f}_L2.json").write_text(json.dumps(res, indent=1) + "\n", encoding="utf-8")
        full[f] = res
        m = res["subsets"]["all"]["metrics"]
        print(f"  v2_blend {f}: HR@3 {m['hit@3']['mean']:.4f}  HR@10 {m['hit@10']['mean']:.4f}  NDCG@10 {m['ndcg@10']['mean']:.4f}")
    base_res = {}
    for f in splits:
        d = {}
        for n, sc in (("production", B.ProductionScorer(C.repo_root(), cfg["partner_roles"])), ("popularity", B.PopularityScorer())):
            d[n] = C.evaluate(splits[f], sc, chunk=128)
        d["v2_blend"] = full[f]
        rp = cache / "results" / f"{'logreg_ranker' if a.ranker == 'logreg' else 'lgbm_ranker'}_{f}_L2.json"
        if rp.exists():
            d["ranker"] = json.loads(rp.read_text(encoding="utf-8"))
        base_res[f] = d
    # ---- outputs ----
    pts = {c: (valid_hr3[c], mean(nd[c])) for c in CONFIGS}
    front = pareto(pts)
    grid = [{"alpha": c[0], "lambda": c[1], "valid_" + sf: valid[c], **{f"test_{f}": test[f][c] for f in test}, "human_ndcg3": mean(nd[c]), "human_p1": mean(p1[c]), "feasible": c in sel["feasible"]} for c in CONFIGS]
    (cache / "v2_blend_grid.json").write_text(json.dumps({"ranker": a.ranker, "popularity_valid_hit3": pop_valid["hit3"], "grid": grid}, indent=1) + "\n", encoding="utf-8")
    choice = {"alpha": ch[0], "lambda": ch[1], "ranker": a.ranker, "select_fold": sf, "constraint_met": sel["constraint_met"], "popularity_valid_hit3": pop_valid["hit3"][0],
              "human_ndcg3_in_sample": mean(ins_nd), "human_ndcg3_lobo": mean(sel["lobo_nd"]), "human_ndcg3_lobo_ci": [lo_nd, hi_nd], "human_bases": len(ev)}
    (cache / "v2_blend_choice.json").write_text(json.dumps(choice, indent=1) + "\n", encoding="utf-8")
    L = [f"# v2 blend vs v1 (production), level L2", "",
         f"score = alpha * z(ranker) + (1 - alpha) * z(production) - lambda * z(log1p popularity); z within each query's candidate list; ranker = {a.ranker}; grid alpha {ALPHAS[0]}..{ALPHAS[-1]} step 0.1, lambda {LAMBDAS}.",
         f"Selection (no peeking at test): configs with fold-{sf} VALID HitRate@3 >= popularity's valid HitRate@3 ({pop_valid['hit3'][0]:.3f}); among them the best human NDCG@3 on {len(ev)} judged bases (one rater); honest estimate by leave-one-base-out.",
         "The ranker is trained on the valid queries, so valid HitRate@3 is in-sample for it (used only for the constraint).", "",
         f"## Chosen config: alpha = {ch[0]}, lambda = {ch[1]}" + ("" if sel["constraint_met"] else "  (WARNING: no config met the constraint; best valid HitRate@3 used)"), "",
         f"* Human NDCG@3 (pool re-ranking, {len(ev)} bases): LOBO estimate {mean(sel['lobo_nd']):.3f} [{lo_nd:.3f}, {hi_nd:.3f}] (honest); in-sample {mean(ins_nd):.3f} (optimistic). LOBO picks: "
         + ", ".join(f"{k[0]}/{k[1]} x{v}" for k, v in sorted({c: list(sel['lobo_picks'].values()).count(c) for c in set(sel['lobo_picks'].values())}.items())),
         f"* Human P@1: LOBO {mean(sel['lobo_p1']):.2f}; in-sample {mean(ins_p1):.2f}.", ""]
    for f in splits:
        d = base_res[f]
        n = d["v2_blend"]["n"]
        L += [f"## Offline TEST, fold {f} ({n} queries; 95% bootstrap CI)", "", "| model | HitRate@3 | NDCG@10 | coverage@10 | mean popularity percentile |", "|---|---|---|---|---|"]
        for lbl, key in (("v1 production", "production"), ("popularity", "popularity"), (f"ranker ({a.ranker})", "ranker"), (f"v2 blend ({ch[0]}, {ch[1]})", "v2_blend")):
            if key not in d:
                continue
            mm, h = d[key]["subsets"]["all"]["metrics"], d[key]["health"]
            L.append(f"| {lbl} | {ci_cell([mm['hit@3'][k] for k in ('mean', 'lo', 'hi')])} | {ci_cell([mm['ndcg@10'][k] for k in ('mean', 'lo', 'hi')])} | {fmt(h['coverage'])} | {fmt(h['mean_pop_percentile'])} |")
        L.append("")
    L += [f"## Human labels (fold {sf}, {len(ev)} bases with a 'hop' item, {sum(len(h['partners']) for h in H.values())} judged pairs; SMALL-SAMPLE, one rater)", "",
          "| model | NDCG@3 | P@1 |", "|---|---|---|"]
    for lbl, (n_, p_) in (("v1 production", ref["production"]), ("popularity", ref["popularity"]), (f"ranker ({a.ranker}) alone", ref["ranker"]), (f"v2 blend ({ch[0]}, {ch[1]}), in-sample", (ins_nd, ins_p1))):
        L.append(f"| {lbl} | {mean(n_):.3f} | {mean(p_):.2f} |")
    L.append(f"| v2 blend, LOBO (held-out bases) | {mean(sel['lobo_nd']):.3f} [{lo_nd:.3f}, {hi_nd:.3f}] | {mean(sel['lobo_p1']):.2f} |")
    L += ["", f"## Pareto front: fold-{sf} VALID HitRate@3 vs human NDCG@3 (in-sample on the judged bases; * = feasible)", "", "| alpha | lambda | valid HitRate@3 | human NDCG@3 | |", "|---|---|---|---|---|"]
    for c in front:
        L.append(f"| {c[0]} | {c[1]} | {pts[c][0]:.3f} | {pts[c][1]:.3f} | {'* ' if c in sel['feasible'] else ''}{'<- chosen' if c == ch else ''} |")
    L += ["", f"## Whole grid (descriptive; test columns were NOT used to choose)", "", "| alpha | lambda | valid HR@3 | " + " | ".join(f"test {f} HR@3 | test {f} NDCG@10 | test {f} cov@10 | test {f} pop pct" for f in test) + " | human NDCG@3 | human P@1 |",
          "|---|---|---|" + "---|---|---|---|" * len(test) + "---|---|"]
    for c in CONFIGS:
        cells = " | ".join(f"{test[f][c]['hit3'][0]:.3f} | {test[f][c]['ndcg10'][0]:.3f} | {fmt(test[f][c]['coverage'])} | {fmt(test[f][c]['pop_pct'])}" for f in test)
        L.append(f"| {c[0]} | {c[1]} | {valid_hr3[c]:.3f} | {cells} | {mean(nd[c]):.3f} | {mean(p1[c]):.2f} |")
    (cache / "v2_blend.md").write_text("\n".join(L) + "\n", encoding="utf-8")
    print("\n".join(L[:12]))
    print(f"\nwritten: v2_blend.md, v2_blend_grid.json, v2_blend_choice.json, results/v2_blend_<fold>_L2.json  ({time.time() - t0:.0f}s)")


if __name__ == "__main__":
    main()
