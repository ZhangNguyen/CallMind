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


def _parse_prices(build_ts):
    """CATEGORIES price ranges and CATEGORY_FIX of seed/build.ts -> ({category: (min, max)}, {code: category})."""
    txt = build_ts.read_text(encoding="utf-8")
    a = txt.index("const CATEGORIES")
    b = txt.index("\n};", a)
    cat = {m.group(1) or m.group(2): (int(m.group(3).replace("_", "")), int(m.group(4).replace("_", "")))
           for m in re.finditer(r'(?:"([a-z-]+)"|([a-z]+)):\s*\{[^}]*?price:\s*\[\s*([\d_]+)\s*,\s*([\d_]+)\s*\]', txt[a:b])}
    c = txt.index("const CATEGORY_FIX")
    d = txt.index("\n};", c)
    fix = {int(m.group(1)): m.group(2) for m in re.finditer(r'(\d+):\s*"([a-z-]+)"', txt[c:d])}
    return cat, fix


def shop_price(code, category, cat_price):
    """Port of price() in seed/build.ts (FNV-1a over the code string, 32-bit)."""
    h = 0x811C9DC5
    for ch in str(code):
        h = ((h ^ ord(ch)) * 0x01000193) & 0xFFFFFFFF
    lo, hi = cat_price[category]
    return lo + (h % ((hi - lo) // 10_000 + 1)) * 10_000


# ---- A1 warmth field (round 4, proposal_r4.md section 4) ------------------------------------------------------------
_W_HEAVY = re.compile(r"padded|down |down$|parka|pile|puffer|faux fur|quilted|teddy|sherpa", re.I)
_W_LIGHT_OUTER = re.compile(r"linen|tencel|pointelle|loose-knit|cotton twill|straight-cut|cotton shawl|rib-knit cotton", re.I)
_W_WARM_TOP = re.compile(r"knit|jumper|fleece|wool|brushed|sweatshirt", re.I)


def warmth(it):
    """Warmth w in 0..3 of a product (a keyword rule on its English name, seasons and product type; later `products.warmth` INTEGER).
    Non-outer: 0 summer-only; 2 for sweaters / hoodies / knit-like names unless it also lists summer; else 1.
    Outer: 3 padded / down / parka / pile / puffer / faux fur / quilted / teddy / sherpa; 1 for a non-wool blazer, linen, tencel, pointelle, loose-knit, cotton twill,
    straight-cut, cotton shawl, rib-knit cotton, denim (not hooded) or an unlined trench; else 2."""
    n, s = it["name"], set(it["seasons"])
    if it["role"] == "outer":
        if _W_HEAVY.search(n):
            return 3
        if re.search(r"blazer", n, re.I) and not re.search(r"wool", n, re.I):
            return 1
        if _W_LIGHT_OUTER.search(n):
            return 1
        if re.search(r"denim", n, re.I) and not re.search(r"hood", n, re.I):
            return 1
        if re.search(r"trench", n, re.I) and not re.search(r"lined", n, re.I):
            return 1
        return 2
    if s == {"mua-he"}:
        return 0
    if it["ptype"] in ("Sweater", "Hoodie") or _W_WARM_TOP.search(n):
        return 2 if "mua-he" not in s else 1
    return 1


def load_shop(repo):
    """code -> dict(role, gender, occasions, seasons, formality, pattern, winter, warmth (A1, 0..3), colors=[(vi, en, hex), ...] in catalog (= variant) order)."""
    seed = Path(repo) / "seed"
    catalog = json.loads((seed / "catalog.json").read_text(encoding="utf-8"))
    meta = {}
    for f in [seed / "products.vi.json", *sorted((seed / "content").glob("part-*.json"))]:
        meta.update({int(k): v for k, v in json.loads(f.read_text(encoding="utf-8")).items()})
    colours = _parse_colours(seed / "build.ts")
    cat_price, cat_fix = _parse_prices(seed / "build.ts")
    shop = {}
    for p in catalog:
        code = int(p["productCode"])
        m = meta[code]
        cols = []
        for c in p["colors"]:
            key = f"{code} {c['nameEn']}" if f"{code} {c['nameEn']}" in colours else c["nameEn"]
            cols.append(colours[key])
        shop[code] = {"code": code, "role": m["role"], "gender": p["gender"], "occasions": m["occasions"], "seasons": m["seasons"], "formality": m["formality"],
                      "pattern": m["pattern"], "winter": "mua-dong" in m["seasons"], "colors": cols, "name": m["nameEn"],
                      "name_vi": m["name"], "ptype": p["productType"], "price": shop_price(code, cat_fix.get(code, p["category"]), cat_price)}
        shop[code]["warmth"] = warmth(shop[code])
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


# =====================================================================================================================
# Outfit recommender v3 (reference implementation, round 1). Design: .superpowers/sdd/.../reco-v3-design.md sections 2-3.
# Assumptions, the same for every algo in the offline comparison: stock ignored, base colour = first catalogue colour, no budget.
# Parameters live in bench/reco/v3_params.json (round 2 copies them to the TypeScript constant).
# =====================================================================================================================
import bisect

_V3_PATH = Path(__file__).resolve().parent / "v3_params.json"
_V3_CACHE = {}
EPS = 1e-9
ROLE_ORDER = {"top": 0, "bottom": 1, "dress": 2, "outer": 3, "other": 4}
# Same table as SLOTS in worker/db/outfit.ts: alternative cores (all roles required) and whether one optional outer is added.
SLOTS = {"bottom": ([["top"]], True), "top": ([["bottom"]], True), "dress": ([["outer"]], False), "outer": ([["top", "bottom"], ["dress"]], False)}
PARTNER_ROLES = {"top": ["bottom", "outer"], "bottom": ["top", "outer"], "dress": ["outer"], "outer": ["top", "bottom", "dress"]}


_A1_PATH = Path(__file__).resolve().parent / "a1_params.json"


def a1_params():
    """A1 = v3 parameters + {climate, warmthGate, comboFormalityFirst, formalityFallbackPenalty, warmthOverrides} (bench/reco/a1_params.json)."""
    return v3_params(_A1_PATH)


def v3_params(path=None):
    p = str(path or _V3_PATH)
    if p not in _V3_CACHE:
        _V3_CACHE[p] = json.loads(Path(p).read_text(encoding="utf-8"))
    return _V3_CACHE[p]


def zscores(xs):
    """Population z-score (0 for every entry when the spread is ~0). Same definition as zscores() in worker/db/outfit.ts."""
    if not xs:
        return []
    mu = sum(xs) / len(xs)
    sd = math.sqrt(sum((x - mu) ** 2 for x in xs) / len(xs))
    return [(x - mu) / sd for x in xs] if sd > EPS else [0.0] * len(xs)


def sigmoid(x):
    return 1.0 / (1.0 + math.exp(-x))


# ---- context: occasion / formality / season -------------------------------------------------------------------------
def _dir_occ(xo, yo, M):
    if not xo or not yo:
        return 0.0
    return sum(max(M[o][o2] for o2 in yo) for o in xo) / len(xo)


def occasion_compat(x, y, P=None):
    """occ(x, y) = 1/2 (dir(x, y) + dir(y, x)), dir(x, y) = mean over o in x.occasions of max over o' in y.occasions of M[o][o']. Symmetric, in 0..1."""
    M = (P or v3_params())["occasionMatrix"]
    return 0.5 * (_dir_occ(x["occasions"], y["occasions"], M) + _dir_occ(y["occasions"], x["occasions"], M))


def is_summer_only(it):
    return set(it["seasons"]) == {"mua-he"}


def is_winter_only(it):
    return "mua-dong" in it["seasons"] and "quanh-nam" not in it["seasons"]


def formality_compat(x, y, P=None):
    return (P or v3_params())["formScore"].get(str(abs(x["formality"] - y["formality"])), 0.0)


def season_compat(x, y, P=None):
    """1 when the items share a season or either is year-round; 0.7 when one is summer-only and the other is winter + year-round
    (`mua-dong, quanh-nam`, which 'either is year-round' would score 1); 0 for summer-only vs winter-only (the pair is gated anyway)."""
    P = P or v3_params()
    sx, sy = set(x["seasons"]), set(y["seasons"])
    winter_all = {"mua-dong", "quanh-nam"}
    if (sx == {"mua-he"} and winter_all <= sy) or (sy == {"mua-he"} and winter_all <= sx):
        return P["seasScore"]["mixed"]
    if sx & sy or "quanh-nam" in sx or "quanh-nam" in sy:
        return 1.0
    return 0.0


def context_score(x, y, P=None):
    """ctx(x, y) = 0.5 occ + 0.3 form + 0.2 seas, in 0..1 (symmetric)."""
    P = P or v3_params()
    w = P["ctx"]
    return w["occ"] * occasion_compat(x, y, P) + w["form"] * formality_compat(x, y, P) + w["seas"] * season_compat(x, y, P)


_LAYER_TOP = re.compile(r"jacket|hoodie|hooded|overshirt", re.I)


def item_warmth(it, P=None):
    """Warmth of a product, honouring P['warmthOverrides'] ({code as string: w})."""
    ov = (P or {}).get("warmthOverrides") or {}
    return ov.get(str(it.get("code")), it["warmth"])


def warmth_defects(x, y, P, base=None):
    """A1 gate G3 (b-d) on one pair: 'warm_summer' (an outer with w >= 2 next to a w0 piece, no exception), 'warmth' (|dw| >= 3, or |dw| = 2 unless one item of the pair is the
    selected base outer), 'layer' (a top named jacket / hoodie / hooded / overshirt next to an outer). `base` = code of the selected base item."""
    a, b = item_warmth(x, P), item_warmth(y, P)
    out = []
    if (x["role"] == "outer" and a >= 2 and b == 0) or (y["role"] == "outer" and b >= 2 and a == 0):
        out.append("warm_summer")
    elif abs(a - b) >= 3 or (abs(a - b) >= 2 and not ((x["role"] == "outer" and x.get("code") == base) or (y["role"] == "outer" and y.get("code") == base))):
        out.append("warmth")
    if (x["role"] == "outer" and y["role"] == "top" and _LAYER_TOP.search(y["name"])) or (y["role"] == "outer" and x["role"] == "top" and _LAYER_TOP.search(x["name"])):
        out.append("layer")
    return out


def context_defects(x, y, P=None, base=None):
    """Names of the context defects of a pair (empty list = clean): 'formality_gap', 'summer_winter', 'occasion'; with P['warmthGate'] (A1) also
    'warm_summer', 'warmth', 'layer' (see warmth_defects; `base` = selected base code, needed for the base-outer exception)."""
    P = P or v3_params()
    out = []
    if abs(x["formality"] - y["formality"]) > P["gate"]["maxFormalityGap"]:
        out.append("formality_gap")
    if (is_summer_only(x) and is_winter_only(y)) or (is_summer_only(y) and is_winter_only(x)):
        out.append("summer_winter")
    if occasion_compat(x, y, P) < P["gate"]["minOcc"]:
        out.append("occasion")
    if P.get("warmthGate"):
        out += warmth_defects(x, y, P, base)
    return out


def context_gate(x, y, P=None, base=None):
    """Stage-0 gate of v3: True when the pair PASSES (no context defect). Used for EVERY pair of a combo, partner-to-partner included."""
    return not context_defects(x, y, P, base)


def climate_candidates(shop, codes, P, req_season=None):
    """A1 gate G2: in warm-climate mode (P['climate'] == 'warm', the default of a1_params.json; OFF when the request season is 'mua-dong') outers with w = 3 are removed from the
    partner candidates. A selected base outer is kept (the base is never a candidate). v3 parameters (no warmthGate) return the list unchanged."""
    if not P.get("warmthGate") or P.get("climate", "warm") != "warm" or req_season == "mua-dong":
        return list(codes)
    return [c for c in codes if not (shop[c]["role"] == "outer" and item_warmth(shop[c], P) >= 3)]


def request_factor(c, req_occasion, P=None):
    """Multiplier of ctx(base, c) under a request occasion o*: 0.5 + 0.5 req(c), req(c) = max over o in c.occasions of M[o*][o] x (1 if c.formality in target(o*) else 0.6)."""
    if not req_occasion:
        return 1.0
    P = P or v3_params()
    req = max((P["occasionMatrix"][req_occasion][o] for o in c["occasions"]), default=0.0)
    req *= 1.0 if c["formality"] in P["formalityTargets"][req_occasion] else P["request"]["offTargetFactor"]
    return P["request"]["floor"] + (1 - P["request"]["floor"]) * req


def gender_ok(a, b):
    return a["gender"] == b["gender"] or a["gender"] == "unisex" or b["gender"] == "unisex"


# ---- palette ---------------------------------------------------------------------------------------------------------
_DENIM = re.compile(r"denim|jean")
_HARMONY_KIND = {0.9: "tone", 0.8: "analogous", 0.6: "complementary", 0.5: "same", 0.3: "clash"}


def is_palette_neutral(name, hexstr):
    """The existing neutral rule (low saturation / very dark / very light / neutral colour word) OR a name containing denim / jean(s). Palette only: v1 is unchanged."""
    if _DENIM.search(normalize_vi(name)):
        return True
    return _neutral_color(hsl(hexstr), name)


def palette_detail(colours, P=None):
    """colours = [(name, hex), ...] of ALL items of an outfit (base included). Returns dict(score, families, accents, harmony, kind, spread).
    Accents = non-neutral colours grouped by 30-degree hue family (two shades of one family = one tonal accent)."""
    P = (P or v3_params())["palette"]
    fams = {}
    for name, hx in colours:
        if not is_palette_neutral(name, hx):
            fams.setdefault(str(int(hsl(hx)[0] // 30)), (name, hx))
    ls = [hsl(hx)[2] for _, hx in colours]
    spread = max(ls) - min(ls) if ls else 0.0
    harmony = kind = None
    k = len(fams)
    if k == 0:
        z = P["zeroAccents"]
        score = z["base"] + (z["contrastBonus"] if spread >= z["contrastSpread"] else 0.0) - (z["flatPenalty"] if spread < z["flatSpread"] else 0.0)
    elif k == 1:
        score = P["oneAccent"]
    elif k == 2:
        (na, ha), (nb, hb) = list(fams.values())
        harmony = color_harmony(ha, hb, na, nb)
        kind = _HARMONY_KIND[harmony]
        score = P["twoAccents"][kind]
        if P.get("warmCoolPenalty"):
            hues = [hsl(h)[0] for h in (ha, hb)]
            warm = [h < 60 or h >= 330 for h in hues]
            cool = [180 <= h <= 300 for h in hues]
            if (warm[0] and cool[1]) or (warm[1] and cool[0]):
                score -= P["warmCoolPenalty"]
    else:
        score = P["threePlusAccents"]
    return {"score": score, "families": sorted(fams), "accents": k, "harmony": harmony, "kind": kind, "spread": spread}


def palette_score(colours, P=None):
    """-> (score, accent family list)."""
    d = palette_detail(colours, P)
    return d["score"], d["families"]


# ---- v3 data tables --------------------------------------------------------------------------------------------------
def v3_tables(repo, cache):
    """Tables behind cf / m / pop_pct, all computable from the frozen files with no retraining.
    ranker[b][c] = ranker score of the ordered pair (seed/outfit_v2.json, 3 dp); m[c] = mean ranker of c over all bases that have the pair (3 dp) = products.ranker_prior;
    cf[b][c] = ranker - m (3 dp) = outfit_pairs.cf; pop[c] = sales in the 4 weeks before the fold-S test start; pop_pct[c] = mid-rank percentile of pop within role x gender
    (.cache/reco/S/L2_test_items.csv; 136 products with 0 sales tie low); lift[b][c] = seed/cobuy.json (symmetric)."""
    repo, cache = Path(repo), Path(cache)
    v2 = json.loads((repo / "seed" / "outfit_v2.json").read_text(encoding="utf-8"))
    ranker = {int(b): {int(c): float(r) for c, r in lst} for b, lst in v2["pairs"].items()}
    sums, cnt = {}, {}
    for b, d in ranker.items():
        for c, r in d.items():
            sums[c] = sums.get(c, 0.0) + r
            cnt[c] = cnt.get(c, 0) + 1
    m = {c: _js_round3(sums[c] / cnt[c]) for c in sums}
    cf = {b: {c: _js_round3(r - m[c]) for c, r in d.items()} for b, d in ranker.items()}
    import csv
    with open(cache / "S" / "L2_test_items.csv", newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    pop = {int(r["pc"]): float(r["pop"]) for r in rows}
    groups = {}
    for r in rows:
        groups.setdefault((r["role"], r["gender"]), []).append(float(r["pop"]))
    pct = {}
    for r in rows:
        srt = sorted(groups[(r["role"], r["gender"])])
        v = float(r["pop"])
        pct[int(r["pc"])] = _js_round3((bisect.bisect_left(srt, v) + bisect.bisect_right(srt, v)) / (2.0 * len(srt)))
    lift = {}
    for p in json.loads((repo / "seed" / "cobuy.json").read_text(encoding="utf-8"))["pairs"]:
        lift.setdefault(p["a"], {})[p["b"]] = p["lift"]
        lift.setdefault(p["b"], {})[p["a"]] = p["lift"]
    return {"ranker": ranker, "m": m, "cf": cf, "pop": pop, "pop_pct": pct, "lift": lift, "features_before": v2.get("features_before")}


def primitive_set(codes, pop_pct, lift, k_pop, k_lift):
    """'Primitive' items of a candidate list: top-k_pop by popularity percentile (ties: product code ascending) union top-k_lift by co-purchase lift (lift = {code: lift})."""
    by_pop = sorted(codes, key=lambda c: (-pop_pct.get(c, 0.5), c))[:k_pop]
    with_lift = [c for c in codes if lift and lift.get(c) is not None]
    by_lift = sorted(with_lift, key=lambda c: (-lift[c], c))[:k_lift]
    return set(by_pop) | set(by_lift)


def _first_colour(it):
    vi, en, hx = it["colors"][0]
    return {"vi": vi, "en": en, "hex": hx}


def _colour_options(cand, base_col, n_opts):
    """Per partner: its best neutral and its best accent colour (palette rule, by col = colour_harmony vs the base colour; ties keep the first), best first. Stock ignored."""
    best = {}
    for vi, en, hx in cand["colors"]:
        col = color_harmony(base_col["hex"], hx, base_col["vi"], vi)
        kind = "neutral" if is_palette_neutral(vi, hx) else "accent"
        if kind not in best or col > best[kind]["col"]:
            best[kind] = {"vi": vi, "en": en, "hex": hx, "col": col, "kind": kind}
    return sorted(best.values(), key=lambda o: -o["col"])[:n_opts]


def v3_partners(shop, tables, base, P=None, lift=None, candidates=None, req_occasion=None, base_colour=None, prim_by_role=True, req_season=None):
    """Stage 0 + stage 1 for one request. Returns (partners, gated): partners sorted by rel (desc, ties by product code), gated = codes dropped by the v3 context gate.
    Candidates (default: the whole shop) must pass pairRule (role / gender / pattern); with a request occasion they must carry it (exact, as the SQL filter does).
    rel = wAes z(aes) + wCf z(cf) + wHabit z(m), z over the returned list; a missing cf or ranker prior gives that term 0.
    unexpected = not in prim(b) = per slot (role) top-5 pop_pct union top-3 lift, computed over the candidates BEFORE the context gate (prim_by_role=False: one list)."""
    P = P or v3_params()
    b = shop[base]
    bc = base_colour or _first_colour(b)
    roles = PARTNER_ROLES
    cand_codes = climate_candidates(shop, sorted(candidates if candidates is not None else shop), P, req_season)
    passing, rules = [], {}
    for c in cand_codes:
        if c == base:
            continue
        it = shop[c]
        r = pair_rule(b, it, roles)
        if r is None:
            continue
        if req_occasion and req_occasion not in it["occasions"]:
            continue
        passing.append(c)
        rules[c] = r
    pp = tables["pop_pct"]
    lf = lift or {}
    f = P["fresh"]
    prim = set()
    if prim_by_role:
        for role in sorted({shop[c]["role"] for c in passing}):
            prim |= primitive_set([c for c in passing if shop[c]["role"] == role], pp, lf, f["primPop"], f["primLift"])
    else:
        prim = primitive_set(passing, pp, lf, f["primPop"], f["primLift"])
    gated, kept = [], []
    for c in passing:
        (kept if context_gate(b, shop[c], P, base) else gated).append(c)
    rows = []
    for c in kept:
        it = shop[c]
        ctx = context_score(b, it, P) * request_factor(it, req_occasion, P)
        opts = _colour_options(it, bc, P["colourOptions"])
        col = max(o["col"] for o in opts)
        rows.append({"code": c, "role": it["role"], "rule": rules[c], "ctx": ctx, "col": col, "aes": P["aes"]["ctx"] * ctx + P["aes"]["col"] * col,
                     "cf": tables["cf"].get(base, {}).get(c), "m": tables["m"].get(c), "options": opts, "pop_pct": pp.get(c, 0.5), "lift": lf.get(c), "unexpected": c not in prim})
    za = zscores([r["aes"] for r in rows])
    for key, zkey in (("cf", "z_cf"), ("m", "z_m")):
        idx = [i for i, r in enumerate(rows) if r[key] is not None]
        zz = zscores([rows[i][key] for i in idx])
        for r in rows:
            r[zkey] = 0.0
        for i, z in zip(idx, zz):
            rows[i][zkey] = z
    for r, z in zip(rows, za):
        r["z_aes"] = z
        r["rel"] = P["wAes"] * z + P["wCf"] * r["z_cf"] + P["wHabit"] * r["z_m"]
    rows.sort(key=lambda r: (-r["rel"], r["code"]))
    seen = {}
    for r in rows:
        seen[r["role"]] = seen.get(r["role"], 0) + 1
        r["role_rank"] = seen[r["role"]]
        r["plausible"] = r["role_rank"] <= P["perSlot"]
    return rows, gated


def v3_with_habit(P, w_habit):
    """Copy of the parameters with another habit weight (descriptive rows of v3_eval only)."""
    import copy
    Q = copy.deepcopy(P)
    Q["wHabit"] = w_habit
    return Q


def v3_single_ranking(shop, tables, base, P=None, lift=None, candidates=None, base_colour=None):
    """Single-partner ranking used by the offline harness: all candidates, best first. Partners in rel order; positions 3, 6, 9 are the fresh slot when a candidate is
    unexpected (outside prim(b) over the WHOLE candidate list, the same definition the novelty metrics use), plausible (top perSlot by rel of its role) and above the floor
    (S >= S(rank 1) - floor, palette >= minPalette, ctx >= minCtx; S = sigmoid(rel) + 0.35 palette + 0.25 ctx of the base-partner pair); otherwise the normal next one.
    Candidates that fail pairRule or the context gate follow in candidate order (rank last). Returns (order, info)."""
    P = P or v3_params()
    b = shop[base]
    bc = base_colour or _first_colour(b)
    partners, gated = v3_partners(shop, tables, base, P, lift, candidates, None, bc, prim_by_role=False)
    info = {}
    for p in partners:
        o = p["options"][0]
        pal = palette_score([(bc["vi"], bc["hex"]), (o["vi"], o["hex"])], P)[0]
        info[p["code"]] = {"S": sigmoid(p["rel"]) + P["combo"]["palette"] * pal + P["combo"]["ctx"] * p["ctx"], "palette": pal}
    f = P["fresh"]
    remaining = [p["code"] for p in partners]
    by_code = {p["code"]: p for p in partners}
    ranked, fresh_pos = [], []
    while remaining:
        pos = len(ranked) + 1
        pick = remaining[0]
        if pos in f["positions"] and ranked:
            s1 = info[ranked[0]]["S"]
            for c in remaining:
                p = by_code[c]
                if p["unexpected"] and p["plausible"] and info[c]["S"] >= s1 - f["floor"] and info[c]["palette"] >= f["minPalette"] and p["ctx"] >= f["minCtx"]:
                    pick = c
                    fresh_pos.append(pos)
                    break
        remaining.remove(pick)
        ranked.append(pick)
    rest_codes = [c for c in (sorted(candidates) if candidates is not None else []) if c not in info]
    return ranked + rest_codes, {"fresh_positions": fresh_pos, "gated": gated}


# ---- v3 combos -------------------------------------------------------------------------------------------------------
def _item_view(shop, code, opt, unexpected=False):
    return {"code": code, "role": shop[code]["role"], "colour_vi": opt["vi"], "colour_en": opt["en"], "hex": opt["hex"], "unexpected": unexpected}


def combo_palette_colours(base_col, items):
    return [(base_col["vi"], base_col["hex"])] + [(i["colour_vi"], i["hex"]) for i in items]


def combo_pairs(base, items, shop):
    """All item pairs of an outfit (base-partner and partner-partner) as shop items."""
    its = [shop[base]] + [shop[i["code"]] for i in items]
    return [(its[i], its[j]) for i in range(len(its)) for j in range(i + 1, len(its))]


def combo_context(base, items, shop, P=None):
    """ctxCombo = 0.5 min + 0.5 mean of ctx over all item pairs."""
    cs = [context_score(a, b, P) for a, b in combo_pairs(base, items, shop)]
    return 0.5 * min(cs) + 0.5 * sum(cs) / len(cs)


def build_combos_v3(shop, tables, base, P=None, lift=None, candidates=None, req_occasion=None, base_colour=None, req_season=None):
    """Public entry: candidate outfits (_combo_candidates) then the greedy selector (_select_combos). With v3 parameters bit-identical to round 1.
    With a1_params(): warmth gates G2 / G3 (shop.climate_candidates, context_defects) and the formality gap-0-first fill (see _select_combos)."""
    P = P or v3_params()
    return _select_combos(_combo_candidates(shop, tables, base, P, lift, candidates, req_occasion, base_colour, req_season), P)


def _combo_candidates(shop, tables, base, P=None, lift=None, candidates=None, req_occasion=None, base_colour=None, req_season=None):
    """Up to maxCombos (9) complete outfits for a base, in display order (pages of 3), each a dict
    {items: [{code, role, colour_vi, colour_en, hex, unexpected}], S, palette, accent_families, ctx, fresh, fresh_codes, position}.
    Cores: best perSlot partners per slot by rel, each with its <= 2 colour options; the optional outer is chosen among the same kind of options. Every pair (partner-partner too)
    must pass the gender check and the context gate, and at most one item may be patterned. S = mean sigmoid(rel) + 0.35 palette + 0.25 ctxCombo.
    Position 1 = argmax S; others MMR (S - 0.15 maxSim, no core product repeats); positions 3, 6, 9 prefer a fresh combo (see design). Returns [] when no outfit can be built."""
    P = P or v3_params()
    b = shop[base]
    slot = SLOTS.get(b["role"])
    if not slot:
        return []
    bc = base_colour or _first_colour(b)
    partners, _ = v3_partners(shop, tables, base, P, lift, candidates, req_occasion, bc, req_season=req_season)
    per = P["perSlot"]
    best = lambda role: [p for p in partners if p["role"] == role][:per]
    by_code = {p["code"]: p for p in partners}
    ctx_cache = {}

    def pair_ok(x, y):
        k = (x, y) if x < y else (y, x)
        if k not in ctx_cache:
            ctx_cache[k] = gender_ok(shop[x], shop[y]) and context_gate(shop[x], shop[y], P, base)
        return ctx_cache[k]

    def expand(plist):
        return [(p, o) for p in plist for o in p["options"]]

    def valid_add(chosen, new):
        return all(pair_ok(c[0]["code"], new[0]["code"]) for c in chosen) and not (
            (b["pattern"] == "pattern") + sum(shop[c[0]["code"]]["pattern"] == "pattern" for c in chosen + [new]) > 1)

    cores = []
    for roles in slot[0]:
        acc = [[]]
        for role in roles:
            acc = [a + [u] for a in acc for u in expand(best(role)) if valid_add(a, u)]
        cores += acc
    outers = expand(best("outer")) if slot[1] else []
    cands = []
    for core in cores:
        if (b["pattern"] == "pattern") + sum(shop[u[0]["code"]]["pattern"] == "pattern" for u in core) > 1:
            continue
        variants = [core + [o] for o in outers if o[0]["code"] not in {c[0]["code"] for c in core} and valid_add(core, o)] or [core]
        for units in variants:
            items = [_item_view(shop, p["code"], o, p["unexpected"]) for p, o in units]
            pal = palette_detail(combo_palette_colours(bc, items), P)
            ctxc = combo_context(base, items, shop, P)
            S = sum(sigmoid(p["rel"]) for p, _ in units) / len(units) + P["combo"]["palette"] * pal["score"] + P["combo"]["ctx"] * ctxc
            core_units = units[:len(core)]
            outer = units[len(core)] if len(units) > len(core) else None
            forms = [b["formality"]] + [shop[i["code"]]["formality"] for i in items]
            cands.append({"gap": max(forms) - min(forms), "items": items, "S": S, "palette": pal["score"], "accent_families": pal["families"], "ctx": ctxc,
                          "core_ids": [p["code"] for p, _ in core_units], "core_roles": [p["role"] for p, _ in core_units],
                          "core_fams": [color_family(o["hex"], o["vi"]) for _, o in core_units], "core_types": [shop[p["code"]]["ptype"] for p, _ in core_units], "outer_id": outer[0]["code"] if outer else None,
                          "fresh_codes": [p["code"] for p, _ in core_units if p["unexpected"]]})
    return cands


def _select_combos(cands, P):
    """Greedy selector over candidate outfits (v3: position 1 = argmax S, others MMR, no core repeat, outer reuse only when unavoidable, fresh slot at 3 / 6 / 9).
    A1 (P['comboFormalityFirst'] = 0): C0 = candidates whose items all have formality gap <= 0; the rest (C1, gap 1) carry S - formalityFallbackPenalty and enter the pool only when no C0
    candidate passes the core-key test AND the position is <= 3. Nothing fills a page that runs dry (it may be short)."""
    if not cands:
        return []
    ff = P.get("comboFormalityFirst")
    if ff is not None:
        cands = [{**c, "S": c["S"] - P["formalityFallbackPenalty"]} if c["gap"] > ff else c for c in cands]
    ws = P["mmrSim"]

    def sim(a, c):
        so = 1.0 if (a["outer_id"] is not None and a["outer_id"] == c["outer_id"]) else 0.0
        same = [fa == fc for ra, fa in zip(a["core_roles"], a["core_fams"]) for rc, fc in zip(c["core_roles"], c["core_fams"]) if ra == rc]
        return ws["outer"] * so + ws["colour"] * (sum(same) / len(same) if same else 0.0)

    cands.sort(key=lambda c: (-c["S"], c["core_ids"], c["outer_id"] or 0, [i["hex"] for i in c["items"]]))
    def near_dup(a, c):
        """a and c would read as the same look on a page: every matching core role has the same colour family AND the same product type."""
        same = [(fa == fc and ta == tc) for ra, fa, ta in zip(a["core_roles"], a["core_fams"], a["core_types"]) for rc, fc, tc in zip(c["core_roles"], c["core_fams"], c["core_types"]) if ra == rc]
        return bool(same) and all(same)

    chosen, used, used_outers = [], set(), set()
    f = P["fresh"]
    while len(chosen) < P["maxCombos"]:
        pool = [c for c in cands if not used & set(c["core_ids"])]
        if ff is not None:
            tier0 = [c for c in pool if c["gap"] <= ff]
            pool = tier0 or (pool if len(chosen) + 1 <= 3 else [])
        if not pool:
            break
        # production rule (buildCombos / withOuter): an outer repeats only when no combo with an unused outer fits
        fresh_outer = [c for c in pool if c["outer_id"] is None or c["outer_id"] not in used_outers]
        pool = fresh_outer or pool
        pos = len(chosen) + 1
        if not chosen:
            pick, is_fresh = pool[0], False  # pool is sorted by S: argmax S
        else:
            mmr = lambda c: c["S"] - P["mmr"] * max(sim(c, ch) for ch in chosen)
            normal = max(pool, key=lambda c: (mmr(c), c["S"]))
            pick, is_fresh = normal, False
            if pos in f["positions"]:
                s1 = chosen[0]["S"]
                page = chosen[((pos - 1) // 3) * 3:]
                ok = [c for c in pool if c["fresh_codes"] and c["S"] >= s1 - f["floor"] and c["palette"] >= f["minPalette"] and c["ctx"] >= f["minCtx"] and not any(near_dup(c, e) for e in page)]
                if ok:
                    pick, is_fresh = max(ok, key=lambda c: (mmr(c), c["S"])), True
        used |= set(pick["core_ids"])
        if pick["outer_id"] is not None:
            used_outers.add(pick["outer_id"])
        chosen.append({**pick, "fresh": is_fresh, "position": pos})
    out = []
    for c in chosen:
        out.append({"items": c["items"], "gap": c["gap"], "S": c["S"], "palette": c["palette"], "accent_families": c["accent_families"], "ctx": c["ctx"],
                    "fresh": c["fresh"], "fresh_codes": c["fresh_codes"] if c["fresh"] else [], "position": c["position"]})
    return out
