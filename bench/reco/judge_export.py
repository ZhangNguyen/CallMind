"""Blind LLM-judge packets for the outfit recommenders (design reco-v3-design.md section 3c). Pure Python, no numpy.
Combo mode: N = 30 seeded, stratified bases (10 top, 8 bottom, 6 dress, 6 outer; about 2:1 women:men; 6 of the owner-judged bases for calibration). Per base, the page-1 combos of v1, v2 and v3
(first 3 each, <= 9), DEDUPLICATED (an identical item+colour set appears once and maps to several algos in the key), shuffled and lettered A, B, C ... Two shuffles (run 1, run 2).
Pair mode: the owner's judged bases and all their judged partners (one request per base, partners shown in the colour the owner saw), numbered P1.. in a shuffled order.
The judge sees names, roles, colours (name + hex), occasions, seasons, formality, gender and price. NEVER reasons, scores or algo names. key.json holds the letter -> algos map and is never sent.
Inputs: .cache/reco/judge/combos_v1v2.json (dump_combos.ts, the real TypeScript), v3 from shop.build_combos_v3.
Outputs in .cache/reco/judge/: combo.jsonl + combo_r2.jsonl, pair.jsonl + pair_r2.jsonl (one request per line: id, instructions, input, schema_name, schema), packet.md (run 1, human readable), key.json.
Usage (repo root): uv run --no-project --with numpy python -B -I bench/reco/judge_export.py [--seed 20261208] [--cache DIR] [--out DIR]

Holdout mode (A1, round 4; proposal_r4.md section 6): --arms v3,A1 [--seed 20261206] [--exclude round1,judged,<ids>] [--out .cache/reco/judge_h1] [--freeze]
  Arms are built with shop.build_combos_v3 (v3 = v3_params.json, A1 = a1_params.json, no request season, no occasion). Same strata (10 / 8 / 6 / 6), same rubric text, page 1 (first 3) of each
  arm, deduplicated and shuffled, 2 runs with different letter shuffles, no pair requests. Eligible bases = those where v3 has a page (never depends on A1). Writes combo.jsonl, combo_r2.jsonl,
  packet.md, key.json (key.json also holds "arms", "arm_pages" and per-outfit "bare") and .cache/reco/a1/r4_packets.json (sha256 of the written files).
  --freeze writes .cache/reco/a1/r4_freeze.json (sha256 of shop.py, params, scripts, the rubric text, the holdout ids, the decisions) and stops; an export without it REQUIRES a matching freeze file."""
import argparse, json, random, re, sys
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")  # -I ignores PYTHONIOENCODING; Windows console would be cp1252
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import shop as S

SEED = 20261208
QUOTA = {"top": 10, "bottom": 8, "dress": 6, "outer": 6}
CELL = {("top", "women"): 7, ("top", "men"): 3, ("bottom", "women"): 5, ("bottom", "men"): 3, ("dress", "women"): 6, ("dress", "men"): 0, ("outer", "women"): 2, ("outer", "men"): 4}
N_CALIBRATION = 6
DEFECTS = ["colour_clash", "too_many_accents", "flat_monotone", "formality_mismatch", "occasion_mismatch", "season_mismatch", "gender_mismatch", "implausible_layering", "other"]
OCC_EN = {"di-lam": "work", "di-choi": "going out", "du-tiec": "parties", "the-thao": "sports", "o-nha": "lounging at home"}
SEASON_EN = {"mua-he": "summer", "mua-dong": "winter", "quanh-nam": "year-round"}
FORMALITY_EN = {1: "casual", 2: "smart", 3: "formal"}
# Words that would reveal which algorithm produced a combo; checked on every request (instructions and user text).
LEAK = re.compile(r"\b(v[123]|algo\w*|ranker|cobuy|co-buy|popularity|baseline|rule_score|fresh|unexpected|serendip\w*)\b", re.I)

