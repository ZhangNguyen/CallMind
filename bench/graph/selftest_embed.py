"""Selftest for embed.py (toy graphs). Run: $PY bench/graph/selftest_embed.py"""
import sys
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")  # -I ignores PYTHONIOENCODING
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I does not put the script directory on sys.path
import numpy as np
import embed as E


def adj_of(edges, nodes):
    adj = {n: [] for n in nodes}
    for a, b, w in edges:
        adj[a].append((b, w)); adj[b].append((a, w))
    return adj


def clusters():
    """Two dense 10-node clusters (0-9, 10-19) joined by one weak edge."""
    edges = [(a, b, 3.0) for c in (0, 10) for a in range(c, c + 10) for b in range(a + 1, c + 10)]
    edges.append((9, 10, 0.5))
    return edges, list(range(20))


def test_walks_follow_edges():
    edges, nodes = clusters()
    adj = adj_of(edges, nodes + [99])  # 99 isolated
    walks = E.weighted_walks(adj)
    es = {(a, b) for a, b, _ in edges} | {(b, a) for a, b, _ in edges}
    assert len(walks) == 21 * 10
    assert all(len(w) <= 40 for w in walks)
    assert all((w[i], w[i + 1]) in es for w in walks for i in range(len(w) - 1))
    assert [w for w in walks if w[0] == 99] == [[99]] * 10


def test_walks_weighted():
    adj = adj_of([(0, 1, 9.0), (0, 2, 1.0)], [0, 1, 2])
    firsts = [w[1] for w in E.weighted_walks(adj, walks_per_node=2000, length=2) if w[0] == 0]
    assert len(firsts) == 2000 and 0.85 < firsts.count(1) / 2000 < 0.95


def test_walks_deterministic():
    adj = adj_of(*clusters())
    assert E.weighted_walks(adj) == E.weighted_walks(adj)


def test_skipgram_deterministic():
    adj = adj_of(*clusters())
    walks = E.weighted_walks(adj)
    a, b = E.train_skipgram(walks, dim=8), E.train_skipgram(walks, dim=8)
    assert all(np.allclose(a[n], b[n]) for n in a)


def within_between(m):
    m = m / np.linalg.norm(m, axis=1, keepdims=True)
    c = m @ m.T
    lab = np.array([0] * 10 + [1] * 10)
    same = lab[:, None] == lab[None, :]
    off = ~np.eye(20, dtype=bool)
    return c[same & off].mean(), c[~same].mean()


def test_two_clusters():
    edges, nodes = clusters()
    v = E.train_skipgram(E.weighted_walks(adj_of(edges, nodes)), dim=8)
    w, b = within_between(np.array([v[n] for n in nodes]))
    assert w > b + 0.2, (w, b)
    w, b = within_between(E.ppmi_svd([(a, c, 5.0) for a, c, _ in edges[:-1]] + [(9, 10, 2.0)], nodes, dim=4))
    assert w > b + 0.2, (w, b)


def test_zero_row_and_unit_rows():
    m = E.ppmi_svd([(0, 1, 5.0), (1, 2, 4.0), (0, 2, 3.0), (3, 4, 5.0)], [0, 1, 2, 3, 4, 5], dim=5)  # rank 5 = every connected row keeps signal
    n = np.linalg.norm(m, axis=1)
    assert n[5] == 0 and np.allclose(n[:5], 1, atol=1e-5) and m.dtype == np.float32


def test_auc_perfect():
    assert E.auc([3, 4], [1, 2]) == 1.0


def test_auc_reversed():
    assert E.auc([1, 2], [3, 4]) == 0.0


def test_auc_ties():
    assert E.auc([1, 1], [1, 1]) == 0.5


def test_fallback_prefers_type_colour():
    items = {1: dict(ptype="Tee", colour_group="Black", role="top", gender="women"),
             2: dict(ptype="Tee", colour_group="Black", role="top", gender="women"),
             3: dict(ptype="Tee", colour_group="White", role="top", gender="women"),
             4: dict(ptype="Jeans", colour_group="Blue", role="bottom", gender="women"),
             5: dict(ptype="Shorts", colour_group="Blue", role="bottom", gender="women"),
             6: dict(ptype="Cap", colour_group="Red", role="outer", gender="men")}
    ids = [1, 2, 3, 4, 5, 6]
    v = np.array([[1, 0], [0, 1], [-1, 0], [0, -1], [0.6, 0.8], [0, 0]], np.float32)
    fb = E.fallback_vectors(v, ids, items, [2, 5, 6])
    assert np.allclose(fb[2], [1, 0])                       # same ptype + colour: only node 1 (self excluded)
    assert np.allclose(fb[5], [0, -1])                      # no Shorts+Blue vector, no Shorts vector -> role+gender: node 4
    assert 6 not in fb                                      # nothing to average -> no vector
    items[7] = dict(ptype="Tee", colour_group=None, role="top", gender="women")
    v7 = E.fallback_vectors(np.vstack([v, [0, 0]]), ids + [7], items, [7])[7]  # unknown colour: colour level skipped
    assert np.allclose(v7, [0, 1], atol=1e-6)               # Tee nodes with vectors: 1, 2, 3 sum to (0, 1)


def test_negatives_disjoint_from_positives():
    nodes = [(i, "top", "women") for i in range(5)] + [(10 + i, "bottom", "women") for i in range(5)] + [(20, "bottom", "men")]
    banned = {(0, 10), (1, 11)}
    neg = E.make_negatives(nodes, banned, 15, seed=1)
    assert len(neg) == 15 and len(set(neg)) == 15 and not (set(neg) & banned)
    assert all(a < b and a < 5 and 10 <= b < 15 for a, b in neg)  # top-bottom, women only
    assert neg == E.make_negatives(nodes, banned, 15, seed=1)


def test_percentiles():
    p10, p25 = E.percentiles(np.arange(101, dtype=float))
    assert (p10, p25) == (10.0, 25.0) and p10 <= p25


def test_svd_bipartite():
    """Two groups of tops (0-9, 20-29), each linked to its own bottoms (10-19, 30-39): edges must beat non-edge top-bottom pairs."""
    edges = [(t, b, 5.0) for t0, b0 in ((0, 10), (20, 30)) for t in range(t0, t0 + 10) for b in range(b0, b0 + 10)]
    m = E.ppmi_svd(edges, list(range(40)), dim=6)
    c = m @ m.T
    on = np.mean([c[a, b] for a, b, _ in edges])
    off = np.mean([c[t, b] for t in range(10) for b in range(30, 40)] + [c[t, b] for t in range(20, 30) for b in range(10, 20)])
    assert on > off + 0.5, (on, off)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
