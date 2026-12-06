"""BM25 index over the English catalog (sqlite FTS5). Run: $PY bench/graph/bm25.py build
Reads .cache/graph/catalog.json, writes .cache/graph/fts.db (products_fts + items(code, role, gender))."""
import json, re, sqlite3, sys, time, unicodedata
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))

REPO = Path(__file__).resolve().parents[2]
OUT = REPO / ".cache" / "graph"


def norm(s: str) -> str:
    """Same as normalizeVi in shared/rules.ts: lower-case, accents stripped, spaces collapsed."""
    s = unicodedata.normalize("NFD", s.lower())
    s = "".join(c for c in s if not 0x300 <= ord(c) <= 0x36F).replace("đ", "d")
    return " ".join(s.split())


def build_index(catalog: list[dict], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.unlink(missing_ok=True)
    con = sqlite3.connect(path)
    con.execute("CREATE VIRTUAL TABLE products_fts USING fts5(title, body)")
    con.execute("CREATE TABLE items(code INTEGER PRIMARY KEY, role TEXT, gender TEXT)")
    con.executemany(
        "INSERT INTO products_fts(rowid, title, body) VALUES (?,?,?)",
        [(i["code"], norm(f"{i['name']} {i['ptype']}"), norm(" ".join([i.get("desc") or "", *(c["name"] for c in i["colours"])]))) for i in catalog],
    )
    con.executemany("INSERT INTO items VALUES (?,?,?)", [(i["code"], i["role"], i["gender"]) for i in catalog])
    con.commit()
    con.close()


def fts_query(text: str) -> str:
    """Quoted phrases joined by OR, as worker/db/catalog.ts: user text cannot inject FTS5 syntax."""
    words = [w for w in norm(text).split(" ") if re.search("[a-z0-9]", w)][:8]
    return " OR ".join('"' + w.replace('"', '""') + '"' for w in words)


def search(con, text: str, roles: list[str], gender: str, limit: int = 60) -> list[tuple[int, float]]:
    q = fts_query(text)
    if not q or not roles:
        return []
    marks = ",".join("?" * len(roles))
    # bm25() is lower = better; it needs the MATCH query as the direct FROM source, so join items after.
    rows = con.execute(
        f"SELECT f.rowid, bm25(products_fts, 10, 1) AS s FROM products_fts f JOIN items i ON i.code = f.rowid "
        f"WHERE products_fts MATCH ? AND i.role IN ({marks}) AND i.gender = ? ORDER BY s LIMIT ?",
        [q, *roles, gender, limit],
    ).fetchall()
    return [(int(c), float(s)) for c, s in rows]


def main():
    cat = json.loads((OUT / "catalog.json").read_text(encoding="utf-8"))
    t = time.time()
    build_index(cat, OUT / "fts.db")
    print(f"built {len(cat)} rows in {time.time() - t:.2f}s")
    con = sqlite3.connect(OUT / "fts.db")
    by = {i["code"]: i for i in cat}
    want = {"winter coat": "outer", "linen shorts": "bottom", "black blazer": "outer", "wool jumper": "top", "denim jacket": "outer"}
    ok = 0
    for q, role in want.items():
        top = search(con, q, [role], "women", 5)
        ok += len(top)
        print(f"{q!r} [{role}]: " + " | ".join(f"{by[c]['name']} ({by[c]['ptype']})" for c, _ in top))
    print(f"top-5 role-correct {ok}/25 (by filter)")
    qs = [q for q in ["winter coat", "linen shorts", "black blazer", "wool jumper", "denim jacket"] * 40]
    ts = []
    for q in qs:
        t = time.perf_counter()
        search(con, q, ["top", "outer"], "women")
        ts.append((time.perf_counter() - t) * 1000)
    ts.sort()
    print(f"median query {ts[len(ts) // 2]:.2f} ms over {len(ts)}")


if __name__ == "__main__":
    if sys.argv[1:] == ["build"]:
        main()
    else:
        sys.exit(__doc__)
