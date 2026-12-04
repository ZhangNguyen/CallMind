"""Behaviour embeddings from TRAIN-period same-day baskets: item2vec (gensim skip-gram) and PPMI + truncated SVD, plus the attribute tables the ranker needs.
Usage (Windows, repo root; the OWNER runs this, see README.md):
  uv run --no-project --with duckdb --with numpy --with gensim --with scipy python -B -I bench/reco/embeddings.py .cache/articles.parquet (Get-ChildItem .cache/hm/*.parquet | % FullName) [--folds S,W] [--splits valid,test] [--memory-limit 12GB] [--workers 1] [--skip-item2vec] [--skip-svd]
Needs `.cache/reco/<fold>/manifest.json` from build_eval.py (fold dates). H&M files are untrusted: only DuckDB reads parquet.

LEAKAGE RULE: the artefacts of split X use baskets strictly BEFORE the start of split X (valid: before the valid start; test: before the test start), the same cutoff
build_eval.py uses for lift / popularity. A ranker trained on the valid queries therefore only sees features computed from data before the valid period.

Writes (global)  .cache/reco/attrs.csv                     pc, ptype, colour, garment, section, role, gender, l1, in_shop   (all H&M products)
       (per fold/split S in valid,test) .cache/reco/<fold>/<S>_emb_item2vec.npy + .ids.csv   float32 (n_usable, dim); ids.csv: pc, src
                                        .cache/reco/<fold>/<S>_emb_<kind>_ctx.npy  second factor (item2vec: output vectors; svd: V sqrt(S)), same rows, for the dot-product affinity
                                        .cache/reco/<fold>/<S>_emb_svd.npy + .ids.csv        src: 0 trained, 1 mean of product_type x colour, 2 mean of product_type, 3 global mean
                                        .cache/reco/<fold>/<S>_prior_type.csv / _prior_colour.csv   a, b, n: complementary same-gender basket pairs before the cutoff (directed, both ways)
                                        .cache/reco/<fold>/<S>_price.csv      pc, price, n (mean transaction price before the cutoff; only if the column exists)
                                        .cache/reco/<fold>/<S>_emb_manifest.json (counts, coverage of the cold-start back-off, hashes, seconds)
The pure functions below (no duckdb / gensim / scipy at import time) are unit-tested by selftest_ranker.py."""
import argparse, json, sys, time, zlib
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import numpy as np
import common as C

T0 = time.time()
SRC_NAMES = {0: "trained", 1: "ptype_x_colour", 2: "ptype", 3: "global"}


def log(*a):
    print(f"[{time.time() - T0:7.1f}s]", *a, flush=True)


# ---------------------------------------------------------------- pure functions (numpy only; scipy / gensim imported lazily)
def baskets_from_rows(c, d, pc, min_basket=2):
    """Rows (customer, day, product) sorted by (c, d, pc), one row per distinct product -> (flat_pc, offsets) of the baskets with >= min_basket items."""
    c, d, pc = np.asarray(c), np.asarray(d), np.asarray(pc)
    n = len(pc)
    if n == 0:
        return np.zeros(0, dtype=np.int64), np.zeros(1, dtype=np.int64)
    new = np.ones(n, dtype=bool)
    new[1:] = (c[1:] != c[:-1]) | (d[1:] != d[:-1])
    starts = np.nonzero(new)[0]
    ends = np.append(starts[1:], n)
    keep = (ends - starts) >= min_basket
    s, e = starts[keep], ends[keep]
    if not len(s):
        return np.zeros(0, dtype=np.int64), np.zeros(1, dtype=np.int64)
    sizes = e - s
    offsets = np.concatenate([[0], np.cumsum(sizes)]).astype(np.int64)
    idx = np.repeat(s - offsets[:-1], sizes) + np.arange(offsets[-1])
    return pc[idx].astype(np.int64), offsets


