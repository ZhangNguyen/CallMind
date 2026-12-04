"""Shared pure-Python/numpy plumbing: config, CSV loading, candidate groups, the full-ranking engine, the evaluation driver.
No duckdb here, so selftest.py can run without it. Files it reads are written by build_eval.py (see README.md)."""
import csv, hashlib, json, time, zlib
from pathlib import Path
import numpy as np
import metrics as M

CORE_ROLES = ("top", "bottom", "dress", "outer")


def repo_root():
    return Path(__file__).resolve().parents[2]


def load_config():
    return json.loads((Path(__file__).resolve().parent / "config.json").read_text(encoding="utf-8"))


def cache_dir(arg=None):
    return Path(arg) if arg else repo_root() / ".cache" / "reco"


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for blk in iter(lambda: f.read(1 << 20), b""):
            h.update(blk)
    return h.hexdigest()


def read_rows(path):
    with open(path, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def read_numeric(path, ncols):
    """All-numeric CSV with a header -> float64 array (n, ncols); header-only file -> (0, ncols)."""
    with open(path, encoding="utf-8") as f:
        f.readline()
        if not f.readline().strip():
            return np.zeros((0, ncols))
    a = np.loadtxt(path, delimiter=",", skiprows=1, dtype=np.float64, ndmin=2)
    if a.shape[1] != ncols:
        raise ValueError(f"{path}: expected {ncols} columns, got {a.shape[1]}")
    return a


class Group:
    """Candidate set shared by all queries with the same (base role, gender)."""
    def __init__(self, key, item_idx, items, qidx):
        self.key, self.item_idx, self.qidx = key, item_idx, np.asarray(qidx, dtype=np.int64)
        self.cand_pc = items["pc"][item_idx]
        self.pop = items["pop"][item_idx]
        self.nc = len(item_idx)
        self.pop_norm = self.pop / (self.pop.max() + 1.0) if self.nc else self.pop  # in [0, 1)
        srt = np.sort(self.pop)
        # mid-rank percentile in the candidate set: 0 = least popular, 1 = most popular
        self.pop_pct = (np.searchsorted(srt, self.pop, "left") + np.searchsorted(srt, self.pop, "right")) / (2.0 * max(1, self.nc))

    def position_of(self, pcs):
        """Positions of product codes inside this group's candidates; -1 where a product is not a candidate."""
        pcs = np.asarray(pcs)
        if self.nc == 0:
            return np.full(len(pcs), -1, dtype=np.int64)
        j = np.searchsorted(self.cand_pc, pcs)
        jc = np.minimum(j, self.nc - 1)
        return np.where((j < self.nc) & (self.cand_pc[jc] == pcs), jc, -1)


class Split:
    """One (fold, level, split) of the frozen evaluation set.
    q: dict of arrays qid, base, brole, bgender, n_pos, base_train_n, base_cobuy_n (same length, sorted by qid).
    positives: list (aligned with q) of int arrays of positive product codes.
    items: dict of arrays pc (sorted ascending), role, gender, pop, colour (int code). lift: (x, y, n, lift) arrays, directed rows."""
    def __init__(self, cfg, fold, level, split, q, positives, items, lift):
        self.cfg, self.fold, self.level, self.split = cfg, fold, level, split
        self.q, self.positives, self.items = q, positives, items
        self.nq = len(q["qid"])
        order = np.argsort(items["pc"], kind="stable")
        if not np.array_equal(order, np.arange(len(order))):
            raise ValueError("items must be sorted by pc")
        lx, ly, ln, lv = lift
        o = np.argsort(lx, kind="stable")
        self.lift_y, self.lift_n, self.lift_v = ly[o].astype(np.int64), ln[o], lv[o]
        ux, start, cnt = np.unique(lx[o], return_index=True, return_counts=True)
        self._lift_slice = {int(a): (int(s), int(s + c)) for a, s, c in zip(ux, start, cnt)}
        pr = cfg["partner_roles"]
        keys = {}
        for i in range(self.nq):
            keys.setdefault((q["brole"][i], q["bgender"][i]), []).append(i)
        self.groups = []
        for (role, gender), qi in sorted(keys.items()):
            ok = np.isin(items["role"], pr.get(role, [])) & (items["gender"] == gender)
            self.groups.append(Group((role, gender), np.nonzero(ok)[0], items, qi))
        self.universe_size = int(len(set(np.concatenate([g.item_idx for g in self.groups]).tolist()))) if self.groups else 0

    def lift_for(self, base):
        s, e = self._lift_slice.get(int(base), (0, 0))
        return self.lift_y[s:e], self.lift_v[s:e]

    def subsets(self):
        q = self.q
        m = {"all": np.ones(self.nq, dtype=bool),
             "cold_start_no_train_sale": q["base_train_n"] == 0, "warm_has_train_sale": q["base_train_n"] > 0,
             "cold_start_no_cobuy": q["base_cobuy_n"] == 0, "warm_has_cobuy": q["base_cobuy_n"] > 0}
        for r in sorted(set(q["brole"].tolist())):
            m[f"base_role={r}"] = q["brole"] == r
        for g in sorted(set(q["bgender"].tolist())):
            m[f"gender={g}"] = q["bgender"] == g
        return m

    def describe(self):
        """Counts for manifest.json."""
        npos = self.q["n_pos"]
        cand = np.zeros(self.nq)
        in_pool = np.zeros(self.nq)
        for g in self.groups:
            for i in g.qidx:
                cand[i] = g.nc
                in_pool[i] = (g.position_of(self.positives[i]) >= 0).sum()
        def stat(a):
            return {"mean": float(np.mean(a)), "median": float(np.median(a)), "min": float(np.min(a)), "max": float(np.max(a))} if len(a) else None
        return {"queries": int(self.nq), "positives_total": int(npos.sum()), "positives_per_query": stat(npos), "candidates_per_query": stat(cand),
                "positives_in_pool_share": float(in_pool.sum() / max(1, npos.sum())),
                "queries_with_a_positive_in_pool_share": float((in_pool > 0).mean()) if self.nq else None,
                "pool_items": int(len(self.items["pc"])), "distinct_bases": int(len(set(self.q["base"].tolist()))),
                "cold_start_no_train_sale_share": float((self.q["base_train_n"] == 0).mean()) if self.nq else None,
                "cold_start_no_cobuy_share": float((self.q["base_cobuy_n"] == 0).mean()) if self.nq else None}


def load_split(cache, fold, level, split, cfg, max_queries=None):
    pre = Path(cache) / fold / f"{level}_{split}_"
    rows = read_rows(f"{pre}queries.csv")
    if max_queries:
        rows = rows[:max_queries]
    q = {"qid": np.array([int(r["qid"]) for r in rows], dtype=np.int64), "base": np.array([int(r["base"]) for r in rows], dtype=np.int64),
         "brole": np.array([r["brole"] for r in rows], dtype=object), "bgender": np.array([r["bgender"] for r in rows], dtype=object),
         "n_pos": np.array([int(r["n_pos"]) for r in rows], dtype=np.int64), "base_train_n": np.array([int(r["base_train_n"]) for r in rows], dtype=np.int64),
         "base_cobuy_n": np.array([int(r["base_cobuy_n"]) for r in rows], dtype=np.int64)}
    P = read_numeric(f"{pre}positives.csv", 2).astype(np.int64)
    by = {}
    if len(P):
        o = np.argsort(P[:, 0], kind="stable")
        P = P[o]
        u, st = np.unique(P[:, 0], return_index=True)
        for a, part in zip(u, np.split(P[:, 1], st[1:])):
            by[int(a)] = np.sort(part)
    positives = [by.get(int(i), np.zeros(0, dtype=np.int64)) for i in q["qid"]]
    ir = read_rows(f"{pre}items.csv")
    ir.sort(key=lambda r: int(r["pc"]))
    colours = sorted({r["colour"] for r in ir})
    items = {"pc": np.array([int(r["pc"]) for r in ir], dtype=np.int64), "role": np.array([r["role"] for r in ir], dtype=object),
             "gender": np.array([r["gender"] for r in ir], dtype=object), "pop": np.array([float(r["pop"]) for r in ir]),
             "colour": np.array([colours.index(r["colour"]) for r in ir], dtype=np.int64)}
    L = read_numeric(f"{pre}lift.csv", 4)
    return Split(cfg, fold, level, split, q, positives, items, (L[:, 0].astype(np.int64), L[:, 1].astype(np.int64), L[:, 2], L[:, 3]))


def rank_queries(split, scorer, chunk=256, topk=10):
    """Full ranking of each query's candidate group. Ties are broken by candidate order (product code ascending), deterministic.
    Returns pos_ranks (list of int arrays), top_item (nq, topk global item idx, -1 pad), top_pct (nq, topk), scoring seconds."""
    pos_ranks = [np.zeros(0, dtype=np.int64) for _ in range(split.nq)]
    top_item = np.full((split.nq, topk), -1, dtype=np.int64)
    top_pct = np.full((split.nq, topk), np.nan)
    t_score = 0.0
    for g in split.groups:
        if g.nc == 0:
            continue
        for s in range(0, len(g.qidx), chunk):
            qi = g.qidx[s:s + chunk]
            t0 = time.perf_counter()
            S = np.asarray(scorer.score(split, g, qi), dtype=np.float64)
            t_score += time.perf_counter() - t0
            if S.shape != (len(qi), g.nc):
                raise ValueError(f"{scorer.name}: score() returned {S.shape}, expected {(len(qi), g.nc)}")
            S = np.nan_to_num(S, nan=-1e18)
            order = np.argsort(-S, axis=1, kind="stable")
            ranks = np.empty(order.shape, dtype=np.int64)
            ranks[np.arange(len(qi))[:, None], order] = np.arange(1, g.nc + 1)[None, :]
            k = min(topk, g.nc)
            top_item[qi, :k] = g.item_idx[order[:, :k]]
            top_pct[qi, :k] = g.pop_pct[order[:, :k]]
            for r, i in enumerate(qi):
                pos = g.position_of(split.positives[i])
                pos_ranks[i] = ranks[r, pos[pos >= 0]]
    return pos_ranks, top_item, top_pct, t_score


def evaluate(split, scorer, chunk=256, extra=None):
    """Run one model on one split and return the result dict written to results/<model>_<fold>_<level>.json."""
    cfg = split.cfg
    ks, bs = cfg["k_list"], cfg["bootstrap"]
    pos_ranks, top_item, top_pct, t_score = rank_queries(split, scorer, chunk=chunk, topk=max(ks))
    per_q = M.per_query_metrics(pos_ranks, split.q["n_pos"], ks)
    res = {"model": scorer.name, "fold": split.fold, "level": split.level, "split": split.split, "n": split.nq,
           "k_list": ks, "bootstrap": bs, "subsets": M.summarize(per_q, split.subsets(), bs["resamples"], bs["seed"], bs["ci"]),
           "health": M.health(top_item, top_pct, split.items["colour"], split.universe_size),
           "latency_ms_per_query": 1000.0 * t_score / max(1, split.nq), "describe": split.describe()}
    if extra:
        res.update(extra)
    return res
