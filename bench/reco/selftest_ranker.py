"""Self-test of the two-stage recommender on SYNTHETIC data. numpy only (+ pandas not needed). Usage: python -B -I bench/reco/selftest_ranker.py
Covers: basket extraction / capping, co-occurrence, PPMI, SVD, cold-start back-off (+ coverage), the artefact -> feature plumbing, leakage by construction
(items first seen after the cutoff have no trained vector), stage-1 union / cap / recall, dataset builder, numpy logistic regression, the two-stage scorer through
common.evaluate, the production feature against baselines.ProductionScorer on the real shop data, the human-check metric. gensim / lightgbm are used when installed, else stubbed.
NOT covered (needs DuckDB / real data): the SQL in embeddings.py main(), real-data runtimes and metrics."""
import copy, csv, math, sys, tempfile, zlib
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import numpy as np
import common as C
import embeddings as Em
import features as Fe
import candidates as Cand
import models as Mo
import train_ranker as Tr
import run_models as Rm
import baselines as B
import shop as S

CFG = C.load_config()
OK = 0


def check(name, cond, detail=""):
    global OK
    if not cond:
        raise AssertionError(f"FAIL {name} {detail}")
    OK += 1
    print(f"PASS {name} {detail}")


def wcsv(path, header, rows):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


# 1. pure embedding functions --------------------------------------------------------------------------------------------------------
c = np.array([1, 1, 1, 2, 3, 3, 4]); d = np.array([5, 5, 5, 5, 6, 6, 6]); pc = np.array([10, 11, 12, 10, 11, 13, 14])
flat, off = Em.baskets_from_rows(c, d, pc, 2)
check("baskets_from_rows keeps baskets >= 2 items", flat.tolist() == [10, 11, 12, 11, 13] and off.tolist() == [0, 3, 5], f"{flat.tolist()} {off.tolist()}")
f2, o2, nc_ = Em.cap_baskets(flat, off, 2, 7)
check("cap_baskets caps long baskets, keeps others, is seeded", nc_ == 1 and np.diff(o2).tolist() == [2, 2] and f2[2:].tolist() == [11, 13] and Em.cap_baskets(flat, off, 2, 7)[0].tolist() == f2.tolist() and set(f2[:2]) <= {10, 11, 12})
vocab, fi = Em.index_vocab(flat)
i, j, cc = Em.cooccurrence(fi, off, len(vocab))
M = np.zeros((len(vocab), len(vocab)))
M[i, j] = cc
brute = np.zeros_like(M)
for a_, b_ in zip(off[:-1], off[1:]):
    for x in fi[a_:b_]:
        for y in fi[a_:b_]:
            if x != y:
                brute[x, y] += 1
check("co-occurrence equals brute force, symmetric, no diagonal", np.array_equal(M, brute) and np.array_equal(M, M.T) and np.diag(M).sum() == 0)
pi, pj, pv = Em.ppmi(i, j, cc, len(vocab), 0.75)
check("PPMI is positive", (pv > 0).all() or len(pv) == 0)
corp = Em.BasketCorpus(np.array([str(v) for v in flat], dtype=object), off, 3)
p1, p2 = list(corp), list(corp)
check("corpus: baskets keep their item sets, shuffled differently per pass, reproducible per seed",
      [sorted(x) for x in p1] == [sorted(x) for x in p2] == [sorted(map(str, flat[a_:b_])) for a_, b_ in zip(off[:-1], off[1:])] and list(Em.BasketCorpus(np.array([str(v) for v in flat], dtype=object), off, 3))[0] == p1[0])

# 2. synthetic world: 40 tops, 40 bottoms, 4 clusters; top of cluster k is bought with a bottom of cluster k (p = 0.85) ----------------------------------------
rng = np.random.default_rng(5)
TOPS, BOTS = np.arange(1, 41), np.arange(101, 141)
LATE_TOP, VALID_ONLY_BOT = 40, 140  # top 40 appears only from day 350 (test period); bottom 140 only in the valid period (300..349)
DAYS = {"train": (0, 300), "valid": (300, 350), "test": (350, 400)}
rows, cust = [], 0
def basket(day):
    global cust
    k = int(rng.integers(0, 4))
    t = int(rng.choice([x for x in TOPS if x % 4 == k]))
    bs = [x for x in BOTS if (x % 4 == k if rng.random() < 0.85 else True)]
    b = int(rng.choice(bs))
    return t, b
