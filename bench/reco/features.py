"""Pair features for (base, candidate) and the dense feature tensor the models and the stage-1 generator use. Pure numpy (no duckdb / lightgbm / gensim / scipy).
Inputs: the frozen split files (common.load_split) and the artefacts of embeddings.py for the SAME cutoff (`<fold>/<split>_*`), so every feature of a valid query is computed
from data before the valid start and every feature of a test query from data before the test start (lift / popularity / items.csv come from build_eval.py with the same cutoffs).

Feature tensor: T[f, q, c] for a chunk of queries q and ALL candidates c of the query group (role + gender hard rules already applied by common.Group)."""
import json
from pathlib import Path
import numpy as np
import common as C

BASE_FEATURES = ["cos_item2vec", "cos_svd", "dot_item2vec", "dot_svd", "log_lift", "has_lift", "log_cocount", "log_pop", "pop_pct", "prior_type", "prior_colour", "same_garment_group", "same_section",
                 "log_price_ratio", "base_emb_trained", "cand_emb_trained", "log_base_train_n"]
SHOP_FEATURES = ["rule_score", "rule_dropped", "colour_harmony", "production_score"]
FEATURES = {"L1": BASE_FEATURES, "L2": BASE_FEATURES + SHOP_FEATURES}
SOURCES = ("popularity", "lift", "item2vec", "svd", "item2vec_dot", "svd_dot", "attr_prior")


def need(path, hint="embeddings.py"):
    if not Path(path).exists():
        raise SystemExit(f"missing artefact {path}: run {hint} first (see bench/reco/README.md)")
    return Path(path)


def _codes(values):
    names = sorted(set(values))
    ix = {v: i for i, v in enumerate(names)}
    return np.array([ix[v] for v in values], dtype=np.int64), ix


class Artifacts:
    """Everything embeddings.py wrote for one (fold, split), aligned to the rows of attrs.csv (all H&M products, sorted by pc)."""
    def __init__(self, cache, fold, split, cfg):
        cache = Path(cache)
        pre = cache / fold / f"{split}_"
        rows = C.read_rows(need(cache / "attrs.csv"))
        rows.sort(key=lambda r: int(r["pc"]))
        self.pc = np.array([int(r["pc"]) for r in rows], dtype=np.int64)
        self.ptype, tix = _codes([r["ptype"] for r in rows])
        self.colour, cix = _codes([r["colour"] for r in rows])
        self.garment, _ = _codes([r["garment"] for r in rows])
        self.section, _ = _codes([r["section"] for r in rows])
        self.n_types, self.n_colours = len(tix), len(cix)
        n = len(self.pc)
        alpha = cfg["models"]["prior_alpha"]
        self.emb, self.emb_src, self.raw, self.ctx = {}, {}, {}, {}
        for kind in ("item2vec", "svd"):
            E = np.load(need(f"{pre}emb_{kind}.npy"))
            ids = C.read_numeric(need(f"{pre}emb_{kind}.ids.csv"), 2).astype(np.int64)
            if len(ids) != len(E):
                raise SystemExit(f"{pre}emb_{kind}: ids and matrix differ in length")
            full = np.zeros((n, E.shape[1]), dtype=np.float32)
            src = np.full(n, 4, dtype=np.int8)  # 4 = product without any embedding row (should not happen for pool items)
            j = np.searchsorted(self.pc, ids[:, 0])
            ok = (j < n) & (self.pc[np.minimum(j, n - 1)] == ids[:, 0])
            full[j[ok]] = E[ok] / np.maximum(np.linalg.norm(E[ok], axis=1, keepdims=True), 1e-12)
            src[j[ok]] = ids[ok, 1]
            self.emb[kind], self.emb_src[kind] = full, src
            Ec = np.load(need(f"{pre}emb_{kind}_ctx.npy"))
            if Ec.shape != E.shape:
                raise SystemExit(f"{pre}emb_{kind}_ctx.npy: shape {Ec.shape} != {E.shape}")
            rawf, ctxf = np.zeros((n, E.shape[1]), dtype=np.float32), np.zeros((n, E.shape[1]), dtype=np.float32)
            rawf[j[ok]], ctxf[j[ok]] = E[ok], Ec[ok]
            self.raw[kind], self.ctx[kind] = rawf, ctxf
        self.prior_type = self._prior(need(f"{pre}prior_type.csv"), tix, alpha)
        self.prior_colour = self._prior(need(f"{pre}prior_colour.csv"), cix, alpha)
        self.price = np.full(n, np.nan)
        pp = Path(f"{pre}price.csv")
        if pp.exists():
            P = C.read_numeric(pp, 3)
            j = np.searchsorted(self.pc, P[:, 0].astype(np.int64))
            ok = (j < n) & (self.pc[np.minimum(j, n - 1)] == P[:, 0].astype(np.int64))
            self.price[j[ok]] = P[ok, 1]
        self.has_price = bool(np.isfinite(self.price).any())

    @staticmethod
    def _prior(path, ix, alpha):
        """P(candidate attribute | base attribute) = (count + alpha) / (row total + alpha * K) from the train baskets' complementary same-gender pairs (both directions)."""
        K = len(ix)
        M = np.zeros((K, K))
        for r in C.read_rows(path):
            if r["a"] in ix and r["b"] in ix:
                M[ix[r["a"]], ix[r["b"]]] += float(r["n"])
        return (M + alpha) / (M.sum(axis=1, keepdims=True) + alpha * K)

    def rows(self, pcs):
        """Row of each product code in the attribute table (-1 if unknown)."""
        pcs = np.asarray(pcs, dtype=np.int64)
        j = np.minimum(np.searchsorted(self.pc, pcs), len(self.pc) - 1)
        return np.where(self.pc[j] == pcs, j, -1)


