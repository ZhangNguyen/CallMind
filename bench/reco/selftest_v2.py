"""Self-test of the v2 blend (blend.py), the export (export_v2.py) and the SQL generator (seed/outfit_v2_sql.mjs) on a SYNTHETIC world built on the REAL shop catalogue (L2).
numpy only. Usage: python -B -I bench/reco/selftest_v2.py
Synthetic part: random pops, planted cluster signal (code % 4) in the embeddings/positives, a logistic ranker trained on the synthetic valid split, two folds (S, W).
Real part: the shop catalogue, shop.py production scorer, pool.json / judgments.json (human check). NOT covered: real-data metrics, LightGBM (the blend only calls predictor.predict), the TypeScript runtime (worker/test/outfit.test.ts)."""
import contextlib, hashlib, io, json, shutil, sqlite3, subprocess, sys, tempfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import numpy as np
import common as C
import embeddings as Em
import features as Fe
import models as Mo
import train_ranker as Tr
import baselines as B
import run_models as Rm
import blend as Bl
import export_v2 as Ex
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
    import csv
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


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


# 1. pure helpers ----------------------------------------------------------------------------------------------------------------------
x = np.array([[1.0, 2.0, 3.0, 100.0], [5.0, 5.0, 5.0, 5.0]])
ok = np.array([[True, True, True, False], [True, True, True, True]])
z = Bl.zmask(x, ok)
check("zmask: mean 0 / population std 1 over the masked entries, 0 outside, 0 for a constant row", abs(z[0, :3].mean()) < 1e-12 and abs(np.sqrt((z[0, :3] ** 2).mean()) - 1) < 1e-12 and z[0, 3] == 0 and (z[1] == 0).all())
check("blend_z formula", np.isclose(Bl.blend_z(1.0, 2.0, 3.0, 0.25, 0.5), 0.25 * 1 + 0.75 * 2 - 0.5 * 3))
pts = {(0, 0): (0.1, 0.9), (1, 0): (0.5, 0.5), (2, 0): (0.4, 0.4), (3, 0): (0.5, 0.9), (4, 0): (0.2, 0.95)}
check("pareto front keeps only non-dominated points, sorted by x", Bl.pareto(pts) == [(3, 0), (4, 0)], str(Bl.pareto(pts)))
# selection: constraint, LOBO
cfgs = [(0.0, 0.0), (0.5, 0.0), (1.0, 0.0)]
ev = [1, 2, 3, 4]
nd = {cfgs[0]: {1: .9, 2: .9, 3: .9, 4: .9}, cfgs[1]: {1: .8, 2: .8, 3: .8, 4: .8}, cfgs[2]: {1: .3, 2: .3, 3: .3, 4: .3}}
p1 = {c: {b: 1.0 for b in [1, 2, 3, 4, 5]} for c in cfgs}
sel = Bl.select_config(cfgs, {cfgs[0]: .04, cfgs[1]: .5, cfgs[2]: .6}, 0.49, nd, p1, ev)
check("selection: the best human config is skipped when its valid HitRate@3 is below the popularity baseline", sel["chosen"] == cfgs[1] and sel["feasible"] == cfgs[1:] and sel["constraint_met"], str(sel["chosen"]))
check("LOBO picks per held-out base and scores the held-out base only", all(v == .8 for v in sel["lobo_nd"].values()) and set(sel["lobo_nd"]) == set(ev) and set(sel["lobo_p1"]) == {1, 2, 3, 4, 5})
sel2 = Bl.select_config(cfgs, {cfgs[0]: .04, cfgs[1]: .05, cfgs[2]: .06}, 0.49, nd, p1, ev)
check("no config meets the constraint: best valid HitRate@3 is used and flagged", sel2["chosen"] == cfgs[2] and not sel2["constraint_met"])
nd_t = {cfgs[0]: {1: .5, 2: .5, 3: .5, 4: .5}, cfgs[1]: {1: .5, 2: .5, 3: .5, 4: .5}, cfgs[2]: {1: .1, 2: .1, 3: .1, 4: .1}}
check("selection ties: higher valid HitRate@3 wins", Bl.select_config(cfgs, {cfgs[0]: .5, cfgs[1]: .6, cfgs[2]: .1}, 0.0, nd_t, p1, ev)["chosen"] == cfgs[1])

