"""Style-led outfit chains (steps 0-2 of the graph recommender): step 0 picks 3 styles, then one Jev chain per style
(core, then layer), duplicates resolved in style-rank order without extra calls. Used by g_run.py (and the Worker port, G16)."""
import sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import candidates as C
import jev as J
from jev import JevError


def resolve(probs: list[dict], cos: dict, repeat_none: bool) -> list[tuple | None]:
    """Chains in style-rank order; each takes its highest-probability option not taken before (ties: higher cos).
    Returns (option, p, dup, p_given_up) per chain, None when the chain has no free option."""
    taken, out = set(), []
    for p in probs:
        order = sorted(p, key=lambda o: (-p[o], -cos.get(o, 0.0)))
        pick = next((o for o in order if o not in taken or (o == "none" and repeat_none)), None)
        if pick is None:
            out.append(None)
            continue
        taken.add(pick)
        out.append((pick, p[pick], pick != order[0], p[order[0]] - p[pick]))
    return out


def _guard(name: str, fn):
    try:
        return fn()
    except JevError as e:
        e.call = name  # which call failed, for the run report
        raise


def _hyd(data: C.Data, code: int, colour: str) -> dict:
    return {**data.by_code[code], "colour": colour}


def recommend(base: int, ctx: C.Context, data: C.Data, jev, styler, params: dict, colour: str | None = None,
              styles: list[str] | None = None, images: bool = False) -> dict:
    t0 = time.perf_counter()
    b = data.by_code[base]
    colour = C.resolve_colour(b, colour)
    labels = params["styles"][b["gender"]]
    if styles is not None:
        styles = C.parse_styles(styles, b["gender"], params)
    key = C.context_key(base, colour, ctx, styles, images)
    if (hit := J.cache_get("jev", key)) is not None:
        return {**hit, "cached": True, "hit_seconds": time.perf_counter() - t0}

    # step 0
    t = time.perf_counter()
    usage, calls0, style_entry, step0_s = {}, 0, None, 0.0
    if styles is not None:
        src = "given"
    else:
        sk = C.style_key(base, colour, ctx)
        if (h := J.cache_get("style", sk)) is not None:
            styles, src, step0_s = h["styles"], "step0_cache", h.get("seconds", 0.0)
        else:
            styles, usage, _ = _guard("style", lambda: styler.pick_styles(b, colour, ctx, labels, cfg=params["style"], model=C.brain_model()))
            try:
                styles = C.parse_styles(styles, b["gender"], params)  # the mock is validated like the live client
            except ValueError as e:
                err = JevError("malformed", str(e)[:200])
                err.call = "style"
                raise err from None
            src, calls0, step0_s = "step0", 1, time.perf_counter() - t
            style_entry = (sk, {"styles": styles, "usage": usage, "seconds": time.perf_counter() - t})
    rounds = [{"name": "style", "calls": calls0, "seconds": time.perf_counter() - t}]

    cost, no_cost = [0.0], [0]
    dress = b["role"] == "dress"
    core_roles, next_roles, _ = C.slots_for(b)
    slots = {"core": 0, "layer": 0, "fallback": 0, "lift": 0, "top": 0}

    def count(cs):
        for c in cs:
            slots["lift" if c["colour_src"] == "lift" else "top"] += 1

    # round 1: core slot (a dress base: its outer, with "none" allowed)
    raw = C.slot_candidates(b, colour, core_roles, ctx, data)
    slots["core"] = len(raw)
    slots["fallback"] += bool(raw) and raw[0]["src"] == "fallback"
    count(raw)
    cands = [_hyd(data, c["code"], c["colour"]) for c in raw]
    cos = {f"o{c['code']}": c["cos"] for c in raw}
    chains, dups, gave = [], {"core": 0, "layer": 0}, {"core": 0.0, "layer": 0.0}
    t = time.perf_counter()
    r1 = 0
    if cands:
        def one(style):
            probs, c, _ = _guard(f"core:{style}", lambda: jev.call(J.core_body(b, colour, ctx, style, cands, images, dress)))
            return probs, c
        with ThreadPoolExecutor(3) as ex:
            res = list(ex.map(one, styles))
        r1 = len(res)
        cost[0] += sum(c or 0.0 for _, c in res)
        no_cost[0] += sum(c is None for _, c in res)
        for style, pick in zip(styles, resolve([p for p, _ in res], cos, repeat_none=not dress)):
            if pick is None:
                continue
            dups["core"] += pick[2]
            gave["core"] += pick[3]
            code = None if pick[0] == "none" else int(pick[0][1:])
            # a dress base has no core: its pick (an outer or "none") is the layer slot
            chains.append({"style": style, "code": None if dress else code, "p": pick[1], "dup": pick[2], "layer": code if dress else None, "p_layer": None})
    rounds.append({"name": "core", "calls": r1, "seconds": time.perf_counter() - t})

    # round 2: the next slot against the base, shared candidates, colours per chain
    t = time.perf_counter()
    r2 = 0
    need = [] if dress else [c for c in chains if data.by_code[c["code"]]["role"] != "dress"]
    if need and next_roles:
        raw2 = C.slot_candidates(b, colour, next_roles, ctx, data)
        slots["layer"] = len(raw2)
        slots["fallback"] += bool(raw2) and raw2[0]["src"] == "fallback"
        cos2 = {f"o{c['code']}": c["cos"] for c in raw2}
        allow_none = b["role"] != "outer"  # an outer base needs its bottom

        def two(ch):
            core = _hyd(data, ch["code"], next(c["colour"] for c in raw if c["code"] == ch["code"]))
            lc = []
            for c in raw2:
                col, how = C.pick_colour(data.by_code[c["code"]], b, colour, data, data.by_code[core["code"]], core["colour"])
                lc.append({**data.by_code[c["code"]], "colour": col, "colour_src": how})
            probs, cst, _ = _guard(f"layer:{ch['style']}", lambda: jev.call(J.layer_body(b, colour, core, ctx, ch["style"], lc, allow_none, images)))
            return probs, cst, lc
        if raw2:
            with ThreadPoolExecutor(3) as ex:
                res2 = list(ex.map(two, need))
            r2 = len(res2)
            cost[0] += sum(c or 0.0 for _, c, _ in res2)
            no_cost[0] += sum(c is None for _, c, _ in res2)
            for ch, (_, _, lc) in zip(need, res2):
                count(lc)
            for ch, (probs, _, lc), pick in zip(need, res2, resolve([r[0] for r in res2], cos2, repeat_none=True)):
                if pick is None:
                    ch["drop"] = True
                    continue
                dups["layer"] += pick[2]
                gave["layer"] += pick[3]
                ch["dup"] |= pick[2]
                ch["p_layer"] = pick[1]
                if pick[0] != "none":
                    ch["layer"] = int(pick[0][1:])
                    ch["layer_colour"] = next(c["colour"] for c in lc if c["code"] == ch["layer"])
        else:
            for ch in need:  # no candidate at all: an optional slot means "no layer"; a required bottom drops the chain
                ch["drop"] = b["role"] == "outer"
    rounds.append({"name": "layer", "calls": r2, "seconds": time.perf_counter() - t})

    outfits = []
    for ch in (c for c in chains if not c.get("drop")):
        core_colour = None if ch["code"] is None else next(c["colour"] for c in raw if c["code"] == ch["code"])
        items = [{"code": base, "role": b["role"], "colour": colour}]
        if ch["code"] is not None:
            items.append({"code": ch["code"], "role": data.by_code[ch["code"]]["role"], "colour": core_colour})
        if ch["layer"] is not None:
            lcol = ch.get("layer_colour") or next(c["colour"] for c in raw if c["code"] == ch["layer"])
            items.append({"code": ch["layer"], "role": data.by_code[ch["layer"]]["role"], "colour": lcol})
        codes = [i["code"] for i in items]
        is_set = any(frozenset((x, y)) in data.sets for i, x in enumerate(codes) for y in codes[i + 1:])
        outfits.append({"items": items, "style": ch["style"], "rank": len(outfits) + 1, "core": ch["code"], "layer": ch["layer"],
                        "p_core": ch["p"], "p_layer": ch["p_layer"], "dup": bool(ch["dup"]), "reason": "Matching set" if is_set else ch["style"]})
    out = {"key": key, "styles": styles, "styles_src": src, "outfits": outfits, "rounds": rounds, "cost": cost[0], "no_cost_calls": no_cost[0], "style_usage": usage,
           "seconds": time.perf_counter() - t0, "step0_seconds": step0_s, "dups": dups, "gave_up": gave, "slots": slots}
    if style_entry:  # both caches are written only once the whole request succeeded
        J.cache_put("style", *style_entry)
    J.cache_put("jev", key, out)
    return out