class FeatureContext:
    """Feature tensors for one split. `shop` (shop.load_shop) is needed on level L2 for the production components."""
    def __init__(self, split, art, cfg, shop=None):
        self.split, self.art, self.cfg, self.shop = split, art, cfg, shop
        self.level = split.level
        self.names = FEATURES[self.level]
        if self.level == "L2" and shop is None:
            raise ValueError("level L2 needs the shop data (shop.load_shop)")
        self._static, self._shop_rows, self._last = {}, {}, None
        self.fidx = {n: i for i, n in enumerate(self.names)}

    def static(self, g):
        s = self._static.get(g.key)
        if s is None:
            A, r = self.art, self.art.rows(g.cand_pc)
            if (r < 0).any():
                raise SystemExit(f"{int((r < 0).sum())} pool products are missing in attrs.csv (rerun embeddings.py with the same articles file)")
            s = {"row": r, "i2v": A.emb["item2vec"][r], "svd": A.emb["svd"][r], "i2v_ctx": A.ctx["item2vec"][r], "svd_ctx": A.ctx["svd"][r], "ptype": A.ptype[r], "colour": A.colour[r], "garment": A.garment[r], "section": A.section[r],
                 "price": A.price[r], "trained": ((A.emb_src["item2vec"][r] == 0) & (A.emb_src["svd"][r] == 0)).astype(np.float32), "log_pop": np.log1p(g.pop), "pos_of": {}}
            self._static[g.key] = s
        return s

    def shop_components(self, base_pc, g):
        """(rule, dropped, harmony) of one shop base against the group's candidates; cached per (base, group). Same functions as the production scorer (shop.py)."""
        import shop as S
        key = (int(base_pc), g.key)
        v = self._shop_rows.get(key)
        if v is None:
            b = self.shop[int(base_pc)]
            bcol = b["colors"][0]
            rule, harm = np.zeros(g.nc), np.zeros(g.nc)
            drop = np.zeros(g.nc)
            for j, c in enumerate(g.cand_pc):
                cand = self.shop[int(c)]
                r = S.pair_rule(b, cand, self.cfg["partner_roles"])
                if r is None:
                    drop[j] = 1.0
                    continue
                rule[j] = r
                harm[j] = max((S.color_harmony(bcol[2], col[2], bcol[0], col[0]) for col in cand["colors"]), default=0.0)
            v = self._shop_rows[key] = (rule, drop, harm)
        return v

    def lift_rows(self, g, base):
        """(positions in g, n, lift) of the train lift rows of `base` that fall inside the group's candidates."""
        sp = self.split
        s, e = sp._lift_slice.get(int(base), (0, 0))
        if e <= s:
            return np.zeros(0, dtype=np.int64), np.zeros(0), np.zeros(0)
        pos = g.position_of(sp.lift_y[s:e])
        ok = pos >= 0
        return pos[ok], sp.lift_n[s:e][ok], sp.lift_v[s:e][ok]

    def tensor_bases(self, g, bases, base_train_n):
        """(F, len(bases), g.nc) float32 feature tensor for arbitrary bases (used by the queries and by the human check)."""
        A, st, F = self.art, self.static(g), self.fidx
        bases = np.asarray(bases, dtype=np.int64)
        nq, nc = len(bases), g.nc
        br = A.rows(bases)
        known = br >= 0
        brc = np.where(known, br, 0)
        T = np.zeros((len(self.names), nq, nc), dtype=np.float32)
        T[F["cos_item2vec"]] = (A.emb["item2vec"][brc] * known[:, None]) @ st["i2v"].T
        T[F["cos_svd"]] = (A.emb["svd"][brc] * known[:, None]) @ st["svd"].T
        T[F["dot_item2vec"]] = (A.raw["item2vec"][brc] * known[:, None]) @ st["i2v_ctx"].T
        T[F["dot_svd"]] = (A.raw["svd"][brc] * known[:, None]) @ st["svd_ctx"].T
        for r, b in enumerate(bases):
            pos, n, v = self.lift_rows(g, b)
            if len(pos):
                T[F["log_lift"], r, pos] = np.log(np.maximum(v, 1e-9))
                T[F["has_lift"], r, pos] = 1.0
                T[F["log_cocount"], r, pos] = np.log1p(n)
        T[F["log_pop"]] = st["log_pop"][None, :]
        T[F["pop_pct"]] = g.pop_pct[None, :]
        tb = np.where(known, A.ptype[brc], -1)
        cb = np.where(known, A.colour[brc], -1)
        unif_t, unif_c = 1.0 / A.n_types, 1.0 / A.n_colours
        T[F["prior_type"]] = np.where(tb[:, None] >= 0, A.prior_type[np.maximum(tb, 0)[:, None], st["ptype"][None, :]], unif_t)
        T[F["prior_colour"]] = np.where(cb[:, None] >= 0, A.prior_colour[np.maximum(cb, 0)[:, None], st["colour"][None, :]], unif_c)
        T[F["same_garment_group"]] = (A.garment[brc][:, None] == st["garment"][None, :]) & known[:, None]
        T[F["same_section"]] = (A.section[brc][:, None] == st["section"][None, :]) & known[:, None]
        with np.errstate(invalid="ignore", divide="ignore"):
            T[F["log_price_ratio"]] = np.log(st["price"][None, :] / A.price[brc][:, None])
        T[F["log_price_ratio"]][~np.isfinite(T[F["log_price_ratio"]])] = np.nan
        T[F["base_emb_trained"]] = ((A.emb_src["item2vec"][brc] == 0) & (A.emb_src["svd"][brc] == 0) & known)[:, None]
        T[F["cand_emb_trained"]] = st["trained"][None, :]
        T[F["log_base_train_n"]] = np.log1p(np.asarray(base_train_n, dtype=np.float64))[:, None]
        if self.level == "L2":
            lift_has, lift_v = T[F["has_lift"]] > 0, np.exp(T[F["log_lift"]])
            for r, b in enumerate(bases):
                rule, drop, harm = self.shop_components(b, g)
                T[F["rule_score"], r], T[F["rule_dropped"], r], T[F["colour_harmony"], r] = rule, drop, harm
            rule, harm = T[F["rule_score"]], T[F["colour_harmony"]]
            import shop as S
            w = S.WEIGHTS
            cn = (np.clip(np.log(np.maximum(lift_v, 1e-9)), S.LN_LIFT_MIN, S.LN_LIFT_MAX) - S.LN_LIFT_MIN) / (S.LN_LIFT_MAX - S.LN_LIFT_MIN)
            prod = np.where(lift_has, w["rule"] * rule + w["color"] * harm + w["cobuy"] * cn, (w["rule"] * rule + w["color"] * harm) / (w["rule"] + w["color"]))
            T[F["production_score"]] = np.where(T[F["rule_dropped"]] > 0, -1.0, prod)
        return T

    def tensor(self, g, qi):
        """Feature tensor for queries qi (indices into the split) of group g; the last result is cached because five models score the same chunk."""
        key = (g.key, int(qi[0]), len(qi))
        if self._last is not None and self._last[0] == key:
            return self._last[1]
        T = self.tensor_bases(g, self.split.q["base"][qi], self.split.q["base_train_n"][qi])
        self._last = (key, T)
        return T

    def source_scores(self, T, g):
        """(S, nq, nc) scores of the stage-1 sources (higher = better); -inf = not eligible (lift source: only candidates with a lift entry)."""
        F, ninf = self.fidx, -np.inf
        eps = 1e-6 * T[F["pop_pct"]]
        pop = np.broadcast_to(T[F["log_pop"]], T[F["log_pop"]].shape)
        lift = np.where(T[F["has_lift"]] > 0, T[F["log_lift"]], ninf)
        prior = np.log(T[F["prior_type"]]) + np.log(T[F["prior_colour"]]) + eps
        return {"popularity": pop, "lift": lift, "item2vec": T[F["cos_item2vec"]], "svd": T[F["cos_svd"]],
                "item2vec_dot": T[F["dot_item2vec"]], "svd_dot": T[F["dot_svd"]], "attr_prior": prior}