INSTR_COMBO = """You are an experienced fashion stylist reviewing outfit suggestions for an online fashion store (Vietnamese customers, warm climate, H&M-style garments).
Each request gives one BASE item (the piece the customer picked) and several candidate outfits built around it. An outfit = the base item plus the listed items, worn together, in the listed colours. The letters are arbitrary and carry no meaning.
Rate EVERY outfit on its own merits. Use only the information given. Names are given in Vietnamese and English; colours as a name and a hex code.

Rate each outfit 1-5 on four criteria:
* colour_harmony: 1 = clashing or muddy colours; 3 = safe or flat (works, nothing deliberate); 5 = a deliberate, balanced palette (for example one accent on a neutral base, or a tonal scheme).
* context_fit: occasion, formality, season and gender coherence of ALL the pieces with each other, the partners with each other as well as with the base. 1 = pieces that would never be worn together (shorts with a padded parka, a gym top with a formal blazer, men's with women's pieces); 3 = acceptable with one stretch; 5 = every piece belongs to the same occasion, season and formality.
* novelty: 1 = the most generic combination for this base; 3 = sensible with one non-obvious choice; 5 = surprising yet coherent, a stylist's idea.
* wearability: overall, 5 = a stylist would send it to a client as a finished look for its occasion; 3 = acceptable but generic, or one small issue; 1 = would not wear.
Neutral-only outfits are neither a defect nor a bonus: judge whether the look is intentional. Safe does not mean 5. Rate wearability and novelty independently: never lower wearability because a combo is unusual, never raise it because it is safe.

Defects: list every defect that applies from this fixed list (empty list if none): colour_clash, too_many_accents, flat_monotone, formality_mismatch, occasion_mismatch, season_mismatch, gender_mismatch, implausible_layering, other. If you use "other", describe it in other_text; otherwise other_text is an empty string.
Also name the single best outfit and the single worst outfit of the request (letters; if all are equal still pick one).
Answer with JSON only, matching the given schema: one entry per outfit letter."""

INSTR_PAIR = """You are an experienced fashion stylist. Each request gives one BASE item and a numbered list of single partner items (P1, P2, ...), each shown in a specific colour.
For every partner decide whether it would go well with the base item as two pieces of one outfit (colours, occasion, formality, season, gender and overall look). Use only the information given.
Label each partner: 2 = fits well (you would happily wear the two together); 1 = acceptable (it works but is not convincing, or has one small issue); 0 = does not fit.
Judge every partner independently of the others and of how common or unusual the piece is. Answer with JSON only, matching the given schema: one entry per partner id."""


# ---------------------------------------------------------------- text
def money(v):
    return f"{v:,} VND"


def item_line(shop, code, colour_vi, colour_en, hexv):
    it = shop[code]
    occ = ", ".join(OCC_EN[o] for o in it["occasions"])
    seas = ", ".join(SEASON_EN[s] for s in it["seasons"])
    return (f"{it['name_vi']} / {it['name']} | role: {it['role']} | gender: {it['gender']} | colour: {colour_vi} / {colour_en} ({hexv}) | "
            f"occasions: {occ} | seasons: {seas} | formality: {FORMALITY_EN[it['formality']]} | price: {money(it['price'])}")


def letters(n):
    return [chr(ord("A") + i) for i in range(n)]


def canon(items, shop):
    return sorted(items, key=lambda i: (S.ROLE_ORDER.get(shop[i["code"]]["role"], 9), i["code"]))


def combo_signature(items):
    return tuple(sorted((i["code"], i["colour_vi"]) for i in items))


def combo_schema(ls):
    str_enum = {"type": "string", "enum": ls}
    score = {"type": "integer", "enum": [1, 2, 3, 4, 5]}
    entry = {"type": "object", "additionalProperties": False, "required": ["letter", "colour_harmony", "context_fit", "novelty", "wearability", "defects", "other_text"],
             "properties": {"letter": str_enum, "colour_harmony": score, "context_fit": score, "novelty": score, "wearability": score,
                            "defects": {"type": "array", "items": {"type": "string", "enum": DEFECTS}}, "other_text": {"type": "string"}}}
    return {"type": "object", "additionalProperties": False, "required": ["outfits", "best", "worst"],
            "properties": {"outfits": {"type": "array", "items": entry}, "best": str_enum, "worst": str_enum}}


