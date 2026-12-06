"""Graph recommender photos. Run: $PY bench/graph/images.py [--budget 150] [--width 480]
Per network node, eligible colours by basket sales; the first 3 with a good photo get img/<code>-<colour>.webp (q78) and jev/<code>-<colour>.jpg (q80).
Resumable: existing files are skipped, tmp-then-rename; images.json {file: good}. Stops submitting new products after --budget seconds."""
import argparse, io, json, os, sys, threading, time, zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parents[1] / "seed"))
from PIL import Image
import catalog as C
from pick_catalog import HttpRange, ZIP_URL, ZIP_SIZE

IMG, JEV = C.OUT / "img", C.OUT / "jev"
local, lock = threading.local(), threading.Lock()


class ReadAhead(HttpRange):
    """HttpRange that fetches 384 KB per request: a zip entry's header and data then cost one request instead of three."""
    buf, start = b"", 0

    def read(self, k=-1):
        k = self.size - self.pos if k < 0 else min(k, self.size - self.pos)
        if k <= 0:
            return b""
        if not (self.start <= self.pos and self.pos + k <= self.start + len(self.buf)):
            if k >= 1 << 20:  # central directory: no read-ahead
                return super().read(k)
            self.start, n = self.pos, max(k, 384 * 1024)
            self.buf = HttpRange.read(self, min(n, self.size - self.pos))
            self.pos = self.start
        d = self.buf[self.pos - self.start:self.pos - self.start + k]
        self.pos += k
        return d


stats = {"adjusted": 0, "errors": 0}


def jev_jpeg(img):
    """Jev takes 256-1568 px per side: 480 px wide, else scaled to fit, else padded (aspect beyond 6:1)."""
    w, h = img.size
    s = 480 / w
    if h * s > 1568 or min(w, h * s) < 256:  # capped or padded
        stats["adjusted"] += 1
    if h * s > 1568:
        s = 1568 / h
    out = img.resize((max(1, round(w * s)), max(1, round(h * s))), Image.LANCZOS)
    if out.width < 256 or out.height < 256:
        canvas = Image.new("RGB", (max(256, out.width), max(256, out.height)), "white")
        canvas.paste(out, ((canvas.width - out.width) // 2, (canvas.height - out.height) // 2))
        out = canvas
    return out


def save(img, file, fmt, **kw):
    tmp = file.with_name(file.name + ".tmp")
    img.save(tmp, fmt, **kw)
    os.replace(tmp, file)


def fetch(aid, stem, width):
    """True = both files written, False = blank/missing photo, None = transient error (retried on the next run)."""
    for _ in range(3):
        try:
            if not hasattr(local, "zf"):
                local.zf = zipfile.ZipFile(ReadAhead(ZIP_URL, ZIP_SIZE))
            try:
                data = local.zf.read(f"images/{aid[:3]}/{aid}.jpg")
            except KeyError:
                return False
            img = Image.open(io.BytesIO(data)).convert("RGB")
            if min(hi - lo for lo, hi in img.getextrema()) < 8 or img.width < 100:
                return False
            save(img.resize((width, round(img.height * width / img.width)), Image.LANCZOS), IMG / f"{stem}.webp", "WEBP", quality=78)
            save(jev_jpeg(img), JEV / f"{stem}.jpg", "JPEG", quality=80)
            return True
        except Exception as e:
            print(f"retry {aid}: {e!r}", flush=True)
            local.__dict__.pop("zf", None)
    return None


def product(node, arts, cn, known, width):
    """Walk the colours by sales until 3 are good (fetching lazily); True when the product is finished, False after a transient error."""
    def has_photo(colour, aid):
        stem = C.photo_file(node["code"], colour)
        if (IMG / f"{stem}.webp").exists() and (JEV / f"{stem}.jpg").exists():
            return True
        if known.get(stem) is False:
            return False
        ok = fetch(aid, stem, width)
        if ok is None:
            raise RuntimeError("transient")
        with lock:
            known[stem] = ok
        return ok
    try:
        C.colours_by_sales(arts, cn, node["pname"], has_photo)
        return True
    except RuntimeError:
        stats["errors"] += 1
        return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--budget", type=float, default=150)
    ap.add_argument("--width", type=int, default=480)
    ap.add_argument("--workers", type=int, default=6)
    a = ap.parse_args()
    t0 = time.time()
    IMG.mkdir(parents=True, exist_ok=True)
    JEV.mkdir(exist_ok=True)
    for d in (IMG, JEV):
        for f in d.glob("*.tmp"):
            f.unlink()
    net, arts, cn = C.load()
    known_f = C.OUT / "images.json"
    known = json.loads(known_f.read_text(encoding="utf-8")) if known_f.exists() else {}

    def work(n):
        if time.time() - t0 > a.budget:
            return None
        return product(n, arts.get(str(n["code"]), []), cn.get(str(n["code"]), {}), known, a.width)

    with ThreadPoolExecutor(a.workers) as ex:
        res = list(ex.map(work, net))
    done = sum(r is True for r in res)
    known_f.write_text(json.dumps(known), encoding="utf-8")
    left = len(net) - done
    webp, jpg = list(IMG.glob("*.webp")), list(JEV.glob("*.jpg"))
    print(f"products done {done}/{len(net)}, webp {len(webp)} ({sum(f.stat().st_size for f in webp) / 1e6:.1f} MB), jpeg {len(jpg)} "
          f"({sum(f.stat().st_size for f in jpg) / 1e6:.1f} MB), adjusted {stats['adjusted']}, errors {stats['errors']}, {time.time() - t0:.0f}s")
    sizes = [Image.open(f).size for f in jpg]  # on-disk check (the in-process counter only covers this run)
    print(f"on disk: {sum(h == 1568 for w, h in sizes)} capped at 1568 high, {sum(w < 480 for w, h in sizes)} narrower than 480, "
          f"{sum(min(w, h) == 256 for w, h in sizes)} at 256 (padded or exact)")
    print(f"remaining {left}")


if __name__ == "__main__":
    main()
