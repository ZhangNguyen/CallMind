"""Score the TEST queries with the learned models and write .cache/reco/results/<model>_<fold>_<level>.json in the SAME format as run_baselines.py (report.py shows one table).
Models: item2vec / svd (cosine of the embeddings only), item2vec_dot / svd_dot (base vector . candidate context vector), attr_prior (type x colour prior only), logreg_ranker and lgbm_ranker (stage 1 + stage 2; need train_ranker.py first).
Usage (repo root): uv run --no-project --with numpy --with lightgbm python -B -I bench/reco/run_models.py [--folds S,W] [--levels L1,L2] [--models item2vec,svd,attr_prior,logreg_ranker,lgbm_ranker] [--max-queries N]
  --human [--human-fold S]   small-sample AESTHETIC CHECK on the owner's graded pairs (judgments.json + pool.json): re-rank each judged pool per base with every model, NDCG@3 vs the pool ideal as in
                             sweep_weights.py. 20 bases, one rater: a sanity check of behaviour-vs-taste, NEVER a training signal or a model-selection criterion. Writes .cache/reco/human/human_check.json.
Test features use only data before the TEST start (artefacts `<fold>/test_*`); the models were trained on valid-period queries only."""
import argparse, json, math, sys, time
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import numpy as np
import common as C
import features as Fe
import models as Mo

ALL = "item2vec,svd,item2vec_dot,svd_dot,attr_prior,logreg_ranker,lgbm_ranker"


def dcg(g):
    return sum((2 ** x - 1) / math.log2(i + 2) for i, x in enumerate(g))


def human_metrics(labels_by_base, scores_by_base):
    """labels_by_base: {base: {partner: grade 0..2}}; scores_by_base: {base: {partner: score}} (same keys). Ranking = score desc, ties by partner code.
    Returns per-base NDCG@3 (only bases whose pool has a grade-2 item) and P@1 (grade 2 on top, all bases)."""
    nd, p1 = {}, {}
    for b, lab in labels_by_base.items():
        order = sorted(lab, key=lambda p: (-scores_by_base[b][p], p))
        g = [lab[p] for p in order]
        p1[b] = 1.0 if g[0] == 2 else 0.0
        ideal = dcg(sorted(lab.values(), reverse=True)[:3])
        if ideal > 0:
            nd[b] = dcg(g[:3]) / ideal
    return nd, p1


def boot(vals, cfg, n=1000):
    v = np.asarray(vals, dtype=float)
    if not len(v):
        return float("nan"), float("nan")
    idx = np.random.default_rng(cfg["bootstrap"]["seed"]).integers(0, len(v), size=(n, len(v)))
    m = v[idx].mean(axis=1)
    return float(np.quantile(m, 0.025)), float(np.quantile(m, 0.975))


