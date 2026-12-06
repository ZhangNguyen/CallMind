"""Self-test for judge_export_g.py. Run: $PY bench/graph/selftest_judge_g.py"""
import contextlib, io, json, shutil, sys, tempfile
from collections import Counter
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import judge_export_g as X
import candidates as C
import judge_export_g_export as E
import judge_score as JS  # bench/reco is on sys.path through judge_export_g
import judge_score_g as S

CAT = json.loads((C.CACHE / "catalog.json").read_text(encoding="utf-8"))
BY = {i["code"]: i for i in CAT}
TMP = Path(tempfile.mkdtemp())
n_checks = 0


def check(cond, msg):
    global n_checks
    n_checks += 1
    assert cond, msg


def refuses(fn):
    try:
        fn()
    except SystemExit as e:
        return str(e)
    return None


def test_holdout_strata():
    dev = set(X.developed_bases(CAT))
    check(len(dev) >= 20, "pilot bases found")
    a = X.select_holdout(CAT, X.SEED, dev)
    check(a == X.select_holdout(CAT, X.SEED, dev), "deterministic")
    check(len(a) == 80 and len(set(a)) == 80, "80 distinct bases")
    check(Counter((BY[b]["gender"], BY[b]["role"]) for b in a) == Counter({(g, r): n for g, r, n in X.STRATA}), "strata counts")
    check(not dev & set(a), "pilot and developed bases excluded")
    check(a != X.select_holdout(CAT, X.SEED + 1, dev), "seed matters")
    return a, dev


def test_rubric_and_line():
    check(X.INSTR_COMBO_G != X.JE.INSTR_COMBO and "Northern-European" in X.INSTR_COMBO_G and "Vietnamese" not in X.INSTR_COMBO_G, "two frame edits applied")
    ln = X.item_line({**BY[108775], "desc": "x" * 500}, "Black")
    check(ln.endswith("x" * 200) and not ln.endswith("x" * 201) and "$17.99" in ln and ln.count(" | ") == 7, ln)


def test_freeze_detects_change():
    files = {}
    for k, p in X.FILES.items():
        files[k] = TMP / k.replace("/", "_")
        shutil.copy(p, files[k]) if p.exists() else files[k].write_text("x")  # prereg_p4.md may not exist yet in a bare checkout
    rec = X.freeze_record(CAT, X.SEED, C.PARAMS, files, brain="gpt-test")
    fp = TMP / "freeze.json"
    fp.write_text(json.dumps(rec), encoding="utf-8")
    check(X.verify_freeze(fp, files, brain="gpt-test")["seed"] == X.SEED, "unchanged files verify")
    check(set(rec) >= {"seed", "arms", "holdout", "files_sha256", "brain_model", "rubric_sha256", "item_line_example", "reference"}, "record keys")
    check("brain_model" in (refuses(lambda: X.verify_freeze(fp, files, brain="other")) or ""), "brain model change refused")
    f = files["bench/graph/candidates.py"]
    f.write_text(f.read_text(encoding="utf-8") + "\n# edit\n", encoding="utf-8")
    check("candidates.py" in (refuses(lambda: X.verify_freeze(fp, files, brain="gpt-test")) or ""), "edited file refused")
    check("missing" in (refuses(lambda: X.verify_freeze(TMP / "none.json", files)) or ""), "missing freeze refused")


def test_freeze_refuses_unset_images():
    p = {**C.PARAMS, "jev": {**C.PARAMS["jev"], "images": None}}
    check("images" in (refuses(lambda: X.freeze_record(CAT, X.SEED, p)) or ""), "null images refused")


def test_cli_dry_run():
    out = TMP / "dry" / "freeze.json"
    with contextlib.redirect_stdout(io.StringIO()):
        check(X.main(["--freeze", "--freeze-file", str(out)]) == 0, "freeze ran")
    fr = json.loads(out.read_text(encoding="utf-8"))
    check(fr["brain_model"] == C.brain_model() and fr["arms"] == ["G"] and len(fr["holdout"]["bases"]) == 80, "dry freeze content")
    check(X.main(["--freeze-file", str(out)]) == 0, "verify against live files")  # fails once any hashed file differs from the frozen copy
    return fr