def pair_schema(ids):
    entry = {"type": "object", "additionalProperties": False, "required": ["id", "label"], "properties": {"id": {"type": "string", "enum": ids}, "label": {"type": "integer", "enum": [0, 1, 2]}}}
    return {"type": "object", "additionalProperties": False, "required": ["ratings"], "properties": {"ratings": {"type": "array", "items": entry}}}


# ---------------------------------------------------------------- base selection
def select_bases(info, judged, seed=SEED):
    """info: {base: (role, gender)} of bases that have v1, v2 and v3 combos; judged: owner-judged base ids. Seeded, stratified (QUOTA / CELL), N_CALIBRATION judged bases first."""
    rng = random.Random(seed)
    cells = {}
    for b, rg in sorted(info.items()):
        cells.setdefault(rg, []).append(b)
    need = dict(CELL)
    chosen = []
    judged_l = sorted(b for b in judged if b in info)
    rng.shuffle(judged_l)
    for b in judged_l:
        if len([c for c in chosen if c in judged]) >= N_CALIBRATION:
            break
        if need.get(info[b], 0) > 0:
            chosen.append(b)
            need[info[b]] -= 1
    for cell in sorted(need):
        pool = [b for b in cells.get(cell, []) if b not in chosen]
        rng.shuffle(pool)
        pool = [b for b in pool if b not in judged] + [b for b in pool if b in judged]  # exactly N_CALIBRATION judged bases unless supply runs out
        take = pool[:need[cell]]
        chosen += take
        need[cell] -= len(take)
    # a cell that ran out of bases: fill its role from the other gender
    for role, q in QUOTA.items():
        have = [b for b in chosen if info[b][0] == role]
        if len(have) < q:
            pool = [b for b, rg in sorted(info.items()) if rg[0] == role and b not in chosen]
            rng.shuffle(pool)
            chosen += pool[:q - len(have)]
    return sorted(chosen)


# ---------------------------------------------------------------- requests
def build_combo_requests(shop, bases, per_algo, run, seed=SEED):
    """per_algo: {algo: {base: [combo = [item dict(code, colour_vi, colour_en, hex)] ...]}} (display order; first 3 = page 1). -> (lines, key)."""
    lines, key = [], {}
    for b in bases:
        uniq = {}
        for algo in sorted(per_algo):
            for combo in per_algo[algo].get(b, [])[:3]:
                sig = combo_signature(combo)
                uniq.setdefault(sig, {"items": canon(combo, shop), "algos": []})["algos"].append(algo)
        sigs = sorted(uniq)
        random.Random(f"{seed}-{run}-{b}").shuffle(sigs)
        ls = letters(len(sigs))
        base = shop[b]
        bcol = base["colors"][0]
        out = [f"BASE ITEM (the customer's pick, default colour):", "  " + item_line(shop, b, bcol[0], bcol[1], bcol[2]), "", "CANDIDATE OUTFITS (base item + the items listed):"]
        k = {}
        for letter, sig in zip(ls, sigs):
            u = uniq[sig]
            total = base["price"] + sum(shop[i["code"]]["price"] for i in u["items"])
            out.append(f"Outfit {letter} (total {money(total)})")
            for n, i in enumerate(u["items"], 1):
                out.append(f"  {n}. " + item_line(shop, i["code"], i["colour_vi"], i["colour_en"], i["hex"]))
            bare = base["role"] in ("top", "bottom") and not any(shop[i["code"]]["role"] == "outer" for i in u["items"])  # a core with no outer layer (only top / bottom bases can take one)
            k[letter] = {"algos": sorted(u["algos"]), "items": [[i["code"], i["colour_vi"]] for i in u["items"]], "bare": bare}
        out += ["", f"Rate outfits {', '.join(ls)}."]
        key[str(b)] = k
        lines.append({"id": b, "mode": "combo", "run": run, "instructions": INSTR_COMBO, "input": "\n".join(out), "schema_name": "outfit_ratings", "schema": combo_schema(ls)})
    return lines, key