for period, (a_, b_) in DAYS.items():
    for day in range(a_, b_):
        for _ in range(20 if period == "train" else 30):
            t, b = basket(day)
            if t == LATE_TOP and day < 350:
                continue
            if b == VALID_ONLY_BOT and not (300 <= day < 350):
                continue
            cust += 1
            rows += [(cust, day, t), (cust, day, b)]
rows = np.array(sorted(rows), dtype=np.int64)
ptype_of = lambda p: (f"T{p % 4}" if p < 100 else f"B{p % 4}")
colour_of = lambda p: f"c{p % 3}"
ALL_PC = np.concatenate([TOPS, BOTS])
PT = np.array([ptype_of(int(p)) for p in ALL_PC], dtype=object)
CO = np.array([colour_of(int(p)) for p in ALL_PC], dtype=object)


def artefacts(cut):
    m = rows[:, 1] < cut
    fl, of = Em.baskets_from_rows(rows[m, 0], rows[m, 1], rows[m, 2], 2)
    voc, fx = Em.index_vocab(fl)
    ii, jj, cc_ = Em.cooccurrence(fx, of, len(voc))
    a_, b_, v_ = Em.ppmi(ii, jj, cc_, len(voc), 0.75)
    svd = Em.svd_embed(a_, b_, v_, len(voc), 16, 1)
    if "gensim" in sys.modules or _has("gensim"):
        p = dict(CFG["models"]["item2vec"]); p.update(vector_size=16, epochs=20, workers=1)
        i2v = Em.train_item2vec(fx, of, voc, p, 1)
    else:
        i2v = Em.svd_embed(a_, b_, v_, len(voc), 16, 2)  # stand-in when gensim is missing
    return fl, of, voc, fx, svd, i2v


def _has(mod):
    try:
        __import__(mod)
        return True
    except ImportError:
        return False


print("gensim installed:", _has("gensim"), "| scipy installed:", _has("scipy"), "| lightgbm installed:", _has("lightgbm"))
tmp = tempfile.TemporaryDirectory()
cache = Path(tmp.name)
(cache / "S").mkdir()
wcsv(cache / "attrs.csv", ["pc", "ptype", "colour", "garment", "section", "role", "gender", "l1", "in_shop"],
     [[int(p), PT[k], CO[k], f"G{PT[k]}", "sec", "top" if p < 100 else "bottom", "women", 1, 0] for k, p in enumerate(ALL_PC)])
