"""Scores the LLM-judge outputs (.cache/reco/judge/out/*.json written by judge_gpt.mjs) with the key written by judge_export.py. Pure Python (no numpy).
Combo mode: per-algo mean per criterion (the BASE is the unit; a deduplicated combo counts for every algo that produced it), paired bootstrap v3-v1 and v3-v2 over bases (1,000 resamples,
fixed seed), defects per 100 combos, judge-serendipity = share of combos with novelty >= 4 AND wearability >= 4, best / worst win rates, run-to-run quadratic-weighted kappa; runs present
are averaged. Pre-registered primary: v3 beats v2 on judge-serendipity with wearability non-inferior (margin -0.2).
Pair mode: quadratic-weighted kappa, Spearman and the confusion matrix against the owner's labels (judgments.json via key.json) = judge validity; check this BEFORE quoting any judge number.
A1 mode (key.json has "arms" containing v3 and A1; round 4, proposal_r4.md section 6 + .superpowers/.../reco-loop/a1_decisions.md): per-base values (mean of the runs): W = mean wearability, D = share of the arm's page-1
combos with >= 1 defect, N, colour, serendipity. An EMPTY page counts W 1, D 1, novelty 1, colour 1, serendipity 0; a short page the mean of the shown combos. Paired bootstrap over bases (2,000 resamples, seed 7).
VERDICT PASS = wearability CI lower > 0 AND defect incidence CI upper < +0.05 (tolerance) AND novelty CI lower > -0.25 AND serendipity CI lower > -0.10 AND colour CI lower > -0.25 AND the short-page veto
(every missing slot of a page of 3 imputed as W 1 + defect, novelty / colour 1, serendipity 0, for BOTH arms; wearability and defect criteria recomputed) holds. Defect reduction (CI upper < 0) is a secondary.
Usage (repo root): uv run --no-project --with numpy python -B -I bench/reco/judge_score.py [--dir .cache/reco/judge]   (numpy is not needed)"""
import argparse, json, math, random, sys
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")  # -I ignores PYTHONIOENCODING; Windows console would be cp1252

CRITERIA = ["colour_harmony", "context_fit", "novelty", "wearability"]
ALGOS = ["v1", "v2", "v3"]
BOOT_SEED = 20261209
BOOT_N = 1000
MARGIN = -0.2
A1_BOOT_SEED = 7
A1_BOOT_N = 2000
PAGE = 3
# A1 release criteria (a1_decisions.md decision 3)
A1_TOL_D = 0.05      # defect incidence CI upper must stay below +5 pts (a tolerance, not evidence of improvement)
A1_MIN_N = -0.25
A1_MIN_SER = -0.10
A1_MIN_C = -0.25


# ---------------------------------------------------------------- statistics
def qwk(a, b, cats):
    """Quadratic-weighted kappa of two equal-length label lists over the ordered categories `cats` (NaN when undefined)."""
    n = len(a)
    if n == 0 or len(set(cats)) < 2:
        return float("nan")
    k = len(cats)
    idx = {c: i for i, c in enumerate(cats)}
    O = [[0.0] * k for _ in range(k)]
    for x, y in zip(a, b):
        O[idx[x]][idx[y]] += 1
    ra = [sum(O[i]) for i in range(k)]
    rb = [sum(O[i][j] for i in range(k)) for j in range(k)]
    num = den = 0.0
    for i in range(k):
        for j in range(k):
            w = (i - j) ** 2 / (k - 1) ** 2
            num += w * O[i][j]
            den += w * ra[i] * rb[j] / n
    return 1.0 - num / den if den > 0 else float("nan")


def ranks(xs):
    order = sorted(range(len(xs)), key=lambda i: xs[i])
    r = [0.0] * len(xs)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and xs[order[j + 1]] == xs[order[i]]:
            j += 1
        for t in range(i, j + 1):
            r[order[t]] = (i + j) / 2 + 1
        i = j + 1
    return r


