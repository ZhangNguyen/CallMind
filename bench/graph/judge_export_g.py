"""P4 freeze for the graph recommender G (task G12): holdout selection, rubric edits, file hashes. See prereg_p4.md.
Usage: $PY bench/graph/judge_export_g.py --freeze [--seed 20261212] [--freeze-file F]   writes freeze.json and stops
       $PY bench/graph/judge_export_g.py                                                  verifies the freeze (packets come in G13)"""
import argparse, hashlib, json, sys
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.append(str(HERE.parent / "reco"))  # appended: bench/reco has its own candidates.py
import candidates as C, g_run as G
import judge_export as JE

REPO, CACHE = C.REPO, C.CACHE
SEED = 20261212
STRATA = [("women", "top", 20), ("women", "bottom", 17), ("women", "dress", 12), ("women", "outer", 12), ("men", "top", 8), ("men", "bottom", 6), ("men", "outer", 5)]
FREEZE_P = CACHE / "judge_g1" / "freeze.json"
FILES = {f: REPO / f for f in [
    "bench/graph/g_params.json", "bench/graph/candidates.py", "bench/graph/jev.py", "bench/graph/assemble.py", "bench/graph/bm25.py",
    ".cache/graph/emb/choice.json", ".cache/graph/emb/vectors.json", ".cache/graph/colour_pairs.json",
    "bench/graph/judge_export_g.py", "bench/reco/judge_score.py", "bench/graph/prereg_p4.md"]}
REFERENCE = {"source": "A1 frozen holdout of 2026-12-05 (docs/cv-metrics.md, .cache/reco/judge_h1/report.md); different catalog, not paired; packets mixed v3 and A1 outfits",
             "A1": {"bases": 30, "wearability": 4.13, "defect_incidence": 0.239, "colour": 4.53, "context_fit": 4.34, "novelty": 3.17, "judge_serendipity": 0.311},
             "v3": {"wearability": 3.70, "defect_incidence": 0.483}}

EDITS = [("(Vietnamese customers, warm climate, H&M-style garments)", "(Northern-European customers and seasons, H&M garments)"),
         ("Names are given in Vietnamese and English; colours as a name and a hex code.", "Names and descriptions are given in English; colours as H&M colour names.")]
INSTR_COMBO_G = JE.INSTR_COMBO
for _old, _new in EDITS:
    assert JE.INSTR_COMBO.count(_old) == 1, f"rubric sentence not found exactly once: {_old}"
    INSTR_COMBO_G = INSTR_COMBO_G.replace(_old, _new)


def select_holdout(cat: list[dict], seed: int, exclude: set[int]) -> list[int]:
    h = lambda i: hashlib.md5(f"{seed}-{i['code']}".encode()).hexdigest()
    out = []
    for g, r, n in STRATA:
        got = [i["code"] for i in sorted((i for i in cat if i["gender"] == g and i["role"] == r and i["code"] not in exclude), key=h)[:n]]
        assert len(got) == n, f"stratum {g} {r}: only {len(got)} of {n} bases left"
        out += got
    return out


def developed_bases(cat: list[dict]) -> list[int]:
    """Pilot bases, every base of pilot_contexts.json and of the pilot results: all looked at during development."""
    seen = set(G.select_pilot(cat))
    seen |= {int(k) for k in json.loads((HERE / "pilot_contexts.json").read_text(encoding="utf-8")).get("contexts", {})}
    res = CACHE / "pilot" / "results.jsonl"
    if res.exists():
        seen |= {json.loads(x)["base"] for x in res.read_text(encoding="utf-8").splitlines() if x.strip()}
    return sorted(seen)


def item_line(item: dict, colour: str) -> str:
    """The judge's item line (G13 reuses it): name | product type | role | gender | colour | section | price | description."""
    desc = " ".join(item["desc"].split())[:200]
    return " | ".join([item["name"], item["ptype"], item["role"], item["gender"], colour, item["section"], f"${item['price'] / 100:.2f}", desc])


def sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def freeze_record(cat: list[dict], seed: int, params: dict, files: dict = FILES, brain: str | None = None) -> dict:
    if params["jev"]["images"] is None:
        raise SystemExit("g_params.json jev.images is null: the owner must set it before the freeze")
    excluded = developed_bases(cat)
    bases = select_holdout(cat, seed, set(excluded))
    by = {i["code"]: i for i in cat}
    ex = item_line(by[bases[0]], by[bases[0]]["colours"][0]["name"])
    ex_nodesc = ex.rsplit(" | ", 1)[0]  # LEAK applies to everything but the description text
    for t in (INSTR_COMBO_G, ex_nodesc):
        assert not JE.LEAK.search(t), f"leak word in {t[:60]}"
    return {"seed": seed, "arms": ["G"], "holdout": {"bases": bases, "strata": {str(b): [by[b]["gender"], by[b]["role"]] for b in bases}, "excluded": excluded},
            "files_sha256": {k: sha(p) for k, p in files.items()}, "brain_model": brain or C.brain_model(), "rubric_sha256": JE.sha256_text(INSTR_COMBO_G),
            "item_line_example": ex, "reference": REFERENCE}


def verify_freeze(path: Path, files: dict = FILES, brain: str | None = None) -> dict:
    """Later modes call this first: any changed hash, rubric or brain model stops them."""
    if not path.exists():
        raise SystemExit(f"{path} missing: run --freeze first")
    fr = json.loads(path.read_text(encoding="utf-8"))
    bad = [k for k, h in fr["files_sha256"].items() if sha(files[k]) != h]
    bad += [k for k, now in (("brain_model", brain or C.brain_model()), ("rubric_sha256", JE.sha256_text(INSTR_COMBO_G))) if fr[k] != now]
    if bad:
        raise SystemExit(f"freeze mismatch, changed after the freeze: {', '.join(bad)}")
    return fr


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seed", type=int, default=SEED)
    ap.add_argument("--freeze", action="store_true")
    ap.add_argument("--freeze-file", default=str(FREEZE_P))
    a = ap.parse_args(argv)
    p = Path(a.freeze_file)
    if not a.freeze:
        fr = verify_freeze(p)
        print(f"freeze verified ({len(fr['holdout']['bases'])} bases); packets are not built yet (G13)")
        return 0
    if p.exists():  # a pre-registration is written once (prereg item 11)
        print(f"{p} already exists; refusing to overwrite the freeze", file=sys.stderr)
        return 2
    cat = json.loads((CACHE / "catalog.json").read_text(encoding="utf-8"))
    rec = freeze_record(cat, a.seed, C.PARAMS)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(rec, ensure_ascii=False, sort_keys=True, indent=1) + "\n", encoding="utf-8")
    print(f"{len(rec['holdout']['bases'])} bases, excluded {len(rec['holdout']['excluded'])}: {rec['holdout']['bases']}\nfrozen -> {p} (sha256 of the file: {sha(p)})")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