def fake_outfits(bases):
    """3 distinct outfits per base from arbitrary catalog items (roles as stored); the last base gets 2, the one before none. Reasons, styles and scores are planted to prove they never leak."""
    others = [i for i in CAT if i["code"] not in bases]
    out = {}
    for n, b in enumerate(bases):
        take = 0 if n == len(bases) - 2 else 2 if n == len(bases) - 1 else 3
        out[b] = [{"items": [{"code": b, "role": BY[b]["role"], "colour": BY[b]["colours"][0]["name"]}] +
                   [{"code": o["code"], "role": o["role"], "colour": o["colours"][0]["name"]} for o in others[(n * 7 + k * 2):(n * 7 + k * 2 + 2)]],
                   "style": "Smart casual", "rank": k + 1, "reason": "Matching set" if k else "Smart casual", "p_core": 0.58, "p_layer": 0.22, "dup": False} for k in range(take)]
    return out


def test_requests():
    bases = list(X.verify_freeze(X.FREEZE_P)["holdout"]["bases"][:6])
    outs = fake_outfits(bases)
    lines, key = E.build_requests(CAT, bases, outs, 1, X.SEED)
    check(len(lines) == 5 and key["combo"]["1"].keys() == {str(b) for b in bases if outs[b]}, "one request per base with outfits, none for the empty base")
    check(len({x["id"] for x in lines}) == len(lines) and [x["id"] for x in lines] == [str(b) for b in bases if outs[b]], "ids unique, one per base")  # test_ids_unique
    for x in lines:
        k = key["combo"]["1"][x["id"]]
        n = len(outs[int(x["id"])])
        letters = [c for c in "ABC" if f"Outfit {c} (" in x["input"]]
        check(len(letters) == n <= 3 and sorted(k) == letters and sorted(x["schema"]["properties"]["best"]["enum"]) == letters, f"letters of {x['id']}")
        check(sorted(v["positions"]["G"] for v in k.values()) == list(range(1, n + 1)) and all(v["algos"] == ["G"] for v in k.values()), "each outfit once, G position kept")
        check(len({json.dumps(v["items"]) for v in k.values()}) == n, "distinct outfits")
    for x in lines:  # test_no_leak: nothing from the planted reasons, labels or scores reaches the judge
        t = x["instructions"] + x["input"]
        check(not JE_LEAK(t) and "Matching set" not in t and not any(s in t for s in C.PARAMS["styles"]["women"] + C.PARAMS["styles"]["men"]) and "0.58" not in t and "rank" not in t, f"leak in {x['id']}")
    check(E.build_requests(CAT, bases, outs, 2, X.SEED)[0][0]["id"] == lines[0]["id"] and E.build_requests(CAT, bases, outs, 1, X.SEED)[0] == lines, "deterministic")
    bad = [{**i, "name": "v3 jacket"} if i["code"] == outs[bases[0]][0]["items"][1]["code"] else i for i in CAT]
    try:
        E.build_requests(bad, bases, outs, 1, X.SEED)
        check(False, "leak word in an item name must stop the export")
    except AssertionError as e:
        check("leak" in str(e), "leak raised")
    desc = [{**i, "desc": "an algorithm for serendipity"} if i["code"] == outs[bases[0]][0]["items"][1]["code"] else i for i in CAT]
    check(E.build_requests(desc, bases, outs, 1, X.SEED)[0], "description text is excluded from the leak check")
    return bases, outs, key


def JE_LEAK(t):
    return X.JE.LEAK.search(t)


def test_instr_edits_only():
    back = X.INSTR_COMBO_G
    for old, new in X.EDITS:
        check(back.count(new) == 1, "frozen sentence present once")
        back = back.replace(new, old)
    check(back == X.JE.INSTR_COMBO and len(X.EDITS) == 2, "INSTR_COMBO_G differs from INSTR_COMBO only in the two frozen sentences")