def spearman(a, b):
    """Spearman rho with ties handled (Pearson correlation of the average ranks)."""
    if len(a) < 2:
        return float("nan")
    ra, rb = ranks(a), ranks(b)
    ma, mb = sum(ra) / len(ra), sum(rb) / len(rb)
    cov = sum((x - ma) * (y - mb) for x, y in zip(ra, rb))
    va, vb = sum((x - ma) ** 2 for x in ra), sum((y - mb) ** 2 for y in rb)
    return cov / math.sqrt(va * vb) if va > 0 and vb > 0 else float("nan")


def mean(xs):
    xs = [x for x in xs if x is not None and not (isinstance(x, float) and math.isnan(x))]
    return sum(xs) / len(xs) if xs else float("nan")


def boot_diff(d, n=BOOT_N, seed=BOOT_SEED):
    """d: per-base paired differences. Mean and 95% percentile bootstrap CI over bases (resample bases with replacement)."""
    d = [x for x in d if not math.isnan(x)]
    if not d:
        return float("nan"), float("nan"), float("nan")
    rng = random.Random(seed)
    ms = sorted(sum(d[rng.randrange(len(d))] for _ in d) / len(d) for _ in range(n))
    return sum(d) / len(d), ms[int(0.025 * n)], ms[int(0.975 * n) - 1]


# ---------------------------------------------------------------- loading
def load_outputs(out_dir, mode):
    """{run: {base: parsed json}} from <mode>_r<run>_<base>.json (files without parsed JSON are skipped)."""
    res = {}
    for p in sorted(Path(out_dir).glob(f"{mode}_r*_*.json")):
        d = json.loads(p.read_text(encoding="utf-8"))
        if d.get("parsed") is not None:
            res.setdefault(int(d["run"]), {})[str(d["id"])] = d["parsed"]
    return res


# ---------------------------------------------------------------- combo mode
def combo_rows(key, outputs):
    """Flat rows: {run, base, letter, algos, sig, ratings...} for every rated combo (letters unknown to the key are dropped)."""
    rows = []
    for run, bases in outputs.items():
        for base, parsed in bases.items():
            k = key["combo"][str(run)].get(base)
            if not k:
                continue
            seen = set()
            for o in parsed.get("outfits", []):
                L = o.get("letter")
                if L not in k or L in seen:
                    continue
                seen.add(L)
                rows.append({"run": run, "base": base, "letter": L, "algos": k[L]["algos"], "bare": bool(k[L].get("bare", False)), "sig": json.dumps(k[L]["items"]), **{c: o[c] for c in CRITERIA}, "defects": list(o.get("defects", []))})
            rows.append({"run": run, "base": base, "best": parsed.get("best"), "worst": parsed.get("worst"), "meta": True, "key": k})
    return rows


def serendipitous(r):
    return 1.0 if (r["novelty"] >= 4 and r["wearability"] >= 4) else 0.0


def combo_summary(rows, arms=ALGOS):
    """Per-algo, per-base means (averaged over the runs present). Returns {algo: {base: {criterion|'serendipity'|'defect_any': value}}} plus defect counters."""
    data = [r for r in rows if not r.get("meta")]
    per = {a: {} for a in arms}
    for a in arms:
        for r in data:
            if a in r["algos"]:
                per[a].setdefault((r["base"], r["run"]), []).append(r)
    base_means = {a: {} for a in arms}
    for a in arms:
        runs_of_base = {}
        for (b, run), rs in per[a].items():
            m = {c: mean([x[c] for x in rs]) for c in CRITERIA}
            m["serendipity"] = mean([serendipitous(x) for x in rs])
            m["defect_any"] = mean([1.0 if x["defects"] else 0.0 for x in rs])
            runs_of_base.setdefault(b, []).append(m)
        for b, ms in runs_of_base.items():
            base_means[a][b] = {k: mean([m[k] for m in ms]) for k in ms[0]}
    return base_means


