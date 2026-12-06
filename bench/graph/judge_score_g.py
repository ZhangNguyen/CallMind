"""P4 scoring for the graph recommender G (task G14), prereg_p4.md items 6-10. A separate file because bench/reco/judge_score.py is hashed by the freeze; it only imports it.
Usage: $PY bench/graph/judge_score_g.py [--dir .cache/graph/judge_g1] [--results .cache/graph/holdout/results.jsonl]   writes <dir>/report.md, which holds one line `GO FLOORS: met | not met`
(`not met (incomplete: n/N parsed)` plus the missing (run, base) list when any judge output is missing: such a run is never scored as if G had no outfits).
Unit = the base: per-base value = mean over its shown outfits, then over the runs; reported value = mean over the 80 bases + 95% percentile bootstrap CI (2,000 resamples, seed 7).
Only a base in key['empty'] (G truly had no outfits) gets W 1, defect 1, novelty 1, colour 1, context 1, serendipity 0; the page-fill view also imputes every missing slot of 3 the same way."""
import argparse, json, sys
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import candidates  # noqa: F401  graph candidates first: bench/reco has its own candidates.py (judge_export_g appends bench/reco after it)
import judge_export_g as X
import judge_score as JS

METRICS = ("wearability", "defect_any", "colour_harmony", "context_fit", "novelty", "serendipity")
MIN_W, MAX_D, FREQUENT = 3.70, 0.339, 10.0
BOOT_N, BOOT_SEED = 2000, 7
LABEL = "different catalog, not paired; packets mixed v3 and A1 outfits"
FIX = {  # proposals only (prereg item 10): nothing is added in P4
    "colour_clash": "drop lift-picked colours whose pair has n_ab < 50 and fall back to the most-sold colour",
    "too_many_accents": "limit the layer slot to neutral colours (one offline colour-group flag)",
    "flat_monotone": "colour.minLift above 1.0 so same-colour pairs lose their lift edge",
    "formality_mismatch": "one offline Jev formality pass over the catalog, filter candidates 2+ levels away",
    "occasion_mismatch": "same formality pass, plus the style label as a BM25 term for step 0 candidates",
    "season_mismatch": "A1's keyword warmth rule on candidates",
    "gender_mismatch": "hard gender filter on the layer slot (check candidates.py)",
    "implausible_layering": "block layer picks whose product type is already layered (e.g. outer over outer-like tops)",
    "other": "read other_text in out/*.json before deciding",
}


def g_rows(key, outputs):
    """One row per (run, request, letter): JS.combo_rows fields + position (G's style rank 1..3)."""
    return [{**r, "position": key["combo"][str(r["run"])][r["base"]][r["letter"]]["positions"]["G"]} for r in JS.combo_rows(key, outputs) if not r.get("meta")]


def g_base_values(rows, veto, bases=()):
    """{base: {metric: value}}: per run the mean over the base's rated outfits (veto: missing slots of 3 imputed), then over the runs; a base in `bases` without rows = the imputed values."""
    per = {}
    for r in rows:
        per.setdefault(int(r["base"]), {}).setdefault(r["run"], []).append(r)
    out = {}
    for b in sorted(set(per) | {int(x) for x in bases}):
        runs = []
        for rs in per.get(b, {}).values():
            v = {c: [x[c] for x in rs] for c in JS.CRITERIA}
            v["serendipity"] = [JS.serendipitous(x) for x in rs]
            v["defect_any"] = [1.0 if x["defects"] else 0.0 for x in rs]
            pad = [None] * (JS.PAGE - len(rs) if veto else 0)
            runs.append({k: (sum(a) + JS.IMPUTE[k] * len(pad)) / (len(a) + len(pad)) for k, a in v.items()})
        out[b] = {k: JS.mean([m[k] for m in runs]) for k in METRICS} if runs else {k: JS.IMPUTE[k] for k in METRICS}
    return out


def g_summary(values):
    """{metric: (mean, lo, hi)} over the bases with JS.boot_diff(n=2000, seed=7)."""
    return {k: JS.boot_diff([v[k] for v in values.values()], BOOT_N, BOOT_SEED) for k in METRICS}


def g_floors(summary, veto_summary):
    """prereg item 7, in the primary and the page-fill view -> [(criterion, ok, text)]. NaN never passes."""
    out = []
    for name, s in (("primary", summary), ("page-fill", veto_summary)):
        w, d = s["wearability"], s["defect_any"]
        out.append((f"{name}: wearability CI lower >= {MIN_W}", w[1] >= MIN_W, f"{w[0]:.2f} [{w[1]:.2f}, {w[2]:.2f}]"))
        out.append((f"{name}: defect incidence CI upper <= {100 * MAX_D:.1f}%", d[2] <= MAX_D, f"{100 * d[0]:.1f}% [{100 * d[1]:.1f}, {100 * d[2]:.1f}]"))
    return out


