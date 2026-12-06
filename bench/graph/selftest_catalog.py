"""Assert-based selftest of catalog.py and images.py. Run: $PY bench/graph/selftest_catalog.py"""
import io, json, sys
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
from PIL import Image
import catalog as C
import images as I

OUT = Path(__file__).resolve().parents[2] / ".cache" / "graph"


def test_slug_unique():
    a, b = C.slug_of("Basic tee", 111), C.slug_of("Basic tee", 222)
    assert a == "basic-tee-111" and b == "basic-tee-222" and a != b


def test_every_colour_has_hex():
    f = OUT / "catalog.json"
    if not f.exists():
        return print("  skipped: no catalog.json yet")
    hexes = json.loads((Path(__file__).parent / "colour_hex.json").read_text(encoding="utf-8"))
    for p in json.loads(f.read_text(encoding="utf-8")):
        assert p["colours"], p["code"]
        for c in p["colours"]:
            assert c["name"] in hexes and c["hex"] == hexes[c["name"]], (p["code"], c["name"])


def test_price_is_usd_cents():
    for code in (108775, 754262, 1, 999999):
        for cat, (lo, hi) in C.USD_RANGES.items():
            p = C.usd_price(code, cat)
            assert isinstance(p, int) and p % 100 == 99 and lo * 100 <= p + 1 <= hi * 100, (code, cat, p)
            assert p == C.usd_price(code, cat)
    assert C.PTYPE_CATEGORY.get("Nonexistent", "top") == "top" and "top" in C.USD_RANGES


def test_dropped_without_desc_or_photo():
    nodes = [{"code": 1, "pname": "A"}, {"code": 2, "pname": "B"}, {"code": 3, "pname": "C"}]
    art = {k: [[10 * k, "Black", "Black", "Solid", ""]] for k in "123"}
    descs = {1: "nice", 2: "", 3: "ok"}
    photos = {"1": True, "2": True, "3": False}
    keep, drops = C.keep_nodes(nodes, descs, lambda n: [("Black", "x")] if photos[str(n["code"])] else [])
    assert [n["code"] for n in keep] == [1] and drops == {"no description": 1, "no photo": 1}


def test_colours_by_sales():
    arts = [[1, "Black", "Black", "Solid", "d"], [2, "White", "White", "Solid", "d"], [3, "Red", "Red", "Solid", "d"],
            [4, "Unknown", "x", "Solid", "d"], [5, "Blue", "Blue", "Solid", "d"], [6, "Green", "Green", "Solid", "d"],
            [7, "Black", "Black", "Solid", "d"]]
    cn = {"Black": 5, "White": 9, "Red": 5, "Blue": 0, "Green": 7, "Unknown": 99}
    ok = lambda name, aid: name != "Green"  # Green has a bad photo
    got = C.colours_by_sales(arts, cn, "Tee", ok)
    assert got == [("White", 2), ("Black", 1), ("Red", 3)], got  # Black before Red: tie broken by article order
    assert C.colours_by_sales(arts, cn, "Tee 2-pack", ok) == []
    assert C.colours_by_sales(arts, cn, "Tee", lambda n, a: True)[:2] == [("White", 2), ("Green", 6)]


def test_jev_jpeg_bounds():
    j = I.jev_jpeg(Image.new("RGB", (1000, 1500), "red"))
    assert j.size == (480, 720)
    j = I.jev_jpeg(Image.new("RGB", (3000, 400), "red"))
    assert all(256 <= s <= 1568 for s in j.size), j.size
    j = I.jev_jpeg(Image.new("RGB", (400, 3000), "red"))
    assert all(256 <= s <= 1568 for s in j.size), j.size
    jev, img = OUT / "jev", OUT / "img"
    if not jev.exists():
        return print("  skipped real files: no jev dir yet")
    webps = {f.stem for f in img.glob("*.webp")}
    jpgs = {f.stem for f in jev.glob("*.jpg")}
    assert webps == jpgs, (len(webps), len(jpgs))
    for f in list(jev.glob("*.jpg"))[::25]:
        im = Image.open(f)
        assert im.format == "JPEG" and all(256 <= s <= 1568 for s in im.size), (f, im.size)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
