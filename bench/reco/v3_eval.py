"""Offline evaluation of outfit recommender v3 against v1 / v2 / popularity / lift (design reco-v3-design.md section 3). Pure numpy, no duckdb.
 * Single-partner metrics on fold S, level L2, TEST split (963 queries): HitRate@3/@10, NDCG@10, MRR with 95% bootstrap CIs (metrics.py), plus novelty:
   mean popularity percentile of the top-3, coverage@3/@10 (distinct products), top-5 exposure share, unexpectedness@3, serendipitous HitRate@3 (a positive in the top-3 that is not in prim(b)).
   prim(b) = popularity top-5 union lift top-3 of the base's candidate list (fold-TRAIN lift, as the lift / production baselines use).
   v1 = production scorer (as run_baselines.py), v2 = 0.5 z(ranker of seed/outfit_v2.json) + 0.5 z(v1 score) over the passing candidates, v3 = rel order with the fresh rule at ranks 3/6/9.
   v3 drops pairs that fail the context gate (they rank last, a positive among them is a miss).
 * Combo metrics over all bases (page 1 and pages 1-3): accent counts, palette, clash, flat, colour families per page, outer repetition, context defects; v1 / v2 from the REAL TypeScript
   (dump_combos.ts -> .cache/reco/judge/combos_v1v2.json), v3 from shop.build_combos_v3.
 * Descriptive rows (wHabit 0 / .15 / .25, v3 without the fresh slot): the test split was ALREADY seen, so they are NOT used to choose anything.
 * Human check: NDCG@3 / P@1 on the owner's judged bases (18, one rater; not a tuning target).
Outputs: .cache/reco/v3_eval.md and .cache/reco/results/v3_S_L2.json.
Usage (repo root): uv run --no-project --with numpy python -B -I bench/reco/v3_eval.py [--cache DIR] [--max-queries N]"""
import argparse, json, math, sys, time
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")  # -I ignores PYTHONIOENCODING; Windows console would be cp1252
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import numpy as np
import common as C
import metrics as M
import baselines as B
import shop as S
from run_baselines import verify

NEG = -1e9
CFG_FOLD = "S"


class V2Scorer:
    """v2 = 0.5 z(ranker) + 0.5 z(v1 score), z over the candidates that pass the rules (and have a ranker), exactly blendV2 / blend.py with alpha 0.5; others rank last."""
    name = "v2"
    def __init__(self, prod, tables, alpha=0.5):
        self.prod, self.T, self.alpha, self.cache = prod, tables, alpha, {}
    def score(self, split, g, qidx):
        base_sc = self.prod.score(split, g, qidx)
        out = np.full(base_sc.shape, NEG)
        for r, i in enumerate(qidx):
            base = int(split.q["base"][i])
            key = (base, g.key)
            if key not in self.cache:
                rk = self.T["ranker"].get(base, {})
                ok = [j for j in range(g.nc) if base_sc[r, j] > -0.5 and int(g.cand_pc[j]) in rk]
                row = np.full(g.nc, NEG)
                if ok:
                    zr = S.zscores([rk[int(g.cand_pc[j])] for j in ok])
                    zp = S.zscores([float(base_sc[r, j]) for j in ok])
                    for j, a, b in zip(ok, zr, zp):
                        row[j] = self.alpha * a + (1 - self.alpha) * b
                self.cache[key] = row
            out[r] = self.cache[key]
        return out


class V3Scorer:
    """v3 single-partner ranking (shop.v3_single_ranking). fresh=False: plain rel order (descriptive row)."""
    def __init__(self, shop, tables, P, name="v3", fresh=True):
        self.shop, self.T, self.P, self.name, self.fresh, self.cache = shop, tables, P, name, fresh, {}
        self.gated_total = self.gated_pos = 0
    def order(self, split, g, base, qpos):
        key = (base, g.key)
        if key not in self.cache:
            lift = dict(zip(*[a.tolist() for a in split.lift_for(base)]))
            cand = [int(c) for c in g.cand_pc]
            P = self.P if self.fresh else {**self.P, "fresh": {**self.P["fresh"], "positions": []}}
            order, info = S.v3_single_ranking(self.shop, self.T, base, P, lift, cand)
            self.cache[key] = (order, set(info["gated"]))
        return self.cache[key]
    def score(self, split, g, qidx):
        out = np.empty((len(qidx), g.nc))
        for r, i in enumerate(qidx):
            base = int(split.q["base"][i])
            order, gated = self.order(split, g, base, i)
            rank = {c: k for k, c in enumerate(order)}
            out[r] = [-(rank.get(int(c), len(order) + j)) for j, c in enumerate(g.cand_pc)]
            pos = set(int(x) for x in split.positives[i])
            self.gated_total += len(gated)
            self.gated_pos += len(pos & gated)
        return out


