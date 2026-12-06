"""Jev outfit choice + step-0 style pick: prompts, request bodies, one shared HTTP client, mocks, caches.
Dry run (no key, no network): $PY bench/graph/jev.py --dry-run <base code>"""
import base64, http.client, json, os, re, socket, sys, time, urllib.error, urllib.request, zlib
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import candidates as C
from candidates import Context

PARAMS, CACHE = C.PARAMS, C.CACHE
JEV_DIR = CACHE / "jev"
CACHE_DIRS = {"jev": CACHE / "jev_cache", "style": CACHE / "style_cache"}

STYLE_GUIDE = """You are a personal stylist for an H&M-style store with Northern-European customers and seasons.
Judge a combination as clothes worn together by one person on one day.
Season and warmth: the pieces should suit the same weather. Heavy, padded, wool or lined pieces belong to cold months; linen, sleeveless, cropped and thin jersey pieces to warm months. A light layer can bridge spring and autumn.
Formality: casual, smart and dressed-up pieces should sit at the same level, or differ by one step only on purpose (a blazer over a tee works; a gym top under a tailored coat does not).
Colour: a calm palette reads best: neutrals with at most one accent, tonal shades of one colour, or two colours that clearly belong together. Avoid two loud colours or two busy prints.
Occasion: every piece should fit the occasion in the context; with no context, use the occasion the base item is clearly made for.
Proportions: balance volume (wide with fitted, long with short); avoid two pieces that fight for attention at the same place (two ruffled hems, two big collars, a tie belt over a wrap).
A matching set from the same line is a valid outfit.
The style named in the question is the look to aim for; within it, judge each option as a whole outfit and do not prefer a piece because it is common or unusual."""
CORE_Q = "Following state.guide, which option in state.options is the best {style} outfit for state.context? Each option is a whole outfit built on state.base."
LAYER_Q = ("Following state.guide, which option in state.options best finishes a {style} outfit for state.context? Each option is a whole outfit: "
           "state.base and state.core plus one more piece, or as they are when the option says no layer is needed.")
STYLE_Q = ("You are a stylist. From the allowed styles, rank the three that best suit an outfit built around this item for the given context "
           "(first = best). With no context, use the occasion the item is clearly made for.")


class JevError(Exception):
    def __init__(self, status, excerpt: str = ""):
        super().__init__(f"{status}: {excerpt}" if excerpt else str(status))
        self.status, self.excerpt = status, excerpt


# ---- text and photos
def _col(it: dict, colour: str | None) -> dict:
    if colour is None:
        return it["colours"][0]
    for c in it["colours"]:
        if c["name"] == colour:
            return c
    raise JevError("unknown_colour", f"{colour!r} is not a colour of item {it.get('code')}")


def item_text(it: dict, colour: str | None = None, desc_chars: int = 300) -> str:
    return f"{it['name']} | {it['ptype']} | {it['role']} | {it['gender']} | colour: {_col(it, colour)['name']} | section: {it.get('section', '')} | {it['desc'][:desc_chars]}"


def combo_text(pairs: list[tuple[dict, str | None]]) -> str:
    return " + ".join(item_text(it, c) for it, c in pairs)


def ctx_text(ctx: Context) -> str:
    parts = [f"{k}: {ctx[k]}" for k in ("season", "occasion") if ctx[k]] + ([f"request: {ctx['request']}"] if ctx["request"] else [])
    return "; ".join(parts) or "no context given: assume the season and occasion the base item is made for"


def _jpg_path(it: dict, colour: str | None) -> Path:
    return JEV_DIR / Path(_col(it, colour)["jev_image"]).name.removeprefix("g-")  # R2 key "jev/g-<code>-<slug>.jpg"


def data_url(it: dict, colour: str | None) -> str | None:
    p = _jpg_path(it, colour)
    return f"data:image/jpeg;base64,{base64.b64encode(p.read_bytes()).decode()}" if p.exists() else None


def photo_part(it: dict, colour: str | None = None) -> dict | None:
    u = data_url(it, colour)
    return {"type": "image_url", "image_url": {"url": u}} if u else None