cov = {}
for sname, cut in (("valid", 300), ("test", 350)):
    fl, of, voc, fx, svd, i2v = artefacts(cut)
    pre = cache / "S" / f"{sname}_"
    for kind, (V, Vc) in (("item2vec", i2v), ("svd", svd)):
        Mx, src = Em.backoff_fill(ALL_PC, PT, CO, voc, V)
        np.save(f"{pre}emb_{kind}.npy", Mx)
        np.save(f"{pre}emb_{kind}_ctx.npy", Em.backoff_fill(ALL_PC, PT, CO, voc, Vc)[0])
        Em.write_ids(f"{pre}emb_{kind}.ids.csv", ALL_PC, src)
        cov[(sname, kind)] = (src, Em.coverage(src))
    m = rows[:, 1] < cut
    # attribute priors from the pre-cutoff baskets: complementary pairs (top x bottom), both directions
    tcount, ccount = {}, {}
    byb = {}
    for cu, dd, p in rows[m]:
        byb.setdefault((cu, dd), []).append(int(p))
    for ps in byb.values():
        t = [p for p in ps if p < 100]; b = [p for p in ps if p >= 100]
        for x in t:
            for y in b:
                for (u, v_) in ((x, y), (y, x)):
                    tcount[(ptype_of(u), ptype_of(v_))] = tcount.get((ptype_of(u), ptype_of(v_)), 0) + 1
                    ccount[(colour_of(u), colour_of(v_))] = ccount.get((colour_of(u), colour_of(v_)), 0) + 1
    wcsv(f"{pre}prior_type.csv", ["a", "b", "n"], [[a_, b_, n] for (a_, b_), n in sorted(tcount.items())])
    wcsv(f"{pre}prior_colour.csv", ["a", "b", "n"], [[a_, b_, n] for (a_, b_), n in sorted(ccount.items())])
    # price: bottoms are pricier than tops
    wcsv(f"{pre}price.csv", ["pc", "price", "n"], [[int(p), 0.02 + (0.03 if p >= 100 else 0.0), 10] for p in ALL_PC])
    # queries of the period that follows the cutoff
    lo, hi = DAYS[sname]
    qs, pos_rows = [], []
    N = int(len(byb))
    na = {}
    for ps in byb.values():
        for p in ps:
            na[p] = na.get(p, 0) + 1
    pair = {}
    for ps in byb.values():
        for x in ps:
            for y in ps:
                if (x < 100) != (y < 100):
                    pair[(x, y)] = pair.get((x, y), 0) + 1
    qrows = {}
    for cu, dd, p in rows[(rows[:, 1] >= lo) & (rows[:, 1] < hi)]:
        qrows.setdefault((cu, dd), []).append(int(p))
    qid = 0
    lift_rows = []
    for (cu, dd), ps in sorted(qrows.items()):
        for base in ps:
            partners = [p for p in ps if (p < 100) != (base < 100)]
            qs.append([qid, f"cust{cu}", dd, base, "top" if base < 100 else "bottom", "women", len(partners), na.get(base, 0), 0])
            pos_rows += [[qid, p] for p in partners]
            qid += 1
    for (x, y), n in sorted(pair.items()):
        if n >= 3:
            lift_rows.append([x, y, n, round(n * N / (na[x] * na[y]), 4)])
    wp = lambda name, hdr, r: wcsv(cache / "S" / f"L1_{sname}_{name}.csv", hdr, r)
    wp("queries", ["qid", "customer_id", "d", "base", "brole", "bgender", "n_pos", "base_train_n", "base_cobuy_n"], qs)
    wp("positives", ["qid", "pc"], pos_rows)
    wmask = (rows[:, 1] >= cut - 28) & (rows[:, 1] < cut)
    popc = {int(p): 0 for p in ALL_PC}
    for p in rows[wmask][:, 2]:
        popc[int(p)] += 1
    wp("items", ["pc", "role", "gender", "pop", "colour"], [[int(p), "top" if p < 100 else "bottom", "women", popc[int(p)], colour_of(int(p))] for p in ALL_PC])
    wp("lift", ["x", "y", "n", "lift"], lift_rows)
check("synthetic world written", (cache / "S" / "L1_test_queries.csv").exists())

# 3. cold start / leakage by construction ----------------------------------------------------------------------------------------------
k_late, k_vonly = int(np.searchsorted(ALL_PC, LATE_TOP)), int(np.searchsorted(ALL_PC, VALID_ONLY_BOT))
sv, st_ = cov[("valid", "svd")][0], cov[("test", "svd")][0]
check("item first seen in the test period has NO trained vector in the valid or the test artefacts", sv[k_late] != 0 and st_[k_late] != 0, f"src valid {sv[k_late]} test {st_[k_late]}")
check("item seen only in the valid period: no trained vector at the valid cutoff, trained at the test cutoff", sv[k_vonly] != 0 and st_[k_vonly] == 0, f"src valid {sv[k_vonly]} test {st_[k_vonly]}")
check("back-off prefers product_type x colour (src 1) when such a group has trained items", sv[k_late] == 1, f"src {sv[k_late]}")
cv_ = cov[("valid", "svd")][1]
check("coverage stats add up", cv_["trained"] + cv_["ptype_x_colour"] + cv_["ptype"] + cv_["global"] == cv_["products"] == 80, str({k: v for k, v in cv_.items() if not k.endswith("share")}))
Mv = np.load(cache / "S" / "valid_emb_svd.npy")
Mg, sg = Em.backoff_fill(np.array([1, 2, 3]), np.array(["a", "a", "z"], dtype=object), np.array(["r", "q", "r"], dtype=object), np.array([1]), np.array([[1.0, 0.0]], dtype=np.float32))
check("back-off levels: same type x colour only for 1; ptype for 2? (type a has trained item 1) / global for unknown type",
      sg.tolist() == [0, 2, 3] and np.allclose(Mg[1], Mg[0]) and np.allclose(Mg[2], [1.0, 0.0]), str(sg.tolist()))