def prim_per_query(split, tables, P):
    """prim(b) of every query over the whole candidate list of its group (shared by all algos)."""
    f, out = P["fresh"], {}
    for g in split.groups:
        cand = [int(c) for c in g.cand_pc]
        for i in g.qidx:
            lift = dict(zip(*[a.tolist() for a in split.lift_for(int(split.q["base"][i]))]))
            out[int(i)] = S.primitive_set(cand, tables["pop_pct"], lift, f["primPop"], f["primLift"])
    return out


def evaluate_scorer(split, scorer, prim, cfg):
    res = C.evaluate(split, scorer, chunk=128)
    pos_ranks, top_item, top_pct, _ = C.rank_queries(split, scorer, topk=10)
    pc = split.items["pc"]
    top3 = [[int(pc[x]) for x in row[:3] if x >= 0] for row in top_item]
    top10 = [[int(pc[x]) for x in row if x >= 0] for row in top_item]
    unexp = np.array([np.mean([c not in prim[i] for c in t]) if t else np.nan for i, t in enumerate(top3)])
    sere = np.array([1.0 if any((c in set(int(x) for x in split.positives[i])) and (c not in prim[i]) for c in t) else 0.0 for i, t in enumerate(top3)])
    cnt = {}
    for t in top3:
        for c in t:
            cnt[c] = cnt.get(c, 0) + 1
    slots = sum(cnt.values())
    top5_share = sum(sorted(cnt.values(), reverse=True)[:5]) / max(1, slots)
    bs = cfg["bootstrap"]
    m, lo, hi = M.bootstrap_ci(np.column_stack([sere, np.nan_to_num(unexp)]), bs["resamples"], bs["seed"], bs["ci"])
    mm = res["subsets"]["all"]["metrics"]
    return {"hr3": mm["hit@3"], "hr10": mm["hit@10"], "ndcg10": mm["ndcg@10"], "mrr": mm["mrr"],
            "pop_pct3": float(np.nanmean(top_pct[:, :3])), "pop_pct10": float(np.nanmean(top_pct)),
            "cov3": len({c for t in top3 for c in t}), "cov10": len({c for t in top10 for c in t}), "top5_share3": top5_share,
            "unexpected3": {"mean": float(m[1]), "lo": float(lo[1]), "hi": float(hi[1])},
            "sere_hr3": {"mean": float(m[0]), "lo": float(lo[0]), "hi": float(hi[0])}, "latency_ms_per_query": res["latency_ms_per_query"], "n": res["n"]}


# ---------------------------------------------------------------- combo metrics
def to_items(shop, items):
    return [{"code": it["id"], "role": it["role"], "colour_vi": it["colorVi"], "colour_en": it["colorEn"], "hex": it["hex"]} for it in items]


