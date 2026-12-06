"""Self-test for judge_export_g.py. Run: $PY bench/graph/selftest_judge_g.py"""
import contextlib, io, json, shutil, sys, tempfile
from collections import Counter
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import judge_export_g as X
import candidates as C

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


if __name__ == "__main__":
    a, dev = test_holdout_strata()
    test_rubric_and_line()
    test_freeze_detects_change()
    test_freeze_refuses_unset_images()
    fr = test_cli_dry_run()
    print("strata:", dict(Counter(f"{g} {r}" for g, r in fr["holdout"]["strata"].values())), "excluded:", len(fr["holdout"]["excluded"]))
    print("example:", fr["item_line_example"])
    shutil.rmtree(TMP, ignore_errors=True)
    print(f"selftest_judge_g: {n_checks} checks passed")
