"""Stage 2: train the learned rankers on the VALID-period queries of each fold/level.
Usage (repo root; the OWNER runs this): uv run --no-project --with numpy --with lightgbm python -B -I bench/reco/train_ranker.py [--folds S,W] [--levels L1,L2] [--models logreg,lgbm] [--threads 8] [--max-queries N]
Data: valid queries + their stage-1 candidates (candidates.py); every feature comes from data before the VALID start (embeddings.py `<fold>/valid_*`, valid lift / pool popularity).
The test period is never read. Labels: 1 = the candidate was co-bought in the query's basket, 0 = any other stage-1 candidate. Queries with no positive among their candidates are dropped from
training (no gradient). Early stopping: a held-out slice of valid CUSTOMERS (crc32(customer) % 100 < holdout pct), never split inside a customer.
Saves .cache/reco/models/<fold>_<level>/{lgbm.txt, logreg.json, importance.json, train_manifest.json}."""
import argparse, json, sys, time, zlib
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import numpy as np
import common as C
import features as Fe
import candidates as Cand
import models as Mo


def holdout_mask(customers, pct):
    """Deterministic customer-level holdout: True = held-out customer."""
    return np.array([zlib.crc32(str(c).encode("utf-8")) % 100 < pct for c in customers], dtype=bool)


def build_dataset(ctx, customers, chunk=128):
    """Stage-1 rows of every query of ctx.split. Returns dict: X (n,F) float32, y (n,), qid (n,), sizes per query (in the order of `qids`), qids, cust, plus recall counters."""
    sp = ctx.split
    Xs, ys, qids, sizes, cust = [], [], [], [], []
    tot = kept = 0
    for g in sp.groups:
        if g.nc == 0:
            continue
        for s in range(0, len(g.qidx), chunk):
            qi = g.qidx[s:s + chunk]
            T = ctx.tensor(g, qi)
            cands, _ = Cand.select(ctx, T, g)
            X, sz = Cand.gather(T, cands)
            y = np.zeros(len(X), dtype=np.float32)
            o = 0
            for r, i in enumerate(qi):
                pos = g.position_of(sp.positives[i])
                lab = np.isin(cands[r], pos[pos >= 0])
                y[o:o + len(cands[r])] = lab
                tot += int(sp.q["n_pos"][i])
                kept += int(lab.sum())
                o += len(cands[r])
            Xs.append(X)
            ys.append(y)
            sizes.append(sz)
            qids.append(sp.q["qid"][qi])
            cust += [customers[int(sp.q["qid"][i])] for i in qi]
    if not Xs:
        raise SystemExit("no training rows")
    return {"X": np.concatenate(Xs), "y": np.concatenate(ys), "sizes": np.concatenate(sizes), "qids": np.concatenate(qids), "cust": np.array(cust, dtype=object),
            "positives_total": tot, "positives_retained": kept}


def subset(ds, qmask):
    """Rows of the queries where qmask (aligned with ds['qids']) is True."""
    rowmask = np.repeat(qmask, ds["sizes"])
    return {"X": ds["X"][rowmask], "y": ds["y"][rowmask], "sizes": ds["sizes"][qmask], "qids": ds["qids"][qmask], "cust": ds["cust"][qmask]}


