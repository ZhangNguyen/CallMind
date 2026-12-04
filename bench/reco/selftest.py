"""Self-test on synthetic data (no duckdb, no H&M files needed). Usage: python -I bench/reco/selftest.py
Checks: hand-computed metric values, perfect / reversed / random rankers, bootstrap determinism, CSV loader round trip, lift fallback,
health metrics, and the production scorer on the real shop data (seed files)."""
import csv, math, sys, tempfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import numpy as np
import common as C
import metrics as M
import baselines as B
import shop as S

CFG = C.load_config()
OK = 0


def check(name, cond, detail=""):
    global OK
    if not cond:
        raise AssertionError(f"FAIL {name} {detail}")
    OK += 1
    print(f"PASS {name} {detail}")


def close(a, b, tol=1e-9):
    return abs(a - b) <= tol


def make_split(n_q=40, n_top=30, n_bot=30, seed=1, outside=False, lift_rows=None, level="L1"):
    """Women only. Items: tops pc 1..n_top, bottoms pc 101..100+n_bot (pop: bottoms 1..n_bot). Queries: base = a top, 1-3 positives among bottoms."""
    rng = np.random.default_rng(seed)
    pcs = list(range(1, n_top + 1)) + list(range(101, 101 + n_bot))
    items = {"pc": np.array(pcs, dtype=np.int64), "role": np.array(["top"] * n_top + ["bottom"] * n_bot, dtype=object),
             "gender": np.array(["women"] * len(pcs), dtype=object), "pop": np.array([5.0] * n_top + [float(i + 1) for i in range(n_bot)]),
             "colour": np.array([i % 5 for i in range(len(pcs))], dtype=np.int64)}
    q = {k: [] for k in ("qid", "base", "brole", "bgender", "n_pos", "base_train_n", "base_cobuy_n")}
    pos = []
    for i in range(n_q):
        k = int(rng.integers(1, 4))
        p = sorted(rng.choice(np.arange(101, 101 + n_bot), size=k, replace=False).tolist())
        if outside and i == 0:
            p = p[:1] + [999]  # one positive that is not in the pool
        q["qid"].append(i); q["base"].append(int(rng.integers(1, n_top + 1))); q["brole"].append("top"); q["bgender"].append("women")
        q["n_pos"].append(len(p)); q["base_train_n"].append(0 if i % 4 == 0 else 10); q["base_cobuy_n"].append(0 if i % 2 == 0 else 3)
        pos.append(np.array(p, dtype=np.int64))
    q = {k: np.array(v, dtype=object if k in ("brole", "bgender") else np.int64) for k, v in q.items()}
    lr = lift_rows or []
    lift = tuple(np.array([r[j] for r in lr], dtype=np.float64 if j >= 2 else np.int64) for j in range(4))
    return C.Split(CFG, "S", level, "test", q, pos, items, lift)


class Oracle:
    def __init__(self, sign=1.0):
        self.sign, self.name = sign, "oracle" if sign > 0 else "reversed"
    def score(self, split, g, qidx):
        out = np.zeros((len(qidx), g.nc))
        for r, i in enumerate(qidx):
            p = g.position_of(split.positives[i])
            out[r, p[p >= 0]] = self.sign
        return out


# 1. hand-computed metrics ----------------------------------------------------------------------------------------------------
pq = M.per_query_metrics([np.array([2, 5]), np.array([], dtype=int), np.array([1]), np.array([4])], [3, 1, 1, 1], [3, 10])
idcg3 = 1 + 1 / math.log2(3) + 1 / 2
check("hit@3", list(pq["hit@3"]) == [1, 0, 1, 0])
check("hit@10", list(pq["hit@10"]) == [1, 0, 1, 1])
check("recall (one positive outside the pool counts as missed)", close(pq["recall@3"][0], 1 / 3) and close(pq["recall@10"][0], 2 / 3), f"{pq['recall@3'][0]:.4f} {pq['recall@10'][0]:.4f}")
check("ndcg@3 by hand", close(pq["ndcg@3"][0], (1 / math.log2(3)) / idcg3), f"{pq['ndcg@3'][0]:.5f}")
check("ndcg@10 by hand", close(pq["ndcg@10"][0], (1 / math.log2(3) + 1 / math.log2(6)) / idcg3), f"{pq['ndcg@10'][0]:.5f}")
check("ndcg single positive at rank 4 = 1/log2(5)", close(pq["ndcg@10"][3], 1 / math.log2(5)))
check("mrr", list(pq["mrr"]) == [0.5, 0.0, 1.0, 0.25])
check("perfect single positive", pq["ndcg@10"][2] == 1.0 and pq["recall@3"][2] == 1.0)