def defect_rates(rows, arms=ALGOS):
    """Per algo: combos, defects per 100 combos by type (averaged over runs), share of combos with >= 1 defect."""
    data = [r for r in rows if not r.get("meta")]
    out = {}
    for a in arms:
        rs = [r for r in data if a in r["algos"]]
        runs = sorted({r["run"] for r in rs}) or [None]
        types, total, anyd = {}, 0.0, 0.0
        for run in runs:
            sub = [r for r in rs if r["run"] == run]
            if not sub:
                continue
            for r in sub:
                for d in r["defects"]:
                    types[d] = types.get(d, 0.0) + 1.0 / len(runs)
                total += len(r["defects"]) / len(runs)
                anyd += (1.0 if r["defects"] else 0.0) / len(runs)
        n = len({(r["base"], r["letter"]) for r in rs}) if rs else 0
        out[a] = {"combos": n, "per100": {d: 100 * v / max(1, n) for d, v in sorted(types.items())}, "total_per100": 100 * total / max(1, n), "any_share": anyd / max(1, n)}
    return out


def win_rates(rows, arms=ALGOS):
    """Share of (base, run) requests in which an algo has the best / worst outfit (an outfit shared by several algos counts for each)."""
    metas = [r for r in rows if r.get("meta")]
    out = {a: {"best": 0.0, "worst": 0.0} for a in arms}
    n = len(metas)
    for m in metas:
        for which in ("best", "worst"):
            L = m[which]
            if L in m["key"]:
                for a in m["key"][L]["algos"]:
                    if a in out:
                        out[a][which] += 1
    return {a: {k: v / max(1, n) for k, v in d.items()} for a, d in out.items()}, n


def run_kappa(rows):
    """Quadratic-weighted kappa between run 1 and run 2 per criterion, on the same combos (matched by item+colour set)."""
    data = [r for r in rows if not r.get("meta")]
    by = {}
    for r in data:
        by.setdefault((r["base"], r["sig"]), {})[r["run"]] = r
    pairs = [v for v in by.values() if 1 in v and 2 in v]
    out = {c: qwk([p[1][c] for p in pairs], [p[2][c] for p in pairs], [1, 2, 3, 4, 5]) for c in CRITERIA}
    return out, len(pairs)