# 2. synthetic L2 world on the real shop -----------------------------------------------------------------------------------------------
shop = S.load_shop(C.repo_root())
codes = np.array(sorted(shop), dtype=np.int64)
core = np.array([c for c in codes if shop[int(c)]["role"] in C.CORE_ROLES], dtype=np.int64)
tmp = tempfile.TemporaryDirectory()
cache = Path(tmp.name) / "reco"
rng = np.random.default_rng(11)
cache.mkdir(parents=True)
wcsv(cache / "attrs.csv", ["pc", "ptype", "colour", "garment", "section", "role", "gender", "l1", "in_shop"],
     [[int(p), f"{shop[int(p)]['role']}{int(p) % 3}", f"c{int(p) % 4}", f"g{shop[int(p)]['role']}", "s", shop[int(p)]["role"], shop[int(p)]["gender"], 1, 1] for p in codes])
pop = {int(p): int(rng.integers(0, 60)) for p in core}
cl = lambda p: int(p) % 4


def emb(r):
    E = np.zeros((len(codes), 8), dtype=np.float32)
    for i, p in enumerate(codes):
        E[i, cl(p)] = 1.0
    return E + 0.05 * r.standard_normal(E.shape).astype(np.float32)


def write_split(fold, split, seed):
    r = np.random.default_rng(seed)
    d = cache / fold
    d.mkdir(exist_ok=True)
    pre = d / f"{split}_"
    for kind in ("item2vec", "svd"):
        E = emb(r)
        np.save(f"{pre}emb_{kind}.npy", E)
        np.save(f"{pre}emb_{kind}_ctx.npy", E)  # same cluster => big dot product
        Em.write_ids(f"{pre}emb_{kind}.ids.csv", codes, np.zeros(len(codes)))
    wcsv(f"{pre}prior_type.csv", ["a", "b", "n"], [["top0", "bottom1", 5], ["bottom1", "top0", 4]])
    wcsv(f"{pre}prior_colour.csv", ["a", "b", "n"], [["c0", "c0", 5], ["c1", "c1", 3]])
    qs, pos, lift = [], [], []
    bases = r.choice([int(p) for p in core], size=160, replace=True)
    for i, b in enumerate(bases):
        role, gender = shop[b]["role"], shop[b]["gender"]
        pool = [int(p) for p in core if shop[int(p)]["role"] in CFG["partner_roles"][role] and shop[int(p)]["gender"] == gender]
        same = [p for p in pool if cl(p) == cl(b)] or pool
        ps = [int(p) for p in r.choice(same, size=min(2, len(same)), replace=False)]
        qs.append([i, f"cust{seed}-{i}", "2020-07-01", b, role, gender, len(ps), int(r.integers(0, 20)), 0])
        pos += [[i, p] for p in ps]
        lift += [[b, ps[0], 5, round(float(r.uniform(0.5, 20)), 4)]]
    pre2 = d / f"L2_{split}_"
    wcsv(f"{pre2}queries.csv", ["qid", "customer_id", "d", "base", "brole", "bgender", "n_pos", "base_train_n", "base_cobuy_n"], qs)
    wcsv(f"{pre2}positives.csv", ["qid", "pc"], pos)
    wcsv(f"{pre2}items.csv", ["pc", "role", "gender", "pop", "colour"], [[int(p), shop[int(p)]["role"], shop[int(p)]["gender"], pop[int(p)], f"c{int(p) % 4}"] for p in core])
    wcsv(f"{pre2}lift.csv", ["x", "y", "n", "lift"], sorted({(a, b_): [a, b_, n, v] for a, b_, n, v in lift}.values()))


