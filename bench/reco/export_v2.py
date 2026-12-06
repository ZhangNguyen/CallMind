"""Export the v2 runtime data -> seed/outfit_v2.json (the controller runs it AFTER blend.py).
For every ordered shop pair that passes the production hard rules (same set as seed/build.ts outfit_pairs: shop.pair_rule is not None) it stores the ranker score (3 decimals) of the
ranker named in .cache/reco/v2_blend_choice.json (logistic by default) and, per product, log1p(popularity) (3 decimals), plus the chosen alpha / lambda and the z-score definition.
FEATURE CUTOFF (document this): features come from the fold-S TEST-cutoff artefacts, i.e. from data before the test start (see features_before in the output); the LAST 13 WEEKS of data
(the fold-S test period) are NOT in the embeddings / lift / popularity, so the exported scores lag the data by 13 weeks. The ranker weights were trained on the valid period of fold S.
Usage (repo root): uv run --no-project --with numpy --with lightgbm python -B -I bench/reco/export_v2.py [--fold S] [--ranker logreg|lgbm] [--alpha A] [--lambda L] [--out seed/outfit_v2.json] [--cache DIR]
Runtime z-score definition (worker/db/outfit.ts): within the request's candidate partners, z = (x - mean) / population std (0 when std < 1e-9); NULL ranker -> that partner's ranker term uses its own z(production)."""
import argparse, json, math, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import numpy as np
import common as C
import features as Fe
import blend as Bl


def export(cache, cfg, shop, fold, kind, alpha, lam, max_queries=None):
    import shop as S
    sp = C.load_split(cache, fold, "L2", "test", cfg, max_queries)
    ctx = Fe.FeatureContext(sp, Fe.Artifacts(cache, fold, "test", cfg), cfg, shop)
    pred = Bl.make_predictor(cache, fold, kind)
    F, it = ctx.fidx, sp.items
    base_n = dict(zip(sp.q["base"].tolist(), sp.q["base_train_n"].tolist()))
    groups = {}
    pairs, n_unknown_n = {}, 0
    for base in sorted(shop):
        b = shop[base]
        roles = cfg["partner_roles"].get(b["role"])
        if not roles:
            continue
        if base not in base_n:
            n_unknown_n += 1
        for gender in sorted({b["gender"], "unisex"} & set(it["gender"].tolist())):
            key = (b["role"], gender)
            if key not in groups:
                ok = np.isin(it["role"], roles) & (it["gender"] == gender)
                groups[key] = C.Group(key, np.nonzero(ok)[0], it, [])
            g = groups[key]
            if g.nc == 0:
                continue
            T = ctx.tensor_bases(g, [base], [base_n.get(base, 0)])
            ok = T[F["rule_dropped"], 0] == 0
            if not ok.any():
                continue
            r = np.asarray(pred.predict(np.ascontiguousarray(T[:, 0, :].T)), dtype=np.float64)
            for j in np.nonzero(ok)[0]:
                c = int(g.cand_pc[j])
                assert S.pair_rule(b, shop[c], cfg["partner_roles"]) is not None and c != base
                pairs.setdefault(base, []).append([c, round(float(r[j]), 3)])
    pop = {int(pc): round(math.log1p(float(p)), 3) for pc, p in zip(it["pc"].tolist(), it["pop"].tolist())}
    man = json.loads((Path(cache) / fold / "manifest.json").read_text(encoding="utf-8"))
    before = man.get("splits", {}).get("L2_test", {}).get("features_before") or man.get("dates", {}).get("test", [None])[0]
    return {"version": 1, "algo": "v2", "alpha": alpha, "lambda": lam, "ranker": kind, "fold": fold, "features_before": before, "last_data_date_lag": "the last 13 weeks (fold-S test period) are not in the features",
            "z": {"scope": "request candidate partners", "std": "population", "eps": Bl.EPS, "popularity": "log1p(pool-window sales), field pop", "null_ranker": "ranker term uses the partner's own z(production)"},
            "bases_without_test_queries": n_unknown_n, "pop": {str(k): v for k, v in sorted(pop.items())}, "pairs": {str(k): sorted(v) for k, v in sorted(pairs.items())}}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", default=None)
    ap.add_argument("--fold", default="S")
    ap.add_argument("--ranker", default=None, choices=["logreg", "lgbm"])
    ap.add_argument("--alpha", type=float, default=None)
    ap.add_argument("--lambda", dest="lam", type=float, default=None)
    ap.add_argument("--out", default=None)
    ap.add_argument("--max-queries", type=int, default=None, help="smoke test only")
    a = ap.parse_args()
    import shop as S
    cfg, cache = C.load_config(), C.cache_dir(a.cache)
    cp = cache / "v2_blend_choice.json"
    choice = json.loads(cp.read_text(encoding="utf-8")) if cp.exists() else {}
    alpha, lam, kind = (a.alpha if a.alpha is not None else choice.get("alpha")), (a.lam if a.lam is not None else choice.get("lambda")), a.ranker or choice.get("ranker", "logreg")
    if alpha is None or lam is None:
        raise SystemExit(f"no chosen config: run blend.py first ({cp}) or pass --alpha and --lambda")
    out = export(cache, cfg, S.load_shop(C.repo_root()), a.fold, kind, alpha, lam, a.max_queries)
    path = Path(a.out) if a.out else C.repo_root() / "seed" / "outfit_v2.json"
    path.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=True) + "\n", encoding="utf-8")
    n = sum(len(v) for v in out["pairs"].values())
    print(f"wrote {path}: alpha {alpha}, lambda {lam}, ranker {kind}, features before {out['features_before']}, {n} ordered pairs of {len(out['pairs'])} bases, {len(out['pop'])} products ({path.stat().st_size / 1024:.0f} KiB)")


if __name__ == "__main__":
    main()