def human(cache, cfg, fold, names):
    import shop as S
    here = Path(__file__).resolve().parent
    J = json.loads((here / "judgments.json").read_text(encoding="utf-8"))["judgments"]
    P = json.loads((here / "pool.json").read_text(encoding="utf-8"))
    shop = S.load_shop(C.repo_root())
    sp = C.load_split(cache, fold, "L2", "test", cfg)
    if sp.nq == 0:
        raise SystemExit("no L2 test queries")
    ctx = Fe.FeatureContext(sp, Fe.Artifacts(cache, fold, "test", cfg), cfg, shop)
    lab = {(j["base"], j["partner"]): j["label"] for j in J}
    base_n = dict(zip(sp.q["base"].tolist(), sp.q["base_train_n"].tolist()))
    scorers = {n: s for n, s in ((n, Mo.make_models([n], ctx, cache)[0]) for n in names if n not in ("production", "popularity", "lift"))}
    models = list(scorers) + ["production", "popularity", "lift"]
    F = ctx.fidx
    labels, scores = {}, {m: {} for m in models}
    missing = no_lift = 0
    for b in P["bases"]:
        pc = b["baseProductId"]
        role, gender = shop[pc]["role"], shop[pc]["gender"]
        ok = np.isin(sp.items["role"], cfg["partner_roles"].get(role, [])) & (sp.items["gender"] == gender)
        g = C.Group((role, gender), np.nonzero(ok)[0], sp.items, [])
        partners = sorted(p for (bb, p) in lab if bb == pc)
        pos = g.position_of(partners)
        keep = [(p, j) for p, j in zip(partners, pos.tolist()) if j >= 0]
        missing += len(partners) - len(keep)
        if not keep:
            continue
        T = ctx.tensor_bases(g, [pc], [base_n.get(pc, 0)])
        no_lift += int(T[F["has_lift"], 0].sum() == 0)
        cols = np.array([j for _, j in keep])
        X = T[:, 0, :][:, cols].T
        src = ctx.source_scores(T, g)
        labels[pc] = {p: lab[(pc, p)] for p, _ in keep}
        for n, s in scorers.items():
            v = src[s.kind][0, cols] if isinstance(s, Mo.SingleScorer) else s.predictor.predict(X)
            scores[n][pc] = dict(zip([p for p, _ in keep], np.asarray(v, dtype=float).tolist()))
        scores["production"][pc] = dict(zip([p for p, _ in keep], T[F["production_score"], 0, cols].astype(float).tolist()))
        scores["popularity"][pc] = dict(zip([p for p, _ in keep], T[F["log_pop"], 0, cols].astype(float).tolist()))
        lift = np.where(T[F["has_lift"], 0, cols] > 0, T[F["log_lift"], 0, cols], -10 + T[F["pop_pct"], 0, cols])
        scores["lift"][pc] = dict(zip([p for p, _ in keep], lift.astype(float).tolist()))
    res = {"note": "SMALL-SAMPLE AESTHETIC CHECK (one rater, ~20 bases). Not a training signal, not used for model selection.", "fold": fold, "features_before": str(Path(cache) / fold / "manifest.json"),
           "bases": len(labels), "pairs": sum(len(v) for v in labels.values()), "judged_pairs_outside_pool": missing, "bases_without_any_lift_row": no_lift, "models": {}}
    print(f"\nHuman check (fold {fold} L2 test-cutoff features): {len(labels)} bases, {res['pairs']} judged pairs, {no_lift} bases without lift rows, {missing} pairs outside the pool")
    print("SMALL-SAMPLE AESTHETIC CHECK: one rater, ~20 bases; behaviour != aesthetics. Not a training signal.\n")
    print("| model | NDCG@3 vs pool ideal [95% CI over bases] | P@1 'hop' | bases (NDCG) |\n|---|---|---|---|")
    for m in models:
        nd, p1 = human_metrics(labels, scores[m])
        lo, hi = boot(list(nd.values()), cfg)
        res["models"][m] = {"ndcg3_mean": float(np.mean(list(nd.values()))) if nd else None, "ndcg3_ci": [lo, hi], "p_at_1": float(np.mean(list(p1.values()))) if p1 else None, "bases_ndcg": len(nd)}
        print(f"| {m} | {res['models'][m]['ndcg3_mean']:.3f} [{lo:.3f}, {hi:.3f}] | {res['models'][m]['p_at_1']:.2f} | {len(nd)} |")
    out = Path(cache) / "human"
    out.mkdir(parents=True, exist_ok=True)
    (out / "human_check.json").write_text(json.dumps(res, indent=1) + "\n", encoding="utf-8")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--folds", default="S,W")
    ap.add_argument("--levels", default="L1,L2")
    ap.add_argument("--models", default=ALL)
    ap.add_argument("--cache", default=None)
    ap.add_argument("--max-queries", type=int, default=None)
    ap.add_argument("--human", action="store_true")
    ap.add_argument("--human-fold", default="S")
    a = ap.parse_args()
    from run_baselines import verify
    import shop as S
    cfg, cache = C.load_config(), C.cache_dir(a.cache)
    names = a.models.split(",")
    if a.human:
        human(cache, cfg, a.human_fold, names)
        return
    (cache / "results").mkdir(parents=True, exist_ok=True)
    shop = None
    for fold in a.folds.split(","):
        man = verify(cache, fold)
        for level in a.levels.split(","):
            t0 = time.time()
            sp = C.load_split(cache, fold, level, "test", cfg, a.max_queries)
            if sp.nq == 0:
                print(f"[{fold} {level}] no test queries, skipped")
                continue
            if level == "L2" and shop is None:
                shop = S.load_shop(C.repo_root())
            ctx = Fe.FeatureContext(sp, Fe.Artifacts(cache, fold, "test", cfg), cfg, shop)
            print(f"[{fold} {level} test] {sp.nq} queries, {len(sp.groups)} groups, loaded in {time.time() - t0:.1f}s", flush=True)
            for n in names:
                try:
                    scorer = Mo.make_models([n], ctx, cache)[0]
                except SystemExit as e:
                    print(f"  {n}: SKIPPED ({e})")
                    continue
                t1 = time.time()
                extra = {"queries_sha256": man["files"][f"{level}_test_queries.csv"]["sha256"], "positives_sha256": man["files"][f"{level}_test_positives.csv"]["sha256"],
                         "subsample_max_queries": a.max_queries, "stage1": cfg["models"]["stage1"] if "ranker" in n else None, "features": ctx.names if "ranker" in n else None,
                         "trained_on": "valid-period queries of the same fold/level" if "ranker" in n else None}
                res = C.evaluate(sp, scorer, chunk=128, extra=extra)
                (cache / "results" / f"{n}_{fold}_{level}.json").write_text(json.dumps(res, indent=1) + "\n", encoding="utf-8")
                m = res["subsets"]["all"]["metrics"]
                print(f"  {n:<14} HR@3 {m['hit@3']['mean']:.4f}  HR@10 {m['hit@10']['mean']:.4f}  NDCG@10 {m['ndcg@10']['mean']:.4f}  MRR {m['mrr']['mean']:.4f}  ({time.time() - t1:.0f}s) -> {n}_{fold}_{level}.json", flush=True)


if __name__ == "__main__":
    main()