# 2. perfect / reversed / random rankers through the engine ----------------------------------------------------------------------
sp = make_split(n_q=60)
perfect = C.evaluate(sp, Oracle(+1))["subsets"]["all"]["metrics"]
check("perfect ranker = 1.0 on every metric", all(close(perfect[k]["mean"], 1.0) for k in perfect), str({k: round(v["mean"], 3) for k, v in perfect.items()}))
rev = C.evaluate(sp, Oracle(-1))["subsets"]["all"]["metrics"]
check("reversed ranker: hit@10 = 0", rev["hit@10"]["mean"] == 0.0 and rev["hit@3"]["mean"] == 0.0)
check("reversed ranker: mrr <= 1/28", rev["mrr"]["mean"] <= 1 / 28 + 1e-12, f"mrr {rev['mrr']['mean']:.4f}")
big = make_split(n_q=3000, seed=2)
big_one = big  # positives per query vary 1..3; expected hit@10 of random = 1 - C(30-k,10)/C(30,10) averaged over k
exp = np.mean([1 - math.comb(30 - int(k), 10) / math.comb(30, 10) for k in big.q["n_pos"]])
r1 = C.evaluate(big, B.RandomScorer(7))
r2 = C.evaluate(big, B.RandomScorer(7))
check("random ranker hit@10 matches theory", abs(r1["subsets"]["all"]["metrics"]["hit@10"]["mean"] - exp) < 0.03, f"{r1['subsets']['all']['metrics']['hit@10']['mean']:.3f} vs expected {exp:.3f}")
check("random ranker is deterministic", r1["subsets"] == r2["subsets"])
check("random coverage@10 high, latency recorded", r1["health"]["coverage"] > 0.9 and r1["latency_ms_per_query"] >= 0)

# outside-pool positive: query 0 has a positive (999) that no candidate list contains
spo = make_split(n_q=10, outside=True)
res = C.evaluate(spo, Oracle(+1))
check("positive outside the pool keeps the query but caps recall", res["subsets"]["all"]["metrics"]["recall@10"]["mean"] < 1.0 and res["describe"]["positives_in_pool_share"] < 1.0, f"in-pool share {res['describe']['positives_in_pool_share']:.3f}")

# 3. bootstrap -------------------------------------------------------------------------------------------------------------------
vals = np.random.default_rng(3).random((200, 3))
a, b = M.bootstrap_ci(vals, 500, 11), M.bootstrap_ci(vals, 500, 11)
c = M.bootstrap_ci(vals, 500, 12)
check("bootstrap deterministic for a seed", all(np.array_equal(x, y) for x, y in zip(a, b)))
check("bootstrap differs for another seed", not np.array_equal(a[1], c[1]))
check("CI brackets the mean and has sensible width", np.all(a[1] <= a[0]) and np.all(a[0] <= a[2]) and np.all((a[2] - a[1]) < 0.2) and np.all((a[2] - a[1]) > 0.02), f"width {(a[2] - a[1]).round(3)}")
k = M.bootstrap_ci(np.ones((50, 1)), 100, 1)
check("constant values -> zero-width CI", k[0][0] == 1 and k[1][0] == 1 and k[2][0] == 1)
check("empty subset -> NaN, no crash", np.isnan(M.bootstrap_ci(np.zeros((0, 2)), 10, 1)[0]).all())