def combo_report(key, outputs):
    rows = combo_rows(key, outputs)
    arms = key_arms(key)
    bm = combo_summary(rows, arms)
    L = ["## Combo mode", ""]
    runs = sorted(outputs)
    nb = {a: len(bm[a]) for a in arms}
    L.append(f"Runs present: {runs}; bases rated: {nb}. Unit = the base; each number is the mean over bases of the per-base mean over that algo's combos (page 1, deduplicated combos count for every algo that produced them), averaged over the runs.")
    L += ["", "| algo | colour harmony | context fit | novelty | wearability | judge-serendipity (novelty >= 4 and wearability >= 4) | combos with a defect |", "|---|---|---|---|---|---|---|"]
    for a in arms:
        L.append(f"| {a} | " + " | ".join(f"{mean([m[c] for m in bm[a].values()]):.2f}" for c in CRITERIA) + f" | {100 * mean([m['serendipity'] for m in bm[a].values()]):.1f}% | {100 * mean([m['defect_any'] for m in bm[a].values()]):.1f}% |")
    legacy = all(a in arms for a in ALGOS)
    if legacy:
        L += ["", "### Paired bootstrap over bases (1,000 resamples, seed fixed): mean difference [95% CI]", "", "| contrast | colour harmony | context fit | novelty | wearability | judge-serendipity (pp) |", "|---|---|---|---|---|---|"]
    verdict = {}
    for other in (("v1", "v2") if legacy else ()):
        cells = []
        for k in CRITERIA + ["serendipity"]:
            bases = sorted(set(bm["v3"]) & set(bm[other]))
            d = [bm["v3"][b][k] - bm[other][b][k] for b in bases]
            m, lo, hi = boot_diff(d)
            verdict[(other, k)] = (m, lo, hi)
            s = 100 if k == "serendipity" else 1
            cells.append(f"{s * m:+.2f} [{s * lo:+.2f}, {s * hi:+.2f}]")
        L.append(f"| v3 - {other} | " + " | ".join(cells) + " |")
    if legacy:
        m_s, lo_s, hi_s = verdict[("v2", "serendipity")]
        m_w, lo_w, hi_w = verdict[("v2", "wearability")]
        L += ["", f"**Pre-registered primary** (v3 beats v2 on judge-serendipity, wearability non-inferior with margin {MARGIN}): serendipity difference {100 * m_s:+.1f} pp [{100 * lo_s:+.1f}, {100 * hi_s:+.1f}] -> "
          f"{'beats (CI above 0)' if lo_s > 0 else 'NOT shown (CI includes 0 or below)'}; wearability difference {m_w:+.2f} [{lo_w:+.2f}, {hi_w:+.2f}] -> {'non-inferior (lower bound above ' + str(MARGIN) + ')' if lo_w > MARGIN else 'non-inferiority NOT shown'}."]
    dr = defect_rates(rows, arms)
    L += ["", "### Defects per 100 combos", "", "| algo | combos | total defects per 100 | combos with >= 1 defect | by type (per 100 combos) |", "|---|---|---|---|---|"]
    for a in arms:
        d = dr[a]
        L.append(f"| {a} | {d['combos']} | {d['total_per100']:.1f} | {100 * d['any_share']:.1f}% | " + (", ".join(f"{t} {v:.1f}" for t, v in d["per100"].items()) or "none") + " |")
    wr, n = win_rates(rows, arms)
    L += ["", f"### Best / worst outfit win rate (over {n} base-runs; an outfit shared by algos counts for each, so a column can sum above 100%)", "", "| algo | best | worst |", "|---|---|---|"]
    for a in arms:
        L.append(f"| {a} | {100 * wr[a]['best']:.1f}% | {100 * wr[a]['worst']:.1f}% |")
    if len(runs) >= 2:
        k, n_pairs = run_kappa(rows)
        L += ["", f"### Run-to-run agreement (quadratic-weighted kappa, run 1 vs run 2, {n_pairs} combos rated in both)", "", "| " + " | ".join(CRITERIA) + " |", "|---|---|---|---|", "| " + " | ".join(f"{k[c]:.2f}" for c in CRITERIA) + " |"]
    else:
        L += ["", "Run-to-run kappa: only one run present."]
    info = {"base_means": bm, "defects": dr, "wins": wr}
    if "v3" in arms and "A1" in arms:
        a1_lines, a1_info = a1_report(key, rows, runs)
        L += [""] + a1_lines
        info["a1"] = a1_info
    return L, info


# ---------------------------------------------------------------- A1 mode (round 4)
def key_arms(key):
    """Arms of the key in display order (v3 first); legacy keys have none and mean v1 / v2 / v3."""
    arms = key.get("arms")
    if not arms:
        return list(ALGOS)
    return sorted(arms, key=lambda a: (a != "v3", a))


IMPUTE = {"wearability": 1.0, "colour_harmony": 1.0, "novelty": 1.0, "serendipity": 0.0, "defect_any": 1.0, "context_fit": 1.0}


def arm_base_values(key, rows, arm, veto=False):
    """{base: {metric: value}} of one arm: for every run in which the base was rated, the mean over the arm's shown page-1 combos (an EMPTY page = the IMPUTE values;
    veto=True: every missing slot of a page of PAGE combos is imputed too, short pages included); then the mean over the runs. Bases not rated in any run are absent."""
    data = [r for r in rows if not r.get("meta")]
    out = {}
    for run in sorted({r["run"] for r in data}):
        for b, kk in key["combo"][str(run)].items():
            rated = [r for r in data if r["run"] == run and r["base"] == b]
            if not rated:
                continue  # the judge returned nothing for this base in this run
            letters = [L for L, v in kk.items() if arm in v["algos"]]
            mine = [r for r in rated if r["letter"] in letters]
            if letters and not mine:
                continue  # the arm's combos were not rated in this run
            vals = {c: [x[c] for x in mine] for c in CRITERIA}
            vals["serendipity"] = [serendipitous(x) for x in mine]
            vals["defect_any"] = [1.0 if x["defects"] else 0.0 for x in mine]
            pad = (PAGE - len(mine)) if veto else (0 if mine else PAGE)  # empty page: all PAGE slots imputed (the mean is the imputed value)
            m = {}
            for k, v in vals.items():
                v = v + [IMPUTE[k]] * pad
                m[k] = sum(v) / len(v)
            out.setdefault(b, []).append(m)
    return {b: {k: mean([m[k] for m in ms]) for k in ms[0]} for b, ms in out.items()}