def test_export_and_score(bases, outs):
    files, key = E.export(CAT, bases, outs, X.SEED)
    check(set(files) == {"combo.jsonl", "combo_r2.jsonl", "packet.md", "key.json"} and key["empty"] == [bases[-2]], "files and empty bases")
    r1, r2 = (json.loads(files[f].splitlines()[0]) for f in ("combo.jsonl", "combo_r2.jsonl"))
    check(r1["id"] == r2["id"] and (r1["run"], r2["run"]) == (1, 2) and sorted(key["combo"]) == ["1", "2"], "two runs")
    check("rank" not in files["packet.md"] and "Matching set" not in files["packet.md"], "packet is blind")
    b = str(bases[0])
    parsed = {"outfits": [{"letter": L, "colour_harmony": 4, "context_fit": 4, "novelty": 3, "wearability": 4, "defects": [], "other_text": ""} for L in key["combo"]["1"][b]], "best": "A", "worst": "B"}
    rows = [r for r in JS.combo_rows(key, {1: {b: parsed}}) if not r.get("meta")]
    check(len(rows) == 3 and all(r["algos"] == ["G"] for r in rows), "judge_score.combo_rows reads the key")


def synth(bases, ratings, p_defect, seed=3, n_out=None):
    """Synthetic key + judge outputs: every base shows n_out[base] (default 3) outfits in both runs; ratings drawn from `ratings`, a defect with probability p_defect."""
    import random
    rng = random.Random(seed)
    key, outputs = {"arms": ["G"], "page": 3, "combo": {"1": {}, "2": {}}, "strata": {}, "empty": []}, {1: {}, 2: {}}
    for b in bases:
        n = (n_out or {}).get(b, 3)
        if n == 0:
            key["empty"].append(b)
            continue
        for run in (1, 2):
            letters = "ABC"[:n]
            key["combo"][str(run)][str(b)] = {L: {"algos": ["G"], "items": [[b * 10 + p, "Black"]], "base": b, "positions": {"G": p}} for p, L in enumerate(letters, 1)}
            outputs[run][str(b)] = {"best": "A", "worst": letters[-1], "outfits": [
                {"letter": L, **{c: rng.choice(ratings) for c in JS.CRITERIA}, "defects": ["colour_clash"] if rng.random() < p_defect else [], "other_text": ""} for L in letters]}
    return key, outputs


def fr_for(bases):
    return {"holdout": {"bases": bases}, "reference": X.REFERENCE}


def scored(bases, ratings, p_defect, **kw):
    key, outs = synth(bases, ratings, p_defect, **kw)
    rows = S.g_rows(key, outs)
    ps, vs = S.g_summary(S.g_base_values(rows, False, bases)), S.g_summary(S.g_base_values(rows, True, bases))
    return key, outs, rows, ps, vs


def test_g_floors_pass():
    _, _, rows, ps, vs = scored(list(range(1000, 1080)), [3, 4, 4, 5, 5], 0.15)
    check(len(rows) == 80 * 3 * 2 and {r["position"] for r in rows} == {1, 2, 3}, "g_rows: one row per run, base, letter, with the position")
    check(4.0 < ps["wearability"][0] < 4.4 and 0.08 < ps["defect_any"][0] < 0.25, f"synthetic means {ps['wearability'][0]:.2f} {ps['defect_any'][0]:.2f}")
    check(all(ok for _, ok, _ in S.g_floors(ps, vs)) and len(S.g_floors(ps, vs)) == 4 and ps == vs, "both floors met in both views (nothing missing: views equal)")


def test_g_floors_fail_on_wearability():
    _, _, _, ps, vs = scored(list(range(1000, 1080)), [3, 3, 4, 4, 3, 4], 0.15)
    f = S.g_floors(ps, vs)
    check(ps["wearability"][1] < 3.70 and not f[0][1] and f[1][1] and not all(ok for _, ok, _ in f), "wearability CI lower < 3.70 -> not met")
    _, _, _, ps2, vs2 = scored(list(range(1000, 1080)), [3, 4, 4, 5, 5], 0.45)
    check(not S.g_floors(ps2, vs2)[1][1], "defect CI upper > 33.9% -> not met")
    check(not any(ok for _, ok, _ in S.g_floors({k: (float("nan"),) * 3 for k in S.METRICS}, ps)[:2]), "NaN never passes a floor")


