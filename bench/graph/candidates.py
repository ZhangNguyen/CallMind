"""Candidates per slot (steps 5-8 of the graph recommender). Stats: $PY bench/graph/candidates.py stats [--limit N] [--budget S]
Reads .cache/graph/{catalog,network,colour_pairs}.json, emb/{vectors,choice}.json, fts.db and g_params.json."""
import hashlib, json, re, sqlite3, statistics, sys, time
from dataclasses import dataclass
from pathlib import Path
from typing import TypedDict
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import bm25

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
CACHE = REPO / ".cache" / "graph"
PARAMS = json.loads((HERE / "g_params.json").read_text(encoding="utf-8"))
SEASONS = ("spring", "summer", "autumn", "winter")
ROLES = ("top", "bottom", "dress", "outer")


class Context(TypedDict):
    season: str | None
    occasion: str | None
    budget: int | None
    request: str | None
    request_role: str | None
    keywords: list[str]


def parse_context(raw: dict) -> Context:
    season, role = raw.get("season"), raw.get("request_role")
    if season is not None and season not in SEASONS:
        raise ValueError(f"season must be one of {SEASONS}")
    if role is not None and role not in ROLES:
        raise ValueError(f"request_role must be one of {ROLES}")
    budget = raw.get("budget")
    if budget is not None and (not isinstance(budget, int) or isinstance(budget, bool) or budget <= 0):
        raise ValueError("budget must be a positive integer (US cents)")
    kws = list(dict.fromkeys(str(k).strip().lower()[:40] for k in raw.get("keywords") or [] if str(k).strip()))[:12]
    return {"season": season, "occasion": (str(raw["occasion"])[:40] or None) if raw.get("occasion") else None, "budget": budget,
            "request": (str(raw["request"])[:80] or None) if raw.get("request") else None, "request_role": role, "keywords": kws}


def parse_styles(raw: list[str], gender: str, params: dict) -> list[str]:
    valid = params["styles"][gender]
    if not isinstance(raw, list) or len(raw) != 3 or len(set(raw)) != 3 or any(s not in valid for s in raw):
        raise ValueError(f"styles must be exactly 3 distinct labels of {valid}")
    return list(raw)


def brain_model(path: Path = REPO / "wrangler.jsonc") -> str:
    m = re.search(r'"BRAIN_MODEL"\s*:\s*"([^"]+)"', path.read_text(encoding="utf-8"))
    if not m:
        raise ValueError(f"BRAIN_MODEL not found in {path}")
    return m.group(1)


def resolve_colour(base: dict, colour: str | None) -> str:
    names = [c["name"] for c in base["colours"]]
    if colour is None:
        return names[0]
    for n in names:
        if n.lower() == colour.strip().lower():
            return n
    raise ValueError(f"unknown colour {colour!r}; this item has {names}")