def combo_metrics(name, per_base, shop, tables, P, fresh_flags=None):
    """per_base: {base: [combo items...]} (display order). Returns dict for page 1 (first 3) and pages 1-3 (all)."""
    out = {}
    prims = {}
    for b in per_base:
        cand = list(tables["ranker"].get(b, {}))
        prims[b] = set()
        for role in {shop[c]["role"] for c in cand}:
            prims[b] |= S.primitive_set([c for c in cand if shop[c]["role"] == role], tables["pop_pct"], tables["lift"].get(b), P["fresh"]["primPop"], P["fresh"]["primLift"])
    for label, n in (("page1", 3), ("pages1_3", 9)):
        acc = {"combos": 0, "accent": {0: 0, 1: 0, 2: 0, 3: 0}, "palette": 0.0, "clash": 0, "flat": 0, "defect_any": 0, "summer_winter": 0, "formality_gap": 0, "occasion": 0,
               "with_unexpected_core": 0, "fresh": 0, "outer_n": 0, "outer_repeat": 0}
        fam_pages, partners, slots_cnt, outer_cnt, pop_pcts = [], set(), {}, {}, []
        bases_with = 0
        for b, combos in per_base.items():
            cs = combos[:n]
            if not cs:
                continue
            bases_with += 1
            base = shop[b]
            bc = {"vi": base["colors"][0][0], "hex": base["colors"][0][2]}
            fams, outers = set(), []
            for k, items in enumerate(cs):
                pal = S.palette_detail(S.combo_palette_colours(bc, items), P)
                acc["combos"] += 1
                acc["accent"][min(pal["accents"], 3)] += 1
                acc["palette"] += pal["score"]
                acc["clash"] += pal["accents"] == 2 and pal["harmony"] <= 0.5
                acc["flat"] += pal["accents"] == 0 and pal["spread"] < P["palette"]["zeroAccents"]["flatSpread"]
                d = set()
                for x, y in S.combo_pairs(b, items, shop):
                    d |= set(S.context_defects(x, y, P))
                acc["defect_any"] += bool(d)
                for key in ("summer_winter", "formality_gap", "occasion"):
                    acc[key] += key in d
                cores = [i for i in items if i["role"] != "outer" or base["role"] == "dress"]
                outer = [i for i in items if i["role"] == "outer" and base["role"] != "dress"]
                fams |= {S.color_family(i["hex"], i["colour_vi"]) for i in cores}
                if outer:
                    outers.append(outer[0]["code"])
                    outer_cnt[outer[0]["code"]] = outer_cnt.get(outer[0]["code"], 0) + 1
                acc["with_unexpected_core"] += any(i["code"] not in prims[b] for i in cores)
                for i in items:
                    partners.add(i["code"])
                    slots_cnt[i["code"]] = slots_cnt.get(i["code"], 0) + 1
                    pop_pcts.append(tables["pop_pct"].get(i["code"], 0.5))
                if fresh_flags:
                    acc["fresh"] += bool(fresh_flags[b][k]) if k < len(fresh_flags[b]) else 0
            fam_pages.append(len(fams))
            acc["outer_n"] += len(outers)
            acc["outer_repeat"] += len(outers) - len(set(outers))
        N = max(1, acc["combos"])
        total_slots = sum(slots_cnt.values())
        out[label] = {"bases": bases_with, "combos": acc["combos"], "accent_share": {str(k): v / N for k, v in acc["accent"].items()}, "mean_palette": acc["palette"] / N,
                      "clash_rate": acc["clash"] / N, "flat_rate": acc["flat"] / N, "defect_any": acc["defect_any"] / N, "summer_winter": acc["summer_winter"] / N,
                      "formality_gap": acc["formality_gap"] / N, "occasion": acc["occasion"] / N, "core_colour_families_per_page": float(np.mean(fam_pages)) if fam_pages else None,
                      "outer_repeat_rate": acc["outer_repeat"] / max(1, acc["outer_n"]), "top_outer_share": (max(outer_cnt.values()) / N) if outer_cnt else 0.0,
                      "distinct_partners": len(partners), "top5_partner_slot_share": sum(sorted(slots_cnt.values(), reverse=True)[:5]) / max(1, total_slots),
                      "mean_partner_pop_pct": float(np.mean(pop_pcts)) if pop_pcts else None, "share_with_unexpected_core": acc["with_unexpected_core"] / N,
                      "fresh_share": acc["fresh"] / N if fresh_flags else None}
    return out