def test_imputation_for_empty_page():
    bases = [1, 2, 3, 4]
    key, outs = synth(bases, [5], 0.0, n_out={3: 0, 4: 2})  # base 3 has no outfits (no request), base 4 a short page
    rows = S.g_rows(key, outs)
    pv, vv = S.g_base_values(rows, False, bases), S.g_base_values(rows, True, bases)
    check(pv[3] == {"wearability": 1.0, "defect_any": 1.0, "colour_harmony": 1.0, "context_fit": 1.0, "novelty": 1.0, "serendipity": 0.0} == vv[3], "empty base imputed in both views")
    check(pv[4]["wearability"] == 5.0 and pv[4]["defect_any"] == 0.0, "primary: short page = mean of the shown outfits")
    check(abs(vv[4]["wearability"] - 11 / 3) < 1e-9 and abs(vv[4]["defect_any"] - 1 / 3) < 1e-9 and abs(vv[4]["serendipity"] - 2 / 3) < 1e-9, "page-fill: the missing slot is imputed")
    check(pv[1] == vv[1] and pv[1]["wearability"] == 5.0 and sorted(pv) == bases, "full pages are the same in both views")


def test_reference_row_labelled():
    bases = list(range(1000, 1010))
    key, outs = synth(bases, [4], 0.35)
    txt = S.g_report(key, outs, fr_for(bases), None)
    check("different catalog, not paired; packets mixed v3 and A1 outfits" in txt and "| A1 (2026-12-05" in txt and "4.13" in txt and "23.9%" in txt and "3.70" in txt, "A1 reference row with its label")
    check("GO FLOORS: " in txt and "## Per style rank" in txt and "kappa" in txt and "Enrichment" in txt and "n/a (results.jsonl missing" in txt, "report sections")
    check("colour_clash" in txt and "(frequent)" in txt and "- colour_clash (" in txt, "a defect type at >= 10 per 100 is called frequent with a proposal")


def test_g_extras():
    p = TMP / "res.jsonl"
    mk = lambda b, dup, outs: json.dumps({"id": f"{b}/text", "base": b, "mode": "text", "result": {
        "outfits": [{"dup": d, "items": [{"code": b, "colour": "Black"}, {"code": c, "colour": "Red"}]} for d, c in zip(dup, outs)], "rounds": [{"name": "style", "calls": 1, "seconds": 2.0}, {"name": "core", "calls": 3, "seconds": float(b)}],
        "cost": 0.01, "no_cost_calls": 0, "style_usage": {"input_tokens": 100, "output_tokens": 10}, "seconds": 5.0, "slots": {"lift": 6, "top": 2, "core": 4, "layer": 4, "fallback": 0}}})
    p.write_text("\n".join([mk(1, [False, True, False], [7, 8, 9]), mk(2, [False, False, False], [7, 7, 9]), mk(99, [True], [5])]) + "\n", encoding="utf-8")  # base 99 is not in the freeze
    e = S.g_extras(p, [1, 2])
    check(e["bases"] == 2 and abs(e["dup_rate"] - 1 / 6) < 1e-9 and e["distinct3"] == 0.5 and abs(e["lift_share"] - 0.75) < 1e-9, "dup rate, distinct share, lift share")
    check(abs(e["cost"] - 0.02) < 1e-9 and e["step0"] == {"input_tokens": 200, "output_tokens": 20} and e["round_seconds"] == {"style": 2.0, "core": 1.5}, "cost, step-0 tokens, per-round latency")
    check(S.g_extras(TMP / "none.jsonl", [1]) is None and S.g_extras(p, [5]) is None, "missing file / no matching base -> None")


