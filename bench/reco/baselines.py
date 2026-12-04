"""Baseline scorers. A scorer has `.name` and `.score(split, group, qidx) -> (len(qidx), group.nc)` (higher = better).
random, popularity, lift (fallback popularity) work on both levels; ProductionScorer is L2 only (the shop's current rules + colour + lift blend)."""
import zlib
import numpy as np
import shop as S


class RandomScorer:
    name = "random"
    def __init__(self, seed):
        self.seed = int(seed)
    def score(self, split, g, qidx):
        key = zlib.crc32(f"{split.fold}|{split.level}|{split.split}|{g.key[0]}|{g.key[1]}".encode())
        return np.random.default_rng([self.seed, key, int(qidx[0])]).random((len(qidx), g.nc))


class PopularityScorer:
    """Role+gender candidates ranked by sales (distinct baskets) in the pool window = the trailing `pool_weeks` before the split start. Ties: product code ascending."""
    name = "popularity"
    def score(self, split, g, qidx):
        return np.broadcast_to(g.pop, (len(qidx), g.nc))


class LiftScorer:
    """Candidates with a train co-purchase lift (>= lift_min_support baskets) come first, by lift descending; the rest follow ordered by popularity
    (so a base without any lift entry gets the popularity ranking). Same lift formula as seed/cobuy.py (see build_eval.py)."""
    name = "lift"
    def score(self, split, g, qidx):
        out = np.tile(g.pop_norm - 1.0, (len(qidx), 1))  # in [-1, 0): below every real lift (> 0)
        for r, i in enumerate(qidx):
            ys, vs = split.lift_for(split.q["base"][i])
            if len(ys):
                pos = g.position_of(ys)
                ok = pos >= 0
                out[r, pos[ok]] = vs[ok]
        return out


class ProductionScorer:
    """L2 only. Shop scorer re-implemented from shared/outfit.ts + worker/db/outfit.ts: blend(rule_score, colour harmony, lift) 0.4/0.3/0.3 with the NULL-lift re-spread.
    See shop.production_score_row for the documented simplifications."""
    name = "production"
    def __init__(self, repo, partner_roles):
        self.shop, self.pr, self._cache = S.load_shop(repo), partner_roles, {}
    def score(self, split, g, qidx):
        cands = [self.shop[int(c)] for c in g.cand_pc]
        out = np.empty((len(qidx), g.nc))
        for r, i in enumerate(qidx):
            base = int(split.q["base"][i])
            key = (base, g.key)
            if key not in self._cache:
                ys, vs = split.lift_for(base)
                self._cache[key] = np.array(S.production_score_row(self.shop[base], cands, dict(zip(ys.tolist(), vs.tolist())), self.pr))
            out[r] = self._cache[key]
        return out


def make_scorers(names, cfg, level, repo):
    out = []
    for n in names:
        if n == "random":
            out.append(RandomScorer(cfg["random_seed"]))
        elif n == "popularity":
            out.append(PopularityScorer())
        elif n == "lift":
            out.append(LiftScorer())
        elif n == "production":
            if level == "L2":
                out.append(ProductionScorer(repo, cfg["partner_roles"]))
        else:
            raise SystemExit(f"unknown model {n!r}")
    return out