def build_pair_requests(shop, judged, shown, run, seed=SEED):
    """judged: {base: {partner: label}}; shown: {(base, partner): colour_vi shown to the owner}. -> (lines, key)."""
    lines, key = [], {}
    for b in sorted(judged):
        partners = sorted(judged[b])
        random.Random(f"{seed}-pair-{run}-{b}").shuffle(partners)
        base = shop[b]
        bcol = shown.get((b, None)) or base["colors"][0][0]
        be = next((c for c in base["colors"] if c[0] == bcol), base["colors"][0])
        out = ["BASE ITEM:", "  " + item_line(shop, b, be[0], be[1], be[2]), "", "PARTNER ITEMS:"]
        ids, k = [], {}
        for n, p in enumerate(partners, 1):
            pid = f"P{n}"
            ids.append(pid)
            pc = next((c for c in shop[p]["colors"] if c[0] == shown.get((b, p))), shop[p]["colors"][0])
            out.append(f"{pid}. " + item_line(shop, p, pc[0], pc[1], pc[2]))
            k[pid] = {"partner": p, "owner_label": judged[b][p]}
        out += ["", f"Label partners {', '.join(ids)}."]
        key[str(b)] = k
        lines.append({"id": b, "mode": "pair", "run": run, "instructions": INSTR_PAIR, "input": "\n".join(out), "schema_name": "pair_labels", "schema": pair_schema(ids)})
    return lines, key


def check_no_leak(lines):
    """No algo name, score or reason wording in anything the judge receives. Raises AssertionError."""
    for ln in lines:
        for field in ("instructions", "input"):
            m = LEAK.search(ln[field])
            assert not m, f"leak '{m.group(0)}' in {ln['mode']} {ln['id']} {field}"
        assert set(ln) == {"id", "mode", "run", "instructions", "input", "schema_name", "schema"}, f"unexpected fields {set(ln)}"


def dumps(o):
    return json.dumps(o, ensure_ascii=False, sort_keys=True)


def export(shop, tables, dump, judged_labels, shown, seed=SEED, P=None):
    """Everything, in memory: {file name: text}. Deterministic for a given seed."""
    P = P or S.v3_params()
    per_algo = {"v1": {}, "v2": {}, "v3": {}}
    for b, d in dump.items():
        per_algo["v1"][int(b)] = [S_items(c) for c in d["v1"]]
        per_algo["v2"][int(b)] = [S_items(c) for c in d["v2"]]
    for b in sorted(tables["ranker"]):
        per_algo["v3"][b] = [c["items"] for c in S.build_combos_v3(shop, tables, b, P, tables["lift"].get(b))]
    info = {b: (shop[b]["role"], shop[b]["gender"]) for b in per_algo["v3"] if all(per_algo[a].get(b) for a in per_algo)}
    bases = select_bases(info, set(judged_labels), seed)
    files, key = {}, {"seed": seed, "bases": bases, "strata": {str(b): list(info[b]) for b in bases}, "calibration_bases": [b for b in bases if b in judged_labels], "combo": {}, "pair": {}}
    md = ["# Blind judge packet, run 1 (what the judge sees; key.json is separate)", ""]
    for run, suffix in ((1, ""), (2, "_r2")):
        cl, ck = build_combo_requests(shop, bases, per_algo, run, seed)
        pl, pk = build_pair_requests(shop, judged_labels, shown, run, seed)
        check_no_leak(cl + pl)
        files[f"combo{suffix}.jsonl"] = "\n".join(dumps(x) for x in cl) + "\n"
        files[f"pair{suffix}.jsonl"] = "\n".join(dumps(x) for x in pl) + "\n"
        key["combo"][str(run)], key["pair"][str(run)] = ck, pk
        if run == 1:
            md += ["## Instructions (combo mode)", "", INSTR_COMBO, "", "## Instructions (pair mode)", "", INSTR_PAIR, ""]
            md += [f"## Combo request, base {x['id']}\n\n```\n{x['input']}\n```\n" for x in cl]
            md += [f"## Pair request, base {x['id']}\n\n```\n{x['input']}\n```\n" for x in pl]
    files["packet.md"] = "\n".join(md) + "\n"
    files["key.json"] = json.dumps(key, ensure_ascii=False, sort_keys=True, indent=1) + "\n"
    return files


