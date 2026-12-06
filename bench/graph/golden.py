"""G16 golden cases: 50 (base, context) requests run through the Python reference (assemble.recommend) with mock answers, written to
worker/test/helpers/golden.json. worker/test/outfit.golden.test.ts feeds the same answers to the Worker and asserts identical outfits.
Run: PYTHONIOENCODING=utf-8 uv run --no-project --python 3.12 --with numpy python -B -I bench/graph/golden.py < /dev/null
Reads .cache/graph/ (catalog, network, colour pairs, embeddings, fts.db); writes only the golden file (the real jev/style caches are not touched).
Answers are keyed by the sha256 of the canonical request body, so the test also proves that every prompt, description, candidate list and colour is byte-identical."""
import base64, hashlib, json, random, re, sys, tempfile
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import assemble as A
import candidates as C
import jev as J

OUT = C.REPO / "worker" / "test" / "helpers" / "golden.json"
QUOTA = [("women", "top", 10), ("women", "bottom", 9), ("women", "dress", 7), ("women", "outer", 9), ("men", "top", 5), ("men", "bottom", 5), ("men", "outer", 5)]
KINDS = ["none", "season", "occasion", "season+occasion", "request", "keywords", "budget", "request+keywords", "budget+request", "none"]
N_SHIFT = 10
SET_SLOTS = {1, 4, 12, 15}  # cases built on a base with a same-line set partner that the mock Jev favours: reason "Matching set"

tmp = Path(tempfile.mkdtemp())
J.CACHE_DIRS = {"jev": tmp / "jev", "style": tmp / "style"}  # recommend() caches: keep them out of .cache/graph
photos: set[str] = set()


def fake_photo(it, colour):  # the test puts the key text into R2 as the "JPEG", so no image file is needed
    key = J._col(it, colour)["jev_image"]
    photos.add(key)
    return "data:image/jpeg;base64," + base64.b64encode(key.encode()).decode()


J.data_url = fake_photo
h = lambda body: hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
jev_answers: dict[str, dict] = {}
style_answers: dict[str, list] = {}


class Jev(J.MockJev):
    """peaky=True: styles share most of their taste, so chains often want the same option (exercises the duplicate rule)."""
    def __init__(self, seed, peaky, favour=()):
        super().__init__(seed)
        self.peaky, self.favour = peaky, set(favour)  # favour: option ids that get a big boost (the set partners of the base)

    def call(self, body, key="", timeout_s=0, url=""):
        q = body["questions"]["pick"]
        ids = list(q["criteria"])
        mix = (lambda i: 0.75 * J._w("shared", i, self.seed) + 0.25 * J._w(q["instructions"], i, self.seed)) if self.peaky else (lambda i: J._w(q["instructions"], i, self.seed))
        w = {i: (mix(i) + 1e-6) * (60 if i in self.favour else 1) for i in ids}
        s = sum(w.values())
        probs = {i: v / s for i, v in w.items()}
        jev_answers[h(body)] = probs
        return probs, None, 0.0


class Styler(J.MockStyler):
    def pick_styles(self, base, colour, ctx, labels, key="", cfg=None, model="", url=""):
        styles, usage, secs = super().pick_styles(base, colour, ctx, labels)
        style_answers[h(J.style_body(base, colour, ctx, labels, cfg, model))] = styles
        return styles, usage, secs


def shifted(b, colour, ctx, out, d) -> bool:
    """Round 2 where the core's colour changes the colour of a layer candidate."""
    _, nxt, _ = C.slots_for(b)
    if b["role"] == "dress" or not nxt:
        return False
    raw2 = C.slot_candidates(b, colour, nxt, ctx, d)
    for o in out["outfits"]:
        if o["core"] is None:
            continue
        core, core_col = d.by_code[o["core"]], o["items"][1]["colour"]
        if any(C.pick_colour(d.by_code[c["code"]], b, colour, d, core, core_col)[0] != c["colour"] for c in raw2):
            return True
    return False


def make_ctx(rng, kind, b, d):
    core, nxt, _ = C.slots_for(b)
    roles = core + (nxt or [])
    words = lambda role: rng.choice([i for i in d.by_code.values() if i["gender"] == b["gender"] and i["role"] == role])["name"]
    raw: dict = {}
    if "season" in kind:
        raw["season"] = rng.choice(C.SEASONS)
    if "occasion" in kind:
        raw["occasion"] = rng.choice(["work", "dinner", "weekend", "wedding guest", "travel"])
    if "request" in kind and "keywords" not in kind:
        raw["request_role"] = rng.choice(roles)
        raw["request"] = words(raw["request_role"])
    if "keywords" in kind:
        raw["keywords"] = [w.lower() for w in re.findall(r"[A-Za-z]{4,}", words(rng.choice(roles)))][:2] or ["jacket"]
        if "request" in kind:
            raw["request_role"] = rng.choice(roles)
            raw["request"] = words(raw["request_role"])
    if "budget" in kind:
        raw["budget"] = b["price"] + rng.choice([1500, 2500, 4000, 6000, 9000])
    return C.parse_context(raw)