def a1_contrast(key, rows, veto=False, arm="A1", ref="v3"):
    """Paired A1 - v3 differences per base over the bases present in both arms -> {metric: (mean, lo, hi)} + n."""
    a, r = arm_base_values(key, rows, arm, veto), arm_base_values(key, rows, ref, veto)
    bases = sorted(set(a) & set(r))
    res = {}
    for k in ("wearability", "defect_any", "novelty", "colour_harmony", "serendipity", "context_fit"):
        res[k] = boot_diff([a[b][k] - r[b][k] for b in bases], A1_BOOT_N, A1_BOOT_SEED)
    return res, len(bases), a, r


def a1_verdict(primary, veto):
    """-> (PASS bool, [(criterion text, ok, detail)]). primary / veto: dicts from a1_contrast."""
    wm, wlo, whi = primary["wearability"]
    dm, dlo, dhi = primary["defect_any"]
    nm, nlo, nhi = primary["novelty"]
    sm, slo, shi = primary["serendipity"]
    cm, clo, chi = primary["colour_harmony"]
    vw, vd = veto["wearability"], veto["defect_any"]
    crit = [("PRIMARY wearability: CI lower > 0", wlo > 0, f"dW {wm:+.3f} [{wlo:+.3f}, {whi:+.3f}]"),
            (f"GUARD defect incidence: CI upper < +{100 * A1_TOL_D:.0f} pp (tolerance)", dhi < A1_TOL_D, f"dD {100 * dm:+.1f} pp [{100 * dlo:+.1f}, {100 * dhi:+.1f}]"),
            (f"GUARD novelty: CI lower > {A1_MIN_N}", nlo > A1_MIN_N, f"dN {nm:+.3f} [{nlo:+.3f}, {nhi:+.3f}]"),
            (f"GUARD serendipity: CI lower > {100 * A1_MIN_SER:.0f} pp", slo > A1_MIN_SER, f"dSer {100 * sm:+.1f} pp [{100 * slo:+.1f}, {100 * shi:+.1f}]"),
            (f"GUARD colour: CI lower > {A1_MIN_C}", clo > A1_MIN_C, f"dColour {cm:+.3f} [{clo:+.3f}, {chi:+.3f}]"),
            ("VETO short pages, wearability CI lower > 0", vw[1] > 0, f"dW {vw[0]:+.3f} [{vw[1]:+.3f}, {vw[2]:+.3f}]"),
            (f"VETO short pages, defect CI upper < +{100 * A1_TOL_D:.0f} pp", vd[2] < A1_TOL_D, f"dD {100 * vd[0]:+.1f} pp [{100 * vd[1]:+.1f}, {100 * vd[2]:+.1f}]")]
    return all(c[1] for c in crit), crit


def page_fill(key, rows, arm):
    """Page-1 size of an arm over the bases of the key: (mean, bases with < PAGE combos, empty pages, bare-core rate over top / bottom-base combos, bare, n)."""
    sizes, bare, n = [], 0, 0
    kk = key["combo"][str(min(int(r) for r in key["combo"]))]
    for b, letters in kk.items():
        mine = [v for v in letters.values() if arm in v["algos"]]
        sizes.append(len(mine))
        if key["strata"].get(b, [None])[0] in ("top", "bottom"):
            n += len(mine)
            bare += sum(1 for v in mine if v.get("bare"))
    return sum(sizes) / max(1, len(sizes)), sum(1 for s in sizes if s < PAGE), sum(1 for s in sizes if s == 0), (bare / n if n else float("nan")), bare, n


