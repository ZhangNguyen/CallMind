"""Graph outfit recommender, stage 4: item embeddings. Run: $PY bench/graph/embed.py <stage>|all|check
Stages: auc (time-split link AUC, both methods -> auc_report.md), final (choice.json + vectors.json); n2v-train, n2v-all, svd-train, svd-all (weighted DeepWalk skip-gram / PPMI-SVD, 32-d, seed 7). `check` re-runs n2v-train into a temp dir and compares bytes.
Reads .cache/graph/network.json. Writes .cache/graph/emb/ids.json and {n2v,svd}_{train,all}.npy (float32, L2-normalised rows; zero row = no vector);
a stage whose .npy exists is a no-op."""
import json, random, sys, tempfile, time, zlib
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")  # -I ignores PYTHONIOENCODING; Windows console would be cp1252
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import numpy as np

REPO = Path(__file__).resolve().parents[2]
EMB = REPO / ".cache" / "graph" / "emb"
DIM = 32
T0 = time.time()


def log(m):
    print(f"[{time.time() - T0:4.0f}s] {m}", flush=True)


def weighted_walks(adj, walks_per_node=10, length=40, seed=7):
    """Weighted DeepWalk (p = q = 1): next node drawn proportional to edge weight. Isolated node -> walk of length 1."""
    rng = np.random.Generator(np.random.PCG64(seed))
    nodes = sorted(adj)
    nbr = {n: [b for b, _ in adj[n]] for n in nodes}
    cum = {n: np.cumsum([w for _, w in adj[n]]) for n in nodes}
    walks = []
    for _ in range(walks_per_node):
        for n in nodes:
            walk = [n]
            while len(walk) < length and nbr[walk[-1]]:
                c = cum[walk[-1]]
                walk.append(nbr[walk[-1]][min(int(np.searchsorted(c, rng.random() * c[-1], side="right")), len(c) - 1)])
            walks.append(walk)
    return walks


def crc32_hash(s):  # -I ignores PYTHONHASHSEED, so the builtin hash would vary between runs
    return zlib.crc32(s.encode()) & 0xFFFFFFFF


def train_skipgram(walks, dim=DIM, window=5, seed=7, epochs=5):
    from gensim.models import Word2Vec
    m = Word2Vec([[str(n) for n in w] for w in walks], vector_size=dim, window=window, sg=1, negative=5, min_count=1,
                 workers=1, seed=seed, epochs=epochs, hashfxn=crc32_hash)
    return {int(k): m.wv[k] for k in m.wv.index_to_key}


def l2(m):
    n = np.linalg.norm(m, axis=1, keepdims=True)
    return np.where(n > 1e-9, m / np.maximum(n, 1e-9), 0).astype(np.float32)  # tiny norm = no signal -> zero row