def test_cli_report():
    fr = X.verify_freeze(X.FREEZE_P)
    bases = fr["holdout"]["bases"]
    key, outs = synth(bases, [3, 4, 4, 5, 5], 0.15)
    d = TMP / "cli"
    (d / "out").mkdir(parents=True)
    shutil.copy(X.FREEZE_P, d / "freeze.json")
    (d / "key.json").write_text(json.dumps(key), encoding="utf-8")
    for run, bs in outs.items():
        for b, parsed in bs.items():
            (d / "out" / f"combo_r{run}_{b}.json").write_text(json.dumps({"id": b, "run": run, "parsed": parsed}), encoding="utf-8")
    with contextlib.redirect_stdout(io.StringIO()):
        S.main(["--dir", str(d), "--results", str(TMP / "none.jsonl")])
    txt = (d / "report.md").read_text(encoding="utf-8")
    check("GO FLOORS: met" in txt and "160 of 160 requests" in txt, "CLI writes report.md with the GO FLOORS line")
    (d / "freeze.json").write_text((d / "freeze.json").read_text(encoding="utf-8").replace('"brain_model": "', '"brain_model": "x'), encoding="utf-8")
    check("freeze mismatch" in (refuses(lambda: S.main(["--dir", str(d)])) or ""), "a changed freeze stops scoring")


def test_incomplete_run_not_met():
    bases = list(range(1000, 1080))
    key, outs = synth(bases, [4, 5], 0.05)
    full = S.g_report(key, outs, fr_for(bases), None)
    check("GO FLOORS: met" + chr(10) in full and "INCOMPLETE" not in full, "complete run is scored")
    del outs[2][str(bases[0])]  # one run missing for a base
    del outs[1][str(bases[1])], outs[2][str(bases[1])]  # a base missing in both runs: never imputed as "no outfits"
    txt = S.g_report(key, outs, fr_for(bases), None)
    check("GO FLOORS: not met (incomplete: 157/160 parsed)" in txt and "r2/1000" in txt and "r1/1001" in txt and "r2/1001" in txt, "partial run: not met, missing (run, base) listed")
    check("| wearability |" in txt and "Absolute scores" in txt, "tables are still written")
    rows = S.g_rows(key, outs)
    check(bases[1] not in S.g_base_values(rows, False, key["empty"]), "a base with missing judge output is not imputed")
    key2, outs2 = synth(bases, [4, 5], 0.05, n_out={bases[0]: 0})
    check("GO FLOORS: met" + chr(10) in S.g_report(key2, outs2, fr_for(bases), None) and S.g_base_values(S.g_rows(key2, outs2), False, key2["empty"])[bases[0]]["wearability"] == 1.0, "a truly empty base is imputed and is not 'incomplete'")


def test_old_modes_unchanged():
    d = C.REPO / ".cache" / "reco" / "judge_h1"
    if not (d / "report.md").exists():
        print("skip test_old_modes_unchanged: .cache/reco/judge_h1 absent")
        return
    key = json.loads((d / "key.json").read_text(encoding="utf-8"))
    lines, _ = JS.combo_report(key, JS.load_outputs(d / "out", "combo"))
    verdict = lambda ls: next(x for x in ls if x.startswith("VERDICT:"))
    check(verdict(lines) == verdict((d / "report.md").read_text(encoding="utf-8").splitlines()), "h1 VERDICT line identical to the saved report")


if __name__ == "__main__":
    a, dev = test_holdout_strata()
    bases6, outs6, _ = test_requests()
    test_instr_edits_only()
    test_export_and_score(bases6, outs6)
    test_rubric_and_line()
    test_freeze_detects_change()
    test_freeze_refuses_unset_images()
    for t in (test_g_floors_pass, test_g_floors_fail_on_wearability, test_imputation_for_empty_page, test_reference_row_labelled, test_incomplete_run_not_met, test_g_extras, test_cli_report, test_old_modes_unchanged):
        t()
    fr = test_cli_dry_run()
    print("strata:", dict(Counter(f"{g} {r}" for g, r in fr["holdout"]["strata"].values())), "excluded:", len(fr["holdout"]["excluded"]))
    print("example:", fr["item_line_example"])
    shutil.rmtree(TMP, ignore_errors=True)
    print(f"selftest_judge_g: {n_checks} checks passed")
