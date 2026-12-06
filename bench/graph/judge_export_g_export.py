"""P4 blind export for the graph recommender G (task G13). Kept apart from judge_export_g.py because that file is hashed by the freeze.
Usage: $PY bench/graph/judge_export_g_export.py [--results F] [--out DIR] [--partial]
Verifies the freeze, reads .cache/graph/holdout/results.jsonl and writes combo.jsonl, combo_r2.jsonl, packet.md, key.json (+ out/) in .cache/graph/judge_g1/.
The judge sees names, roles, colours, price and descriptions only; key.json (letter -> position) is never sent. --partial allows fewer bases than the freeze (mock tests only)."""
import argparse, json, random, sys
from collections import Counter
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import candidates as C  # graph candidates first: bench/reco has its own candidates.py (judge_export_g appends bench/reco)
import judge_export_g as X

JE, CACHE = X.JE, X.CACHE
ROLE_ORDER = {"top": 0, "bottom": 1, "dress": 2, "outer": 3}
FIELDS = {"id", "mode", "run", "instructions", "input", "schema_name", "schema"}


def build_requests(cat: list[dict], bases: list[int], outfits: dict[int, list], run: int, seed: int) -> tuple[list[dict], dict]:
    """outfits: {base: G's outfits in rank order}; a base without outfits gets no request (the scorer imputes it). -> (lines, key) for one run."""
    by = {i["code"]: i for i in cat}
    lines, k_run = [], {}
    for b in bases:
        uniq = {}  # an identical item+colour set is shown once (cannot happen with distinct cores; kept as a guard)
        for pos, o in enumerate(outfits.get(b, []), 1):
            items = sorted((i for i in o["items"] if i["code"] != b), key=lambda i: (ROLE_ORDER[i["role"]], i["code"]))
            uniq.setdefault(JE.combo_signature([{"code": i["code"], "colour_vi": i["colour"]} for i in items]), (pos, items, o["items"]))
        if not uniq:
            continue
        sigs = sorted(uniq)
        random.Random(f"{seed}-{run}-{b}").shuffle(sigs)
        ls = JE.letters(len(sigs))
        bcol = next(i["colour"] for i in next(iter(uniq.values()))[2] if i["code"] == b)
        out, chk, k = ["BASE ITEM (the customer's pick, default colour):", "  " + X.item_line(by[b], bcol), "", "CANDIDATE OUTFITS (base item + the items listed):"], [], {}
        for letter, sig in zip(ls, sigs):
            pos, items, _ = uniq[sig]
            out.append(f"Outfit {letter} (total ${(by[b]['price'] + sum(by[i['code']]['price'] for i in items)) / 100:.2f})")
            for n, i in enumerate(items, 1):
                out.append(f"  {n}. " + X.item_line(by[i["code"]], i["colour"]))
                chk.append(X.item_line({**by[i["code"]], "desc": ""}, i["colour"]))
            k[letter] = {"algos": ["G"], "items": [[i["code"], i["colour"]] for i in items], "base": b, "positions": {"G": pos}}
        out += ["", f"Rate outfits {', '.join(ls)}."]
        text = "\n".join(out)
        line = {"id": str(b), "mode": "combo", "run": run, "instructions": X.INSTR_COMBO_G, "input": text, "schema_name": "outfit_ratings", "schema": JE.combo_schema(ls)}
        assert set(line) == FIELDS
        for t in (line["instructions"], "\n".join([X.item_line({**by[b], "desc": ""}, bcol)] + chk)):  # LEAK applies to everything but the description text
            m = JE.LEAK.search(t)
            assert not m, f"leak '{m.group(0)}' in request {b}"
        lines.append(line)
        k_run[str(b)] = k
    return lines, {"arms": ["G"], "page": 3, "seed": seed, "bases": bases, "combo": {str(run): k_run}}


def export(cat: list[dict], bases: list[int], outfits: dict[int, list], seed: int) -> tuple[dict, dict]:
    """-> ({file name: text}, key)."""
    files, key = {}, None
    md = ["# Blind judge packet, run 1 (what the judge sees; key.json is separate)", "", "## Instructions (combo mode)", "", X.INSTR_COMBO_G, ""]
    for run, suffix in ((1, ""), (2, "_r2")):
        lines, k = build_requests(cat, bases, outfits, run, seed)
        files[f"combo{suffix}.jsonl"] = "\n".join(JE.dumps(x) for x in lines) + "\n"
        key = k if key is None else {**key, "combo": {**key["combo"], **k["combo"]}}
        if run == 1:
            md += [f"## Combo request, base {x['id']}\n\n```\n{x['input']}\n```\n" for x in lines]
    key["empty"] = [b for b in bases if not outfits.get(b)]
    files["packet.md"] = "\n".join(md) + "\n"
    files["key.json"] = json.dumps(key, ensure_ascii=False, sort_keys=True, indent=1) + "\n"
    return files, key


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--results", default=str(CACHE / "holdout" / "results.jsonl"))
    ap.add_argument("--out", default=str(CACHE / "judge_g1"))
    ap.add_argument("--partial", action="store_true")
    a = ap.parse_args(argv)
    fr = X.verify_freeze(X.FREEZE_P)
    bases = fr["holdout"]["bases"]
    rp = Path(a.results)
    if not rp.exists():
        print(f"{rp} missing: run g_run.py holdout --live first", file=sys.stderr)
        return 2
    outfits = {r["base"]: r["result"]["outfits"] for r in map(json.loads, filter(str.strip, rp.read_text(encoding="utf-8").splitlines()))}
    missing = [b for b in bases if b not in outfits]
    if missing and not a.partial:
        print(f"{len(missing)} of {len(bases)} bases have no result yet (rerun g_run.py holdout --live): {missing[:5]}...", file=sys.stderr)
        return 2
    use = [b for b in bases if b in outfits]
    files, key = export(json.loads((CACHE / "catalog.json").read_text(encoding="utf-8")), use, outfits, fr["seed"])
    key["strata"] = {str(b): fr["holdout"]["strata"][str(b)] for b in use}
    files["key.json"] = json.dumps(key, ensure_ascii=False, sort_keys=True, indent=1) + "\n"
    out = Path(a.out)
    (out / "out").mkdir(parents=True, exist_ok=True)
    for n, t in files.items():
        (out / n).write_text(t, encoding="utf-8")
    fill = Counter(len(outfits[b]) for b in use)
    for r, ks in key["combo"].items():
        print(f"run {r}: {len(ks)} requests, {sum(len(v) for v in ks.values())} outfits")
    print(f"page fill (of 3): {dict(sorted(fill.items()))}, mean {sum(n * c for n, c in fill.items()) / len(use):.2f}; bases without outfits: {key['empty']}; leak check passed; freeze verified -> {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