def a1_report(key, rows, runs):
    L = ["## A1 vs v3 (frozen holdout protocol, proposal_r4.md section 6)", "",
         f"Unit = the base; per-base values are the mean over the runs {runs}. Paired bootstrap over bases ({A1_BOOT_N} resamples, seed {A1_BOOT_SEED}), 95% percentile CI. Empty page: W 1, defect 1, novelty 1, colour 1, serendipity 0; short page: mean of the shown combos (veto below imputes the missing slots of a page of {PAGE})."]
    primary, n, a, r = a1_contrast(key, rows, False)
    veto, _, av, rv = a1_contrast(key, rows, True)
    ok, crit = a1_verdict(primary, veto)
    L += ["", f"Bases in the contrast: {n}.", "", "### Release criteria", "", "| criterion | result | value |", "|---|---|---|"]
    for name, good, detail in crit:
        L.append(f"| {name} | {'ok' if good else 'FAIL'} | {detail} |")
    dm, dlo, dhi = primary["defect_any"]
    L += ["", f"Secondary (reported, not a gate): defect reduction (CI upper < 0): {'yes' if dhi < 0 else 'NOT shown'} (dD {100 * dm:+.1f} pp [{100 * dlo:+.1f}, {100 * dhi:+.1f}]); context fit dC {primary['context_fit'][0]:+.3f} [{primary['context_fit'][1]:+.3f}, {primary['context_fit'][2]:+.3f}].",
          "", f"VERDICT: {'PASS' if ok else 'FAIL'}", ""]
    L += ["### Arm means (per-base values, primary imputation)", "", "| arm | wearability | defect incidence | novelty | colour | judge-serendipity | context fit |", "|---|---|---|---|---|---|---|"]
    for name, vals in (("v3", r), ("A1", a)):
        L.append(f"| {name} | " + " | ".join(f"{mean([v[k] for v in vals.values()]):.2f}" for k in ("wearability",)) + f" | {100 * mean([v['defect_any'] for v in vals.values()]):.1f}% | "
                 + " | ".join(f"{mean([v[k] for v in vals.values()]):.2f}" for k in ("novelty", "colour_harmony")) + f" | {100 * mean([v['serendipity'] for v in vals.values()]):.1f}% | {mean([v['context_fit'] for v in vals.values()]):.2f} |")
    L += ["", "### Page fill and bare cores (page 1 = the first 3 combos of an arm)", "", "| arm | mean combos per base | bases with < 3 | empty pages | bare-core rate (top / bottom-base combos without an outer) |", "|---|---|---|---|---|"]
    for name in ("v3", "A1"):
        m, short, empty, br, bn, tn = page_fill(key, rows, name)
        L.append(f"| {name} | {m:.2f} | {short} | {empty} | {100 * br:.1f}% ({bn}/{tn}) |")
    L += ["", "### Per-base table (W = mean wearability, D = share with a defect; run-averaged, primary imputation)", "", "| base | role | W v3 | W A1 | dW | D v3 | D A1 | n v3 | n A1 | bare A1 |", "|---|---|---|---|---|---|---|---|---|---|"]
    kk = key["combo"][str(min(int(x) for x in key["combo"]))]
    for b in sorted(set(a) & set(r), key=int):
        mine = [v for v in kk[b].values() if "A1" in v["algos"]]
        theirs = [v for v in kk[b].values() if "v3" in v["algos"]]
        L.append(f"| {b} | {key['strata'].get(b, ['?'])[0]} | {r[b]['wearability']:.2f} | {a[b]['wearability']:.2f} | {a[b]['wearability'] - r[b]['wearability']:+.2f} | {r[b]['defect_any']:.2f} | {a[b]['defect_any']:.2f} | {len(theirs)} | {len(mine)} | {sum(1 for v in mine if v.get('bare'))} |")
    dr = defect_rates(rows, ["v3", "A1"])
    types = sorted({t for d in dr.values() for t in d["per100"]})
    L += ["", "### Defects by type (per 100 combos, averaged over the runs)", "", "| type | v3 | A1 |", "|---|---|---|"]
    for t in types:
        L.append(f"| {t} | {dr['v3']['per100'].get(t, 0.0):.1f} | {dr['A1']['per100'].get(t, 0.0):.1f} |")
    return L, {"pass": ok, "criteria": [(c[0], c[1]) for c in crit], "primary": primary, "veto": veto, "n": n}


