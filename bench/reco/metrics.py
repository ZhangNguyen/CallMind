"""Ranking metrics with multiple positives, seeded bootstrap CIs, subsets and health metrics. Pure numpy (no duckdb, no pandas).
Rank convention: 1-based position of a positive in the FULL candidate ranking. A positive that is not in the candidate pool has no rank
(it is simply missing from `pos_ranks`) but still counts in n_pos, so it is a miss for Recall and lowers NDCG's numerator relative to its ideal."""
import math
import numpy as np


def _idcg_table(max_n):
    t = np.zeros(max_n + 1)
    for i in range(1, max_n + 1):
        t[i] = t[i - 1] + 1.0 / math.log2(i + 1)
    return t


def per_query_metrics(pos_ranks, n_pos, ks):
    """pos_ranks: list (one per query) of 1-D arrays with the ranks of the positives that are inside the pool.
    n_pos: total positives per query (>= 1, includes those outside the pool). Returns {name: float array (nq,)} with
    hit@k, recall@k, ndcg@k for every k and mrr (reciprocal rank of the best positive over the full ranking)."""
    nq = len(pos_ranks)
    n_pos = np.asarray(n_pos, dtype=np.int64)
    if nq and n_pos.min() < 1:
        raise ValueError("every query needs at least one positive")
    ks = sorted(set(int(k) for k in ks))
    idcg = _idcg_table(int(max(max(ks), n_pos.max() if nq else 1)))
    out = {"mrr": np.zeros(nq)}
    for k in ks:
        for m in ("hit", "recall", "ndcg"):
            out[f"{m}@{k}"] = np.zeros(nq)
    for i, r in enumerate(pos_ranks):
        r = np.asarray(r)
        if r.size:
            out["mrr"][i] = 1.0 / r.min()
        for k in ks:
            inside = r[r <= k]
            c = inside.size
            out[f"hit@{k}"][i] = 1.0 if c else 0.0
            out[f"recall@{k}"][i] = c / n_pos[i]
            dcg = float((1.0 / np.log2(inside + 1.0)).sum()) if c else 0.0
            out[f"ndcg@{k}"][i] = dcg / idcg[min(int(n_pos[i]), k)]
    return out


def bootstrap_ci(values, resamples=1000, seed=0, ci=0.95):
    """values: (n, m) array of per-query metric values. Percentile bootstrap over queries (with replacement), deterministic for a given seed.
    Returns (mean, lo, hi), each of shape (m,)."""
    values = np.asarray(values, dtype=np.float64)
    if values.ndim == 1:
        values = values[:, None]
    n, m = values.shape
    if n == 0:
        nan = np.full(m, np.nan)
        return nan, nan.copy(), nan.copy()
    rng = np.random.default_rng(seed)
    means = np.empty((resamples, m))
    step = max(1, int(4_000_000 // n))
    for s in range(0, resamples, step):
        c = min(step, resamples - s)
        idx = rng.integers(0, n, size=(c, n))
        for j in range(m):
            means[s:s + c, j] = values[:, j][idx].mean(axis=1)
    a = (1 - ci) / 2
    return values.mean(axis=0), np.quantile(means, a, axis=0), np.quantile(means, 1 - a, axis=0)


def summarize(per_q, masks, resamples=1000, seed=0, ci=0.95):
    """per_q: {metric: (nq,)}; masks: ordered {subset_name: bool (nq,)}. Returns {subset: {"n": int, "metrics": {metric: {mean, lo, hi}}}}."""
    names = list(per_q.keys())
    mat = np.column_stack([per_q[k] for k in names]) if names else np.zeros((0, 0))
    out = {}
    for i, (sub, mask) in enumerate(masks.items()):
        mask = np.asarray(mask, dtype=bool)
        mean, lo, hi = bootstrap_ci(mat[mask], resamples, seed + 7919 * i, ci)
        out[sub] = {"n": int(mask.sum()), "metrics": {k: {"mean": _f(mean[j]), "lo": _f(lo[j]), "hi": _f(hi[j])} for j, k in enumerate(names)}}
    return out


def _f(x):
    x = float(x)
    return None if math.isnan(x) else x


def health(top_item, top_pct, item_colour, universe_size):
    """top_item: (nq, K) global item indices of the top-K (-1 = no item); top_pct: (nq, K) popularity percentile of each (nan = none);
    item_colour: (n_items,) int colour-family code; universe_size: how many distinct items could have been recommended.
    coverage@K = distinct recommended items / universe_size; mean_pop_percentile = mean over all recommended slots (0 = least popular, 1 = most);
    distinct_colour_families = mean number of different colour families per query's top-K."""
    top_item = np.asarray(top_item)
    valid = top_item >= 0
    if not valid.any():
        return {"coverage": None, "mean_pop_percentile": None, "distinct_colour_families": None}
    fam = []
    for row, ok in zip(top_item, valid):
        fam.append(len(set(item_colour[row[ok]].tolist())))
    return {"coverage": len(np.unique(top_item[valid])) / max(1, universe_size),
            "mean_pop_percentile": float(np.nanmean(np.asarray(top_pct)[valid])),
            "distinct_colour_families": float(np.mean(fam))}