def require_photo(it: dict, colour: str | None) -> dict:
    p = photo_part(it, colour)
    if p is None:  # fail before any request: a silent gap would skew the comparison
        raise JevError("missing_photo", _jpg_path(it, colour).name)
    return p


# ---- request bodies
def choice_question(instructions: str, option_ids: list[str]) -> dict:
    # VERIFY (OpenRouter docs): a choice question lists options in the map `criteria` (no `options` field); each value points at state.options
    return {"type": "choice", "instructions": instructions, "criteria": {i: f"state.options.{i}" for i in option_ids}}


def _opt(text: str, it: dict | None, colour: str | None, images: bool) -> dict:
    o = {"details": text}
    if images and it:
        o["photo"] = require_photo(it, colour)
    return o


def _body(state: dict, question: str, ids: list[str]) -> dict:
    return {"model": PARAMS["jev"]["model"], "state": state, "questions": {"pick": choice_question(question, ids)}}


def core_body(base: dict, colour: str, ctx: Context, style: str, cands: list[dict], images: bool, allow_none: bool = False) -> dict:
    opts = {f"o{c['code']}": _opt(combo_text([(base, colour), (c, c["colour"])]), c, c["colour"], images) for c in cands}
    if allow_none:
        opts["none"] = {"details": item_text(base, colour) + " | worn alone: no layer needed"}
    state = {"guide": STYLE_GUIDE, "context": ctx_text(ctx), "base": _opt(item_text(base, colour), base, colour, images), "options": opts}
    return _body(state, CORE_Q.format(style=style), list(opts))


def layer_body(base: dict, colour: str, core: dict, ctx: Context, style: str, cands: list[dict], allow_none: bool, images: bool) -> dict:
    b, k = (base, colour), (core, core["colour"])
    opts = {f"o{c['code']}": _opt(combo_text([b, k, (c, c["colour"])]), c, c["colour"], images) for c in cands}
    if allow_none:
        opts["none"] = {"details": combo_text([b, k]) + " | worn as is: no layer needed"}
    state = {"guide": STYLE_GUIDE, "context": ctx_text(ctx), "base": _opt(item_text(base, colour), base, colour, images),
             "core": _opt(item_text(core, core["colour"]), core, core["colour"], images), "options": opts}
    return _body(state, LAYER_Q.format(style=style), list(opts))


def style_schema(labels: list[str]) -> dict:
    f = {"type": "string", "enum": list(labels)}
    return {"type": "object", "properties": {"first": f, "second": f, "third": f}, "required": ["first", "second", "third"], "additionalProperties": False}


def style_body(base: dict, colour: str, ctx: Context, labels: list[str], cfg: dict, model: str) -> dict:
    text = STYLE_Q + "\nItem: " + item_text(base, colour) + "\nContext: " + ctx_text(ctx)
    content = [{"type": "input_text", "text": text}, {"type": "input_image", "image_url": require_photo(base, colour)["image_url"]["url"]}]
    return {"model": model, "input": [{"role": "user", "content": content}],
            "text": {"format": {"type": "json_schema", "name": "style_pick", "strict": True, "schema": style_schema(labels)}},
            "reasoning": {"effort": cfg["effort"]}, "store": False}


# ---- client (one attempt, no retry; the key never reaches an exception)
def post_json(url: str, body: dict, key: str, timeout_s: float, headers: dict | None = None, sse: bool = False) -> tuple[dict, float]:
    req = urllib.request.Request(url, json.dumps(body).encode(), {"Authorization": f"Bearer {key}", "Content-Type": "application/json", **(headers or {})})
    red = lambda s: s.replace(key, "***") if key else s
    t = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as r:
            raw = r.read()
    except urllib.error.HTTPError as e:
        try:
            body_txt = e.read().decode("utf-8", "replace")
        except (OSError, http.client.HTTPException):
            body_txt = ""
        raise JevError(e.code, red(body_txt)[:200]) from None  # redact the whole body, then slice
    except (socket.timeout, TimeoutError):
        raise JevError("timeout") from None
    except urllib.error.URLError as e:
        raise JevError("timeout" if isinstance(e.reason, (socket.timeout, TimeoutError)) else "network", red(str(e.reason))[:200]) from None
    except ValueError:  # urllib echoes the header (the key) in this message
        raise JevError("bad_request", "invalid request header") from None
    except (OSError, http.client.HTTPException) as e:  # IncompleteRead, connection reset while reading
        raise JevError("network", red(type(e).__name__)) from None
    if sse:
        return sse_response(raw.decode("utf-8", "replace")), time.perf_counter() - t
    try:
        out = json.loads(raw)
    except ValueError:
        raise JevError("invalid_json", red(raw.decode("utf-8", "replace"))[:200]) from None
    if not isinstance(out, dict):
        raise JevError("malformed", "response is not a JSON object")
    return out, time.perf_counter() - t