for fold in ("S", "W"):
    for split, seed in (("valid", 1), ("test", 2)):
        write_split(fold, split, seed + (10 if fold == "W" else 0))
    man = {"files": {p.name: {"sha256": C.sha256_file(p)} for p in sorted((cache / fold).glob("L2_*.csv"))}, "splits": {"L2_test": {"features_before": "2020-06-24"}}, "dates": {"test": ["2020-06-24", "2020-09-22"]}}
    (cache / fold / "manifest.json").write_text(json.dumps(man), encoding="utf-8")
    spv = C.load_split(cache, fold, "L2", "valid", CFG)
    ctxv = Fe.FeatureContext(spv, Fe.Artifacts(cache, fold, "valid", CFG), CFG, shop)
    ds = Tr.build_dataset(ctxv, {int(r_["qid"]): r_["customer_id"] for r_ in C.read_rows(cache / fold / "L2_valid_queries.csv")})
    has = np.add.reduceat(ds["y"], np.concatenate([[0], np.cumsum(ds["sizes"])[:-1]])) > 0
    tr = Tr.subset(ds, has)
    md = Mo.model_dir(cache, fold, "L2")
    md.mkdir(parents=True)
    Mo.LogReg(1.0, 30, ctxv.names).fit(tr["X"], tr["y"]).save(md / "logreg.json")
check("synthetic L2 world, manifests and ranker models written", (Mo.model_dir(cache, "S", "L2") / "logreg.json").exists() and (cache / "W" / "manifest.json").exists())

spt = C.load_split(cache, "S", "L2", "test", CFG)
ctxt = Fe.FeatureContext(spt, Fe.Artifacts(cache, "S", "test", CFG), CFG, shop)
pred = Bl.make_predictor(cache, "S", "logreg")
inp = Bl.BlendInputs(ctxt, pred, chunk=37)  # odd chunk size on purpose
inp2 = Bl.BlendInputs(ctxt, pred, chunk=128)
check("BlendInputs is chunk-size independent and covers every query", all(np.allclose(inp.data[k][f], inp2.data[k][f]) for k in inp.data for f in ("zr", "zp", "zpop")) and (inp.rowof >= 0).all())

# 3. the blend reproduces its components -----------------------------------------------------------------------------------------------------
ref = {n: C.evaluate(spt, sc, chunk=128)["subsets"]["all"]["metrics"] for n, sc in (("production", B.ProductionScorer(C.repo_root(), CFG["partner_roles"])), ("popularity", B.PopularityScorer()))}
v1 = C.evaluate(spt, Bl.BlendScorer(inp, 0.0, 0.0, "x"), chunk=128)["subsets"]["all"]["metrics"]
check("alpha=0, lambda=0 IS v1: identical HitRate@3 / NDCG@10 / MRR to the production scorer", all(v1[k]["mean"] == ref["production"][k]["mean"] for k in ("hit@3", "hit@10", "ndcg@10", "mrr")), f"HR@3 {v1['hit@3']['mean']:.4f} vs {ref['production']['hit@3']['mean']:.4f}")
g = spt.groups[0]
qi = g.qidx[:5]
T = ctxt.tensor(g, qi)
raw = np.asarray(pred.predict(np.ascontiguousarray(T.reshape(T.shape[0], -1).T)), dtype=float).reshape(len(qi), g.nc)
okm = T[ctxt.fidx["rule_dropped"]] == 0
man_s = 0.3 * Bl.zmask(raw, okm) + 0.7 * Bl.zmask(T[ctxt.fidx["production_score"]], okm) - 0.2 * Bl.zmask(T[ctxt.fidx["log_pop"]], okm)
got = Bl.BlendScorer(inp, 0.3, 0.2).score(spt, g, qi)
check("blend score == alpha*z(ranker) + (1-alpha)*z(production) - lambda*z(log1p pop) computed by hand; dropped pairs rank last", np.allclose(got[okm], man_s[okm]) and (got[~okm] < -1e8).all())
ranked_r = np.argsort(-np.where(okm, raw, -1e9), axis=1, kind="stable")
check("alpha=1, lambda=0 orders exactly like the ranker", (np.argsort(-Bl.BlendScorer(inp, 1.0, 0.0).score(spt, g, qi), axis=1, kind="stable") == ranked_r).all())
h0 = Bl.quick(spt, Bl.BlendScorer(inp, 0.5, 0.0), CFG)
h5 = Bl.quick(spt, Bl.BlendScorer(inp, 0.5, 0.5), CFG)
check("the popularity penalty lowers the mean popularity percentile of the top-10", h5["pop_pct"] < h0["pop_pct"], f"{h0['pop_pct']:.3f} -> {h5['pop_pct']:.3f}")
check("quick() agrees with common.evaluate (HitRate@3, coverage)", abs(h0["hit3"][0] - C.evaluate(spt, Bl.BlendScorer(inp, 0.5, 0.0), chunk=128)["subsets"]["all"]["metrics"]["hit@3"]["mean"]) < 1e-12 and 0 < h0["coverage"] <= 1)

