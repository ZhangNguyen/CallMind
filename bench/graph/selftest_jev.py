"""Self-test for jev.py. Run: $PY bench/graph/selftest_jev.py"""
import base64, io, json, logging, re, sys, tempfile, threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import candidates as C, jev as J

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "reco"))
from judge_export import INSTR_COMBO

PX = base64.b64decode("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==")
JD = Path(tempfile.mkdtemp())
J.JEV_DIR = JD
CTX = C.parse_context({"season": "winter", "request": "a winter coat"})
NOCTX = C.parse_context({})
n_checks = 0


def check(cond, msg):
    global n_checks
    n_checks += 1
    assert cond, msg


def item(code, role="top", name="Item", cols=("Black", "Red")):
    for c in cols:
        (JD / f"{code}-{c.lower()}.jpg").write_bytes(PX + c.encode())
    return {"code": code, "name": name, "ptype": "Tee", "role": role, "gender": "women", "section": "Sec", "desc": "d" * 400,
            "colours": [{"name": c, "n": 5, "jev_image": f"jev/g-{code}-{c.lower()}.jpg"} for c in cols]}


BASE = item(1, name="Basey")
CANDS = [{**item(100 + i, "bottom", f"Cand{i}"), "colour": "Red" if i % 2 else "Black"} for i in range(20)]
CORE = {**item(200, "bottom", "Corey"), "colour": "Red"}
STYLES = ["Smart casual", "Office", "Minimal"]


def shingles(s, n=8):
    w = re.findall(r"\w+", s.lower())
    return {tuple(w[i:i + n]) for i in range(len(w) - n + 1)}


def test_core_body_questions():
    bodies = [J.core_body(BASE, "Black", CTX, s, CANDS, False) for s in STYLES]
    for b in bodies:
        q = b["questions"]
        check(list(q) == ["pick"] and q["pick"]["type"] == "choice", "one choice question")
        ids = list(q["pick"]["criteria"])
        check(len(ids) == 20 == len(set(ids)) and all(i in b["state"]["options"] for i in ids), "20 unique ids in state.options")
    check(all(b["state"] == bodies[0]["state"] for b in bodies), "state identical across styles")
    check(len({b["questions"]["pick"]["instructions"] for b in bodies}) == 3, "instructions differ")


def test_layer_none_option():
    for allow in (True, False):
        c = J.core_body(BASE, "Black", NOCTX, "Office", CANDS[:3], False, allow)
        l = J.layer_body(BASE, "Black", CORE, NOCTX, "Office", CANDS[:3], allow, False)
        check(("none" in c["state"]["options"]) == allow and ("none" in l["state"]["options"]) == allow, f"none iff allow ({allow})")
        check(("none" in c["questions"]["pick"]["criteria"]) == allow, "none in criteria")
    check("Corey" in l["state"]["core"]["details"] and "colour: Red" in l["state"]["core"]["details"], "core in its colour")


def test_images_only_when_enabled():
    off = json.dumps(J.core_body(BASE, "Black", NOCTX, "Office", CANDS, False))
    check('"photo"' not in off, "no photo key when off")
    on = J.core_body(BASE, "Black", NOCTX, "Office", CANDS, True)
    check(on["state"]["base"]["photo"]["image_url"]["url"].startswith("data:image/jpeg;base64,"), "base photo")
    check(json.dumps(on).count('"photo"') == 21, "base once + 20 options")
    lay = J.layer_body(BASE, "Black", CORE, NOCTX, "Office", CANDS[:2], False, True)
    check(json.dumps(lay).count('"photo"') == 4, "layer: base, core, 2 options")


def test_base_colour_used():
    def b64(c):
        return base64.b64encode(PX + c.encode()).decode()
    for body in (J.core_body(BASE, "Red", NOCTX, "Office", CANDS[:2], True),
                 J.layer_body(BASE, "Red", CORE, NOCTX, "Office", CANDS[:2], False, True)):
        check("colour: Red" in body["state"]["base"]["details"], "base colour name")
        check(b64("Red") in body["state"]["base"]["photo"]["image_url"]["url"], "base red photo")
        check("Cand0 | Tee | bottom | women | colour: Black" in json.dumps(body), "candidate uses its own colour")
        check("Cand1 | Tee | bottom | women | colour: Red" in json.dumps(body), "candidate colour Red")
    sb = J.style_body(BASE, "Red", NOCTX, STYLES, {"effort": "low"}, "m")
    c = sb["input"][0]["content"]
    check("colour: Red" in c[0]["text"] and b64("Red") in c[1]["image_url"], "style body red")