def _hash(o) -> str:
    return hashlib.sha256(json.dumps(o, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _ctx_json(ctx: Context) -> dict:
    return {**ctx, "keywords": sorted(ctx["keywords"])}


def context_key(base: int, colour: str, ctx: Context, styles: list[str] | None, images: bool) -> str:
    return _hash({"base": base, "colour": colour, "ctx": _ctx_json(ctx), "styles": styles, "img": images, "v": PARAMS["version"]})


def style_key(base: int, colour: str, ctx: Context) -> str:
    return _hash({"base": base, "colour": colour, "ctx": _ctx_json(ctx), "model": brain_model(), "v": PARAMS["version"]})


def slots_for(base: dict) -> tuple[list[str], list[str] | None, bool]:
    return {"top": (["bottom"], ["outer"], True), "bottom": (["top"], ["outer"], True), "dress": (["outer"], None, True),
            "outer": (["top", "dress"] if base["gender"] == "women" else ["top"], ["bottom"], False)}[base["role"]]


@dataclass
class Data:
    by_code: dict
    nbr: dict  # code -> [(other, w)] by w desc
    vec: dict  # int code -> vector
    p10: float
    p25: float
    con: sqlite3.Connection
    pairs: dict
    sets: frozenset = frozenset()  # same-line set pairs as frozenset({a, b}); the toy tests default to none

    def __post_init__(self):
        self.pool = {}  # (gender, role) -> [item]
        for i in self.by_code.values():
            self.pool.setdefault((i["gender"], i["role"]), []).append(i)

    def cos(self, a: int, b: int) -> float:
        va, vb = self.vec.get(a), self.vec.get(b)
        return sum(x * y for x, y in zip(va, vb)) if va and vb else 0.0


def load_data(cache: Path = CACHE) -> Data:
    cat = {i["code"]: i for i in json.loads((cache / "catalog.json").read_text(encoding="utf-8"))}
    nbr: dict = {}
    sets = set()
    for a, b, _n, _t, w, _l, s in json.loads((cache / "network.json").read_text(encoding="utf-8"))["edges"]:
        if s:
            sets.add(frozenset((a, b)))
        nbr.setdefault(a, []).append((b, w))
        nbr.setdefault(b, []).append((a, w))
    for v in nbr.values():
        v.sort(key=lambda x: -x[1])
    ch = json.loads((cache / "emb" / "choice.json").read_text(encoding="utf-8"))
    vec = {int(k): v for k, v in json.loads((cache / "emb" / "vectors.json").read_text(encoding="utf-8")).items()}
    pairs = json.loads((cache / "colour_pairs.json").read_text(encoding="utf-8"))["pairs"]
    # out-of-sample thresholds (P2 review): the in-sample p10 would drop 45.5% of good unseen pairs
    return Data(cat, nbr, vec, ch["test_p10"], ch["test_p25"], sqlite3.connect(cache / "fts.db"), pairs, frozenset(sets))


def _score(entry, prior: float) -> float:
    n, lift = entry[0], entry[1]
    return (n + prior) / (n / lift + prior)  # shrunk lift: rare colours need evidence


def pick_colour(cand: dict, base: dict, base_colour: str, data: Data, core: dict | None = None, core_colour: str | None = None) -> tuple[str, str]:
    prior, g = PARAMS["colour"]["prior"], base["gender"]
    tables = [(data.pairs.get(f"{g}|{base['role']}|{cand['role']}", {}).get(base_colour) or {})]
    if core is not None:
        tables.append(data.pairs.get(f"{g}|{core['role']}|{cand['role']}", {}).get(core_colour) or {})
    best = None
    for c in cand["colours"]:
        s = [_score(t[c["name"]], prior) for t in tables if c["name"] in t]
        if s and (sc := sum(s) / len(s)) >= PARAMS["colour"]["minLift"] and (best is None or (sc, c["n"]) > best[:2]):
            best = (sc, c["n"], c["name"])
    return (best[2], "lift") if best else (max(cand["colours"], key=lambda c: c["n"])["name"], "top")


def slot_candidates(base: dict, colour: str, roles: list[str], ctx: Context, data: Data) -> list[dict]:
    per, g = PARAMS["perSlot"], base["gender"]
    room = None if ctx["budget"] is None else ctx["budget"] - base["price"]
    pool = {i["code"]: i for r in roles for i in data.pool.get((g, r), []) if i["code"] != base["code"] and (room is None or i["price"] <= room)}
    cos = {c: data.cos(base["code"], c) for c in pool}
    explicit = ctx["request_role"] in roles or bool(ctx["keywords"])
    hits: list[int] = []
    if explicit:
        query = " ".join([ctx["request"] or "" if ctx["request_role"] in roles else "", *ctx["keywords"]])
        hits = [c for c, _ in bm25.search(data.con, query, roles, g, PARAMS["bm25Hits"]) if c in pool]
    nbrs = [c for c, _ in data.nbr.get(base["code"], []) if c in pool and (not explicit or c in hits)][:PARAMS["neighbours"]]

    def near() -> list[tuple[int, str]]:
        keep = sorted((c for c in pool if cos[c] >= data.p10), key=lambda c: (cos[c] < data.p25, -cos[c]))
        return [(c, "ok" if cos[c] >= data.p25 else "low") for c in keep]

    ranking = [(c, "bm25", "ok") for c in sorted(hits, key=lambda c: -cos[c])]
    if not explicit or len(ranking) < per:
        ranking += [(c, "near", b) for c, b in near()]
    out = [(c, "neighbour", "ok") for c in nbrs]
    seen = set(nbrs)
    for r in ranking:
        if r[0] not in seen:
            seen.add(r[0])
            out.append(r)
    out = out[:per]
    if not out:  # never an empty slot while the pool has items
        out = [(c, "fallback", "low") for c in sorted(pool, key=lambda c: -cos[c])[:per]]
    res = []
    for c, src, band in out:
        col, how = pick_colour(pool[c], base, colour, data)
        res.append({"code": c, "cos": cos[c], "src": src, "band": band, "colour": col, "colour_src": how})
    return res


def stats(limit: int | None, budget: float) -> None:
    d = load_data()
    bases = sorted(d.by_code.values(), key=lambda b: b["code"])[:limit]
    t_end, slots, full, fb, nbn, lift, tot, ms = time.time() + budget, 0, 0, 0, [], 0, 0, []
    done = 0
    for b in bases:
        if time.time() > t_end:
            print(f"budget reached after {done} bases")
            break
        done += 1
        core, nxt, _ = slots_for(b)
        col = resolve_colour(b, None)
        for roles in [core] + ([nxt] if nxt else []):
            t = time.perf_counter()
            out = slot_candidates(b, col, roles, parse_context({}), d)
            ms.append((time.perf_counter() - t) * 1000)
            slots += 1
            full += len(out) == PARAMS["perSlot"]
            fb += bool(out) and out[0]["src"] == "fallback"
            nbn.append(sum(c["src"] == "neighbour" for c in out))
            lift += sum(c["colour_src"] == "lift" for c in out)
            tot += len(out)
    pct = lambda x, n: 100 * x / max(n, 1)
    print(f"bases {done}, slots {slots}")
    print(f"slots with {PARAMS['perSlot']} candidates {pct(full, slots):.1f}%, fallback slots {pct(fb, slots):.1f}%, neighbours per slot median {statistics.median(nbn):g}")
    print(f"candidate colours by lift {pct(lift, tot):.1f}% / most-sold {100 - pct(lift, tot):.1f}%")
    print(f"{statistics.median(ms):.2f} ms per request (median), p95 {sorted(ms)[int(len(ms) * .95)]:.2f} ms")
    a = PARAMS["colour"]["prior"]
    print(f"\nwomen top->bottom, top-3 candidate colours (raw lift | shrunk, prior {a}):")
    tab = d.pairs["women|top|bottom"]
    for bc in ("Black", "White", "Beige", "Dark Blue"):
        row = tab.get(bc, {})
        fmt = lambda key: ", ".join(f"{c} {key(e):.2f} (n={e[0]})" for c, e in sorted(row.items(), key=lambda kv: -key(kv[1]))[:3])
        print(f"  {bc}: raw  {fmt(lambda e: e[1])}\n  {' ' * len(bc)}  shrunk {fmt(lambda e: _score(e, a))}")


if __name__ == "__main__" and sys.argv[1:2] == ["stats"]:
    args = sys.argv[2:]
    stats(int(args[args.index("--limit") + 1]) if "--limit" in args else None, float(args[args.index("--budget") + 1]) if "--budget" in args else 120)
elif __name__ == "__main__":
    sys.exit(__doc__)