# 4. human inputs agree with run_models.py --human -------------------------------------------------------------------------------------------------
H = Bl.human_inputs(cache, CFG, ctxt, pred, shop)
buf = io.StringIO()
with contextlib.redirect_stdout(buf):
    Rm.human(cache, CFG, "S", ["logreg_ranker"])
hj = json.loads((cache / "human" / "human_check.json").read_text())["models"]
nd_p, p1_p = Bl.human_for(H, raw="production")
nd_r, p1_r = Bl.human_for(H, raw="ranker")
check("human check: production and ranker rows equal run_models.py --human (same bases, same metric)", len(nd_p) >= 10 and abs(np.mean(list(nd_p.values())) - hj["production"]["ndcg3_mean"]) < 1e-9 and abs(np.mean(list(nd_r.values())) - hj["logreg_ranker"]["ndcg3_mean"]) < 1e-9 and abs(np.mean(list(p1_r.values())) - hj["logreg_ranker"]["p_at_1"]) < 1e-9, f"{len(nd_p)} bases")
nd00, _ = Bl.human_for(H, 0.0, 0.0)
check("human: alpha=0, lambda=0 equals v1 (production) per base", all(abs(nd00[b] - nd_p[b]) < 1e-12 for b in nd_p))

# 5. blend.py end to end ---------------------------------------------------------------------------------------------------------------------------
out = run(Bl, ["--cache", str(cache), "--folds", "S,W"])
rd = cache / "results"
rs = {f: json.loads((rd / f"v2_blend_{f}_L2.json").read_text()) for f in ("S", "W")}
check("blend.py writes v2_blend_<fold>_L2.json in the baseline result format (test split, model name, config)", all(r["model"] == "v2_blend" and r["split"] == "test" and r["level"] == "L2" and "alpha" in r and "subsets" in r and "health" in r and "latency_ms_per_query" in r for r in rs.values()))
choice = json.loads((cache / "v2_blend_choice.json").read_text())
grid = json.loads((cache / "v2_blend_grid.json").read_text())
check("grid has 11 x 5 configs; chosen config is on the grid and (when the constraint is met) feasible", len(grid["grid"]) == 55 and any(r["alpha"] == choice["alpha"] and r["lambda"] == choice["lambda"] and (r["feasible"] or not choice["constraint_met"]) for r in grid["grid"]), f"chosen {choice['alpha']}/{choice['lambda']} constraint_met {choice['constraint_met']}")
md = (cache / "v2_blend.md").read_text(encoding="utf-8")
print("\n".join(md.splitlines()[:28]))
check("v2_blend.md has the v1-vs-v2 tables, human table, Pareto table", all(s in md for s in ("v1 production", "v2 blend", "HitRate@3", "coverage@10", "Human labels", "Pareto front", "LOBO")))
import report
rep = run(report, ["--cache", str(cache), "--health"])
check("report.py shows the v2_blend row", "| v2_blend |" in rep)

# 6. export_v2 ---------------------------------------------------------------------------------------------------------------------------------------
outp = Path(tmp.name) / "outfit_v2.json"
run(Ex, ["--cache", str(cache), "--out", str(outp)])
d = json.loads(outp.read_text())
want = {(a, b) for a in map(int, core) for b in map(int, core) if a != b and S.pair_rule(shop[a], shop[b], CFG["partner_roles"]) is not None}
have = {(int(a), p) for a, lst in d["pairs"].items() for p, _ in lst}
check("export: exactly the pairs that pass the production hard rules (outfit_pairs set)", have == want and len(have) > 1000, f"{len(have)} pairs")
check("export: alpha/lambda from the blend choice, popularity = round(log1p(pool pop), 3), 3-decimal rankers", d["alpha"] == choice["alpha"] and d["lambda"] == choice["lambda"] and d["pop"][str(int(core[0]))] == round(np.log1p(pop[int(core[0])]), 3)
      and all(abs(r - round(r, 3)) < 1e-12 for lst in d["pairs"].values() for _, r in lst) and d["features_before"] == "2020-06-24")
