"""Scorers for the learned models. Same interface as baselines.py: `.name`, `.score(split, group, qidx) -> (len(qidx), group.nc)`, so common.evaluate() runs them
exactly like the baselines and writes results in the same format.
* SingleScorer: one feature on the full pool: item2vec cosine, SVD cosine, attribute prior (type x colour; ties broken by popularity).
* TwoStageScorer: stage 1 (candidates.select) -> predictor on the candidates' features. Candidates are ranked above everything else; the rest follow by popularity.
  Positives that stage 1 misses therefore rank behind all candidates (cannot hurt Hit@10 / NDCG@10 unless the candidate set is < 10).
* LogReg: numpy logistic regression (Newton / IRLS, L2) so the ranker also runs without LightGBM. * LGBMPredictor: wraps a saved LightGBM booster."""
import json
from pathlib import Path
import numpy as np
import candidates as Cand


class LogReg:
    def __init__(self, l2=1.0, max_iter=30, names=None):
        self.l2, self.max_iter, self.names = float(l2), int(max_iter), names
        self.mu = self.sd = self.w = None
        self.b = 0.0
        self.loss_history = []

    def _prep(self, X):
        Z = np.array(X, dtype=np.float64)
        bad = ~np.isfinite(Z)
        if bad.any():
            Z[bad] = np.broadcast_to(self.mu, Z.shape)[bad]
        return (Z - self.mu) / self.sd

    def fit(self, X, y, chunk=500_000):
        X, y = np.asarray(X), np.asarray(y, dtype=np.float64)
        Xn = np.where(np.isfinite(X), X, np.nan)
        import warnings
        with np.errstate(all="ignore"), warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            self.mu = np.nan_to_num(np.nanmean(Xn, axis=0))
            self.sd = np.nan_to_num(np.nanstd(Xn, axis=0))
        self.sd[self.sd < 1e-9] = 1.0
        F = X.shape[1]
        p0 = min(max(y.mean(), 1e-6), 1 - 1e-6)
        theta = np.zeros(F + 1)
        theta[F] = np.log(p0 / (1 - p0))
        reg = np.full(F + 1, self.l2)
        reg[F] = 0.0

        def stats(th, need_h=True):
            g, H, loss = np.zeros(F + 1), np.zeros((F + 1, F + 1)), 0.0
            for s in range(0, len(y), chunk):
                Z = np.hstack([self._prep(X[s:s + chunk]), np.ones((min(chunk, len(y) - s), 1))])
                z = Z @ th
                p = 1 / (1 + np.exp(-z))
                yy = y[s:s + chunk]
                loss += float(np.sum(np.logaddexp(0, z) - yy * z))
                g += Z.T @ (p - yy)
                if need_h:
                    H += (Z * (p * (1 - p))[:, None]).T @ Z
            loss += 0.5 * float(np.sum(reg * th * th))
            return loss, g + reg * th, H + np.diag(reg) + 1e-9 * np.eye(F + 1)

        loss, g, H = stats(theta)
        self.loss_history = [loss]
        for _ in range(self.max_iter):
            step = np.linalg.solve(H, g)
            t, new = 1.0, None
            while t > 1e-4:  # step halving keeps the loss monotone
                l2_, g2, H2 = stats(theta - t * step)
                if l2_ <= loss + 1e-9:
                    new = (l2_, g2, H2)
                    break
                t /= 2
            if new is None:
                break
            theta = theta - t * step
            done = abs(loss - new[0]) < 1e-7 * max(1.0, abs(loss))
            loss, g, H = new
            self.loss_history.append(loss)
            if done:
                break
        self.w, self.b = theta[:F], float(theta[F])
        return self

    def predict(self, X):
        return self._prep(X) @ self.w + self.b

    def save(self, path):
        Path(path).write_text(json.dumps({"names": self.names, "mu": self.mu.tolist(), "sd": self.sd.tolist(), "w": self.w.tolist(), "b": self.b, "l2": self.l2,
                                          "loss_history": self.loss_history}, indent=1) + "\n", encoding="utf-8")

    @classmethod
    def load(cls, path):
        d = json.loads(Path(path).read_text(encoding="utf-8"))
        m = cls(d["l2"], names=d["names"])
        m.mu, m.sd, m.w, m.b, m.loss_history = np.array(d["mu"]), np.array(d["sd"]), np.array(d["w"]), d["b"], d.get("loss_history", [])
        return m


class LGBMPredictor:
    def __init__(self, path):
        try:
            import lightgbm as lgb
        except ImportError:
            raise SystemExit("lightgbm is not installed (uv run --with lightgbm)")
        self.booster = lgb.Booster(model_file=str(path))
    def predict(self, X):
        return self.booster.predict(X)


class SingleScorer:
    """kind: item2vec | svd (cosine of the input vectors) | item2vec_dot | svd_dot (base input . candidate output factor) | attr_prior."""
    def __init__(self, kind, ctx):
        self.kind, self.name, self.ctx = kind, kind, ctx
    def score(self, split, g, qidx):
        T = self.ctx.tensor(g, qidx)
        S = self.ctx.source_scores(T, g)
        return S[self.kind].astype(np.float64)


class TwoStageScorer:
    def __init__(self, name, ctx, predictor):
        self.name, self.ctx, self.predictor = name, ctx, predictor
    def score(self, split, g, qidx):
        T = self.ctx.tensor(g, qidx)
        cands, _ = Cand.select(self.ctx, T, g)
        X, sizes = Cand.gather(T, cands)
        pred = np.asarray(self.predictor.predict(X), dtype=np.float64) if len(X) else np.zeros(0)
        out = np.tile(g.pop_pct, (len(qidx), 1))  # tail: non-candidates in popularity order, always below the candidates (scores here are offset by +1e6)
        o = 0
        for r, c in enumerate(cands):
            out[r, c] = 1e6 + pred[o:o + len(c)]
            o += len(c)
        return out


def model_dir(cache, fold, level):
    return Path(cache) / "models" / f"{fold}_{level}"


def make_models(names, ctx, cache):
    """Scorers by name: item2vec, svd, item2vec_dot, svd_dot, attr_prior, logreg_ranker, lgbm_ranker."""
    out = []
    md = model_dir(cache, ctx.split.fold, ctx.split.level)
    for n in names:
        if n in ("item2vec", "svd", "item2vec_dot", "svd_dot", "attr_prior"):
            out.append(SingleScorer(n, ctx))
        elif n == "logreg_ranker":
            p = md / "logreg.json"
            if not p.exists():
                raise SystemExit(f"{p} missing: run train_ranker.py first")
            out.append(TwoStageScorer(n, ctx, LogReg.load(p)))
        elif n == "lgbm_ranker":
            p = md / "lgbm.txt"
            if not p.exists():
                raise SystemExit(f"{p} missing: run train_ranker.py (with lightgbm) first")
            out.append(TwoStageScorer(n, ctx, LGBMPredictor(p)))
        else:
            raise SystemExit(f"unknown model {n!r}")
    return out
