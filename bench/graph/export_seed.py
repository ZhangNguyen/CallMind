"""Graph recommender G15: export seed/graph_catalog.json for seed/build.ts. Run: $PY bench/graph/export_seed.py
Reads (never writes) .cache/graph/{catalog,network,colour_pairs}.json, emb/{vectors,choice}.json, fts.db through candidates.load_data().
Pools = the no-context candidates of every base in its first colour: {slot: [[code, cos, src]]}, slot = the slot's roles joined by '+'."""
import json, sys, time
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import candidates as C

OUT = C.REPO / "seed" / "graph_catalog.json"


def main():
    t0 = time.time()
    d = C.load_data()
    ctx = C.parse_context({})
    codes = sorted(d.by_code)
    products, pools = [], {}
    for code in codes:
        b = d.by_code[code]
        if code not in d.vec or len(d.vec[code]) != 32:
            raise SystemExit(f"{code}: no 32-d vector")
        products.append({k: b[k] for k in ("code", "slug", "name", "ptype", "role", "gender", "section", "appearance", "desc", "price")}
                        | {"vec": d.vec[code], "colours": [{k: c[k] for k in ("name", "hex", "image", "n")} for c in b["colours"]]})
        core, nxt, _ = C.slots_for(b)
        col = C.resolve_colour(b, None)
        pools[code] = {"+".join(r): [[x["code"], round(x["cos"], 6), x["src"]] for x in C.slot_candidates(b, col, r, ctx, d)] for r in [core] + ([nxt] if nxt else [])}
    net = json.loads((C.CACHE / "network.json").read_text(encoding="utf-8"))
    have = set(codes)
    # a < b once; seed/build.ts writes both directions
    edges = [[min(a, b), max(a, b), n, round(w, 6), int(bool(s))] for a, b, n, _t, w, _l, s in net["edges"] if a in have and b in have]
    cp = json.loads((C.CACHE / "colour_pairs.json").read_text(encoding="utf-8"))["pairs"]
    pairs = [[*k.split("|"), ca, cb, e[0], e[1]] for k, t in sorted(cp.items()) for ca, row in sorted(t.items()) for cb, e in sorted(row.items())]
    out = {"meta": {"p10": d.p10, "p25": d.p25, "N": net["N"], "paramsVersion": C.PARAMS["version"]}, "products": products, "edges": edges, "pools": pools, "colourPairs": pairs}
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{len(products)} products, {len(edges)} edges, {len(pools)} pools, {len(pairs)} colour pairs -> {OUT} ({OUT.stat().st_size / 1e6:.1f} MB, {time.time() - t0:.0f}s)")


if __name__ == "__main__":
    main()