# 4. features / stage 1 -----------------------------------------------------------------------------------------------------------------
def load(sname, cfg=CFG):
    sp = C.load_split(cache, "S", "L1", sname, cfg)
    return sp, Fe.FeatureContext(sp, Fe.Artifacts(cache, "S", sname, cfg), cfg)
spv, cv = load("valid")
spt, ct = load("test")
g = spt.groups[0]
qi = g.qidx[:64]
T = ct.tensor(g, qi)
F = ct.fidx
check("tensor shape (F, queries, candidates)", T.shape == (len(Fe.FEATURES["L1"]), 64, g.nc), str(T.shape))
check("cosines in [-1, 1]; priors are probabilities", np.abs(T[F["cos_svd"]]).max() <= 1 + 1e-4 and np.abs(T[F["cos_item2vec"]]).max() <= 1 + 1e-4 and T[F["prior_type"]].min() > 0 and T[F["prior_type"]].max() < 1)
art_t = ct.art
check("prior rows sum to 1", np.allclose(art_t.prior_type.sum(axis=1), 1) and np.allclose(art_t.prior_colour.sum(axis=1), 1))
b0 = int(spt.q["base"][qi[0]])
j_same = [j for j, p in enumerate(g.cand_pc) if p % 4 == b0 % 4]
j_other = [j for j, p in enumerate(g.cand_pc) if p % 4 != b0 % 4]
check("planted signal: same-cluster candidates have higher prior, svd cosine and item2vec cosine than other clusters (mean)",
      all(T[F[f]][0, j_same].mean() > T[F[f]][0, j_other].mean() for f in ("prior_type", "dot_svd", "dot_item2vec")), f"prior {T[F['prior_type']][0, j_same].mean():.3f} vs {T[F['prior_type']][0, j_other].mean():.3f}; svd dot {T[F['dot_svd']][0, j_same].mean():.2f} vs {T[F['dot_svd']][0, j_other].mean():.2f}")
check("price ratio feature: bottoms are pricier than tops -> positive log ratio for a top base", T[F["log_price_ratio"]][0].min() > 0 if b0 < 100 else T[F["log_price_ratio"]][0].max() < 0)
ys, ns, vs = ct.lift_rows(g, b0)
check("lift features match the lift file", (T[F["has_lift"]][0] > 0).sum() == len(ys) and np.allclose(np.exp(T[F["log_lift"]][0, ys]), vs, rtol=1e-4), f"{len(ys)} lifted candidates")
check("tensor of a chunk equals the tensor of its single queries (no cross-query leakage in the batching)", np.allclose(ct.tensor_bases(g, [spt.q["base"][qi[3]]], [spt.q["base_train_n"][qi[3]]])[:, 0], T[:, 3], atol=1e-6, equal_nan=True))
# stage 1
cands, ranked = Cand.select(ct, T, g)
cap = CFG["models"]["stage1"]["cap"]
check("stage 1: sorted, unique, within pool, <= cap", all(len(set(c_.tolist())) == len(c_) <= cap and (np.diff(c_) > 0).all() and c_.max() < g.nc for c_ in cands))
cands2, _ = Cand.select(ct, T, g)
check("stage 1 is deterministic", all(np.array_equal(a_, b_) for a_, b_ in zip(cands, cands2)))
tiny = {"per_source": 3, "cap": 7, "sources": ["popularity", "svd"]}
cs, rk = Cand.select(ct, T, g, tiny)
exp0 = set(np.argsort(-T[F["log_pop"]][0], kind="stable")[:3].tolist()) | set(np.argsort(-T[F["cos_svd"]][0], kind="stable")[:3].tolist())
check("stage 1 union = top-N of every source (cap not binding)", set(cs[0].tolist()) == exp0 and len(cs[0]) <= 7)
cs, _ = Cand.select(ct, T, g, {"per_source": 10, "cap": 7, "sources": ["popularity", "svd"]})
check("stage 1 cap binds and keeps the best-of-each-source first", all(len(x) == 7 for x in cs) and int(np.argmax(T[F["log_pop"]][0])) in cs[0] and int(np.argmax(T[F["cos_svd"]][0])) in cs[0])
rep = Cand.recall_report(ct)
manual = tot = 0
for gg in spt.groups:
    for s0 in range(0, len(gg.qidx), 128):
        q_ = gg.qidx[s0:s0 + 128]
        cc2, _ = Cand.select(ct, ct.tensor(gg, q_), gg)
        for r_, i_ in enumerate(q_):
            p_ = gg.position_of(spt.positives[i_]); p_ = p_[p_ >= 0]
            manual += int(np.isin(p_, cc2[r_]).sum()); tot += int(spt.q["n_pos"][i_])
