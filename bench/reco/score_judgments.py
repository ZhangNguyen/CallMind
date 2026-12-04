"""Scores the owner's pooled judgments (bench/reco/judgments.json) per proposing system.
Usage: python3 -B bench/reco/score_judgments.py   (pure Python, no data files beyond the two JSONs)"""
import collections, json, math, pathlib, random, sys
here = pathlib.Path(__file__).parent
J = json.loads((here / "judgments.json").read_text(encoding="utf-8"))
P = json.loads((here / "pool.json").read_text(encoding="utf-8"))
id2pc = {b["id"]: b["baseProductId"] for b in P["bases"]}
lab = {(j["base"], j["partner"]): j["label"] for j in J["judgments"]}
total = sum(len(b["candidates"]) for b in P["bases"])
print(f"judged {len(lab)}/{total}; labels: hợp {sum(v==2 for v in lab.values())}, tạm {sum(v==1 for v in lab.values())}, không {sum(v==0 for v in lab.values())}")
per_sys = collections.defaultdict(lambda: collections.defaultdict(list))  # system -> base -> [(rank, key)]
for k, lst in P["sources"].items():
    bid, partner = k.split(":"); key = (id2pc[int(bid)], int(partner))
    for s in lst: per_sys[s["system"]][key[0]].append((s["rank"], key))
pool_by_base = collections.defaultdict(list)
for (b, p), v in lab.items(): pool_by_base[b].append(v)
def dcg(g): return sum((2 ** x - 1) / math.log2(i + 2) for i, x in enumerate(g))
rng = random.Random(20261204)
def ci(xs, n=1000):
    if not xs: return (float("nan"),) * 2
    ms = sorted(sum(rng.choice(xs) for _ in xs) / len(xs) for _ in range(n)); return ms[25], ms[974]
print("\n| system | bases | items judged | P(hợp) | P(hợp|tạm) | mean grade (0-2) | P@1 hợp | NDCG@3 vs pool ideal | 95% CI P(hợp) |")
print("|---|---|---|---|---|---|---|---|---|")
for s in ["algo", "cobuy", "colour", "rule", "random"]:
    bases = per_sys.get(s, {}); g_all = []; p1 = []; nd = []
    for b, lst in bases.items():
        lst.sort(); g = [lab[k] for _, k in lst if k in lab]
        if not g: continue
        g_all += g; p1.append(1.0 if g[0] == 2 else 0.0)
        ideal = sorted(pool_by_base[b], reverse=True)[:3]
        if dcg(ideal) > 0: nd.append(dcg(g[:3]) / dcg(ideal))
    if not g_all: continue
    hit = [1.0 if x == 2 else 0.0 for x in g_all]; lo, hi = ci(hit)
    print(f"| {s} | {len(p1)} | {len(g_all)} | {sum(hit)/len(hit):.2f} | {sum(x>=1 for x in g_all)/len(g_all):.2f} | {sum(g_all)/len(g_all):.2f} | {sum(p1)/len(p1):.2f} | {sum(nd)/len(nd):.2f} | {lo:.2f}-{hi:.2f} |")
# good items nobody but random/colour/rule found: items rated hợp that algo did not propose
algo_keys = {k for lst in per_sys["algo"].values() for _, k in lst}
missed = [k for k, v in lab.items() if v == 2 and k not in algo_keys]
print(f"\nitems rated hợp: {sum(v==2 for v in lab.values())}; not proposed by algo: {len(missed)}")