def S_items(combo):
    return [{"code": i["id"], "role": i["role"], "colour_vi": i["colorVi"], "colour_en": i["colorEn"], "hex": i["hex"]} for i in combo]


def load_judged(here, shop):
    J = json.loads((here / "judgments.json").read_text(encoding="utf-8"))["judgments"]
    P = json.loads((here / "pool.json").read_text(encoding="utf-8"))
    judged = {}
    for j in J:
        judged.setdefault(j["base"], {})[j["partner"]] = j["label"]
    shown = {}
    for bb in P["bases"]:
        shown[(bb["baseProductId"], None)] = bb["base"]["color"]
        for c in bb["candidates"]:
            shown[(bb["baseProductId"], int(c["key"].split(":")[1]))] = c["color"]
    return judged, shown


# ---------------------------------------------------------------- A1 holdout mode (round 4)
HOLDOUT_ARMS = {"v3": "v3_params.json", "A1": "a1_params.json"}
FREEZE_FILES = ["shop.py", "v3_params.json", "a1_params.json", "judge_export.py", "judge_score.py", "selftest_a1.py"]
DECISIONS_REL = ".superpowers/sdd/2026-11-26-voice-fashion-shop/reco-loop/a1_decisions.md"


def sha256_text(s):
    import hashlib
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def sha256_path(p):
    import hashlib
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def parse_exclude(spec, repo, cache):
    """spec: comma-separated tokens: 'round1' (bases of .cache/reco/judge/key.json), 'judged' (the owner's judgments.json bases), or product ids. -> sorted list of base ids."""
    out = set()
    for tok in [x.strip() for x in (spec or "").split(",") if x.strip()]:
        if tok == "round1":
            out |= {int(b) for b in json.loads((cache / "judge" / "key.json").read_text(encoding="utf-8"))["bases"]}
        elif tok == "judged":
            out |= {int(j["base"]) for j in json.loads((Path(__file__).resolve().parent / "judgments.json").read_text(encoding="utf-8"))["judgments"]}
        else:
            out.add(int(tok))
    return sorted(out)


def arm_pages(shop, tables, arms, bases=None):
    """{arm: {base: [combo items of the first 9]}} built with the arm's parameter file (warm mode, no request occasion / season)."""
    per = {}
    for arm in arms:
        P = S.v3_params(Path(__file__).resolve().parent / HOLDOUT_ARMS[arm])
        per[arm] = {b: [c["items"] for c in S.build_combos_v3(shop, tables, b, P, tables["lift"].get(b))] for b in (bases if bases is not None else sorted(tables["ranker"]))}
    return per


def holdout_bases(shop, per_algo, exclude, seed):
    """Seeded stratified 30 bases among those where v3 has a page, minus `exclude` (no owner-judged calibration bases: they are excluded as well)."""
    info = {b: (shop[b]["role"], shop[b]["gender"]) for b in per_algo["v3"] if per_algo["v3"][b] and b not in set(exclude)}
    return select_bases(info, set(), seed), info