check("stage-1 recall report matches a manual count", abs(rep["recall_of_all_positives"] - manual / tot) < 1e-12 and 0 < rep["recall_of_all_positives"] <= 1, f"recall {rep['recall_of_all_positives']:.3f}, {rep['candidates_per_query_mean']:.0f} cand/query")
check("stage-1 recall >= any single source (union)", all(rep["recall_of_all_positives"] >= v - 1e-12 for v in rep["per_source_recall_of_all_positives"].values()))

# 5. dataset builder, holdout, logistic regression ----------------------------------------------------------------------------------------
custs = {int(r["qid"]): r["customer_id"] for r in C.read_rows(cache / "S" / "L1_valid_queries.csv")}
ds = Tr.build_dataset(cv, custs)
check("dataset: rows = sum of group sizes; label count = retained positives", len(ds["y"]) == ds["sizes"].sum() == len(ds["X"]) and int(ds["y"].sum()) == ds["positives_retained"], f"{len(ds['y'])} rows, {int(ds['y'].sum())} positives")
hm = Tr.holdout_mask(ds["cust"], 20)
check("holdout is by customer, deterministic and ~20%", np.array_equal(hm, Tr.holdout_mask(ds["cust"], 20)) and 0.1 < hm.mean() < 0.3 and all(len({bool(h) for c_, h in zip(ds["cust"], hm) if c_ == cu}) == 1 for cu in set(ds["cust"][:200])), f"{hm.mean():.2f}")
has_pos = np.add.reduceat(ds["y"], np.concatenate([[0], np.cumsum(ds["sizes"])[:-1]])) > 0
sub = Tr.subset(ds, has_pos & ~hm)
check("subset keeps rows aligned with sizes", len(sub["y"]) == sub["sizes"].sum() and len(sub["X"]) == len(sub["y"]))
Xr = np.random.default_rng(0).standard_normal((3000, 4)); yr = (Xr[:, 0] * 2 - Xr[:, 1] + 0.3 * np.random.default_rng(1).standard_normal(3000) > 1).astype(float)
Xn = Xr.copy(); Xn[::10, 2] = np.nan; Xn[:, 3] = np.nan
lr = Mo.LogReg(1.0, 30).fit(Xn, yr)
sc = lr.predict(Xn)
order = np.argsort(sc); rk_ = np.empty(len(sc)); rk_[order] = np.arange(len(sc))
auc = (rk_[yr == 1].sum() - (yr == 1).sum() * ((yr == 1).sum() - 1) / 2) / ((yr == 1).sum() * (yr == 0).sum())
check("logistic regression: AUC > 0.95 on a linear synthetic task, NaN-safe, loss monotone", auc > 0.95 and np.isfinite(sc).all() and all(b_ <= a_ + 1e-9 for a_, b_ in zip(lr.loss_history, lr.loss_history[1:])), f"AUC {auc:.3f}, {len(lr.loss_history) - 1} iterations")
lr.save(cache / "lr.json")
check("logreg save/load round trip", np.allclose(Mo.LogReg.load(cache / "lr.json").predict(Xn), sc))
check("logreg ignores rows' NaN by imputing the training mean", np.allclose(lr.predict(np.where(np.isnan(Xn), lr.mu, Xn)), sc))