def sse_response(txt: str) -> dict:
    """Responses API event stream -> {"output": [message with the streamed text], "usage": ...}; an error event raises."""
    deltas, done = "", {}
    for block in re.split(r"\r?\n\r?\n", txt):
        data = "\n".join(l[5:].strip() for l in block.splitlines() if l.startswith("data:"))
        try:
            ev = json.loads(data) if data and data != "[DONE]" else {}
        except ValueError:
            continue
        if ev.get("type") == "response.output_text.delta":
            deltas += ev.get("delta", "")
        elif ev.get("type") == "response.completed":
            done = ev.get("response") or {}
        elif ev.get("type") in ("response.failed", "error"):
            raise JevError("stream_error", json.dumps(ev)[:200])
    return {"output": [{"type": "message", "content": [{"type": "output_text", "text": deltas}]}], "usage": done.get("usage") or {}}


CODEX_URL = "https://chatgpt.com/backend-api/codex/responses"


def codex_login() -> tuple[str, str]:
    """(access token, account id) from the local Codex login (~/.codex/auth.json), the same one vite.config.ts uses; never printed."""
    f = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "auth.json"
    try:
        t = json.loads(f.read_text(encoding="utf-8"))["tokens"]
        return t["access_token"], t["account_id"]
    except (OSError, ValueError, KeyError, TypeError):
        raise JevError("auth", "Codex login not found: open Codex once to sign in") from None


def parse_choice(resp: dict, option_ids: list[str], qid: str = "pick") -> dict[str, float]:
    # VERIFY: answers.<qid>.probabilities = {option: p}; `choice` is only the winning key
    try:
        probs = resp["answers"][qid]["probabilities"]
        return {i: float(probs[i]) for i in option_ids}
    except (KeyError, TypeError, ValueError):
        raise JevError("malformed", "answer or option probability missing") from None


def call(body: dict, key: str, timeout_s: float, url: str = PARAMS["jev"]["url"]) -> tuple[dict[str, float], float | None, float]:
    resp, secs = post_json(url, body, key, timeout_s)
    usage = resp.get("usage")
    cost = usage.get("cost") if isinstance(usage, dict) else None
    return parse_choice(resp, list(body["questions"]["pick"]["criteria"])), cost, secs


def pick_styles(base: dict, colour: str, ctx: Context, labels: list[str], key: str, cfg: dict, model: str,
                url: str = PARAMS["style"]["url"], codex: tuple[str, str] | None = None) -> tuple[list[str], dict, float]:
    body = style_body(base, colour, ctx, labels, cfg, model)
    if codex:  # ChatGPT login instead of an API key: Codex backend, streamed, needs instructions; 401 = open Codex to refresh
        body |= {"stream": True, "instructions": "Answer with the JSON the schema asks for."}
        resp, secs = post_json(CODEX_URL, body, codex[0], cfg["timeoutS"], {"chatgpt-account-id": codex[1], "originator": "codex_cli_rs", "accept": "text/event-stream"}, sse=True)
    else:
        resp, secs = post_json(url, body, key, cfg["timeoutS"])
    try:  # VERIFY: Responses API: output[].content[] part type output_text, text = the JSON
        txt = next(p["text"] for o in resp["output"] if o.get("type") == "message" for p in o["content"] if p.get("type") == "output_text")
        d = json.loads(txt)
        out = [d["first"], d["second"], d["third"]]
    except (StopIteration, KeyError, TypeError, ValueError, AttributeError):
        raise JevError("malformed", "style answer unreadable") from None
    if not all(isinstance(x, str) for x in out) or len(set(out)) != 3 or any(s not in labels for s in out):
        raise JevError("malformed", f"style answer not 3 distinct allowed labels: {out}")
    return out, resp["usage"] if isinstance(resp.get("usage"), dict) else {}, secs


