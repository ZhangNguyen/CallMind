"""Print a markdown comparison table per fold/level from .cache/reco/results/*.json.
Usage: python -I bench/reco/report.py [--cache .cache/reco] [--split test|valid] [--subsets] [--health]"""
import argparse, json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import common as C

ORDER = ["random", "popularity", "lift", "production", "attr_prior", "item2vec", "svd", "item2vec_dot", "svd_dot", "logreg_ranker", "lgbm_ranker", "v2_blend"]
HEAD = [("hit@3", "HitRate@3"), ("hit@10", "HitRate@10"), ("ndcg@10", "NDCG@10"), ("mrr", "MRR"), ("recall@10", "Recall@10")]


def cell(m):
    return "n/a" if m["mean"] is None else f"{m['mean']:.3f} [{m['lo']:.3f}, {m['hi']:.3f}]"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", default=None)
    ap.add_argument("--split", default="test", choices=["test", "valid"])
    ap.add_argument("--subsets", action="store_true", help="also print the cold-start / role subsets for HitRate@10 and NDCG@10")
    ap.add_argument("--health", action="store_true", help="also print the health table")
    a = ap.parse_args()
    rdir = C.cache_dir(a.cache) / "results"
    res = {}
    for f in sorted(rdir.glob("*.json")):
        r = json.loads(f.read_text(encoding="utf-8"))
        if r["split"] == a.split:
            res.setdefault((r["fold"], r["level"]), {})[r["model"]] = r
    if not res:
        raise SystemExit(f"no {a.split} results in {rdir}; run run_baselines.py first")
    for (fold, level), models in sorted(res.items()):
        ms = sorted(models, key=lambda m: ORDER.index(m) if m in ORDER else 99)
        n = models[ms[0]]["n"]
        d = models[ms[0]]["describe"]
        print(f"\n### Fold {fold}, level {level} ({a.split}): {n} queries, mean {d['positives_per_query']['mean']:.2f} positives, mean {d['candidates_per_query']['mean']:.0f} candidates, "
              f"{d['positives_in_pool_share']:.1%} of positives inside the pool; 95% bootstrap CI over queries\n")
        print("| Model | " + " | ".join(h for _, h in HEAD) + " |")
        print("|---|" + "---|" * len(HEAD))
        for m in ms:
            sub = models[m]["subsets"]["all"]["metrics"]
            print(f"| {m} | " + " | ".join(cell(sub[k]) for k, _ in HEAD) + " |")
        if a.subsets:
            names = list(models[ms[0]]["subsets"].keys())
            for metric in ("hit@10", "ndcg@10"):
                print(f"\n{metric} by subset (n in brackets)\n")
                print("| Subset | " + " | ".join(ms) + " |")
                print("|---|" + "---|" * len(ms))
                for s in names:
                    print(f"| {s} (n={models[ms[0]]['subsets'][s]['n']}) | " + " | ".join(cell(models[m]["subsets"][s]["metrics"][metric]) for m in ms) + " |")
        if a.health:
            print("\nHealth (top-10)\n")
            print("| Model | coverage@10 | mean popularity percentile | distinct colour families | latency ms/query |")
            print("|---|---|---|---|---|")
            for m in ms:
                h = models[m]["health"]
                f = lambda x, p=3: "n/a" if x is None else f"{x:.{p}f}"
                print(f"| {m} | {f(h['coverage'])} | {f(h['mean_pop_percentile'])} | {f(h['distinct_colour_families'], 2)} | {models[m]['latency_ms_per_query']:.3f} |")
    s1 = sorted((C.cache_dir(a.cache) / "stage1").glob(f"recall_*_{a.split}.json"))
    if s1:
        print("\nStage-1 candidate generation (upper bound of the two-stage rankers; from candidates.py)\n")
        print("| fold | level | queries | recall of all positives | of in-pool positives | pool ceiling | candidates/query |\n|---|---|---|---|---|---|---|")
        for f in s1:
            r = json.loads(f.read_text(encoding="utf-8"))
            print(f"| {r['fold']} | {r['level']} | {r['queries']} | {r['recall_of_all_positives']:.3f} | {r['recall_of_in_pool_positives']:.3f} | {r['in_pool_share']:.3f} | {r['candidates_per_query_mean']:.0f} |")
    print()


if __name__ == "__main__":
    main()
