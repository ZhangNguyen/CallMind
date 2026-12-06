"""Run the style-led outfit chains over a base set and report. Usage:
  $PY bench/graph/g_run.py pilot|holdout [--mock|--live] [--images 0|1|both] [--limit N] [--bases FILE] [--codex]
holdout takes its bases from the P4 freeze (.cache/graph/judge_g1/freeze.json), verifies it first, ignores --images/--bases; mock results go to .cache/graph/holdout_mock/.
--live reads OPENROUTER_API_KEY and OPENAI_API_KEY from the environment. The run stops at the first failed request (exit 3)."""
import hashlib, json, os, shutil, statistics, sys
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import assemble as A
import candidates as C
import jev as J
from jev import JevError, MockJev, MockStyler

PARAMS, CACHE = C.PARAMS, C.CACHE
PILOT_STRATA = [("women", "top", 4), ("women", "bottom", 4), ("women", "dress", 3), ("women", "outer", 3), ("men", "top", 2), ("men", "bottom", 2), ("men", "outer", 2)]
MODES = {False: "text", True: "photo"}


def select_pilot(cat: list[dict], seed: int = 20261211) -> list[int]:
    h = lambda i: hashlib.md5(f"{seed}-{i['code']}".encode()).hexdigest()
    return [i["code"] for g, r, n in PILOT_STRATA for i in sorted((i for i in cat if i["gender"] == g and i["role"] == r), key=h)[:n]]


class Live:
    def __init__(self, jev_key: str, style_key: str, codex: bool = False):
        self.jk, self.sk, self.codex = jev_key, style_key, codex

    def call(self, body):
        return J.call(body, self.jk, PARAMS["jev"]["timeoutS"])

    def pick_styles(self, base, colour, ctx, labels, key="", cfg=None, model="", url=""):
        return J.pick_styles(base, colour, ctx, labels, self.sk, cfg, model, codex=J.codex_login() if self.codex else None)


def _pct(xs, q):
    return sorted(xs)[min(len(xs) - 1, int(q * len(xs)))] if xs else 0.0


