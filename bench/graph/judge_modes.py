"""Blind GPT judge: did the "text" or the "photo" Jev mode produce better outfits? (pilot results.jsonl, per request id pair)
Run: $PY bench/graph/judge_modes.py [--order 1|2] [--limit N] [--dry-run] [--summary]   (order 2 swaps A/B: position-bias check)"""
import json, sys, zlib
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import candidates as C, jev as J

MODEL, EFFORT, TIMEOUT = "gpt-6.2-sol", "medium", 240
PILOT = C.CACHE / "pilot"
OUT = PILOT / "judge"
RUBRIC = """You are a senior fashion stylist judging two blind sets of three outfits, each built around the same base item for the same shopper context.
Judge only what is visible in the photos and the text lines. Ignore the order of the sets and of the outfits; do not guess how they were made.
For every outfit give a wearability score 1-5: would a stylist let a customer wear these pieces together (season, formality, colour, proportions, occasion fit)? 1 = clashing or unwearable, 5 = a look you would put in the window.
For every set give a variety score 1-5: do the three outfits give the customer genuinely different options (different pieces and moods), or near copies?
Then say which set is better overall for this shopper: "A", "B" or "tie", with a one-sentence reason."""


def schema() -> dict:
    score = {"type": "integer", "enum": [1, 2, 3, 4, 5]}
    one = {"type": "object", "properties": {"wearability": {"type": "array", "items": score}, "variety": score},
           "required": ["wearability", "variety"], "additionalProperties": False}
    return {"type": "object", "properties": {"set_a": one, "set_b": one, "prefer": {"type": "string", "enum": ["A", "B", "tie"]}, "why": {"type": "string"}},
            "required": ["set_a", "set_b", "prefer", "why"], "additionalProperties": False}


def assign(pair: str, order: int) -> tuple[str, str]:
    """(mode of Set A, mode of Set B): seeded by the pair id, swapped for order 2."""
    a, b = ("text", "photo") if zlib.crc32(pair.encode()) % 2 == 0 else ("photo", "text")
    return (a, b) if order == 1 else (b, a)


def fingerprint(res: dict) -> frozenset:
    return frozenset(frozenset((i["code"], i["colour"]) for i in o["items"]) for o in res["outfits"])


def pairs_from(rows: list[dict]) -> dict[str, dict[str, dict]]:
    out: dict = {}
    for r in rows:
        out.setdefault(r["id"].rsplit("/", 1)[0], {})[r["mode"]] = r["result"]
    return {p: m for p, m in out.items() if set(m) == {"text", "photo"}}


def _img(it: dict, colour: str) -> dict:
    return {"type": "input_image", "image_url": J.require_photo(it, colour)["image_url"]["url"]}


def _line(it: dict, role: str, colour: str) -> dict:
    return {"type": "input_text", "text": f"{it['name']} ({it['ptype']}) | colour: {colour} | ${it['price'] / 100:.2f} | role: {role}"}


def set_parts(label: str, res: dict, by_code: dict) -> list[dict]:
    parts = []
    for n, o in enumerate(res["outfits"], 1):
        parts.append({"type": "input_text", "text": f"{label}, outfit {n} (the base item is worn in every outfit; its other pieces:)"})
        for i in o["items"][1:]:
            parts += [_line(by_code[i["code"]], i["role"], i["colour"]), _img(by_code[i["code"]], i["colour"])]
    return parts


def build_body(pair: str, order: int, res: dict[str, dict], data: C.Data, ctxs: dict) -> dict:
    base_code = int(pair.split("+")[0])
    first = res["text"]["outfits"][0]["items"][0]
    base = data.by_code[base_code]
    ctx = C.parse_context(ctxs.get(str(base_code), {}) if pair.endswith("+ctx") else {})
    a, b = assign(pair, order)
    content = [{"type": "input_text", "text": "Base item:"}, _line(base, first["role"], first["colour"]), _img(base, first["colour"]),
               {"type": "input_text", "text": "Shopper context: " + J.ctx_text(ctx)}]
    content += set_parts("Set A", res[a], data.by_code) + set_parts("Set B", res[b], data.by_code)
    return {"model": MODEL, "reasoning": {"effort": EFFORT}, "stream": True, "store": False, "instructions": RUBRIC,
            "input": [{"role": "user", "content": content}],
            "text": {"format": {"type": "json_schema", "name": "mode_judge", "strict": True, "schema": schema()}}}


def parse_answer(resp: dict, n_a: int, n_b: int) -> dict:
    try:
        d = json.loads(next(p["text"] for o in resp["output"] if o.get("type") == "message" for p in o["content"] if p.get("type") == "output_text"))
        ok = len(d["set_a"]["wearability"]) == n_a and len(d["set_b"]["wearability"]) == n_b and d["prefer"] in ("A", "B", "tie")
    except (StopIteration, KeyError, TypeError, ValueError, AttributeError):
        ok = False
    if not ok:
        raise J.JevError("malformed", "judge answer unreadable or wrong outfit count")
    return d