# 6. models through the evaluation engine ---------------------------------------------------------------------------------------------------
tr = Tr.subset(ds, has_pos & ~hm)
lrm = Mo.LogReg(1.0, 30, cv.names).fit(tr["X"], tr["y"])
md = Mo.model_dir(cache, "S", "L1"); md.mkdir(parents=True)
lrm.save(md / "logreg.json")
rs = {}
for sc_ in [B.RandomScorer(1), B.PopularityScorer(), B.LiftScorer(), Mo.SingleScorer("item2vec", ct), Mo.SingleScorer("svd", ct), Mo.SingleScorer("item2vec_dot", ct), Mo.SingleScorer("svd_dot", ct), Mo.SingleScorer("attr_prior", ct)] + Mo.make_models(["logreg_ranker"], ct, cache):
    rs[sc_.name] = C.evaluate(spt, sc_, chunk=128)["subsets"]["all"]["metrics"]
h3 = {k: v["hit@3"]["mean"] for k, v in rs.items()}
print("hit@3:", {k: round(v, 3) for k, v in h3.items()})
check("informed models clearly beat random and popularity (hit@3)", all(h3[m] > 2 * h3["random"] and h3[m] > h3["popularity"] for m in ("svd_dot", "item2vec_dot", "attr_prior", "logreg_ranker")))
check("cosine of the input vectors is ~useless for a purely bipartite complementary world (documents why the dot variants exist)", h3["svd"] < h3["svd_dot"])
check("logistic two-stage ranker is not worse than its best single feature by a big margin", h3["logreg_ranker"] > 0.8 * max(h3["svd_dot"], h3["attr_prior"], h3["lift"]))
a_ = C.evaluate(spt, Mo.make_models(["logreg_ranker"], ct, cache)[0], chunk=128)["subsets"]; b_ = C.evaluate(spt, Mo.make_models(["logreg_ranker"], ct, cache)[0], chunk=64)["subsets"]
check("two-stage scorer deterministic and chunk-size independent", a_ == b_)
cfg_small = copy.deepcopy(CFG); cfg_small["models"]["stage1"].update(per_source=2, cap=4)
spx, cx = load("test", cfg_small)
Sx = Mo.TwoStageScorer("x", cx, lrm).score(spx, spx.groups[0], spx.groups[0].qidx[:5])
check("non-candidates always rank below candidates", all((np.sort(r)[::-1][:4] >= 1e5).all() and (np.sort(r)[::-1][4:] < 2).all() for r in Sx), str([(np.sort(r)[::-1][:6].round(1).tolist()) for r in Sx[:2]]))
# LightGBM (only when installed) or stub
if _has("lightgbm"):
    import lightgbm as lgb
    est = lgb.LGBMRanker(objective="lambdarank", n_estimators=30, learning_rate=0.1, num_leaves=7, min_child_samples=20, verbosity=-1, random_state=1, deterministic=True, force_row_wise=True)
    est.fit(tr["X"], tr["y"], group=tr["sizes"].tolist())
    check("lightgbm ranker trains on the dataset layout", len(est.predict(tr["X"][:10])) == 10)
else:
    class Stub:  # same predict() interface as LGBMPredictor
        def predict(self, X):
            return X[:, cv.fidx["dot_svd"]] + X[:, cv.fidx["prior_type"]]
    st = C.evaluate(spt, Mo.TwoStageScorer("lgbm_stub", ct, Stub()), chunk=128)["subsets"]["all"]["metrics"]
    check("SKIPPED real LightGBM (not installed here); stub predictor runs through the two-stage plumbing", st["hit@3"]["mean"] > 2 * h3["random"], f"stub hit@3 {st['hit@3']['mean']:.3f}")

