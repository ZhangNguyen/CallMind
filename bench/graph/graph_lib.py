"""Pure helpers of the graph outfit recommender (no I/O)."""
import math, re
import networkx as nx

COMPLEMENTARY = {frozenset(p) for p in (("top", "bottom"), ("top", "outer"), ("bottom", "outer"), ("dress", "outer"))}
STOP = {"ed", "pc", "div", "sc", "ce", "lw", "edc"}
MULTIPACK = re.compile(r"\b\d+\s*pk\b|\d+-pack|multipack", re.I)  # copy of seed/pick_catalog.py:33


def edge_weight(n_ab, n_a, n_b, N):
    return math.log((n_ab + 1) / (n_a * n_b / N + 1))


def is_complementary(ra, rb):
    return frozenset((ra, rb)) in COMPLEMENTARY


def keep_edge(n_ab, lift, gender):
    return n_ab >= (5 if gender == "men" else 10) and lift >= 2


def largest_component(nodes, edges):
    g = nx.Graph()
    g.add_nodes_from(nodes)
    g.add_edges_from((a, b) for a, b, _ in edges)
    return set(max(nx.connected_components(g), key=len)) if nodes else set()


def prune_by_strength(nodes, edges, min_strength=3.0):
    nodes = set(nodes)
    while True:
        s = dict.fromkeys(nodes, 0.0)
        for a, b, w in edges:
            if a in nodes and b in nodes:
                s[a] += w
                s[b] += w
        drop = {x for x, v in s.items() if v < min_strength}
        if not drop:
            return nodes
        nodes -= drop


def name_tokens(name):
    return re.findall(r"[a-z0-9]+", name.lower())


def same_line(name_a, name_b, df, max_df=20):
    ok = lambda t: t.isalpha() and len(t) >= 3 and t not in STOP and df.get(t, 0) <= max_df
    return any(ok(t) for t in set(name_tokens(name_a)) & set(name_tokens(name_b)))


def colour_lift(n_ab, n_a, n_b, M):
    return n_ab * M / (n_a * n_b), edge_weight(n_ab, n_a, n_b, M)