# ---------------------------------------------------------------- pair mode
def pair_pairs(key, outputs):
    """[(run, base, judge_label, owner_label)] for every rated partner."""
    out = []
    for run, bases in outputs.items():
        for base, parsed in bases.items():
            k = key["pair"][str(run)].get(base)
            if not k:
                continue
            seen = set()
            for r in parsed.get("ratings", []):
                if r.get("id") in k and r["id"] not in seen:
                    seen.add(r["id"])
                    out.append((run, base, int(r["label"]), int(k[r["id"]]["owner_label"])))
    return out


def pair_report(key, outputs):
    pp = pair_pairs(key, outputs)
    L = ["## Pair mode (judge validity vs the owner's labels; check this first)", ""]
    if not pp:
        return L + ["No pair outputs found."], {}
    L += ["| run | partners | quadratic-weighted kappa [95% CI over bases] | Spearman | exact agreement |", "|---|---|---|---|---|"]
    info = {}
    for run in sorted({p[0] for p in pp}):
        sub = [p for p in pp if p[0] == run]
        j, o = [p[2] for p in sub], [p[3] for p in sub]
        bases = sorted({p[1] for p in sub})
        rng = random.Random(BOOT_SEED)
        ks = []
        for _ in range(BOOT_N):
            pick = [bases[rng.randrange(len(bases))] for _ in bases]
            jj = [p[2] for b in pick for p in sub if p[1] == b]
            oo = [p[3] for b in pick for p in sub if p[1] == b]
            kk = qwk(jj, oo, [0, 1, 2])
            if not math.isnan(kk):
                ks.append(kk)
        ks.sort()
        k = qwk(j, o, [0, 1, 2])
        ci = f"[{ks[int(0.025 * len(ks))]:.2f}, {ks[int(0.975 * len(ks)) - 1]:.2f}]" if len(ks) > 20 else "n/a"
        L.append(f"| {run} | {len(sub)} | {k:.2f} {ci} | {spearman(j, o):.2f} | {100 * sum(x == y for x, y in zip(j, o)) / len(sub):.0f}% |")
        info[run] = {"kappa": k, "spearman": spearman(j, o), "n": len(sub)}
        cm = [[sum(1 for x, y in zip(j, o) if y == ow and x == jd) for jd in (0, 1, 2)] for ow in (0, 1, 2)]
        info[run]["confusion"] = cm
    for run in sorted(info):
        cm = info[run]["confusion"]
        L += ["", f"Confusion matrix, run {run} (rows = owner, columns = judge; 0 = không, 1 = tạm, 2 = hợp):", "", "| owner \\ judge | 0 | 1 | 2 |", "|---|---|---|---|"]
        for i, nm in enumerate(("0 (không)", "1 (tạm)", "2 (hợp)")):
            L.append(f"| {nm} | {cm[i][0]} | {cm[i][1]} | {cm[i][2]} |")
    return L, info


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default=None)
    a = ap.parse_args()
    d = Path(a.dir) if a.dir else Path(__file__).resolve().parents[2] / ".cache" / "reco" / "judge"
    key = json.loads((d / "key.json").read_text(encoding="utf-8"))
    L = ["# LLM-judge report", "", "Judge: ChatGPT Codex backend via bench/reco/judge_gpt.mjs; blind (no algo names, reasons or scores in the packets). One rater model: a proxy for style, not ground truth.", ""]
    shown = False
    po = load_outputs(d / "out", "pair")
    if po:
        lines, _ = pair_report(key, po)
        L += lines + [""]
        shown = True
    co = load_outputs(d / "out", "combo")
    if co:
        lines, _ = combo_report(key, co)
        L += lines + [""]
        shown = True
    if not shown:
        raise SystemExit(f"no outputs in {d / 'out'}: run judge_gpt.mjs first")
    (d / "report.md").write_text("\n".join(L) + "\n", encoding="utf-8")
    print("\n".join(L))
    print(f"\nwritten: {d / 'report.md'}")


if __name__ == "__main__":
    main()