def test_guide_not_judge_rubric():
    check(not shingles(J.STYLE_GUIDE) & shingles(INSTR_COMBO), "shared 8-word shingle")


def test_parse_choice_malformed():
    ok = {"answers": {"pick": {"choice": "a", "probabilities": {"a": 0.6, "b": 0.4}}}}
    check(J.parse_choice(ok, ["a", "b"]) == {"a": 0.6, "b": 0.4}, "parsed")
    for bad in (ok, {}, {"answers": {}}):
        try:
            J.parse_choice(bad, ["a", "b", "c"] if bad is ok else ["a"])
            check(False, "should raise")
        except J.JevError as e:
            check(e.status == "malformed", "malformed")


def test_style_schema_enum():
    women, men = C.PARAMS["styles"]["women"], C.PARAMS["styles"]["men"]
    s = J.style_schema(men)
    check(all(s["properties"][k]["enum"] == men for k in ("first", "second", "third")) and s["additionalProperties"] is False, "enum")
    b = J.style_body({**BASE, "gender": "men"}, "Black", NOCTX, men, {"effort": "low"}, "m")
    check("Boho" not in json.dumps(b) and "Boho" in json.dumps(J.style_schema(women)), "no Boho for men")
    check(b["text"]["format"]["strict"] is True and b["store"] is False, "strict, store false")


def test_missing_photo_fails_before_request():
    ghost = {**item(300, "bottom", "Ghost", ("Black",)), "colour": "Black"}
    (JD / "300-black.jpg").unlink()
    H.hits = 0
    for f in (lambda: J.core_body(BASE, "Black", NOCTX, "Office", [ghost], True),
              lambda: J.layer_body(BASE, "Black", CORE, NOCTX, "Office", [ghost], False, True),
              lambda: J.style_body(ghost, "Black", NOCTX, STYLES, {"effort": "low"}, "m"),
              lambda: J.pick_styles(ghost, "Black", NOCTX, LABELS, "k", CFG, "m", URL)):
        try:
            f()
            check(False, "should raise")
        except J.JevError as e:
            check(e.status == "missing_photo" and e.excerpt == "300-black.jpg", "missing_photo names the file")
    check(H.hits == 0, "no request sent")
    check("photo" not in J.core_body(BASE, "Black", NOCTX, "Office", [ghost], False)["state"]["options"]["o300"], "text-only needs no photo")


def test_unknown_colour_raises():
    for f in (lambda: J.item_text(BASE, "Purple"), lambda: J.core_body(BASE, "Purple", NOCTX, "Office", CANDS[:1], False),
              lambda: J.style_body(BASE, "Purple", NOCTX, STYLES, {"effort": "low"}, "m")):
        try:
            f()
            check(False, "should raise")
        except J.JevError as e:
            check(e.status == "unknown_colour", "unknown colour")
    check("colour: Black" in J.item_text(BASE, None), "None -> first colour")


def test_key_redacted_across_slice_boundary():
    H.mode = "straddle"
    try:
        J.call(J.core_body(BASE, "Black", NOCTX, "Office", CANDS[:1], False), "sk-test-SECRET", 5, URL)
        check(False, "should raise")
    except J.JevError as e:
        check("sk-test" not in str(e) and "SECRET" not in str(e) and "***" in e.excerpt, "straddling key redacted")


def test_odd_responses_are_jeverrors():
    for mode, status in (("array", "malformed"), ("short", "network"), ("bad_types", "malformed")):
        H.mode = mode
        for f in (lambda: J.call(J.core_body(BASE, "Black", NOCTX, "Office", CANDS[:1], False), "k", 5, URL),
                  lambda: J.pick_styles(BASE, "Black", NOCTX, LABELS, "k", CFG, "m", URL)):
            try:
                f()
                check(False, f"{mode} should raise")
            except J.JevError as e:
                check(e.status in (status, "invalid_json"), f"{mode} -> {e.status}")


def _resp(text):
    return {"output": [{"type": "message", "content": [{"type": "output_text", "text": text}]}], "usage": {"input_tokens": 5}}


class H(BaseHTTPRequestHandler):
    hits = 0
    mode = "429"

    def do_POST(self):
        H.hits += 1
        self.rfile.read(int(self.headers["Content-Length"]))
        code, body = {"429": (429, {"error": "rate limited sk-test-SECRET"}),
                      "ok_jev": (200, {"answers": {"pick": {"choice": "a", "probabilities": {"o100": 0.7, "o101": 0.3}}}, "usage": {"cost": 0.01}}),
                      "ok_style": (200, _resp(json.dumps({"first": "Office", "second": "Minimal", "third": "Classic"}))),
                      "dup": (200, _resp(json.dumps({"first": "Office", "second": "Office", "third": "Minimal"}))),
                      "straddle": (500, {"e": "x" * 190 + "sk-test-SECRET"}),
                      "array": (200, [1]),
                      "bad_types": (200, _resp(json.dumps({"first": 1, "second": 2, "third": 3}))),
                      "short": (200, None),
                      "bad_json": (200, None)}[H.mode]
        data = json.dumps(body).encode() if body is not None else b"not json"
        self.send_response(code)
        if H.mode == "short":  # promise more bytes than sent -> IncompleteRead
            self.send_header("Content-Length", "100")
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *a):
        pass