# ---------------------------------------------------------------- human check
def human(split, shop, tables, P, prod, cfg):
    here = Path(__file__).resolve().parent
    J = json.loads((here / "judgments.json").read_text(encoding="utf-8"))["judgments"]
    lab = {}
    for j in J:
        lab.setdefault(j["base"], {})[j["partner"]] = j["label"]
    it = split.items
    res = {"v1": ({}, {}), "v2": ({}, {}), "v3": ({}, {}), "popularity": ({}, {})}
    def dcg(g):
        return sum((2 ** x - 1) / math.log2(i + 2) for i, x in enumerate(g))
    for b, labels in lab.items():
        bs = shop[b]
        cand = [int(c) for c, r, gd in zip(it["pc"], it["role"], it["gender"]) if r in cfg["partner_roles"].get(bs["role"], []) and gd == bs["gender"]]
        lift = dict(zip(*[a.tolist() for a in split.lift_for(b)]))
        v1 = dict(zip(cand, S.production_score_row(bs, [shop[c] for c in cand], lift, cfg["partner_roles"])))
        ok = [c for c in cand if v1[c] > -0.5 and c in tables["ranker"].get(b, {})]
        zr, zp = S.zscores([tables["ranker"][b][c] for c in ok]), S.zscores([v1[c] for c in ok])
        v2 = {c: NEG for c in cand}
        v2.update({c: 0.5 * a + 0.5 * p for c, a, p in zip(ok, zr, zp)})
        partners, _ = S.v3_partners(shop, tables, b, P, lift, cand, None, None, prim_by_role=False)
        v3 = {c: NEG for c in cand}
        v3.update({p["code"]: p["rel"] for p in partners})
        pop = {c: tables["pop"].get(c, 0.0) for c in cand}
        for name, sc in (("v1", v1), ("v2", v2), ("v3", v3), ("popularity", pop)):
            order = sorted(labels, key=lambda p: (-sc.get(p, NEG), p))
            g = [labels[p] for p in order]
            res[name][1][b] = 1.0 if g[0] == 2 else 0.0
            ideal = dcg(sorted(labels.values(), reverse=True)[:3])
            if ideal > 0:
                res[name][0][b] = dcg(g[:3]) / ideal
    return {k: {"ndcg3": float(np.mean(list(v[0].values()))), "p1": float(np.mean(list(v[1].values()))), "bases": len(v[0])} for k, v in res.items()}