def ndcg_at(y, pred, sizes, k=10):
    """Mean NDCG@k over the queries of a dataset slice, ranking only inside stage-1 candidates (diagnostic; the real metric is run_models.py)."""
    o, vals = 0, []
    disc = 1.0 / np.log2(np.arange(2, k + 2))
    for n in sizes:
        yy, pp = y[o:o + n], pred[o:o + n]
        o += n
        if yy.sum() == 0:
            continue
        top = yy[np.argsort(-pp, kind="stable")[:k]]
        ideal = np.sort(yy)[::-1][:k]
        vals.append(float((top * disc[:len(top)]).sum() / (ideal * disc[:len(ideal)]).sum()))
    return float(np.mean(vals)) if vals else float("nan")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--folds", default="S,W")
    ap.add_argument("--levels", default="L1,L2")
    ap.add_argument("--models", default="logreg,lgbm")
    ap.add_argument("--cache", default=None)
    ap.add_argument("--threads", type=int, default=0, help="LightGBM threads (0 = all cores)")
    ap.add_argument("--max-queries", type=int, default=None, help="smoke test only")
    a = ap.parse_args()
    from run_baselines import verify
    import shop as S
    cfg, cache = C.load_config(), C.cache_dir(a.cache)
    rc, seed = cfg["models"]["ranker"], cfg["models"]["seed"]
    want = set(a.models.split(","))
    shop = None
    for fold in a.folds.split(","):
        verify(cache, fold)
        for level in a.levels.split(","):
            t0 = time.time()
            sp = C.load_split(cache, fold, level, "valid", cfg, a.max_queries)
            if sp.nq == 0:
                print(f"[{fold} {level}] no valid queries, skipped")
                continue
            if level == "L2" and shop is None:
                shop = S.load_shop(C.repo_root())
            ctx = Fe.FeatureContext(sp, Fe.Artifacts(cache, fold, "valid", cfg), cfg, shop)
            custs = {int(r["qid"]): r["customer_id"] for r in C.read_rows(cache / fold / f"{level}_valid_queries.csv")}
            ds = build_dataset(ctx, custs)
            hold = holdout_mask(ds["cust"], rc["holdout_customer_pct"])
            has_pos = np.add.reduceat(ds["y"], np.concatenate([[0], np.cumsum(ds["sizes"])[:-1]])) > 0
            tr_m, ho_m = has_pos & ~hold, has_pos & hold
            tr, ho = subset(ds, tr_m), subset(ds, ho_m)
            info = {"fold": fold, "level": level, "features": ctx.names, "queries_valid": int(sp.nq), "queries_with_candidates": int(len(ds["sizes"])),
                    "queries_with_a_positive_among_candidates": int(has_pos.sum()), "queries_train": int(tr_m.sum()), "queries_holdout": int(ho_m.sum()),
                    "rows_train": int(len(tr["y"])), "rows_holdout": int(len(ho["y"])), "positive_rate_train": float(tr["y"].mean()) if len(tr["y"]) else None,
                    "stage1_recall_of_all_positives_valid": ds["positives_retained"] / max(1, ds["positives_total"]), "seed": seed, "holdout_customer_pct": rc["holdout_customer_pct"]}
            print(f"[{fold} {level}] valid: {sp.nq} queries -> train {info['queries_train']} / holdout {info['queries_holdout']} queries, {info['rows_train']} rows, "
                  f"stage-1 recall {info['stage1_recall_of_all_positives_valid']:.3f}  (features {time.time() - t0:.0f}s)", flush=True)
            if info["queries_train"] < 50:
                print("  WARNING: fewer than 50 training queries; the models below are not trustworthy")
            md = Mo.model_dir(cache, fold, level)
            md.mkdir(parents=True, exist_ok=True)
            imp = {}
            if "logreg" in want:
                t1 = time.time()
                lr = Mo.LogReg(rc["logreg"]["l2"], rc["logreg"]["max_iter"], ctx.names).fit(tr["X"], tr["y"])
                lr.save(md / "logreg.json")
                info["logreg"] = {"loss_first_last": [lr.loss_history[0], lr.loss_history[-1]], "iterations": len(lr.loss_history) - 1,
                                  "holdout_ndcg10_within_candidates": ndcg_at(ho["y"], lr.predict(ho["X"]), ho["sizes"]) if len(ho["y"]) else None, "seconds": round(time.time() - t1, 1)}
                imp["logreg_standardised_coefficients"] = dict(zip(ctx.names, lr.w.tolist()))
                print(f"  logreg: {info['logreg']}", flush=True)
            if "lgbm" in want:
                try:
                    import lightgbm as lgb
                except ImportError:
                    raise SystemExit("lightgbm is not installed: uv run --no-project --with numpy --with lightgbm ... (or pass --models logreg)")
                t1 = time.time()
                P = dict(rc["lgbm"])
                eval_at = P.pop("eval_at")
                est = lgb.LGBMRanker(objective="lambdarank", random_state=seed, n_jobs=a.threads or -1, deterministic=True, force_row_wise=True, verbosity=-1, **P)
                kw = {}
                if info["queries_holdout"] >= 50:
                    kw = {"eval_set": [(ho["X"], ho["y"])], "eval_group": [ho["sizes"].tolist()], "eval_at": [eval_at],
                          "callbacks": [lgb.early_stopping(rc["early_stopping_rounds"], verbose=False), lgb.log_evaluation(50)]}
                else:
                    print("  holdout has < 50 queries: no early stopping, fixed n_estimators")
                est.fit(tr["X"], tr["y"], group=tr["sizes"].tolist(), **kw)
                best = int(est.best_iteration_ or est.n_estimators)
                est.booster_.save_model(str(md / "lgbm.txt"), num_iteration=best)
                imp["lgbm_gain"] = dict(zip(ctx.names, est.booster_.feature_importance("gain", iteration=best).tolist()))
                imp["lgbm_split"] = dict(zip(ctx.names, est.booster_.feature_importance("split", iteration=best).tolist()))
                pred_ho = est.booster_.predict(ho["X"], num_iteration=best) if len(ho["y"]) else None
                info["lgbm"] = {"best_iteration": best, "params": P, "eval_at": eval_at, "holdout_ndcg10_within_candidates": ndcg_at(ho["y"], pred_ho, ho["sizes"]) if pred_ho is not None else None,
                                "seconds": round(time.time() - t1, 1)}
                tot = sum(imp["lgbm_gain"].values()) or 1.0
                print(f"  lgbm: best_iteration {best}, holdout ndcg@10 (within candidates) {info['lgbm']['holdout_ndcg10_within_candidates']}  ({time.time() - t1:.0f}s)")
                for n, v in sorted(imp["lgbm_gain"].items(), key=lambda kv: -kv[1])[:6]:
                    print(f"    gain {v / tot:6.1%}  {n}")
            (md / "importance.json").write_text(json.dumps(imp, indent=1) + "\n", encoding="utf-8")
            (md / "train_manifest.json").write_text(json.dumps(info, indent=1) + "\n", encoding="utf-8")
    print("done")


if __name__ == "__main__":
    main()