def cap_baskets(flat, offsets, cap, seed):
    """Baskets longer than `cap` keep a seeded random subset of `cap` items (order inside a basket is irrelevant). Returns (flat, offsets, n_capped)."""
    sizes = np.diff(offsets)
    big = np.nonzero(sizes > cap)[0]
    if not len(big):
        return flat, offsets, 0
    rng = np.random.default_rng([seed, 1])
    new_sizes = sizes.copy()
    prev = 0
    out = []
    for b in big:
        out.append(flat[offsets[prev]:offsets[b]])
        out.append(np.sort(rng.choice(flat[offsets[b]:offsets[b + 1]], size=cap, replace=False)))
        new_sizes[b] = cap
        prev = b + 1
    out.append(flat[offsets[prev]:])
    return np.concatenate(out), np.concatenate([[0], np.cumsum(new_sizes)]).astype(np.int64), int(len(big))


def index_vocab(flat):
    """Sorted vocabulary of product codes and the flat array of vocabulary indices."""
    vocab, inv = np.unique(flat, return_inverse=True)
    return vocab, inv.astype(np.int64)


class BasketCorpus:
    """Restartable corpus for gensim: every pass yields the baskets with the items shuffled within the basket (seeded per pass; same order of baskets)."""
    def __init__(self, tokens, offsets, seed, shuffle=True):
        self.tokens, self.offsets, self.seed, self.shuffle, self.passes = tokens, offsets, int(seed), shuffle, 0
        self.bid = np.repeat(np.arange(len(offsets) - 1), np.diff(offsets))
    def __iter__(self):
        self.passes += 1
        tok = self.tokens
        if self.shuffle:
            key = np.random.default_rng([self.seed, self.passes]).random(len(tok))
            tok = tok[np.lexsort((key, self.bid))]
        o = self.offsets
        for a, b in zip(o[:-1].tolist(), o[1:].tolist()):
            yield tok[a:b].tolist()


def train_item2vec(flat_idx, offsets, vocab, p, seed):
    """Skip-gram Word2Vec over shuffled baskets. window >= max basket size => every other item of the basket is context.
    Returns (input vectors, output vectors), float32 (V, dim) in vocab order. Cosine of two INPUT vectors = "similar contexts" (item2vec paper); the dot of a base's INPUT vector with
    a candidate's OUTPUT vector is exactly what skip-gram maximises for co-occurring items (first-order affinity, the right signal for complementary items)."""
    from gensim.models import Word2Vec
    tokens = np.array([str(int(v)) for v in vocab], dtype=object)[flat_idx]
    corpus = BasketCorpus(tokens, offsets, seed, p.get("shuffle_within_basket", True))
    kw = dict(sentences=corpus, vector_size=p["vector_size"], window=p["window"], min_count=p["min_count"], sg=p["sg"], negative=p["negative"], sample=p["sample"],
              epochs=p["epochs"], workers=p["workers"], seed=int(seed), alpha=p["alpha"], hashfxn=lambda s: zlib.crc32(s.encode("utf-8")))
    try:
        model = Word2Vec(shrink_windows=False, **kw)
    except TypeError:  # gensim < 4.1 has no shrink_windows
        model = Word2Vec(**kw)
    wv = model.wv
    ix = [wv.key_to_index[str(int(v))] for v in vocab]
    return wv.vectors[ix].astype(np.float32), model.syn1neg[ix].astype(np.float32)