def export_arms(shop, per_algo, bases, strata, seed, arms):
    """In memory: {file name: text} for the holdout (combo.jsonl, combo_r2.jsonl, packet.md, key.json)."""
    files, key = {}, {"seed": seed, "arms": sorted(arms), "bases": bases, "strata": {str(b): list(strata[b]) for b in bases}, "calibration_bases": [], "combo": {}, "pair": {},
                      "arm_pages": {a: {str(b): len(per_algo[a].get(b, [])[:3]) for b in bases} for a in arms}}
    md = ["# Blind judge packet, run 1 (what the judge sees; key.json is separate)", ""]
    for run, suffix in ((1, ""), (2, "_r2")):
        cl, ck = build_combo_requests(shop, bases, per_algo, run, seed)
        check_no_leak(cl)
        files[f"combo{suffix}.jsonl"] = "\n".join(dumps(x) for x in cl) + "\n"
        key["combo"][str(run)] = ck
        if run == 1:
            md += ["## Instructions (combo mode)", "", INSTR_COMBO, ""] + [f"## Combo request, base {x['id']}\n\n```\n{x['input']}\n```\n" for x in cl]
    files["packet.md"] = "\n".join(md) + "\n"
    files["key.json"] = json.dumps(key, ensure_ascii=False, sort_keys=True, indent=1) + "\n"
    return files


def arm_summary(shop, per_algo, bases, arms):
    """Per arm: mean page-1 size, bases with < 3 / 0 combos, bare-core rate (share of page-1 combos of top / bottom bases that have no outer)."""
    out = {}
    for a in arms:
        pages = [per_algo[a].get(b, [])[:3] for b in bases]
        tb = [(b, c) for b, pg in zip(bases, pages) for c in pg if shop[b]["role"] in ("top", "bottom")]
        bare = sum(1 for b, c in tb if not any(shop[i["code"]]["role"] == "outer" for i in c))
        out[a] = {"mean_page": sum(map(len, pages)) / len(bases), "short": sum(1 for pg in pages if len(pg) < 3), "empty": sum(1 for pg in pages if not pg), "bare_core_rate": bare / len(tb) if tb else float("nan"), "bare_n": bare, "top_bottom_combos": len(tb)}
    return out


def freeze_record(repo, bases, strata, exclude, seed, arms):
    here = Path(__file__).resolve().parent
    dec = (repo / DECISIONS_REL)
    return {"round": 4, "seed": seed, "arms": sorted(arms), "files_sha256": {f: sha256_path(here / f) for f in FREEZE_FILES}, "rubric_sha256": sha256_text(INSTR_COMBO),
            "holdout": {"bases": bases, "strata": {str(b): list(strata[b]) for b in bases}, "excluded": exclude},
            "decisions_path": DECISIONS_REL, "decisions_sha256": sha256_path(dec), "decisions_text": dec.read_text(encoding="utf-8")}


def main_holdout(a, repo, cache):
    import time
    from collections import Counter
    t0 = time.time()
    shop = S.load_shop(repo)
    tables = S.v3_tables(repo, cache)
    arms = [x.strip() for x in a.arms.split(",") if x.strip()]
    assert set(arms) <= set(HOLDOUT_ARMS) and "v3" in arms, f"arms must be a subset of {sorted(HOLDOUT_ARMS)} and include v3"
    exclude = parse_exclude(a.exclude, repo, cache)
    per_algo = arm_pages(shop, tables, arms)
    bases, info = holdout_bases(shop, per_algo, exclude, a.seed)
    freeze_p = Path(a.freeze_file) if a.freeze_file else cache / "a1" / "r4_freeze.json"
    rec = freeze_record(repo, bases, info, exclude, a.seed, arms)
    strata = Counter(info[b][0] for b in bases)
    desc = f"{len(bases)} holdout bases ({dict(strata)}, {dict(Counter(info[b][1] for b in bases))}), excluded {len(exclude)}"
    if a.freeze:
        freeze_p.parent.mkdir(parents=True, exist_ok=True)
        freeze_p.write_text(json.dumps(rec, ensure_ascii=False, sort_keys=True, indent=1) + "\n", encoding="utf-8")
        print(f"{desc}\nfrozen -> {freeze_p} (sha256 of the file: {sha256_path(freeze_p)})")
        return
    if not freeze_p.exists():
        raise SystemExit(f"{freeze_p} missing: run with --freeze first (the freeze must exist BEFORE the packets)")
    fr = json.loads(freeze_p.read_text(encoding="utf-8"))
    for k in ("seed", "arms", "files_sha256", "rubric_sha256", "holdout", "decisions_sha256"):
        assert fr[k] == json.loads(json.dumps(rec[k])), f"freeze mismatch in {k}: something changed after the freeze"
    files = export_arms(shop, per_algo, bases, info, a.seed, arms)
    out = Path(a.out) if a.out else cache / "judge_h1"
    out.mkdir(parents=True, exist_ok=True)
    (out / "out").mkdir(exist_ok=True)
    for n, tx in files.items():
        (out / n).write_text(tx, encoding="utf-8")
    pk = cache / "a1" / "r4_packets.json"
    pk.write_text(json.dumps({"freeze_sha256": sha256_path(freeze_p), "files_sha256": {n: sha256_path(out / n) for n in sorted(files)}}, indent=1) + "\n", encoding="utf-8")
    key = json.loads(files["key.json"])
    ncomb = {r: sum(len(v) for v in key["combo"][r].values()) for r in key["combo"]}
    print(f"{desc}; deduplicated combos run 1: {ncomb['1']}, run 2: {ncomb['2']}; no-leak check passed; freeze verified; {time.time() - t0:.1f}s")
    for arm, s in arm_summary(shop, per_algo, bases, arms).items():
        print(f"  arm {arm}: mean page-1 size {s['mean_page']:.2f}, short pages {s['short']}, empty {s['empty']}, bare-core rate {100 * s['bare_core_rate']:.1f}% ({s['bare_n']}/{s['top_bottom_combos']} top/bottom-base combos)")
    print("bases:", bases)
    print("written:", ", ".join(sorted(files)), "->", out, "; packets sha256 ->", pk)


