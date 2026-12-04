"""The 300-product shop (level L2) and a Python port of the production outfit scorer.
Pure Python (no duckdb, no numpy needed). Sources: seed/catalog.json, seed/products.vi.json, seed/content/part-*.json, seed/build.ts (COLOURS),
shared/outfit.ts (pairRule, colorHarmony, colorFamily), shared/rules.ts (isNeutral), worker/db/outfit.ts (blend, cobuyNorm).
Simplifications are listed in the docstring of production_score_row() and in README.md."""
import json, math, re, unicodedata
from pathlib import Path

NEUTRAL_COLORS = ["trắng", "đen", "be", "kem", "xám", "navy", "nâu", "white", "black", "beige", "greige", "cream", "grey", "gray", "brown", "camel", "taupe", "oatmeal", "caramel"]
WEIGHTS = {"rule": 0.4, "color": 0.3, "cobuy": 0.3}
LN_LIFT_MIN, LN_LIFT_MAX = -0.33, 5.35


def normalize_vi(s):
    s = unicodedata.normalize("NFD", s.lower())
    s = "".join(ch for ch in s if not unicodedata.combining(ch)).replace("đ", "d")
    return re.sub(r"\s+", " ", s).strip()


_NEUTRAL = {normalize_vi(w) for w in NEUTRAL_COLORS}


def is_neutral(name):
    return any(w in _NEUTRAL for w in re.split(r"[\s-]+", normalize_vi(name)))


def _js_round3(x):  # Math.round(x * 1000) / 1000 (half up)
    return math.floor(x * 1000 + 0.5) / 1000