# 7. production feature == baselines.ProductionScorer on the real shop data (L2) ------------------------------------------------------------------
shop = S.load_shop(C.repo_root())
codes = np.array(sorted(shop), dtype=np.int64)
t2 = Path(tmp.name) / "L2"; (t2 / "S").mkdir(parents=True)
wcsv(t2 / "attrs.csv", ["pc", "ptype", "colour", "garment", "section", "role", "gender", "l1", "in_shop"], [[int(p), shop[int(p)]["role"], "c", "g", "s", "x", "x", 0, 1] for p in codes])
r2 = np.random.default_rng(3)
for sname in ("valid", "test"):
    for kind in ("item2vec", "svd"):
        np.save(t2 / "S" / f"{sname}_emb_{kind}.npy", r2.standard_normal((300, 8)).astype(np.float32))
        np.save(t2 / "S" / f"{sname}_emb_{kind}_ctx.npy", r2.standard_normal((300, 8)).astype(np.float32))
        Em.write_ids(t2 / "S" / f"{sname}_emb_{kind}.ids.csv", codes, np.zeros(300))
    wcsv(t2 / "S" / f"{sname}_prior_type.csv", ["a", "b", "n"], [["top", "bottom", 5]]); wcsv(t2 / "S" / f"{sname}_prior_colour.csv", ["a", "b", "n"], [["c", "c", 5]])
keep = np.array([shop[int(p)]["role"] in C.CORE_ROLES for p in codes])
items = {"pc": codes[keep], "role": np.array([shop[int(p)]["role"] for p in codes[keep]], dtype=object), "gender": np.array([shop[int(p)]["gender"] for p in codes[keep]], dtype=object),
         "pop": r2.integers(0, 20, keep.sum()).astype(float), "colour": np.zeros(keep.sum(), dtype=np.int64)}
tops = [int(p) for p in codes if shop[int(p)]["role"] == "top" and shop[int(p)]["gender"] == "women"][:10]
q = {"qid": np.arange(10), "base": np.array(tops, dtype=np.int64), "brole": np.array(["top"] * 10, dtype=object), "bgender": np.array(["women"] * 10, dtype=object),
     "n_pos": np.ones(10, dtype=np.int64), "base_train_n": np.ones(10, dtype=np.int64), "base_cobuy_n": np.ones(10, dtype=np.int64)}
bots = [int(p) for p in items["pc"] if shop[int(p)]["role"] == "bottom" and shop[int(p)]["gender"] == "women"]
lift = (np.array([tops[0], tops[0], tops[1]]), np.array(bots[:3]), np.array([5.0, 7.0, 4.0]), np.array([3.0, 0.4, 20.0]))
sp2 = C.Split(CFG, "S", "L2", "test", q, [np.array([bots[0]], dtype=np.int64) for _ in range(10)], items, lift)
ctx2 = Fe.FeatureContext(sp2, Fe.Artifacts(t2, "S", "test", CFG), CFG, shop)
g2 = sp2.groups[0]
T2 = ctx2.tensor(g2, np.arange(10))
prod_ref = B.ProductionScorer(C.repo_root(), CFG["partner_roles"]).score(sp2, g2, np.arange(10))
check("production_score feature == baselines.ProductionScorer (rule, harmony, lift blend, pattern-clash -1)", np.allclose(T2[ctx2.fidx["production_score"]], prod_ref, atol=2e-4), f"max abs diff {np.abs(T2[ctx2.fidx['production_score']] - prod_ref).max():.2e}")
check("rule_dropped marks exactly the pairs production ranks last", np.array_equal(T2[ctx2.fidx["rule_dropped"]] > 0, prod_ref == -1))

# 8. human-check metric --------------------------------------------------------------------------------------------------------------------------
nd, p1_ = Rm.human_metrics({10: {1: 2, 2: 0, 3: 1}, 11: {5: 0, 6: 0}}, {10: {1: 0.1, 2: 0.9, 3: 0.5}, 11: {5: 1, 6: 2}})
exp = ((2 ** 1 - 1) / math.log2(3) + (2 ** 2 - 1) / math.log2(4)) / (3 + 1 / math.log2(3))
check("human NDCG@3 by hand; bases without a 'hop' item are excluded from NDCG; P@1", abs(nd[10] - exp) < 1e-12 and 11 not in nd and p1_[10] == 0.0 and p1_[11] == 0.0, f"{nd[10]:.4f}")
nd2, p12 = Rm.human_metrics({10: {1: 2, 2: 0}}, {10: {1: 0.5, 2: 0.5}})
check("human metric ties break by partner code (deterministic)", p12[10] == 1.0 and abs(nd2[10] - 1.0) < 1e-12)
# 9. command-line drivers end to end on the synthetic cache (train_ranker -> candidates -> run_models -> report) ----------------------------------------------
import io, json, contextlib
man = {"files": {p.name: {"sha256": C.sha256_file(p)} for p in sorted((cache / "S").glob("L1_*.csv"))}}
(cache / "S" / "manifest.json").write_text(json.dumps(man), encoding="utf-8")
def run(mod, argv):
    old = sys.argv
    sys.argv = ["x"] + argv
    buf = io.StringIO()
    try:
        with contextlib.redirect_stdout(buf):
            mod.main()
    finally:
        sys.argv = old
    return buf.getvalue()