def read_out(order: int) -> list[dict]:
    p = OUT / f"out_r{order}.jsonl"
    return [json.loads(l) for l in p.read_text(encoding="utf-8").splitlines() if l.strip()] if p.exists() else []


def winner(row: dict) -> str | None:
    """'text' | 'photo' | 'tie' for a judged row, None for identical/unparsed."""
    p = row.get("parsed")
    return None if not p else {"A": row["a_mode"], "B": row["b_mode"], "tie": "tie"}[p["prefer"]]


def summary(rows_by_order: dict[int, list[dict]]) -> str:
    rows = [r for rs in rows_by_order.values() for r in rs]
    judged = [r for r in rows if r.get("parsed")]
    mean = lambda xs: f"{sum(xs) / len(xs):.2f}" if xs else "n/a"
    L = ["# Photo vs text judge", "", f"Model {MODEL}, effort {EFFORT}. Judged rows {len(judged)}, identical pairs skipped {len({r['pair'] for r in rows if r.get('identical')})}.", "",
         "| mode | mean wearability | n outfits | mean variety | n sets |", "|---|---|---|---|---|"]
    for m in ("text", "photo"):
        w = [s for r in judged for k, md in (("set_a", r["a_mode"]), ("set_b", r["b_mode"])) if md == m for s in r["parsed"][k]["wearability"]]
        v = [r["parsed"][k]["variety"] for r in judged for k, md in (("set_a", r["a_mode"]), ("set_b", r["b_mode"])) if md == m]
        L.append(f"| {m} | {mean(w)} | {len(w)} | {mean(v)} | {len(v)} |")
    L += ["", "Photo vs text (rows = pair x order):", "", "| order | photo wins | tie | photo loses |", "|---|---|---|---|"]
    for name, rs in [*[(str(o), r) for o, r in sorted(rows_by_order.items())], ("all", rows)]:
        w = [winner(r) for r in rs if r.get("parsed")]
        L.append(f"| {name} | {w.count('photo')} | {w.count('tie')} | {w.count('text')} |")
    if len(rows_by_order) == 2:
        w = {o: {r["pair"]: winner(r) for r in rs if r.get("parsed")} for o, rs in rows_by_order.items()}
        both = sorted(set(w[1]) & set(w[2]))
        same = sum(w[1][p] == w[2][p] for p in both)
        L += ["", f"Order 1 vs order 2 agreement: {same}/{len(both)} pairs give the same winner (tie counts as a winner)."]
    return "\n".join(L) + "\n"


def write_summary() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    txt = summary({o: rs for o in (1, 2) if (rs := read_out(o))})
    (OUT / "summary.md").write_text(txt, encoding="utf-8")
    print(txt)


def main(argv: list[str]) -> None:
    opt = lambda k, d=None: argv[argv.index(k) + 1] if k in argv else d
    if "--summary" in argv:
        return write_summary()
    order, limit, dry = int(opt("--order", 1)), int(opt("--limit", 0)) or None, "--dry-run" in argv
    if order not in (1, 2):
        sys.exit("--order must be 1 or 2")
    data = C.load_data()
    rows = [json.loads(l) for l in (PILOT / "results.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
    ctxs = json.loads((Path(__file__).resolve().parent / "pilot_contexts.json").read_text(encoding="utf-8")).get("contexts", {})
    done = {r["pair"] for r in read_out(order) if r.get("parsed") or r.get("identical")}
    todo = [(p, m) for p, m in pairs_from(rows).items() if p not in done][:limit]
    login = None if dry else J.codex_login()
    OUT.mkdir(parents=True, exist_ok=True)
    for n, (pair, res) in enumerate(todo):
        a, b = assign(pair, order)
        row = {"pair": pair, "order": order, "a_mode": a, "b_mode": b}
        if fingerprint(res["text"]) == fingerprint(res["photo"]):
            row["identical"] = True
        else:
            body = build_body(pair, order, res, data, ctxs)
            if dry:
                imgs = sum(p["type"] == "input_image" for p in body["input"][0]["content"])
                print(f"{pair} order {order}: {len(json.dumps(body).encode())} B, {imgs} images")
                if n == 0:
                    print(json.dumps(J._short(body), indent=1, ensure_ascii=False)[:6000])
                continue
            try:
                resp, secs = J.post_json(J.CODEX_URL, body, login[0], TIMEOUT, {"chatgpt-account-id": login[1], "originator": "codex_cli_rs", "accept": "text/event-stream"}, sse=True)
                row |= {"parsed": parse_answer(resp, len(res[a]["outfits"]), len(res[b]["outfits"])), "usage": resp.get("usage"), "seconds": round(secs, 1)}
            except J.JevError as e:
                sys.exit(f"STOP at {pair}: {e.status} {e.excerpt[:200]}")
        if not dry:
            with open(OUT / f"out_r{order}.jsonl", "a", encoding="utf-8") as f:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
            print(pair, "identical" if row.get("identical") else row["parsed"]["prefer"], flush=True)
    if not dry:
        write_summary()


if __name__ == "__main__":
    main(sys.argv[1:])