def g_extras(path, bases):
    """Item-8 run statistics from holdout/results.jsonl (read only) for the given bases; None when absent or empty."""
    if not Path(path).exists():
        return None
    res = {}
    for ln in Path(path).read_text(encoding="utf-8").splitlines():
        if ln.strip():
            x = json.loads(ln)
            if int(x["base"]) in {int(b) for b in bases}:
                res[x["base"]] = x["result"]
    if not res:
        return None
    R, outs = list(res.values()), [o for r in res.values() for o in r["outfits"]]
    rounds, tok = {}, {"input_tokens": 0, "output_tokens": 0}
    for r in R:
        for q in r["rounds"]:
            rounds.setdefault(q["name"], []).append(q["seconds"])
        for t in tok:
            tok[t] += (r.get("style_usage") or {}).get(t, 0)
    slots = {k: sum(r["slots"][k] for r in R) for k in ("lift", "top")}
    return {"bases": len(R), "round_seconds": {k: JS.mean(v) for k, v in rounds.items()}, "seconds": JS.mean([r["seconds"] for r in R]), "cost": sum(r["cost"] for r in R),
            "no_cost_calls": sum(r["no_cost_calls"] for r in R), "step0": tok, "dup_rate": sum(1 for o in outs if o["dup"]) / max(1, len(outs)),
            "distinct3": sum(1 for r in R if len(r["outfits"]) == 3 and len({frozenset((i["code"], i["colour"]) for i in o["items"]) for o in r["outfits"]}) == 3) / len(R),
            "lift_share": slots["lift"] / max(1, slots["lift"] + slots["top"])}


def _c(s, pct=False):
    m, lo, hi = s
    return f"{100 * m:.1f}% [{100 * lo:.1f}, {100 * hi:.1f}]" if pct else f"{m:.2f} [{lo:.2f}, {hi:.2f}]"