def main():
    d = C.load_data()
    labels = C.PARAMS["styles"]
    specs = [(g, r) for g, r, n in QUOTA for _ in range(n)]
    nonshift_slots = [i for i, (g, r) in enumerate(specs) if r != "dress"]
    want_shift = set(nonshift_slots[:: max(1, len(nonshift_slots) // N_SHIFT)][:N_SHIFT])
    want_img = {3, 22, 41}
    cases, seen, stats = [], set(), {"shift": 0, "dup_core": 0, "dup_layer": 0, "colour2": 0, "lift": 0, "top": 0, "empty": 0}
    for idx, (gender, role) in enumerate(specs):
        rng = random.Random(1600 + idx)
        partners = lambda code: {x for s in d.sets if code in s for x in s if x != code}
        pool = sorted((i for i in d.by_code.values() if i["gender"] == gender and i["role"] == role and (idx not in SET_SLOTS or partners(i["code"]))), key=lambda i: i["code"])
        colour2, mode = idx % 5 == 0, "given" if idx % 2 == 0 else "mock"
        for attempt in range(400):
            b = rng.choice(pool)
            if colour2 and len(b["colours"]) < 2:
                continue
            colour = b["colours"][1]["name"] if colour2 else (b["colours"][0]["name"] if rng.random() < 0.5 else None)
            ctx = make_ctx(rng, KINDS[idx % len(KINDS)], b, d)
            styles = rng.sample(labels[gender], 3) if mode == "given" else None
            images = idx in want_img
            seed, peaky = rng.randrange(1000), idx % 3 != 0
            try:
                out = A.recommend(b["code"], ctx, d, Jev(seed, peaky, [f"o{x}" for x in partners(b["code"])] if idx in SET_SLOTS else ()), Styler(seed), C.PARAMS, colour=colour, styles=styles, images=images)
            except ValueError:
                continue
            if out["key"] in seen or not out["outfits"] and attempt < 300:
                continue
            sh = shifted(b, C.resolve_colour(b, colour), ctx, out, d)
            if idx in want_shift and not sh:
                continue
            if idx in SET_SLOTS and not any(o["reason"] == "Matching set" for o in out["outfits"]):
                continue
            break
        else:
            sys.exit(f"no case for slot {idx} {gender} {role}")
        seen.add(out["key"])
        stats["shift"] += sh
        stats["dup_core"] += out["dups"]["core"]
        stats["dup_layer"] += out["dups"]["layer"]
        stats["colour2"] += colour2
        stats["lift"] += out["slots"]["lift"]
        stats["top"] += out["slots"]["top"]
        stats["empty"] += not out["outfits"]
        cases.append({"base": b["code"], "colour": colour, "ctx": ctx, "styles": styles, "images": images, "shift": sh, "styleSeed": seed,
                      "expect": {"key": out["key"], "styles": out["styles"], "outfits": [{"style": o["style"], "reason": o["reason"], "items": o["items"]} for o in out["outfits"]]}})
    golden = {"meta": {"p10": d.p10, "p25": d.p25, "paramsVersion": C.PARAMS["version"], "brainModel": C.brain_model()}, "photos": sorted(photos), "jev": dict(sorted(jev_answers.items())), "style": dict(sorted(style_answers.items())), "cases": cases}
    OUT.write_text(json.dumps(golden, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{len(cases)} cases ({sum(c['styles'] is not None for c in cases)} given styles, {sum(c['styles'] is None for c in cases)} step 0), {len(jev_answers)} Jev answers, {len(style_answers)} step-0 answers, {len(photos)} photos -> {OUT} ({OUT.stat().st_size / 1e3:.0f} KB)")
    print(f"second colour {stats['colour2']}, round-2 colour shift {stats['shift']}, outfits changed by the duplicate rule: core {stats['dup_core']}, layer {stats['dup_layer']}, no outfits {stats['empty']}")
    print(f"candidate colours: lift {stats['lift']}, most-sold {stats['top']}; outfits {sum(len(c['expect']['outfits']) for c in cases)}, matching sets {sum(o['reason'] == 'Matching set' for c in cases for o in c['expect']['outfits'])}")


if __name__ == "__main__":
    main()