# 4. popularity and lift baselines -----------------------------------------------------------------------------------------------
sp = make_split(n_q=40)
pop_scores = B.PopularityScorer().score(sp, sp.groups[0], np.array([0, 1]))
check("popularity ranks by sales", int(np.argmax(pop_scores[0])) == sp.groups[0].nc - 1 and pop_scores.shape == (2, 30))
# base 7 has lift entries; candidate 101 (least popular) has the highest lift -> must rank first; base without entries -> popularity order
b0 = int(sp.q["base"][0])
lr = [(b0, 101, 5, 9.0), (b0, 105, 4, 3.0), (b0, 130, 6, 0.5)]
spl = make_split(n_q=40, lift_rows=lr)
g = spl.groups[0]
qi_with = [i for i in range(spl.nq) if spl.q["base"][i] == b0][:1]
qi_without = [i for i in range(spl.nq) if spl.q["base"][i] != b0][:1]
check("test setup: a query with and one without lift", len(qi_with) == 1 and len(qi_without) == 1)
sc = B.LiftScorer().score(spl, g, np.array(qi_with))[0]
order = list(np.argsort(-sc, kind="stable"))
check("lift ranks lifted candidates first, by lift desc", [int(g.cand_pc[j]) for j in order[:3]] == [101, 105, 130], str([int(g.cand_pc[j]) for j in order[:4]]))
check("after the lifted ones, popularity order (pc 129 is the most popular unlifted)", int(g.cand_pc[order[3]]) == 129)
sc0 = B.LiftScorer().score(spl, g, np.array(qi_without))[0]
check("lift falls back to popularity when the base has no lift", int(np.argmax(sc0)) == int(np.argmax(g.pop)) and list(np.argsort(-sc0, kind="stable")) == list(np.argsort(-g.pop, kind="stable")))
g.pop_pct  # touch
check("popularity percentile is in [0,1], most popular is highest", g.pop_pct.max() <= 1 and g.pop_pct.min() >= 0 and g.pop_pct[np.argmax(g.pop)] == g.pop_pct.max())

# 5. health ----------------------------------------------------------------------------------------------------------------------
r = C.evaluate(sp, B.PopularityScorer())
check("popularity health: identical top-10 -> coverage = 10/universe", close(r["health"]["coverage"], 10 / sp.universe_size), f"coverage {r['health']['coverage']:.3f}, universe {sp.universe_size}")
check("popularity health: top-10 is the most popular decile", r["health"]["mean_pop_percentile"] > 0.8, f"{r['health']['mean_pop_percentile']:.3f}")
check("subsets: cold-start masks partition the queries", r["subsets"]["cold_start_no_train_sale"]["n"] + r["subsets"]["warm_has_train_sale"]["n"] == sp.nq)

# 6. CSV round trip in the exact schema build_eval.py writes -------------------------------------------------------------------------
with tempfile.TemporaryDirectory() as td:
    d = Path(td) / "S"
    d.mkdir()
    pre = d / "L1_test_"
    w = lambda name, header, rows: csv.writer(open(f"{pre}{name}.csv", "w", newline="", encoding="utf-8")).writerows([header] + rows)
    w("queries", ["qid", "customer_id", "d", "base", "brole", "bgender", "n_pos", "base_train_n", "base_cobuy_n"],
      [[i, f"cust{i}", "2020-07-01", int(sp.q["base"][i]), "top", "women", int(sp.q["n_pos"][i]), int(sp.q["base_train_n"][i]), int(sp.q["base_cobuy_n"][i])] for i in range(sp.nq)])
    w("positives", ["qid", "pc"], [[i, int(p)] for i in range(sp.nq) for p in sp.positives[i]])
    w("items", ["pc", "role", "gender", "pop", "colour"], [[int(sp.items["pc"][j]), sp.items["role"][j], sp.items["gender"][j], int(sp.items["pop"][j]), f"c{sp.items['colour'][j]}"] for j in range(len(sp.items["pc"]))])
    w("lift", ["x", "y", "n", "lift"], [[7, 101, 5, 9.0], [7, 105, 4, 3.0]])
    ld = C.load_split(td, "S", "L1", "test", CFG)
    check("loader round trip: queries, positives, items", ld.nq == sp.nq and all(np.array_equal(a, b) for a, b in zip(ld.positives, sp.positives)) and np.array_equal(ld.items["pc"], sp.items["pc"]))
    check("loader round trip: same metrics as in-memory", C.evaluate(ld, B.PopularityScorer())["subsets"]["all"]["metrics"] == C.evaluate(sp, B.PopularityScorer())["subsets"]["all"]["metrics"])
    check("loader: lift rows", len(ld.lift_for(7)[0]) == 2 and len(ld.lift_for(8)[0]) == 0)
    w("lift", ["x", "y", "n", "lift"], [])
    check("loader: header-only lift file", len(C.load_split(td, "S", "L1", "test", CFG).lift_y) == 0)