# ---- mocks (no network)
def _w(*parts) -> float:
    return zlib.crc32("|".join(map(str, parts)).encode()) / 2**32


class MockJev:
    def __init__(self, seed: int = 7, none_p: float | None = None):
        self.seed, self.none_p = seed, none_p

    def call(self, body: dict, key: str = "", timeout_s: float = 0, url: str = "") -> tuple[dict[str, float], float | None, float]:
        q = body["questions"]["pick"]
        ids = list(q["criteria"])
        w = {i: _w(q["instructions"], i, self.seed) + 1e-6 for i in ids}
        if self.none_p is not None and "none" in w:
            rest = sum(v for i, v in w.items() if i != "none")
            w = {i: (self.none_p if i == "none" else v / rest * (1 - self.none_p)) for i, v in w.items()}
        s = sum(w.values())
        return {i: v / s for i, v in w.items()}, None, 0.0


class MockStyler:
    def __init__(self, seed: int = 7):
        self.seed = seed

    def pick_styles(self, base, colour, ctx, labels, key="", cfg=None, model="", url="") -> tuple[list[str], dict, float]:
        return sorted(labels, key=lambda l: (zlib.crc32(f"{self.seed}-{base['code']}-{l}".encode()), l))[:3], {}, 0.0


# ---- caches (a failed request never reaches cache_put)
def cache_get(kind: str, key: str) -> dict | None:
    p = CACHE_DIRS[kind] / f"{key}.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None


def cache_put(kind: str, key: str, value: dict) -> None:
    d = CACHE_DIRS[kind]
    d.mkdir(parents=True, exist_ok=True)
    tmp = d / f"{key}.json.tmp"
    tmp.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
    tmp.replace(d / f"{key}.json")


def dry_run(code: int) -> None:
    d = C.load_data()
    base = d.by_code[code]
    colour, ctx = C.resolve_colour(base, None), C.parse_context({})
    labels = PARAMS["styles"][base["gender"]]
    sb = style_body(base, colour, ctx, labels, PARAMS["style"], C.brain_model())
    show = _short
    core_roles, next_roles, none_core = C.slots_for(base)
    hyd = lambda cs: [{**d.by_code[c["code"]], "colour": c["colour"]} for c in cs]  # candidates carry code+colour; bodies need the item
    cands = hyd(C.slot_candidates(base, colour, core_roles, ctx, d))
    core_b = {im: core_body(base, colour, ctx, "Smart casual", cands, im, none_core and base["role"] == "dress") for im in (False, True)}
    size = lambda b: len(json.dumps(b).encode())
    print("STYLE BODY", size(sb), "B\n" + json.dumps(show(sb), indent=1, ensure_ascii=False)[:1800])
    print("\nCORE BODY (text-only)", size(core_b[False]), "B; with photos", size(core_b[True]), "B\n" + json.dumps(show(core_b[False]), indent=1, ensure_ascii=False)[:2500])
    if next_roles:
        core = cands[0]
        lc = hyd(C.slot_candidates(base, colour, next_roles, ctx, d))
        lb = {im: layer_body(base, colour, core, ctx, "Smart casual", lc, True, im) for im in (False, True)}
        print("\nLAYER BODY text-only", size(lb[False]), "B; with photos", size(lb[True]), "B")


def _short(o):
    if isinstance(o, dict):
        return {k: _short(v) for k, v in o.items()}
    if isinstance(o, list):
        return [_short(v) for v in o]
    return f"<data URL, {len(o)} chars>" if isinstance(o, str) and o.startswith("data:image") else o


if __name__ == "__main__" and sys.argv[1:2] == ["--dry-run"] and len(sys.argv) > 2:
    dry_run(int(sys.argv[2]))
elif __name__ == "__main__":
    sys.exit(__doc__)
