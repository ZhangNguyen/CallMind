"""Run the baselines on the frozen query sets in .cache/reco and write .cache/reco/results/<model>_<fold>_<level>.json.
Usage (repo root): uv run --no-project --with numpy python -I bench/reco/run_baselines.py [--folds S,W] [--levels L1,L2] [--models random,popularity,lift,production]
                   [--split test|valid] [--cache .cache/reco] [--max-queries N]   (--max-queries is for smoke tests only; the result says so)"""
import argparse, json, sys, time
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import common as C
import baselines as B


def verify(cache, fold):
    man = json.loads((cache / fold / "manifest.json").read_text(encoding="utf-8"))
    bad = [n for n, f in man["files"].items() if C.sha256_file(cache / fold / n) != f["sha256"]]
    if bad:
        raise SystemExit(f"fold {fold}: files changed since build_eval.py ran (frozen set violated): {bad}")
    return man


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--folds", default="S,W")
    ap.add_argument("--levels", default="L1,L2")
    ap.add_argument("--models", default="random,popularity,lift,production")
    ap.add_argument("--split", default="test", choices=["test", "valid"])
    ap.add_argument("--cache", default=None)
    ap.add_argument("--max-queries", type=int, default=None)
    a = ap.parse_args()
    cfg, cache = C.load_config(), C.cache_dir(a.cache)
    (cache / "results").mkdir(parents=True, exist_ok=True)
    for fold in a.folds.split(","):
        man = verify(cache, fold)
        for level in a.levels.split(","):
            t0 = time.time()
            split = C.load_split(cache, fold, level, a.split, cfg, a.max_queries)
            print(f"[{fold} {level} {a.split}] {split.nq} queries, {len(split.groups)} candidate groups, loaded in {time.time() - t0:.1f}s", flush=True)
            if split.nq == 0:
                print("  no queries, skipped")
                continue
            for scorer in B.make_scorers(a.models.split(","), cfg, level, C.repo_root()):
                t1 = time.time()
                extra = {"queries_sha256": man["files"][f"{level}_{a.split}_queries.csv"]["sha256"], "positives_sha256": man["files"][f"{level}_{a.split}_positives.csv"]["sha256"],
                         "subsample_max_queries": a.max_queries}
                res = C.evaluate(split, scorer, extra=extra)
                name = f"{scorer.name}_{fold}_{level}" + ("" if a.split == "test" else "_valid") + ".json"
                (cache / "results" / name).write_text(json.dumps(res, indent=1) + "\n", encoding="utf-8")
                m = res["subsets"]["all"]["metrics"]
                print(f"  {scorer.name:<11} HR@3 {m['hit@3']['mean']:.4f}  HR@10 {m['hit@10']['mean']:.4f}  NDCG@10 {m['ndcg@10']['mean']:.4f}  MRR {m['mrr']['mean']:.4f}  ({time.time() - t1:.0f}s) -> {name}", flush=True)


if __name__ == "__main__":
    main()
