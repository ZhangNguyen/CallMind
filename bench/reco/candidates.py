"""Stage 1 of the two-stage recommender: candidate generation. For every query the candidate set is the UNION of the top-N of several cheap sources
(popularity, co-purchase lift, item2vec cosine, SVD cosine, attribute priors), restricted to the query group's pool (complementary role + same gender are the hard rules
already built into common.Group), interleaved rank by rank and capped (config models.stage1: per_source 50, cap 200). Deterministic (stable sorts, fixed source order).
CLI: reports stage-1 recall (share of positives that survive) per fold / level / split; this number BOUNDS what the stage-2 ranker can reach.
Usage (repo root): uv run --no-project --with numpy python -B -I bench/reco/candidates.py [--folds S,W] [--levels L1,L2] [--splits valid,test] [--max-queries N]
Writes .cache/reco/stage1/recall_<fold>_<level>_<split>.json"""
import argparse, json, sys, time
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import numpy as np
import common as C
import features as Fe


def select(ctx, T, g, s1=None):
    """Stage-1 candidates of every query in the chunk. T: ctx.tensor(...) of the chunk. Returns a list of sorted int arrays (positions in g) and the per-source top-N positions."""
    s1 = s1 or ctx.cfg["models"]["stage1"]
    N, cap, names = min(s1["per_source"], g.nc), s1["cap"], s1["sources"]
    S = ctx.source_scores(T, g)
    ranked = {}
    for n in names:
        v = S[n]
        order = np.argsort(-v, axis=1, kind="stable")[:, :N]
        order = np.where(np.take_along_axis(v, order, axis=1) > -np.inf, order, -1)
        ranked[n] = order
    inter = np.stack([ranked[n] for n in names], axis=2).reshape(T.shape[1], -1)  # rank-major interleave: best of every source first
    out = []
    for row in inter:
        row = row[row >= 0]
        _, first = np.unique(row, return_index=True)
        out.append(np.sort(row[np.sort(first)][:cap]))
    return out, ranked


def gather(T, cands):
    """Rows of the feature tensor for the chosen candidates: X (n, F) float32 and the number of candidates per query."""
    sizes = np.array([len(c) for c in cands], dtype=np.int64)
    X = np.concatenate([T[:, r, c].T for r, c in enumerate(cands)]) if sizes.sum() else np.zeros((0, T.shape[0]), dtype=np.float32)
    return np.ascontiguousarray(X, dtype=np.float32), sizes


def recall_report(ctx, chunk=128):
    sp = ctx.split
    names = ctx.cfg["models"]["stage1"]["sources"]
    tot = inpool = kept = 0
    src_kept = {n: 0 for n in names}
    hit_q = 0
    ncand = []
    base_trained = []
    for g in sp.groups:
        if g.nc == 0:
            continue
        for s in range(0, len(g.qidx), chunk):
            qi = g.qidx[s:s + chunk]
            T = ctx.tensor(g, qi)
            cands, ranked = select(ctx, T, g)
            base_trained += T[ctx.fidx["base_emb_trained"], :, 0].tolist()
            for r, i in enumerate(qi):
                pos = g.position_of(sp.positives[i])
                pos = pos[pos >= 0]
                tot += int(sp.q["n_pos"][i])
                inpool += len(pos)
                k = int(np.isin(pos, cands[r]).sum())
                kept += k
                hit_q += k > 0
                ncand.append(len(cands[r]))
                for n in names:
                    src_kept[n] += int(np.isin(pos, ranked[n][r]).sum())
    nq = max(1, sp.nq)
    return {"fold": sp.fold, "level": sp.level, "split": sp.split, "queries": int(sp.nq), "positives": int(tot), "positives_in_pool": int(inpool), "positives_retained": int(kept),
            "recall_of_all_positives": kept / max(1, tot), "recall_of_in_pool_positives": kept / max(1, inpool), "in_pool_share": inpool / max(1, tot),
            "queries_with_a_retained_positive_share": hit_q / nq, "candidates_per_query_mean": float(np.mean(ncand)) if ncand else None,
            "per_source_recall_of_all_positives": {n: src_kept[n] / max(1, tot) for n in names}, "stage1": ctx.cfg["models"]["stage1"],
            "queries_with_trained_embedding_share": float(np.mean(base_trained)) if base_trained else None}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--folds", default="S,W")
    ap.add_argument("--levels", default="L1,L2")
    ap.add_argument("--splits", default="valid,test")
    ap.add_argument("--cache", default=None)
    ap.add_argument("--max-queries", type=int, default=None)
    a = ap.parse_args()
    from run_baselines import verify
    import shop as S
    cfg, cache = C.load_config(), C.cache_dir(a.cache)
    (cache / "stage1").mkdir(parents=True, exist_ok=True)
    shop = None
    for fold in a.folds.split(","):
        verify(cache, fold)
        for level in a.levels.split(","):
            for sname in a.splits.split(","):
                t0 = time.time()
                sp = C.load_split(cache, fold, level, sname, cfg, a.max_queries)
                if sp.nq == 0:
                    print(f"[{fold} {level} {sname}] no queries, skipped")
                    continue
                if level == "L2" and shop is None:
                    shop = S.load_shop(C.repo_root())
                ctx = Fe.FeatureContext(sp, Fe.Artifacts(cache, fold, sname, cfg), cfg, shop)
                r = recall_report(ctx)
                r["subsample_max_queries"] = a.max_queries
                (cache / "stage1" / f"recall_{fold}_{level}_{sname}.json").write_text(json.dumps(r, indent=1) + "\n", encoding="utf-8")
                print(f"[{fold} {level} {sname}] {r['queries']} queries: stage-1 recall {r['recall_of_all_positives']:.3f} of all positives "
                      f"({r['recall_of_in_pool_positives']:.3f} of those inside the pool, pool ceiling {r['in_pool_share']:.3f}); {r['candidates_per_query_mean']:.0f} candidates/query; "
                      f"per source {{{', '.join(f'{k} {v:.3f}' for k, v in r['per_source_recall_of_all_positives'].items())}}}  ({time.time() - t0:.0f}s)", flush=True)


if __name__ == "__main__":
    main()