def main():
    import time
    ap = argparse.ArgumentParser()
    ap.add_argument("--seed", type=int, default=None)
    ap.add_argument("--cache", default=None)
    ap.add_argument("--out", default=None)
    ap.add_argument("--arms", default=None, help="holdout mode, e.g. v3,A1")
    ap.add_argument("--exclude", default="round1,judged", help="holdout mode: comma-separated 'round1', 'judged' and / or product ids")
    ap.add_argument("--freeze", action="store_true", help="holdout mode: write the freeze file and stop")
    ap.add_argument("--freeze-file", default=None)
    a = ap.parse_args()
    import common as C
    t0 = time.time()
    repo, cache = C.repo_root(), C.cache_dir(a.cache)
    if a.arms:
        a.seed = a.seed if a.seed is not None else 20261206
        return main_holdout(a, repo, cache)
    a.seed = a.seed if a.seed is not None else SEED
    out = Path(a.out) if a.out else cache / "judge"
    dump_p = out / "combos_v1v2.json"
    if not dump_p.exists():
        raise SystemExit(f"{dump_p} missing: run bench/reco/dump_combos.ts first (README)")
    shop = S.load_shop(repo)
    tables = S.v3_tables(repo, cache)
    judged, shown = load_judged(Path(__file__).resolve().parent, shop)
    files = export(shop, tables, json.loads(dump_p.read_text(encoding="utf-8"))["bases"], judged, shown, a.seed)
    out.mkdir(parents=True, exist_ok=True)
    (out / "out").mkdir(exist_ok=True)
    for n, t in files.items():
        (out / n).write_text(t, encoding="utf-8")
    key = json.loads(files["key.json"])
    ncomb = {r: sum(len(v) for v in key["combo"][r].values()) for r in key["combo"]}
    from collections import Counter
    print(f"{len(key['bases'])} bases ({dict(Counter(r for r, g in key['strata'].values()))}, {dict(Counter(g for r, g in key['strata'].values()))}), {len(key['calibration_bases'])} owner-judged; "
          f"deduplicated combos run 1: {ncomb['1']}, run 2: {ncomb['2']}; pair requests: {len(key['pair']['1'])} bases, {sum(len(v) for v in key['pair']['1'].values())} partners; no-leak check passed; {time.time() - t0:.1f}s")
    print("written:", ", ".join(sorted(files)), "->", out)


if __name__ == "__main__":
    main()