def cooccurrence(flat_idx, offsets, V, chunk=400_000):
    """Item-item co-occurrence counts over baskets (each unordered pair counted once per basket, returned in both directions, no diagonal) as COO arrays (i, j, c).
    Uses scipy.sparse when present (chunked B^T B), otherwise a dense numpy fallback that only works for small V (selftest)."""
    nb = len(offsets) - 1
    try:
        import scipy.sparse as sp
    except ImportError:
        if V > 5000:
            raise SystemExit("scipy is required for a vocabulary this large (uv run --with scipy)")
        M = np.zeros((V, V))
        for a, b in zip(offsets[:-1], offsets[1:]):
            ix = flat_idx[a:b]
            M[np.ix_(ix, ix)] += 1
        np.fill_diagonal(M, 0)
        i, j = np.nonzero(M)
        return i.astype(np.int64), j.astype(np.int64), M[i, j]
    acc = sp.csr_matrix((V, V), dtype=np.float32)
    sizes = np.diff(offsets)
    for s in range(0, nb, chunk):
        e = min(nb, s + chunk)
        rows = np.repeat(np.arange(e - s), sizes[s:e])
        cols = flat_idx[offsets[s]:offsets[e]]
        B = sp.csr_matrix((np.ones(len(cols), dtype=np.float32), (rows, cols)), shape=(e - s, V))
        acc = acc + (B.T @ B).tocsr()
    acc.setdiag(0)
    acc = acc.tocsr()
    acc.eliminate_zeros()
    coo = acc.tocoo()
    return coo.row.astype(np.int64), coo.col.astype(np.int64), coo.data.astype(np.float64)


def ppmi(i, j, c, V, alpha=0.75):
    """Positive PMI with context-distribution smoothing: log(c * Z / (n_i * n_j^alpha)), Z = sum n^alpha, keep > 0. Returns (i, j, value)."""
    n = np.bincount(i, weights=c, minlength=V)
    na = n ** alpha
    Z = na.sum()
    with np.errstate(divide="ignore"):
        v = np.log(c * Z / (n[i] * na[j]))
    ok = v > 0
    return i[ok], j[ok], v[ok]


def svd_embed(i, j, v, V, dim, seed):
    """Truncated SVD of the (symmetric) PPMI matrix. Returns (U * sqrt(S), V * sqrt(S)): the first is the "similar contexts" embedding (cosine), and (U sqrt S)_i . (V sqrt S)_j is the rank-k
    reconstruction of PPMI(i, j) (first-order affinity; for a bipartite top/bottom co-occurrence structure the cosine of two U rows is ~0 while this dot is informative).
    Seeded start vector => deterministic. Dense np.linalg.svd fallback for tiny V (selftest)."""
    k = max(1, min(dim, V - 1))
    try:
        import scipy.sparse as sp
        from scipy.sparse.linalg import svds
    except ImportError:
        if V > 3000:
            raise SystemExit("scipy is required for a vocabulary this large (uv run --with scipy)")
        M = np.zeros((V, V))
        M[i, j] = v
        U, s, Vt = np.linalg.svd(M)
        emb, embv = U[:, :k] * np.sqrt(s[:k]), Vt[:k].T * np.sqrt(s[:k])
    else:
        M = sp.csr_matrix((v, (i, j)), shape=(V, V))
        U, s, Vt = svds(M, k=k, v0=np.random.default_rng(seed).standard_normal(V))
        o = np.argsort(-s)
        emb, embv = U[:, o] * np.sqrt(s[o]), Vt[o].T * np.sqrt(s[o])
    out, outv = np.zeros((V, dim), dtype=np.float32), np.zeros((V, dim), dtype=np.float32)
    # sign convention: make the largest-magnitude entry of every component positive (SVD signs are arbitrary)
    sgn = np.sign(emb[np.abs(emb).argmax(axis=0), np.arange(emb.shape[1])])
    sgn[sgn == 0] = 1
    out[:, :emb.shape[1]] = (emb * sgn).astype(np.float32)
    outv[:, :emb.shape[1]] = (embv * sgn).astype(np.float32)
    return out, outv


def _unit(M):
    return M / np.maximum(np.linalg.norm(M, axis=1, keepdims=True), 1e-12)