def serve():
    s = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s, f"http://127.0.0.1:{s.server_port}/x"


SRV, URL = serve()
CFG = {"effort": "low", "timeoutS": 5}
LABELS = C.PARAMS["styles"]["women"]


def run_both(mode):
    H.mode, H.hits, out = mode, 0, []
    body = J.core_body(BASE, "Black", NOCTX, "Office", CANDS[:2], False)
    body["questions"]["pick"]["criteria"] = {"o100": "x", "o101": "y"}
    for f in (lambda: J.call(body, "sk-test-SECRET", 5, URL), lambda: J.pick_styles(BASE, "Black", NOCTX, LABELS, "sk-test-SECRET", CFG, "m", URL)):
        try:
            out.append(f())
        except J.JevError as e:
            out.append(e)
    return out


def test_call_fails_fast_with_status():
    for e in run_both("429"):
        check(isinstance(e, J.JevError) and e.status == 429 and "rate limited" in e.excerpt, "429 with excerpt")
    check(H.hits == 2, "exactly one request per client")
    r = run_both("ok_jev")[0]
    check(r[0] == {"o100": 0.7, "o101": 0.3} and r[1] == 0.01, "call parsed")
    r = run_both("ok_style")[1]
    check(r[0] == ["Office", "Minimal", "Classic"] and r[1] == {"input_tokens": 5}, "styles parsed")
    for e in run_both("bad_json"):
        check(isinstance(e, J.JevError) and e.status == "invalid_json", "invalid json")


def test_step0_duplicate_fails():
    e = run_both("dup")[1]
    check(isinstance(e, J.JevError) and e.status == "malformed", "duplicate -> malformed")


def test_error_text_has_no_key():
    buf = io.StringIO()
    h = logging.StreamHandler(buf)
    logging.getLogger().addHandler(h)
    for e in run_both("429"):
        check("sk-test-SECRET" not in str(e) and "sk-test-SECRET" not in repr(e) and "Bearer" not in str(e), "no key in error")
    logging.getLogger().removeHandler(h)
    check("sk-test-SECRET" not in buf.getvalue(), "no key in logs")


def test_mock_deterministic():
    b = J.core_body(BASE, "Black", NOCTX, "Office", CANDS, False, True)
    p1, _, _ = J.MockJev().call(b)
    p2, _, _ = J.MockJev().call(b)
    check(p1 == p2 and abs(sum(p1.values()) - 1) < 1e-9, "same probabilities, sum 1")
    b2 = J.core_body(BASE, "Black", NOCTX, "Minimal", CANDS, False, True)
    check(J.MockJev().call(b2)[0] != p1, "styles differ")
    check(abs(J.MockJev(none_p=0.4).call(b)[0]["none"] - 0.4) < 1e-9, "none_p forced")
    s1 = J.MockStyler().pick_styles(BASE, "Black", NOCTX, LABELS)[0]
    check(s1 == J.MockStyler().pick_styles(BASE, "Black", NOCTX, LABELS)[0] and len(set(s1)) == 3 and set(s1) <= set(LABELS), "styler deterministic")


def test_cache_roundtrip_and_atomic():
    J.CACHE_DIRS = {"jev": Path(tempfile.mkdtemp()) / "a", "style": Path(tempfile.mkdtemp()) / "b"}
    for kind in ("jev", "style"):
        check(J.cache_get(kind, "k") is None, "miss")
        J.cache_put(kind, "k", {"x": [1, "é"]})
        check(J.cache_get(kind, "k") == {"x": [1, "é"]} and not list(J.CACHE_DIRS[kind].glob("*.tmp")), f"roundtrip {kind}")


def test_key_with_newline_never_leaks():
    try:
        J.post_json(URL, {}, "sk-SECRET123\r", 5)
        check(False, "raises")
    except J.JevError as e:
        check(e.status == "bad_request" and "SECRET123" not in repr(e) and "SECRET123" not in str(e.__cause__) and e.__suppress_context__, "key text absent, context suppressed")


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
    print(f"selftest_jev: {n_checks} checks passed")