def hsl(hexstr):
    r, g, b = [int(hexstr[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    mx, mn = max(r, g, b), min(r, g, b)
    d = mx - mn
    l = (mx + mn) / 2
    s = 0 if d == 0 else d / (1 - abs(2 * l - 1))
    if d == 0:
        h = 0
    elif mx == r:
        h = 60 * (((g - b) / d + 6) % 6)
    elif mx == g:
        h = 60 * ((b - r) / d + 2)
    else:
        h = 60 * ((r - g) / d + 4)
    return h, s, l


def _neutral_color(c, name):
    h, s, l = c
    return s < 0.15 or l < 0.12 or l > 0.95 or (name != "" and is_neutral(name))


def color_family(hexstr, name=""):
    c = hsl(hexstr)
    return "neutral" if _neutral_color(c, name) else str(int(c[0] // 30))


def color_harmony(hex_a, hex_b, name_a="", name_b=""):
    a, b = hsl(hex_a), hsl(hex_b)
    na, nb = _neutral_color(a, name_a), _neutral_color(b, name_b)
    if na and nb:
        return 0.75
    if na or nb:
        return 0.85
    dh = abs(a[0] - b[0])
    delta = min(dh, 360 - dh)
    dl = abs(a[2] - b[2])
    if delta <= 15:
        return 0.9 if dl >= 0.15 else 0.5
    if delta <= 30:
        return 0.8
    if delta >= 160:
        return 0.6
    return 0.3


def pair_rule(a, b, partner_roles):
    """Port of pairRule(a, b) in shared/outfit.ts: None when a hard filter drops the pair, else rule_score in 0..1."""
    if b["role"] not in partner_roles.get(a["role"], []):
        return None
    if a["gender"] != b["gender"] and a["gender"] != "unisex" and b["gender"] != "unisex":
        return None
    if a["pattern"] == "pattern" and b["pattern"] == "pattern":
        return None
    shared = sum(1 for o in a["occasions"] if o in b["occasions"])
    occasion = shared / max(1, min(len(a["occasions"]), len(b["occasions"])))
    season = 1 if (any(s == "quanh-nam" or s in b["seasons"] for s in a["seasons"]) or "quanh-nam" in b["seasons"]) else 0
    formality = {0: 1, 1: 0.5}.get(abs(a["formality"] - b["formality"]), 0)
    return _js_round3((occasion + season + formality) / 3)


def cobuy_norm(lift):
    return (min(max(math.log(lift), LN_LIFT_MIN), LN_LIFT_MAX) - LN_LIFT_MIN) / (LN_LIFT_MAX - LN_LIFT_MIN)


def blend(rule, color, lift):
    """worker/db/outfit.ts blend(): NULL lift re-spreads the cobuy weight over rule and colour."""
    if lift is None:
        return (WEIGHTS["rule"] * rule + WEIGHTS["color"] * color) / (WEIGHTS["rule"] + WEIGHTS["color"])
    return WEIGHTS["rule"] * rule + WEIGHTS["color"] * color + WEIGHTS["cobuy"] * cobuy_norm(lift)


def _parse_colours(build_ts):
    """COLOURS table of seed/build.ts: key -> (vi, en, hex). Keys are either 'Colour' or 'productCode Colour'."""
    txt = build_ts.read_text(encoding="utf-8")
    start = txt.index("const COLOURS")
    end = txt.index("\n};", start)
    out = {}
    for m in re.finditer(r'(?:"([^"]+)"|([A-Za-z]+)):\s*\[\s*"([^"]+)"\s*,\s*"([^"]+)"\s*,\s*"(#[0-9A-Fa-f]{6})"\s*\]', txt[start:end]):
        out[m.group(1) or m.group(2)] = (m.group(3), m.group(4), m.group(5))
    return out


def load_shop(repo):
    """code -> dict(role, gender, occasions, seasons, formality, pattern, winter, colors=[(vi, en, hex), ...] in catalog (= variant) order)."""
    seed = Path(repo) / "seed"
    catalog = json.loads((seed / "catalog.json").read_text(encoding="utf-8"))
    meta = {}
    for f in [seed / "products.vi.json", *sorted((seed / "content").glob("part-*.json"))]:
        meta.update({int(k): v for k, v in json.loads(f.read_text(encoding="utf-8")).items()})
    colours = _parse_colours(seed / "build.ts")
    shop = {}
    for p in catalog:
        code = int(p["productCode"])
        m = meta[code]
        cols = []
        for c in p["colors"]:
            key = f"{code} {c['nameEn']}" if f"{code} {c['nameEn']}" in colours else c["nameEn"]
            cols.append(colours[key])
        shop[code] = {"code": code, "role": m["role"], "gender": p["gender"], "occasions": m["occasions"], "seasons": m["seasons"], "formality": m["formality"],
                      "pattern": m["pattern"], "winter": "mua-dong" in m["seasons"], "colors": cols, "name": m["nameEn"]}
    return shop


def shop_colour_family(item):
    """Family of the product's first (default) colour, same function the shop uses for diversity."""
    vi, en, hx = item["colors"][0]
    return color_family(hx, vi)


def production_score_row(base, cands, lifts, partner_roles):
    """Score of each candidate (list of shop items) for one base, as the shop's outfit_pairs + suggestOutfit rank partners:
    score = blend(rule_score, best colour harmony, fold-train lift). Pairs dropped by pairRule (pattern clash...) get -1 (ranked last, they would not be shown).
    Simplifications: (a) base colour = the first catalogue colour (production uses the first in-stock colour, stock ignored offline; the customer's real colour
    is unknown); (b) candidate colour = best-harmony colour (ties keep first), stock ignored; (c) lift comes from the fold's TRAIN period (not seed/cobuy.json,
    which saw the test period); (d) single-item partner ranking only: the combo builder, outer slot and 6-per-slot cut are not applied;
    (e) production tie-break (lift, then id) is replaced by candidate order (product code ascending).
    lifts: dict cand_code -> lift for this base (missing = NULL)."""
    out = []
    bcol = base["colors"][0]
    for c in cands:
        rule = pair_rule(base, c, partner_roles)
        if rule is None:
            out.append(-1.0)
            continue
        best = max((color_harmony(bcol[2], col[2], bcol[0], col[0]) for col in c["colors"]), default=0.0)
        out.append(blend(rule, best, lifts.get(c["code"])))
    return out