def backoff_fill(all_pc, ptype, colour, vocab, vecs):
    """Embedding for EVERY product in all_pc (sorted). Products in `vocab` keep their trained vector (src 0). The others get the mean of the unit vectors of the trained
    products with the same (ptype, colour) (src 1), else the same ptype (src 2), else the global mean (src 3). Returns (matrix float32, src int8 array)."""
    all_pc = np.asarray(all_pc)
    pos = np.searchsorted(vocab, all_pc)
    posc = np.minimum(pos, max(len(vocab) - 1, 0))
    trained = (len(vocab) > 0) & (pos < len(vocab)) & (vocab[posc] == all_pc) if len(vocab) else np.zeros(len(all_pc), dtype=bool)
    dim = vecs.shape[1] if vecs.ndim == 2 and vecs.shape[0] else 0
    out = np.zeros((len(all_pc), dim), dtype=np.float32)
    src = np.full(len(all_pc), 3, dtype=np.int8)
    if not trained.any():
        return out, src
    out[trained] = vecs[posc[trained]]
    src[trained] = 0
    U = _unit(vecs[posc[trained]].astype(np.float64))
    glob = U.mean(axis=0)
    tp, tc = np.asarray(ptype, dtype=object)[trained], np.asarray(colour, dtype=object)[trained]
    m_pc, m_p = {}, {}
    for k in sorted(set(zip(tp.tolist(), tc.tolist()))):
        m_pc[k] = U[(tp == k[0]) & (tc == k[1])].mean(axis=0)
    for k in sorted(set(tp.tolist())):
        m_p[k] = U[tp == k].mean(axis=0)
    for r in np.nonzero(~trained)[0]:
        k = (ptype[r], colour[r])
        if k in m_pc:
            out[r], src[r] = m_pc[k], 1
        elif ptype[r] in m_p:
            out[r], src[r] = m_p[ptype[r]], 2
        else:
            out[r], src[r] = glob, 3
    return out, src


def coverage(src):
    n = len(src)
    return {"products": int(n), **{SRC_NAMES[k]: int((src == k).sum()) for k in SRC_NAMES}, **{SRC_NAMES[k] + "_share": float((src == k).mean()) if n else None for k in SRC_NAMES}}


def write_ids(path, pcs, src):
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write("pc,src\n")
        f.writelines(f"{int(p)},{int(s)}\n" for p, s in zip(pcs, src))