def _rows_table(rows: list[dict]) -> list[str]:
    out = ["| request | style s | core s | layer s | total s | Jev calls | style call | Jev cost $ | style tokens | outfits | dup core/layer | gave up p | no layer | fallback slots | colours lift/top | missing photos |",
           "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
    for w in rows:
        r, rd = w["result"], {x["name"]: x for x in w["result"]["rounds"]}
        u = r["style_usage"]
        out.append(f"| {w['id']} | {rd['style']['seconds']:.2f} | {rd['core']['seconds']:.2f} | {rd['layer']['seconds']:.2f} | {r['seconds']:.2f} | {rd['core']['calls'] + rd['layer']['calls']} | {rd['style']['calls']} | "
                   f"{r['cost']:.4f} | {u.get('input_tokens', 0) + u.get('output_tokens', 0)} | {len(r['outfits'])} | {r['dups']['core']}/{r['dups']['layer']} | "
                   f"{r['gave_up']['core'] + r['gave_up']['layer']:.3f} | {sum(o['layer'] is None for o in r['outfits'])} | {r['slots']['fallback']} | {r['slots']['lift']}/{r['slots']['top']} | 0 |")
    return out


def summary(rows: list[dict]) -> dict:
    """Rule checks and per-mode figures over finished requests."""
    out = {}
    for mode in MODES.values():
        rs = [w["result"] for w in rows if w["mode"] == mode]
        if not rs:
            continue
        lat = [sum(x["seconds"] for x in r["rounds"] if x["name"] != "style") for r in rs]  # Jev only: r["seconds"] includes a live style call
        full = [r["seconds"] + (r["step0_seconds"] if r["rounds"][0]["calls"] == 0 else 0.0) for r in rs]  # a step-0 cache hit still counts its measured time
        lift, top = sum(r["slots"]["lift"] for r in rs), sum(r["slots"]["top"] for r in rs)
        out[mode] = {"n": len(rs), "median": statistics.median(lat), "p90": _pct(lat, .9), "full_median": statistics.median(full), "full_p90": _pct(full, .9), "cost": sum(r["cost"] for r in rs),
                     "three": sum(len(r["outfits"]) == 3 for r in rs), "dup_rate": sum(r["dups"]["core"] + r["dups"]["layer"] > 0 for r in rs) / len(rs),
                     "outfits": statistics.mean(len(r["outfits"]) for r in rs), "dups": (sum(r["dups"]["core"] for r in rs), sum(r["dups"]["layer"] for r in rs)),
                     "jev_calls": [sum(x["calls"] for x in r["rounds"] if x["name"] != "style") for r in rs], "lift": 100 * lift / max(lift + top, 1),
                     "no_cost": sum(r.get("no_cost_calls", 0) for r in rs), "hits": [r["hit_seconds"] for r in rs if "hit_seconds" in r]}
    dc = dl = 0
    for w in rows:
        os_ = w["result"]["outfits"]
        cores, layers = [o["core"] for o in os_ if o["core"] is not None], [o["layer"] for o in os_ if o["layer"] is not None]
        dc += len(cores) - len(set(cores))
        dl += len(layers) - len(set(layers))
    out["checks"] = {"dup_cores": dc, "dup_layers": dl, "max_calls": max([c for m in out.values() if "jev_calls" in m for c in m["jev_calls"]], default=0)}
    return out


def write_report(path: Path, name: str, rows: list[dict], fail: dict | None, total: int, kind: str = "mock") -> None:
    s = summary(rows)
    L = [f"# Graph recommender run: {name} ({kind})", "", f"requests finished {len(rows)} of {total}"]
    if fail:
        L += ["", "## FAILURE (run stopped; finished requests stay cached)", f"- request: {fail['id']}", f"- call: {fail['call']}", f"- status: {fail['status']}", f"- body excerpt: {fail['excerpt']}"]
    L += ["", "## Per mode"]
    for mode in MODES.values():
        if mode in s:
            m = s[mode]
            L.append(f"- {mode}: {m['n']} requests, latency Jev only (core+layer) median {m['median']:.2f} s / p90 {m['p90']:.2f} s; incl. step 0 (style + core + layer): median {m['full_median']:.2f} s / p90 {m['full_p90']:.2f} s, comparable across modes), cost total ${m['cost']:.4f} / per request ${m['cost'] / m['n']:.4f} ({m['no_cost']} calls reported no usage.cost, so the figure is a lower bound when above 0), "
                     f"3 distinct outfits {m['three']}/{m['n']}, outfits per request {m['outfits']:.2f}, duplicate rate {100 * m['dup_rate']:.0f}% "
                     f"(resolutions core {m['dups'][0]} / layer {m['dups'][1]}), Jev calls per request mean {statistics.mean(m['jev_calls']):.2f}, candidate colours by lift {m['lift']:.0f}% / most-sold {100 - m['lift']:.0f}%"
                     + (f", cached repeats {len(m['hits'])}: max {1000 * max(m['hits']):.1f} ms" if m["hits"] else ""))
    c = s["checks"]
    L += ["", "## Rule checks", f"duplicate cores {c['dup_cores']}, duplicate outers {c['dup_layers']}, max Jev calls per request {c['max_calls']} (limit 6), missing photos 0 (a missing photo stops the run)"]
    L += ["", "## Requests", ""] + _rows_table(rows)
    path.write_text("\n".join(L) + "\n", encoding="utf-8")


def load_contexts(raw: dict, data: C.Data, bases: list[int]) -> dict[str, tuple[C.Context, str | None]]:
    """pilot_contexts.json -> {base code: (Context, colour or None)}; a bad entry raises ValueError before any call."""
    out = {}
    for k, e in raw.get("contexts", {}).items():
        if int(k) not in bases:
            raise ValueError(f"context base {k} is not in the base set")
        ctx, colour = C.parse_context(e), e.get("colour")
        if colour is not None:
            colour = C.resolve_colour(data.by_code[int(k)], colour)
        out[k] = (ctx, colour)
    return out


def run_requests(name: str, bases: list[int], image_modes: list[bool], data: C.Data, jev, styler, out: Path, contexts: dict | None = None, params: dict = PARAMS, kind: str = "mock") -> int:
    """Per base: the no-context request, then its context request (id `<base>+ctx`); both modes back to back."""
    out.mkdir(parents=True, exist_ok=True)
    (out / "report.md").unlink(missing_ok=True)  # a crashed run must not leave an old report
    none = (C.parse_context({}), None)
    variants = lambda b: [("", none)] + ([("+ctx", contexts[str(b)])] if contexts and str(b) in contexts else [])
    reqs = [(b, suf, v, im) for b in bases for suf, v in variants(b) for im in image_modes]
    rows, fail = [], None
    with open(out / "results.jsonl", "w", encoding="utf-8") as f:
        for b, suf, (ctx, colour), im in reqs:
            rid = f"{b}{suf}/{MODES[im]}"
            try:
                r = A.recommend(b, ctx, data, jev, styler, params, colour=colour, images=im)
            except JevError as e:
                fail = {"id": rid, "call": getattr(e, "call", "?"), "status": e.status, "excerpt": e.excerpt}
                print(f"FAILED request {rid} call {fail['call']} status {e.status}: {e.excerpt}", file=sys.stderr)
                break
            row = {"id": rid, "base": b, "mode": MODES[im], "result": r}
            rows.append(row)
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
            f.flush()
    write_report(out / "report.md", name, rows, fail, len(reqs), kind)
    return 3 if fail else 0


def main(argv: list[str]) -> int:
    if not argv or argv[0] not in ("pilot", "holdout"):
        return sys.exit(__doc__)
    name, opt = argv[0], lambda k, d=None: argv[argv.index(k) + 1] if k in argv else d
    live = "--live" in argv
    if live:
        codex = "--codex" in argv  # step 0 through the local ChatGPT/Codex login instead of OPENAI_API_KEY
        miss = [v for v in ("OPENROUTER_API_KEY",) + (() if codex else ("OPENAI_API_KEY",)) if not os.environ.get(v, "").strip()]
        if miss:
            print(f"missing environment variable(s): {', '.join(miss)}", file=sys.stderr)
            return 2
        jev = styler = Live(os.environ["OPENROUTER_API_KEY"].strip(), os.environ.get("OPENAI_API_KEY", "").strip(), codex)
    else:  # mock results must never reach the live caches
        J.CACHE_DIRS = {"jev": CACHE / "mock_jev_cache", "style": CACHE / "mock_style_cache"}
        for d in J.CACHE_DIRS.values():
            shutil.rmtree(d, ignore_errors=True)
        jev, styler = MockJev(), MockStyler()
    data = C.load_data()
    if name == "holdout":
        frozen = PARAMS["jev"]["images"]
        if frozen is None:
            print("holdout needs jev.images set in g_params.json (not null)", file=sys.stderr)
            return 2
        import judge_export_g as X  # lazy: it imports this module
        bases = X.verify_freeze(X.FREEZE_P)["holdout"]["bases"]  # any changed hash stops the run before the first call
        modes = [bool(frozen)]
        out = CACHE / ("holdout" if live else "holdout_mock")  # mock results never land in holdout/
    else:
        modes = {"0": [False], "1": [True], "both": [False, True]}[opt("--images", "both")]
        bases = json.loads(Path(opt("--bases")).read_text(encoding="utf-8")) if opt("--bases") else select_pilot(list(data.by_code.values()))
        out = CACHE / name
    ctxs = None
    if name == "pilot" and not opt("--bases"):  # the pilot contexts belong to the 20 default bases; check them before --limit cuts the list
        ctxs = load_contexts(json.loads((Path(__file__).resolve().parent / "pilot_contexts.json").read_text(encoding="utf-8")), data, bases)
    bases = bases[:int(opt("--limit"))] if opt("--limit") else bases
    rc = run_requests(name, bases, modes, data, jev, styler, out, ctxs, kind="live" if live else "mock")
    print((out / "report.md").read_text(encoding="utf-8"))
    return rc


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