# 7. production scorer on the real shop data ------------------------------------------------------------------------------------
check("colour harmony: black+white neutral 0.75, red+black 0.85", S.color_harmony("#111111", "#FFFFFF") == 0.75 and S.color_harmony("#E0262B", "#111111") == 0.85)
check("blend NULL lift re-spreads the weight", close(S.blend(1.0, 1.0, None), 1.0) and close(S.blend(0.5, 0.5, None), 0.5))
check("blend with lift", close(S.blend(0.5, 0.5, 1.0), 0.4 * 0.5 + 0.3 * 0.5 + 0.3 * S.cobuy_norm(1.0)))
shop = S.load_shop(C.repo_root())
check("shop loaded: 300 products with colours", len(shop) == 300 and all(it["colors"] for it in shop.values()))
tops = sorted(c for c, it in shop.items() if it["role"] == "top" and it["gender"] == "women")
bots = sorted(c for c, it in shop.items() if it["role"] in ("bottom", "outer") and it["gender"] == "women")
items = {"pc": np.array(sorted(shop), dtype=np.int64), "role": np.array([shop[c]["role"] for c in sorted(shop)], dtype=object), "gender": np.array([shop[c]["gender"] for c in sorted(shop)], dtype=object),
         "pop": np.zeros(300), "colour": np.zeros(300, dtype=np.int64)}
keep = np.array([r in C.CORE_ROLES for r in items["role"]])
items = {k: v[keep] for k, v in items.items()}
nq = 12
q = {"qid": np.arange(nq), "base": np.array(tops[:nq], dtype=np.int64), "brole": np.array(["top"] * nq, dtype=object), "bgender": np.array(["women"] * nq, dtype=object),
     "n_pos": np.ones(nq, dtype=np.int64), "base_train_n": np.ones(nq, dtype=np.int64), "base_cobuy_n": np.ones(nq, dtype=np.int64)}
pos = [np.array([bots[i]], dtype=np.int64) for i in range(nq)]
spl2 = C.Split(CFG, "S", "L2", "test", q, pos, items, (np.array([tops[0]]), np.array([bots[0]]), np.array([5.0]), np.array([4.0])))
ps = B.ProductionScorer(C.repo_root(), CFG["partner_roles"])
sc = ps.score(spl2, spl2.groups[0], np.arange(nq))
check("production scores in [-1, 1], most pairs valid", sc.shape == (nq, spl2.groups[0].nc) and sc.min() >= -1 and sc.max() <= 1 and (sc >= 0).mean() > 0.5, f"valid share {(sc >= 0).mean():.2f}")
sc_nolift = np.array(S.production_score_row(shop[tops[0]], [shop[int(c)] for c in spl2.groups[0].cand_pc], {}, CFG["partner_roles"]))
sc_lift = np.array(S.production_score_row(shop[tops[0]], [shop[int(c)] for c in spl2.groups[0].cand_pc], {bots[0]: 50.0}, CFG["partner_roles"]))
j0 = int(np.nonzero(spl2.groups[0].cand_pc == bots[0])[0][0])
rule0 = S.pair_rule(shop[tops[0]], shop[bots[0]], CFG["partner_roles"])
check("production: a lift changes only its own pair, to the documented blend", rule0 is not None and np.delete(sc_lift, j0).tolist() == np.delete(sc_nolift, j0).tolist() and sc_lift[j0] != sc_nolift[j0], f"{sc_nolift[j0]:.3f} -> {sc_lift[j0]:.3f}")
res = C.evaluate(spl2, ps)
check("production scorer runs through the engine", res["subsets"]["all"]["n"] == nq and 0 <= res["subsets"]["all"]["metrics"]["hit@10"]["mean"] <= 1, f"hit@10 {res['subsets']['all']['metrics']['hit@10']['mean']:.3f} (meaningless: synthetic positives)")
print(f"\nALL {OK} CHECKS PASSED")