def ppmi_svd(edges, ids, dim=DIM):
    """edges: (a, b, lift). Symmetric matrix max(0, ln lift); rows V*sqrt(max(w,0)) of the top-k algebraic eigenpairs, L2-normalised."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.linalg import eigsh
    ix = {c: i for i, c in enumerate(ids)}
    r = [ix[a] for a, b, _ in edges] + [ix[b] for a, b, _ in edges]
    c = [ix[b] for a, b, _ in edges] + [ix[a] for a, b, _ in edges]
    v = [max(0.0, float(np.log(l))) for _, _, l in edges] * 2
    m = coo_matrix((v, (r, c)), shape=(len(ids), len(ids))).tocsr()
    v0 = np.random.Generator(np.random.PCG64(7)).random(len(ids))
    w, v = eigsh(m, k=dim, which="LA", v0=v0)  # largest algebraic: svds/|eig| keeps negative directions of a near-bipartite graph and sqrt(S) drops their sign
    x = v * np.sqrt(np.maximum(w, 0))
    n = np.linalg.norm(x, axis=1, keepdims=True)
    return l2(np.where(n > 1e-6 * n.max(), x, 0))  # relative zero rule: eigsh leaves ~1e-8 noise on edgeless rows


def load(graph):
    net = json.load(open(REPO / ".cache" / "graph" / "network.json"))
    ids = sorted(x["code"] for x in net["nodes"])
    if graph == "all":
        return ids, [(e[0], e[1], e[4], e[5]) for e in net["edges"]]  # (a, b, w, lift)
    return ids, [(e[0], e[1], e[4], e[3]) for e in net["train_edges"]]


def build(method, graph):
    ids, edges = load(graph)
    if method == "svd":
        return ids, ppmi_svd([(a, b, l) for a, b, _, l in edges], ids)
    adj = {n: [] for n in ids}
    for a, b, w, _ in edges:
        adj[a].append((b, w)); adj[b].append((a, w))
    walks = weighted_walks(adj)
    log(f"{len(walks)} walks, {sum(1 for w in adj.values() if not w)} nodes without an edge")
    vec = train_skipgram([w for w in walks if len(w) > 1])  # singleton walks would leave random-init vectors
    return ids, l2(np.array([vec.get(n, np.zeros(DIM, np.float32)) for n in ids]))


def stage(name, out=EMB):
    out.mkdir(parents=True, exist_ok=True)
    path = out / f"{name.replace('-', '_')}.npy"
    if path.exists():
        log(f"{name}: already done")
        return path
    ids, m = build(*name.split("-"))
    np.save(path, m)
    if not (out / "ids.json").exists():
        json.dump(ids, open(out / "ids.json", "w"))
    log(f"{name}: shape {m.shape} zero rows {int((np.linalg.norm(m, axis=1) == 0).sum())}")
    return path


# ---- stage auc / final ----
ROLE_PAIRS = [("top", "bottom"), ("top", "outer"), ("bottom", "outer"), ("dress", "outer")]


def auc(pos, neg):
    """Mann-Whitney AUC; ties count 0.5."""
    y = np.r_[np.ones(len(pos), bool), np.zeros(len(neg), bool)]
    return auc_y(y, np.r_[pos, neg])


def auc_y(y, s):
    from scipy.stats import rankdata
    r = rankdata(s)  # average ranks = ties 0.5
    n1 = int(y.sum()); n0 = len(y) - n1
    return float((r[y].sum() - n1 * (n1 + 1) / 2) / (n1 * n0))


def percentiles(x):
    return float(np.percentile(x, 10)), float(np.percentile(x, 25))  # numpy linear method


def make_negatives(nodes, banned, k, seed=20261206):
    """k distinct uniformly random complementary same-gender pairs (a < b) not in banned. nodes: (code, role, gender)."""
    rng = random.Random(seed)
    blocks = []
    for g in {n[2] for n in nodes}:
        for ra, rb in ROLE_PAIRS:
            A = [n[0] for n in nodes if n[2] == g and n[1] == ra]; B = [n[0] for n in nodes if n[2] == g and n[1] == rb]
            if A and B:
                blocks.append((A, B))
    w = [len(A) * len(B) for A, B in blocks]  # block weight = pair count -> uniform over all pairs
    out, seen = [], set(banned)
    while len(out) < k:
        A, B = rng.choices(blocks, w)[0]
        a, b = rng.choice(A), rng.choice(B)
        p = (min(a, b), max(a, b))
        if p not in seen:
            seen.add(p); out.append(p)
    return out


def fallback_vectors(vecs, ids, items, missing):
    """For nodes in `missing`: mean of vectors (non-zero rows, not in `missing`) of items with the same ptype+colour_group,
    else same ptype, else same role+gender; re-normalised. Unknown colour skips level 1; no pool -> node omitted."""
    ix = {c: i for i, c in enumerate(ids)}
    miss = set(missing)
    have = [c for c in ids if c not in miss and c in items and np.linalg.norm(vecs[ix[c]]) > 0]
    out = {}
    for c in missing:
        it = items[c]
        levels = [lambda o: o["ptype"] == it["ptype"] and o.get("colour_group") == it.get("colour_group"),
                  lambda o: o["ptype"] == it["ptype"],
                  lambda o: o["role"] == it["role"] and o["gender"] == it["gender"]]
        if not it.get("colour_group"):
            levels = levels[1:]
        for f in levels:
            pool = [ix[o] for o in have if f(items[o])]
            if pool:
                out[c] = l2(vecs[pool].sum(0, keepdims=True))[0]
                break
    return out


def load_eval():
    net = json.load(open(REPO / ".cache" / "graph" / "network.json"))
    cat = {i["code"]: i for i in json.load(open(REPO / ".cache" / "graph" / "catalog.json"))}
    items = {n["code"]: dict(ptype=cat[n["code"]]["ptype"], colour_group=cat[n["code"]]["colour_group"], role=n["role"], gender=n["gender"])
             if n["code"] in cat else dict(ptype=n["pt"], colour_group=None, role=n["role"], gender=n["gender"]) for n in net["nodes"]}
    key = lambda a, b: (min(a, b), max(a, b))
    train = {key(e[0], e[1]) for e in net["train_edges"]}
    test = {key(p[0], p[1]) for p in net["test_pairs"]}
    pos = sorted(test - train)
    neg = make_negatives([(n["code"], n["role"], n["gender"]) for n in net["nodes"]], test | train, len(pos))  # train edges are real pairs too
    return net, items, pos, neg


def cos(m, ix, pairs):
    return np.array([m[ix[a]] @ m[ix[b]] for a, b in pairs])


def boot_ci(y, s1, s2, n=1000, seed=7):
    """95% CI of AUC(s1), AUC(s2) and their difference over pairs resampled with replacement (same resample for both)."""
    rng = np.random.default_rng(seed)
    a1, a2 = [], []
    for _ in range(n):
        i = rng.integers(0, len(y), len(y))
        a1.append(auc_y(y[i], s1[i])); a2.append(auc_y(y[i], s2[i]))
    a1, a2 = np.array(a1), np.array(a2)
    ci = lambda x: (float(np.percentile(x, 2.5)), float(np.percentile(x, 97.5)))
    return ci(a1), ci(a2), ci(a1 - a2)


def run_auc():
    net, items, pos, neg = load_eval()
    ids = json.load(open(EMB / "ids.json")); ix = {c: i for i, c in enumerate(ids)}
    pairs = pos + neg
    y = np.r_[np.ones(len(pos), bool), np.zeros(len(neg), bool)]
    sc, has = {}, {}
    for m in ("n2v", "svd"):
        t = np.load(EMB / f"{m}_train.npy")
        miss = [c for c in ids if np.linalg.norm(t[ix[c]]) == 0]
        has[m] = np.array([[np.linalg.norm(t[ix[a]]) > 0 and np.linalg.norm(t[ix[b]]) > 0] for a, b in pairs]).ravel()
        t2 = t.copy()
        fb = fallback_vectors(t, ids, items, miss)
        for c, v in fb.items():
            t2[ix[c]] = v
        sc[m] = cos(t2, ix, pairs)
        sc[m + "_test_pos"] = sc[m][: len(pos)]
        log(f"{m}: {len(miss)} nodes without train vector, {len(fb)} got a fallback")
    both = has["n2v"] & has["svd"]  # like-for-like subset: both nodes trained in BOTH methods
    # shortcut: pairs with a node that has no vector even after fallback are scored 0 cosine (counted in 'overall')
    rows, res = [], {}
    for name, mask in (("overall", np.ones(len(y), bool)), ("both-trained", both), ("with fallback node", ~both)):
        (lo1, hi1), (lo2, hi2), (dlo, dhi) = boot_ci(y[mask], sc["n2v"][mask], sc["svd"][mask])
        a1, a2 = auc_y(y[mask], sc["n2v"][mask]), auc_y(y[mask], sc["svd"][mask])
        res[name] = dict(n_pos=int(y[mask].sum()), n_neg=int((~y[mask]).sum()), n2v=a1, svd=a2, n2v_ci=[lo1, hi1], svd_ci=[lo2, hi2], diff=a1 - a2, diff_ci=[dlo, dhi])
        rows.append(f"| {name} | {int(y[mask].sum())} / {int((~y[mask]).sum())} | {a1:.4f} [{lo1:.4f}, {hi1:.4f}] | {a2:.4f} [{lo2:.4f}, {hi2:.4f}] | {a1 - a2:+.4f} [{dlo:+.4f}, {dhi:+.4f}] |")
        log(rows[-1])
    b = res["both-trained"]
    method = "svd" if abs(b["diff"]) < 0.01 else ("n2v" if b["diff"] > 0 else "svd")
    why = (f"both-trained difference n2v - svd = {b['diff']:+.4f}" + (" (< 0.01: choose SVD, deterministic and simpler)" if abs(b["diff"]) < 0.01 else " (higher AUC wins)"))
    tp10, tp25 = percentiles(sc[method + "_test_pos"])
    json.dump(dict(method=method, why=why, auc=res, test_p10=tp10, test_p25=tp25), open(EMB / "auc.json", "w"), indent=1)
    (EMB / "auc_report.md").write_text(
        "# G5 time-split link AUC\n\nPositives = test_pairs not in train_edges; negatives = random complementary same-gender pairs not in test_pairs or train_edges "
        f"(same count, seed 20261206). Score = cosine of train vectors, fallback vector for nodes without one. Bootstrap 95% CI over pairs (1,000, seed 7).\n\n"
        "| subset | pos / neg | node2vec | PPMI-SVD | n2v - svd |\n|---|---|---|---|---|\n" + "\n".join(rows) +
        f"\n\nBoth-trained = both nodes non-zero in both train matrices (same pairs for both methods). The other two rows are reference only.\n\n"
        f"**Chosen: {method}** - {why}. Floor 0.60 on both-trained: {'OK' if b[method] >= 0.60 else 'FAILED'} ({b[method]:.4f}).\n"
        f"\nTrain-vector cosine over eval positives: test_p10 {tp10:.4f}, test_p25 {tp25:.4f} (chosen method, reference only).\n", encoding="utf-8")
    log(f"chosen {method}: {why}")


def run_final():
    a = json.load(open(EMB / "auc.json"))
    method = a["method"]
    net, items, _, _ = load_eval()
    ids = json.load(open(EMB / "ids.json")); ix = {c: i for i, c in enumerate(ids)}
    m = np.load(EMB / f"{method}_all.npy")
    cs = np.array([m[ix[e[0]]] @ m[ix[e[1]]] for e in net["edges"] if np.linalg.norm(m[ix[e[0]]]) > 0 and np.linalg.norm(m[ix[e[1]]]) > 0])
    p10, p25 = percentiles(cs)
    miss = [c for c in ids if np.linalg.norm(m[ix[c]]) == 0]
    fb = fallback_vectors(m, ids, items, miss)
    log(f"{len(cs)} edges scored; {len(miss)} nodes without an all-graph vector, {len(fb)} filled by fallback")
    vec = {str(c): [round(float(x), 5) for x in (fb[c] if c in fb else m[ix[c]])] for c in ids if c in fb or c not in miss}
    json.dump(vec, open(EMB / "vectors.json", "w"), separators=(",", ":"))
    json.dump(dict(method=method, auc=a["auc"], p10=p10, p25=p25, test_p10=a["test_p10"], test_p25=a["test_p25"], n_vectors=len(vec), n_fallback=len(fb)),
              open(EMB / "choice.json", "w"), indent=1)
    log(f"p10 {p10:.4f} p25 {p25:.4f}; vectors.json {len(vec)} codes, {(EMB / 'vectors.json').stat().st_size} bytes")


STAGES = ["n2v-train", "n2v-all", "svd-train", "svd-all"]

if __name__ == "__main__":
    arg = sys.argv[1]
    if arg == "check":
        with tempfile.TemporaryDirectory() as d:
            p = stage("n2v-train", Path(d))
            same = p.read_bytes() == (EMB / "n2v_train.npy").read_bytes()
            log("deterministic: identical" if same else "deterministic: DIFFERENT")
    elif arg == "auc":
        run_auc()
    elif arg == "final":
        run_final()
    elif arg == "all" or arg in STAGES:
        for s in STAGES if arg == "all" else [arg]:
            stage(s)
    else:
        sys.exit(f"unknown stage {arg}")