def g_report(key, outputs, fr, extras=None):
    rows = g_rows(key, outputs)
    bases = fr["holdout"]["bases"]
    empty = key.get("empty", [])  # impute only bases where G had no outfits, never a missing judge output
    pv, vv = g_base_values(rows, False, empty), g_base_values(rows, True, empty)
    ps, vs = g_summary(pv), g_summary(vv)
    floors = g_floors(ps, vs)
    missing = [(run, b) for run in sorted(key["combo"], key=int) for b in key["combo"][run] if b not in outputs.get(int(run), {})]
    met = all(f[1] for f in floors) and not missing
    runs = sorted(outputs)
    n_req = sum(len(v) for v in key["combo"].values())
    n_ok = n_req - len(missing)
    L = ["# P4 report: blind judge, graph recommender G", "",
         f"Judge outputs parsed: {n_ok} of {n_req} requests (runs present {runs}); outfits rated {len(rows)}; bases {len(bases)}, without outfits {len(key.get('empty', []))} (imputed: W 1, defect 1, novelty 1, colour 1, context 1, serendipity 0). Unit = the base; mean over bases [95% bootstrap CI, 2,000 resamples, seed 7].", "",
         f"GO FLOORS: {'met' if met else 'not met' + (f' (incomplete: {n_ok}/{n_req} parsed)' if missing else '')}", "", "| go floor (prereg item 7) | result | value |", "|---|---|---|"]
    L += [f"| {n} | {'ok' if ok else 'FAIL'} | {t} |" for n, ok, t in floors]
    if missing:
        L += ["", f"INCOMPLETE: no parsed judge output for {len(missing)} (run, base): " + ", ".join(f"r{r}/{b}" for r, b in missing) + ". Re-run run_judge_g1.cmd (resumable); the tables below cover only the parsed requests."]
    L += ["", "The owner decides go / no-go from this report; both floors must hold in both views.", "", "## Absolute scores (item 8)", "", "| metric | primary | page-fill |", "|---|---|---|"]
    for name, k, pct in (("wearability", "wearability", False), ("defect incidence (outfits with >= 1 defect)", "defect_any", True), ("colour harmony", "colour_harmony", False),
                         ("context fit", "context_fit", False), ("novelty", "novelty", False), ("judge-serendipity (novelty >= 4 and wearability >= 4)", "serendipity", True)):
        L.append(f"| {name} | {_c(ps[k], pct)} | {_c(vs[k], pct)} |")
    dr = JS.defect_rates(rows, ["G"])["G"]
    L += ["", f"## Defects by type (per 100 outfits, {dr['combos']} outfits, averaged over the runs; total {dr['total_per100']:.1f})", "", "| type | per 100 |", "|---|---|"]
    L += [f"| {t} | {v:.1f}{' (frequent)' if v >= FREQUENT else ''} |" for t, v in dr["per100"].items()] or ["| none | 0 |"]
    fq = [(t, v) for t, v in dr["per100"].items() if v >= FREQUENT]
    L += ["", f"## Enrichment (item 10): frequent types (>= {FREQUENT:.0f} per 100), cheapest fix proposed only; nothing is added in P4", ""]
    L += [f"- {t} ({v:.1f} per 100): {FIX.get(t, 'no proposal')}" for t, v in fq] or ["- none"]
    L += ["", f"`flat_monotone` per 100: {dr['per100'].get('flat_monotone', 0.0):.1f} (lift tends to favour same-colour pairs).", "", "## Per style rank (report only; outfit level over both runs)", "", "| rank | outfits | wearability | defect incidence |", "|---|---|---|---|"]
    for p in (1, 2, 3):
        rs = [r for r in rows if r["position"] == p]
        L.append(f"| {p} | {len(rs)} | {JS.mean([r['wearability'] for r in rs]):.2f} | {100 * JS.mean([1.0 if r['defects'] else 0.0 for r in rs]):.1f}% |")
    if len(runs) >= 2:
        k, n = JS.run_kappa(rows)
        L += ["", f"## Run-to-run quadratic-weighted kappa ({n} outfits rated in both runs)", "", "| " + " | ".join(JS.CRITERIA) + " |", "|---|---|---|---|", "| " + " | ".join(f"{k[c]:.2f}" for c in JS.CRITERIA) + " |"]
    else:
        L += ["", "Run-to-run kappa: only one run present."]
    L += ["", "## G run (from holdout/results.jsonl)", ""]
    if extras:
        e = extras
        L += [f"Bases with a result: {e['bases']}.", "", f"- latency per base {e['seconds']:.1f} s; per round: " + ", ".join(f"{k} {v:.1f} s" for k, v in e["round_seconds"].items()),
              f"- Jev cost total ${e['cost']:.4f} (${e['cost'] / e['bases']:.4f} per base; calls without a cost: {e['no_cost_calls']}); step-0 tokens in {e['step0']['input_tokens']}, out {e['step0']['output_tokens']}",
              f"- duplicate-resolution rate {100 * e['dup_rate']:.1f}% of outfits; bases with 3 distinct outfits {100 * e['distinct3']:.1f}%; candidate colours decided by lift {100 * e['lift_share']:.1f}%"]
    else:
        L.append("n/a (results.jsonl missing or empty)")
    r = fr["reference"]["A1"]
    L += ["", f"## Reference row (item 9; {LABEL}; not gated)", "", "| arm | wearability | defect incidence | colour | context fit | novelty | judge-serendipity |", "|---|---|---|---|---|---|---|",
          f"| G (this run, primary) | {ps['wearability'][0]:.2f} | {100 * ps['defect_any'][0]:.1f}% | {ps['colour_harmony'][0]:.2f} | {ps['context_fit'][0]:.2f} | {ps['novelty'][0]:.2f} | {100 * ps['serendipity'][0]:.1f}% |",
          f"| A1 (2026-12-05, {r['bases']} bases of the old 269-product catalog) | {r['wearability']:.2f} | {100 * r['defect_incidence']:.1f}% | {r['colour']:.2f} | {r['context_fit']:.2f} | {r['novelty']:.2f} | {100 * r['judge_serendipity']:.1f}% |",
          f"| v3 (same holdout, old production level) | {fr['reference']['v3']['wearability']:.2f} | {100 * fr['reference']['v3']['defect_incidence']:.1f}% | | | | |"]
    return "\n".join(L) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default=str(X.CACHE / "judge_g1"))
    ap.add_argument("--results", default=str(X.CACHE / "holdout" / "results.jsonl"))
    a = ap.parse_args(argv)
    d = Path(a.dir)
    fr = X.verify_freeze(d / "freeze.json")  # any changed hash, rubric or brain model stops scoring
    key = json.loads((d / "key.json").read_text(encoding="utf-8"))
    outputs = JS.load_outputs(d / "out", "combo")
    if not outputs:
        raise SystemExit(f"no outputs in {d / 'out'}: run bench/graph/run_judge_g1.cmd first")
    text = g_report(key, outputs, fr, g_extras(a.results, fr["holdout"]["bases"]))
    (d / "report.md").write_text(text, encoding="utf-8")
    print(text + f"written: {d / 'report.md'}")


if __name__ == "__main__":
    main()