common = ["--cache", str(cache), "--folds", "S", "--levels", "L1"]
out = run(Tr, common + ["--models", "logreg"])
check("train_ranker CLI (logreg only) writes model, importance and manifest", all((md / f).exists() for f in ("logreg.json", "importance.json", "train_manifest.json")) and "stage-1 recall" in out, out.strip().splitlines()[0][:110])
out = run(Cand, common)
rj = json.loads((cache / "stage1" / "recall_S_L1_test.json").read_text())
check("candidates CLI writes the recall json", rj["recall_of_all_positives"] > 0.99 and (cache / "stage1" / "recall_S_L1_valid.json").exists(), out.strip().splitlines()[-1][:110])
out = run(Rm, common + ["--models", "item2vec,svd,item2vec_dot,svd_dot,attr_prior,logreg_ranker,lgbm_ranker"])
rd = cache / "results"
check("run_models writes baseline-format results (lgbm skipped without a model file)", all((rd / f"{m}_S_L1.json").exists() for m in ("item2vec", "svd", "item2vec_dot", "svd_dot", "attr_prior", "logreg_ranker")) and not (rd / "lgbm_ranker_S_L1.json").exists() and "SKIPPED" in out)
r = json.loads((rd / "logreg_ranker_S_L1.json").read_text())
check("result json has the keys report.py needs", all(k in r for k in ("model", "fold", "level", "split", "n", "subsets", "health", "describe", "latency_ms_per_query")) and r["split"] == "test")
run(__import__("run_baselines"), common + ["--models", "popularity,lift"])
import report
rep = run(report, ["--cache", str(cache), "--health"])
check("report.py prints the new models next to the baselines", "logreg_ranker" in rep and "popularity" in rep and "Stage-1 candidate generation" in rep)

# 10. human check end to end on the shop cache -------------------------------------------------------------------------------------------------------------
(t2 / "S").mkdir(exist_ok=True)
wp2 = lambda name, hdr, rr: wcsv(t2 / "S" / f"L2_test_{name}.csv", hdr, rr)
wp2("queries", ["qid", "customer_id", "d", "base", "brole", "bgender", "n_pos", "base_train_n", "base_cobuy_n"], [[i, f"c{i}", "2020-07-01", tops[i], "top", "women", 1, 3, 0] for i in range(10)])
wp2("positives", ["qid", "pc"], [[i, bots[0]] for i in range(10)])
wp2("items", ["pc", "role", "gender", "pop", "colour"], [[int(p), items["role"][k], items["gender"][k], int(items["pop"][k]), "c"] for k, p in enumerate(items["pc"])])
wp2("lift", ["x", "y", "n", "lift"], [[tops[0], bots[0], 5, 3.0]])
import run_models as Rm2
pool = json.loads((Path(__file__).resolve().parent / "pool.json").read_text(encoding="utf-8"))
buf = io.StringIO()
with contextlib.redirect_stdout(buf):
    Rm2.human(t2, CFG, "S", ["item2vec", "svd_dot", "attr_prior"])
hj = json.loads((t2 / "human" / "human_check.json").read_text())
check("human check runs end to end (models + production/popularity/lift rows), labelled as small-sample", hj["bases"] >= 10 and set(hj["models"]) >= {"item2vec", "svd_dot", "attr_prior", "production", "popularity", "lift"} and "SMALL-SAMPLE" in hj["note"] and "SMALL-SAMPLE" in buf.getvalue(), f"{hj['bases']} bases, {hj['pairs']} pairs")
print(f"\nALL {OK} CHECKS PASSED")
