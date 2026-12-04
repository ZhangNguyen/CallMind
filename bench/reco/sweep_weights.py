"""Re-weight the production blend against the owner's judgments. Pure python/numpy.
Usage: python3 -B bench/reco/sweep_weights.py  (needs .cache/reco/judged_components.json)
NOTE: re-ranks only the JUDGED pool items of each base, not the full catalogue."""
import json, math, pathlib, collections
import numpy as np
root = pathlib.Path(__file__).resolve().parents[2]
D = json.loads((root / ".cache/reco/judged_components.json").read_text(encoding="utf-8"))
by = collections.defaultdict(list)
for d in D: by[d["base"]].append(d)
bases = sorted(by)
grid = [(a / 10, b / 10, (10 - a - b) / 10) for a in range(11) for b in range(11 - a)]
assert len(grid) == 66
def score(d, w):
    r, c, l = w
    if d["cobuy_norm"] is None: return (r * d["rule"] + c * d["colour"]) / (r + c) if r + c > 0 else 0.0
    return r * d["rule"] + c * d["colour"] + l * d["cobuy_norm"]
def dcg(g): return sum((2 ** x - 1) / math.log2(i + 2) for i, x in enumerate(g))
def per_base(w):
    nd, p1 = {}, {}
    for b in bases:
        items = sorted(by[b], key=lambda d: (-score(d, w), d["partner"]))
        g = [d["label"] for d in items]
        p1[b] = 1.0 if g[0] == 2 else 0.0
        ideal = dcg(sorted(g, reverse=True)[:3])
        nd[b] = dcg(g[:3]) / ideal if ideal > 0 else None
    return nd, p1
R = {w: per_base(w) for w in grid}
ev = [b for b in bases if R[grid[0]][0][b] is not None]  # bases with a nonzero ideal
mn = lambda w: np.mean([R[w][0][b] for b in ev])
mp = lambda w: np.mean([R[w][1][b] for b in bases])
best = max(grid, key=lambda w: (mn(w), -abs(w[0]-.4)-abs(w[1]-.3)))
nbest = sum(abs(mn(w) - mn(best)) < 1e-9 for w in grid)
# leave-one-base-out
lobo = {}; chosen = {}
for h in ev:
    tr = [b for b in ev if b != h]
    w = max(grid, key=lambda w: (np.mean([R[w][0][b] for b in tr]), -abs(w[0]-.4)-abs(w[1]-.3)))
    lobo[h] = R[w][0][h]; chosen[h] = w
lobo_p1 = {}
for h in bases:
    tr = [b for b in ev if b != h]
    w = max(grid, key=lambda w: (np.mean([R[w][0][b] for b in tr]), -abs(w[0]-.4)-abs(w[1]-.3)))
    lobo_p1[h] = R[w][1][h]
rng = np.random.default_rng(20261204)
idx = rng.integers(0, len(ev), size=(2000, len(ev)))
def ci(vec):
    a = np.array(vec); m = a[idx].mean(1); return np.percentile(m, [2.5, 97.5])
PROD, OWN = (.4, .3, .3), (.5, .1, .4)
rows = [("production 0.4/0.3/0.3", PROD), ("owner 0.5/0.1/0.4", OWN), ("rule-only 1/0/0", (1., 0., 0.)), ("colour-only 0/1/0", (0., 1., 0.)), (f"best in-sample {best}", best)]
nd_vec = lambda w: [R[w][0][b] for b in ev]
L = []
L.append(f"Bases: {len(bases)} judged, {len(ev)} with >=1 'hop' item (NDCG@3 eval set); pairs: {len(D)}; null-lift pairs: {sum(d['cobuy_norm'] is None for d in D)}/{len(D)}.")
L.append("Re-ranking of the JUDGED POOL only (<=10 items/base), not a full-catalogue ranking. NULL lift re-spread as in production.\n")
L.append("| weights (rule/colour/cobuy) | mean NDCG@3 | 95% CI (bases) | P@1 hop |")
L.append("|---|---|---|---|")
for n, w in rows:
    lo, hi = ci(nd_vec(w)); L.append(f"| {n} | {mn(w):.3f} | {lo:.3f}-{hi:.3f} | {mp(w):.2f} |")
lo, hi = ci([lobo[b] for b in ev])
L.append(f"| LOBO-selected (held-out) | {np.mean(list(lobo.values())):.3f} | {lo:.3f}-{hi:.3f} | {np.mean(list(lobo_p1.values())):.2f} |")
L.append(f"\nBest in-sample triple ties: {nbest}/66 triples share the max NDCG@3 (tie-break: nearest production). LOBO chose: " + ", ".join(f"{k}x{v}" for k, v in collections.Counter(chosen.values()).items()))
# paired bootstrap differences
def pd(a, b):
    d = np.array(nd_vec(a)) - np.array(nd_vec(b)); m = d[idx].mean(1); return d.mean(), np.percentile(m, [2.5, 97.5])
for n, a, b in [("owner - production", OWN, PROD), ("best(in-sample) - production", best, PROD)]:
    m, (lo, hi) = pd(a, b); L.append(f"Paired diff NDCG@3 {n}: {m:+.3f} (95% CI {lo:+.3f}..{hi:+.3f})")
d = np.array([lobo[b] for b in ev]) - np.array(nd_vec(PROD)); m = d[idx].mean(1)
L.append(f"Paired diff NDCG@3 LOBO - production: {d.mean():+.3f} (95% CI {np.percentile(m,2.5):+.3f}..{np.percentile(m,97.5):+.3f})")
L.append("\nTop 8 triples by in-sample NDCG@3: " + "; ".join(f"{w}={mn(w):.3f}" for w in sorted(grid, key=lambda w: -mn(w))[:8]))
out = "\n".join(L); print(out)
(root / ".cache/reco/sweep_weights.md").write_text(out + "\n", encoding="utf-8")