# ---------------------------------------------------------------- driver (duckdb)
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("articles")
    ap.add_argument("transactions", nargs="+")
    ap.add_argument("--out", default=None)
    ap.add_argument("--folds", default="S,W")
    ap.add_argument("--splits", default="valid,test")
    ap.add_argument("--memory-limit", default=None)
    ap.add_argument("--threads", type=int, default=None)
    ap.add_argument("--workers", type=int, default=None, help="gensim threads (config: 1 = deterministic; more is faster but NOT reproducible)")
    ap.add_argument("--skip-item2vec", action="store_true")
    ap.add_argument("--skip-svd", action="store_true")
    a = ap.parse_args()
    import duckdb
    from build_eval import expand, reader, lit, ROLE_ID, GENDER_ID
    import shop as S
    cfg, repo = C.load_config(), C.repo_root()
    mc = cfg["models"]
    if a.workers:
        mc["item2vec"]["workers"] = a.workers
    out = C.cache_dir(a.out)
    for fold in a.folds.split(","):
        if not (out / fold / "manifest.json").exists():
            raise SystemExit(f"{out / fold / 'manifest.json'} missing: run build_eval.py first")
    (out / "duck_tmp").mkdir(parents=True, exist_ok=True)
    rolemap = json.loads((Path(__file__).resolve().parent / "role_map.json").read_text(encoding="utf-8"))
    ptype_role = {k: v["role"] for k, v in rolemap["product_type_role"].items() if not k.startswith("_")}
    igroup_gender = {k: v["gender"] for k, v in rolemap["index_group_gender"].items() if not k.startswith("_")}
    shop = S.load_shop(repo)
    con = duckdb.connect()
    con.execute(f"PRAGMA temp_directory={lit((out / 'duck_tmp').as_posix())}")
    if __import__('os').environ.get('DUCKDB_TMP'): con.execute("SET temp_directory = '" + __import__('os').environ['DUCKDB_TMP'].replace("'", "''") + "'")  # spill outside the repo when it is on a share
    if a.memory_limit:
        con.execute(f"SET memory_limit={lit(a.memory_limit)}")
    if a.threads:
        con.execute(f"SET threads={int(a.threads)}")
    q = lambda s: con.execute(s).fetchall()
    A, T = reader(expand([a.articles])), reader(expand(a.transactions))
    have_a = {r[0] for r in q(f"DESCRIBE SELECT * FROM {A}")}
    have_t = {r[0] for r in q(f"DESCRIBE SELECT * FROM {T}")}
    for need, have, nm in (({"article_id", "product_code", "product_type_name", "index_group_name", "perceived_colour_master_name"}, have_a, "articles"), ({"t_dat", "customer_id", "article_id"}, have_t, "transactions")):
        if need - have:
            raise SystemExit(f"{nm} file lacks columns {sorted(need - have)}")
    opt = lambda col: f"coalesce(min({col}), '')" if col in have_a else "''"
    has_price = "price" in have_t
    if not has_price:
        log("WARNING: no `price` column in the transactions: the price-ratio feature is skipped")
    con.execute(f"CREATE TABLE art AS SELECT CAST(product_code AS BIGINT) pc, coalesce(min(product_type_name), '') ptype, min(index_group_name) igroup, {opt('garment_group_name')} garment, {opt('section_name')} section FROM {A} GROUP BY 1")
    con.execute(f"""CREATE TABLE art_col AS SELECT pc, colour FROM (SELECT CAST(product_code AS BIGINT) pc, perceived_colour_master_name colour,
        row_number() OVER (PARTITION BY CAST(product_code AS BIGINT) ORDER BY count(*) DESC, perceived_colour_master_name) rn FROM {A} GROUP BY 1, 2) WHERE rn = 1""")
    con.execute("CREATE TABLE rmap(ptype VARCHAR, role VARCHAR)")
    con.executemany("INSERT INTO rmap VALUES (?, ?)", list(ptype_role.items()))
    con.execute("CREATE TABLE gmap(igroup VARCHAR, gender VARCHAR)")
    con.executemany("INSERT INTO gmap VALUES (?, ?)", list(igroup_gender.items()))
    con.execute("CREATE TABLE shopc(pc BIGINT)")
    con.executemany("INSERT INTO shopc VALUES (?)", [(c,) for c in sorted(shop)])
    case = lambda col, ids: "CASE " + " ".join(f"WHEN {col} = '{k}' THEN {v}" for k, v in ids.items()) + " END"
    con.execute(f"""CREATE TABLE prod AS WITH a1 AS (SELECT a.pc, a.ptype, coalesce(c.colour, 'Unknown') colour, a.garment, a.section, coalesce(r.role, 'exclude') AS role, coalesce(g.gender, 'exclude') AS gender,
          (s.pc IS NOT NULL) in_shop FROM art a LEFT JOIN rmap r ON r.ptype = a.ptype LEFT JOIN gmap g ON g.igroup = a.igroup LEFT JOIN art_col c ON c.pc = a.pc LEFT JOIN shopc s ON s.pc = a.pc)
        SELECT *, {case('role', ROLE_ID)} rid, {case('gender', GENDER_ID)} gid, ({case('role', ROLE_ID)} IS NOT NULL AND {case('gender', GENDER_ID)} IS NOT NULL) l1 FROM a1""")
    n_prod, n_l1, n_use = q("SELECT count(*), count(*) FILTER (WHERE l1), count(*) FILTER (WHERE l1 OR in_shop) FROM prod")[0]
    log(f"products {n_prod}; usable at L1 {n_l1}; embedded (L1 or shop) {n_use}")
    con.execute(f"COPY (SELECT pc, ptype, colour, garment, section, role, gender, CAST(l1 AS INT) l1, CAST(in_shop AS INT) in_shop FROM prod ORDER BY pc) TO {lit((out / 'attrs.csv').as_posix())} (FORMAT CSV, HEADER)")
    use_pc = np.array([r[0] for r in q("SELECT pc FROM prod WHERE l1 OR in_shop ORDER BY pc")], dtype=np.int64)
    use_ptype = np.array([r[0] for r in q("SELECT ptype FROM prod WHERE l1 OR in_shop ORDER BY pc")], dtype=object)
    use_col = np.array([r[0] for r in q("SELECT colour FROM prod WHERE l1 OR in_shop ORDER BY pc")], dtype=object)
    con.execute(f"CREATE TABLE cust AS SELECT customer_id, row_number() OVER (ORDER BY customer_id) AS cid FROM (SELECT DISTINCT customer_id FROM {T})")
    con.execute(f"""CREATE TABLE b AS SELECT DISTINCT u.cid AS c, t.d AS d, t.pc AS pc FROM (SELECT customer_id, CAST(t_dat AS DATE) AS d, CAST(article_id AS BIGINT) // 1000 AS pc FROM {T}) t
        JOIN cust u ON u.customer_id = t.customer_id JOIN (SELECT pc FROM prod WHERE l1 OR in_shop) p ON p.pc = t.pc""")
    log(f"basket rows (usable products): {q('SELECT count(*) FROM b')[0][0]}")
    con.execute("CREATE TABLE compat(r1 INT, r2 INT)")
    pr = cfg["partner_roles"]
    con.executemany("INSERT INTO compat VALUES (?, ?)", sorted({(ROLE_ID[r], ROLE_ID[p]) for r, ps in pr.items() for p in ps} | {(ROLE_ID[p], ROLE_ID[r]) for r, ps in pr.items() for p in ps}))
    con.execute("""CREATE TABLE bl1 AS SELECT b.c, b.d, b.pc, p.ptype, p.colour, p.rid, p.gid FROM b JOIN prod p ON p.pc = b.pc WHERE p.l1""")
    con.execute("""CREATE TABLE pairs_day AS SELECT x.ptype ptx, y.ptype pty, x.colour cx, y.colour cy, x.d d, count(*) n FROM bl1 x JOIN bl1 y ON x.c = y.c AND x.d = y.d AND x.pc < y.pc
        JOIN compat k ON k.r1 = x.rid AND k.r2 = y.rid WHERE x.gid = y.gid GROUP BY ALL""")
    log(f"attribute-pair day table: {q('SELECT count(*) FROM pairs_day')[0][0]} rows")

    for fold in a.folds.split(","):
        fman = json.loads((out / fold / "manifest.json").read_text(encoding="utf-8"))
        for split in a.splits.split(","):
            cut = fman["dates"][split][0]
            cut_l = f"DATE '{cut}'"
            pre = out / fold / f"{split}_"
            t1 = time.time()
            log(f"=== fold {fold} {split}: baskets strictly before {cut}")
            for nm, ca, cb in (("type", "ptx", "pty"), ("colour", "cx", "cy")):
                con.execute(f"""COPY (SELECT a, b, sum(n) AS n FROM (SELECT {ca} a, {cb} b, n, d FROM pairs_day UNION ALL SELECT {cb}, {ca}, n, d FROM pairs_day) WHERE d < {cut_l} GROUP BY 1, 2 ORDER BY 1, 2)
                                TO {lit(str(pre) + 'prior_' + nm + '.csv')} (FORMAT CSV, HEADER)""")
            if has_price:
                con.execute(f"""COPY (SELECT CAST(article_id AS BIGINT) // 1000 AS pc, avg(CAST(price AS DOUBLE)) AS price, count(*) AS n FROM {T} WHERE CAST(t_dat AS DATE) < {cut_l} AND CAST(article_id AS BIGINT) // 1000 IN (SELECT pc FROM prod WHERE l1 OR in_shop)
                                GROUP BY 1 ORDER BY 1) TO {lit(str(pre) + 'price.csv')} (FORMAT CSV, HEADER)""")
            rows = con.execute(f"""SELECT b.c, CAST(b.d - DATE '1970-01-01' AS INTEGER) AS d, b.pc FROM b JOIN (SELECT c, d FROM b WHERE d < {cut_l} GROUP BY 1, 2 HAVING count(*) >= {mc['min_basket']}) k ON k.c = b.c AND k.d = b.d
                                 WHERE b.d < {cut_l} ORDER BY b.c, b.d, b.pc""").fetchnumpy()
            maxd = int(rows["d"].max()) if len(rows["d"]) else None
            cut_days = (np.datetime64(cut) - np.datetime64("1970-01-01")).astype(int)
            if maxd is not None and maxd >= cut_days:
                raise SystemExit(f"LEAKAGE: a basket on/after the cutoff {cut} reached the embedding training set")
            flat, off = baskets_from_rows(rows["c"], rows["d"], rows["pc"], mc["min_basket"])
            del rows
            flat, off, n_capped = cap_baskets(flat, off, mc["max_basket"], mc["seed"])
            vocab, fidx = index_vocab(flat)
            log(f"baskets {len(off) - 1} (>= {mc['min_basket']} items; {n_capped} capped at {mc['max_basket']}), items in baskets {len(flat)}, vocabulary {len(vocab)}")
            man = {"fold": fold, "split": split, "cutoff": cut, "baskets": int(len(off) - 1), "baskets_capped": n_capped, "basket_items": int(len(flat)), "vocab": int(len(vocab)),
                   "latest_basket_day": str(np.datetime64("1970-01-01") + int(maxd)) if maxd is not None else None, "config_models": mc, "files": {}}
            if len(flat) == 0:
                raise SystemExit(f"fold {fold} {split}: no baskets before {cut}")
            for kind in ("item2vec", "svd"):
                if (kind == "item2vec" and a.skip_item2vec) or (kind == "svd" and a.skip_svd):
                    continue
                t2 = time.time()
                if kind == "item2vec":
                    vecs, ctxv = train_item2vec(fidx, off, vocab, mc["item2vec"], mc["seed"])
                else:
                    i, j, cc = cooccurrence(fidx, off, len(vocab))
                    log(f"svd: {len(cc)} co-occurring ordered pairs")
                    pi, pj, pv = ppmi(i, j, cc, len(vocab), mc["svd"]["cds_alpha"])
                    log(f"svd: PPMI nnz {len(pv)}")
                    vecs, ctxv = svd_embed(pi, pj, pv, len(vocab), mc["svd"]["dim"], mc["seed"])
                M, src = backoff_fill(use_pc, use_ptype, use_col, vocab, vecs)
                np.save(f"{pre}emb_{kind}.npy", M.astype(np.float32))
                np.save(f"{pre}emb_{kind}_ctx.npy", backoff_fill(use_pc, use_ptype, use_col, vocab, ctxv)[0].astype(np.float32))
                write_ids(f"{pre}emb_{kind}.ids.csv", use_pc, src)
                man[kind] = {"dim": int(M.shape[1]), "coverage": coverage(src), "seconds": round(time.time() - t2, 1)}
                log(f"{kind}: {man[kind]['coverage']}  ({time.time() - t2:.0f}s)")
            for p in sorted(out.joinpath(fold).glob(f"{split}_*")):
                if p.name != f"{split}_emb_manifest.json":
                    man["files"][p.name] = C.sha256_file(p)
            (out / fold / f"{split}_emb_manifest.json").write_text(json.dumps(man, indent=1) + "\n", encoding="utf-8")
            log(f"fold {fold} {split} done in {time.time() - t1:.0f}s")
    log("done")


if __name__ == "__main__":
    main()