b0 = int(spt.q["base"][0])
gg = [gr for gr in spt.groups if gr.key == (shop[b0]["role"], shop[b0]["gender"])][0]
T0 = ctxt.tensor_bases(gg, [b0], [dict(zip(spt.q["base"].tolist(), spt.q["base_train_n"].tolist()))[b0]])
r0 = pred.predict(np.ascontiguousarray(T0[:, 0, :].T))
ex = {p: r for p, r in d["pairs"][str(b0)]}
check("export: a base's ranker scores equal the predictor on the same features", all(abs(ex[int(gg.cand_pc[j])] - round(float(r0[j]), 3)) < 1e-12 for j in np.nonzero(T0[ctxt.fidx["rule_dropped"], 0] == 0)[0]))
check("export: bases and candidates share the L2 pool (no 'other' role products)", all(shop[int(a)]["role"] in C.CORE_ROLES for a in d["pairs"]) and set(d["pop"]) == {str(int(p)) for p in core})

# 7. SQL generator (node + sqlite) -------------------------------------------------------------------------------------------------------------------------
node = shutil.which("node")
if node:
    sqlp, prm = Path(tmp.name) / "m.sql", Path(tmp.name) / "p.ts"
    r_ = subprocess.run([node, str(C.repo_root() / "seed" / "outfit_v2_sql.mjs"), "--in", str(outp), "--out", str(sqlp), "--params", str(prm)], capture_output=True, text=True)
    check("node generator runs", r_.returncode == 0, (r_.stdout + r_.stderr).strip()[:150])
    db = sqlite3.connect(":memory:")
    db.executescript("CREATE TABLE products (id INTEGER PRIMARY KEY); CREATE TABLE outfit_pairs (product_id INTEGER, partner_id INTEGER, rule_score REAL, cobuy_lift REAL, PRIMARY KEY (product_id, partner_id));")
    db.executemany("INSERT INTO products (id) VALUES (?)", [(int(p),) for p in core])
    db.executemany("INSERT INTO outfit_pairs (product_id, partner_id, rule_score) VALUES (?, ?, 0.5)", sorted(want))
    db.executescript(sqlp.read_text(encoding="utf-8"))
    n_set = db.execute("SELECT COUNT(*) FROM outfit_pairs WHERE ranker IS NOT NULL").fetchone()[0]
    bad = [(a, p) for a, lst in d["pairs"].items() for p, r in lst if db.execute("SELECT ranker FROM outfit_pairs WHERE product_id=? AND partner_id=?", (int(a), p)).fetchone()[0] != r]
    pops = {i: v for i, v in db.execute("SELECT id, pop FROM products")}
    check("migration SQL loads every ranker and pop value exactly (UPDATE ... FROM VALUES), statements <= 100 rows", n_set == len(want) and not bad and all(pops[int(k)] == v for k, v in d["pop"].items())
          and max(s.count("), (") + 1 for s in sqlp.read_text().splitlines() if "VALUES" in s) <= 100, f"{n_set} pairs set")
    check("params file carries the chosen alpha / lambda", f"alpha: {d['alpha']}, lambda: {d['lambda']}" in prm.read_text())
    r2 = subprocess.run([node, str(C.repo_root() / "seed" / "outfit_v2_sql.mjs"), "--in", str(Path(tmp.name) / "nope.json"), "--out", str(Path(tmp.name) / "ph.sql"), "--params", str(Path(tmp.name) / "ph.ts")], capture_output=True, text=True)
    ph = (Path(tmp.name) / "ph.sql").read_text()
    check("without the json the generator writes a columns-only placeholder", "ADD COLUMN ranker" in ph and "ADD COLUMN pop" in ph and "UPDATE" not in ph and not (Path(tmp.name) / "ph.ts").exists())
else:
    print("SKIPPED node generator checks (node not found)")
print(f"\nALL {OK} CHECKS PASSED")