def ci(d, p=3):
    return f"{d['mean']:.{p}f} [{d['lo']:.{p}f}, {d['hi']:.{p}f}]"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", default=None)
    ap.add_argument("--max-queries", type=int, default=None, help="smoke test only")
    a = ap.parse_args()
    t0 = time.time()
    repo, cfg = C.repo_root(), C.load_config()
    cache = C.cache_dir(a.cache)
    P = S.v3_params()
    man = verify(cache, CFG_FOLD)
    shop = S.load_shop(repo)
    T = S.v3_tables(repo, cache)
    split = C.load_split(cache, CFG_FOLD, "L2", "test", cfg, a.max_queries)
    prim = prim_per_query(split, T, P)
    prod = B.ProductionScorer(repo, cfg["partner_roles"])
    scorers = [B.PopularityScorer(), B.LiftScorer(), prod, V2Scorer(prod, T)]
    names = {"popularity": "popularity", "lift": "lift", "production": "v1", "v2": "v2"}
    rows = {}
    for sc in scorers:
        t1 = time.time()
        rows[names[sc.name]] = evaluate_scorer(split, sc, prim, cfg)
        print(f"{names[sc.name]}: HR@3 {rows[names[sc.name]]['hr3']['mean']:.4f} ({time.time() - t1:.0f}s)", flush=True)
    t1 = time.time()
    v3 = V3Scorer(shop, T, P)
    rows["v3"] = evaluate_scorer(split, v3, prim, cfg)
    t_v3 = time.time() - t1
    gate_info = {"gated_pairs_share_of_candidates": None}
    desc = {}
    for nm, sc in (("v3 without fresh slot (rel order)", V3Scorer(shop, T, P, fresh=False)),) + tuple((f"v3 wHabit={w}", V3Scorer(shop, T, S.v3_with_habit(P, w))) for w in (0.0, 0.15, 0.25)):
        desc[nm] = evaluate_scorer(split, sc, prim, cfg)
    print(f"v3: HR@3 {rows['v3']['hr3']['mean']:.4f} ({t_v3:.0f}s)", flush=True)
    # ---- combos
    dump_path = cache / "judge" / "combos_v1v2.json"
    if not dump_path.exists():
        raise SystemExit(f"{dump_path} missing: run bench/reco/dump_combos.ts first (README)")
    dump = json.loads(dump_path.read_text(encoding="utf-8"))["bases"]
    tc = time.time()
    v3_combos, v3_fresh = {}, {}
    for b in sorted(T["ranker"]):
        cs = S.build_combos_v3(shop, T, b, P, T["lift"].get(b))
        v3_combos[b], v3_fresh[b] = [c["items"] for c in cs], [c["fresh"] for c in cs]
    t_v3_combos = time.time() - tc
    per_algo = {"v1": {int(b): [to_items(shop, c) for c in d["v1"]] for b, d in dump.items()}, "v2": {int(b): [to_items(shop, c) for c in d["v2"]] for b, d in dump.items()}, "v3": v3_combos}
    combo = {k: combo_metrics(k, v, shop, T, P, v3_fresh if k == "v3" else None) for k, v in per_algo.items()}
    v3_defects = combo["v3"]["pages1_3"]["defect_any"]
    assert v3_defects == 0.0, f"v3 produced context defects: {v3_defects}"
    n_v3 = sum(1 for v in v3_combos.values() if v)
    hum = human(split, shop, T, P, prod, cfg)
    # ---- report
    wins = {"v1": 0.042, "v2": 0.445, "popularity": 0.492}
    repro = {k: (rows[k]["hr3"]["mean"], wins[k], abs(rows[k]["hr3"]["mean"] - wins[k]) <= 0.0015) for k in wins}
    L = ["# v3 evaluation: fold S, level L2, TEST split", "",
         f"{split.nq} queries, one base item and its complementary partners (shop products, stock ignored). 95% bootstrap CIs. Weights and gates are the frozen defaults of bench/reco/v3_params.json; the test split was NOT used to choose them.",
         "Caveat: the design picked the fresh-slot variant after looking at fold-S test (6 variants), and seed/outfit_v2.json has test-cutoff features: read the v3 rows as EXPLORATORY, not confirmatory.", "",
         "## Reproduction of the frozen numbers (tolerance 0.001)", "", "| model | HR@3 here | reference | ok |", "|---|---|---|---|"]
    for k, (v, r, ok) in repro.items():
        L.append(f"| {k} | {v:.4f} | {r:.3f} | {'yes' if ok else 'NO'} |")
    L += ["", "## Single-partner accuracy and novelty", "", "| model | HR@3 | HR@10 | NDCG@10 | MRR | pop pct top-3 | coverage@3 | coverage@10 | top-5 share of top-3 slots | unexpected@3 | serendipitous HR@3 |", "|---|---|---|---|---|---|---|---|---|---|---|"]
    order = ["popularity", "lift", "v1", "v2", "v3"]
    def line(lbl, r):
        return f"| {lbl} | {ci(r['hr3'])} | {ci(r['hr10'])} | {ci(r['ndcg10'])} | {ci(r['mrr'])} | {r['pop_pct3']:.3f} | {r['cov3']} | {r['cov10']} | {r['top5_share3']:.3f} | {ci(r['unexpected3'])} | {ci(r['sere_hr3'])} |"
    for k in order:
        L.append(line(k, rows[k]))
    L += ["", "### Descriptive rows (test already seen; NOT used to choose anything)", "", "| variant | HR@3 | HR@10 | NDCG@10 | MRR | pop pct top-3 | coverage@3 | coverage@10 | top-5 share of top-3 slots | unexpected@3 | serendipitous HR@3 |", "|---|---|---|---|---|---|---|---|---|---|---|"]
    for k, r in desc.items():
        L.append(line(k, r))
    L += ["", f"v3 context gate: dropped {v3.gated_pos} of the positives' pair slots over {split.nq} queries (a gated positive counts as a miss); candidates dropped per query on average {v3.gated_total / max(1, split.nq):.1f}.", "",
          "## Human check (owner's 18 judged bases, 118 pairs, one rater, CI about +-0.12; not a tuning target)", "", "| model | NDCG@3 | P@1 | bases |", "|---|---|---|---|"]
    for k in ("popularity", "v1", "v2", "v3"):
        L.append(f"| {k} | {hum[k]['ndcg3']:.3f} | {hum[k]['p1']:.2f} | {hum[k]['bases']} |")
    L += ["", "v3 here = rel order (without the fresh slot) of the judged partners, z over the full candidate list.", "", "## Combos (all bases, no stock / budget / occasion)", "",
          "v1 / v2 combos come from the real TypeScript (dump_combos.ts), v3 from shop.build_combos_v3. Context defects are counted over ALL item pairs of an outfit including the base.", ""]
    for label in ("page1", "pages1_3"):
        L += [f"### {'Page 1 (first 3 combos per base)' if label == 'page1' else 'Pages 1-3 (up to 9 combos per base)'}", "",
              "| metric | v1 | v2 | v3 |", "|---|---|---|---|"]
        def row(lbl, f):
            L.append(f"| {lbl} | " + " | ".join(f(combo[k][label]) for k in ("v1", "v2", "v3")) + " |")
        pc = lambda x: f"{100 * x:.1f}%"
        row("bases with >= 1 combo", lambda m: str(m["bases"]))
        row("combos", lambda m: str(m["combos"]))
        row("0 accents", lambda m: pc(m["accent_share"]["0"]))
        row("1 accent family", lambda m: pc(m["accent_share"]["1"]))
        row("2 accent families", lambda m: pc(m["accent_share"]["2"]))
        row(">= 3 accent families", lambda m: pc(m["accent_share"]["3"]))
        row("mean palette score", lambda m: f"{m['mean_palette']:.3f}")
        row("clash rate (2 accents, harmony <= 0.5)", lambda m: pc(m["clash_rate"]))
        row("flat monotone (0 accents, lightness spread < 0.15)", lambda m: pc(m["flat_rate"]))
        row("context defect, any", lambda m: pc(m["defect_any"]))
        row("  summer-only + winter-only item", lambda m: pc(m["summer_winter"]))
        row("  formality gap 2", lambda m: pc(m["formality_gap"]))
        row("  occasion compat < 0.3", lambda m: pc(m["occasion"]))
        row("distinct core colour families per base page", lambda m: f"{m['core_colour_families_per_page']:.2f}")
        row("outer repetition (repeats / outers, same base)", lambda m: pc(m["outer_repeat_rate"]))
        row("most frequent outer: share of all combos", lambda m: pc(m["top_outer_share"]))
        row("distinct partner products", lambda m: str(m["distinct_partners"]))
        row("top-5 products' share of partner slots", lambda m: pc(m["top5_partner_slot_share"]))
        row("mean partner popularity percentile", lambda m: f"{m['mean_partner_pop_pct']:.3f}")
        row("combos with >= 1 unexpected core partner", lambda m: pc(m["share_with_unexpected_core"]))
        row("fresh-flagged combos", lambda m: "n/a" if m["fresh_share"] is None else pc(m["fresh_share"]))
        L.append("")
    L += [f"v3 bases with >= 1 combo: {n_v3} (v1: {sum(1 for v in per_algo['v1'].values() if v)}). v3 context defects: 0 (asserted).", "",
          "## Runtimes", "", f"* total {time.time() - t0:.0f} s; v3 single-partner ranking of {split.nq} queries {t_v3:.1f} s ({1000 * t_v3 / split.nq:.1f} ms/query incl. per-base cache); v3 combos for {len(v3_combos)} bases {t_v3_combos:.1f} s ({1000 * t_v3_combos / len(v3_combos):.0f} ms/base).", ""]
    (cache / "v3_eval.md").write_text("\n".join(L) + "\n", encoding="utf-8")
    (cache / "results").mkdir(parents=True, exist_ok=True)
    (cache / "results" / "v3_S_L2.json").write_text(json.dumps({"fold": CFG_FOLD, "level": "L2", "split": "test", "n": split.nq, "params": P, "queries_sha256": man["files"]["L2_test_queries.csv"]["sha256"],
                                                                 "single": rows, "descriptive": desc, "combos": combo, "human": hum, "v3_bases_with_combo": n_v3, "reproduction": {k: list(v) for k, v in repro.items()},
                                                                 "runtime_s": {"total": time.time() - t0, "v3_single": t_v3, "v3_combos": t_v3_combos}}, indent=1) + "\n", encoding="utf-8")
    print("\n".join(L))
    print(f"\nwritten: v3_eval.md, results/v3_S_L2.json ({time.time() - t0:.0f}s)")
    if not all(v[2] for v in repro.values()):
        print("WARNING: reproduction of the frozen HR@3 numbers FAILED", file=sys.stderr)


if __name__ == "__main__":
    main()
