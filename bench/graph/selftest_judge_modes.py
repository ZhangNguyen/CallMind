"""Self-test for judge_modes.py. Run: $PY bench/graph/selftest_judge_modes.py"""
import sys
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import judge_modes as M

n = 0


def check(cond, msg):
    global n
    n += 1
    assert cond, msg


# A/B assignment: deterministic, both modes used, order 2 swaps it
ids = [f"{i}{s}" for i in range(40) for s in ("", "+ctx")]
for p in ids:
    a1, b1 = M.assign(p, 1)
    check({a1, b1} == {"text", "photo"} and M.assign(p, 1) == (a1, b1), "assign deterministic")
    check(M.assign(p, 2) == (b1, a1), "order 2 swaps")
check(0 < sum(M.assign(p, 1)[0] == "text" for p in ids) < len(ids), "both orders occur")

# identical detection: item-for-item, outfit order irrelevant
o = lambda *codes: {"items": [{"code": c, "role": "top", "colour": "Black"} for c in codes]}
same_a, same_b = {"outfits": [o(1, 2), o(1, 3)]}, {"outfits": [o(1, 3), o(1, 2)]}
check(M.fingerprint(same_a) == M.fingerprint(same_b), "identical")
check(M.fingerprint(same_a) != M.fingerprint({"outfits": [o(1, 2), o(1, 4)]}), "different")

# schema enums
s = M.schema()
check(s["properties"]["prefer"]["enum"] == ["A", "B", "tie"], "prefer enum")
check(s["properties"]["set_a"]["properties"]["variety"]["enum"] == [1, 2, 3, 4, 5], "variety enum")
check(s["properties"]["set_b"]["properties"]["wearability"]["items"]["enum"] == [1, 2, 3, 4, 5], "wear enum")
check(s["additionalProperties"] is False and set(s["required"]) == set(s["properties"]), "strict")

# summary math on fake rows
def row(pair, order, a, prefer, wa, va, wb, vb):
    b = "photo" if a == "text" else "text"
    return {"pair": pair, "order": order, "a_mode": a, "b_mode": b,
            "parsed": {"set_a": {"wearability": wa, "variety": va}, "set_b": {"wearability": wb, "variety": vb}, "prefer": prefer, "why": "x"}}
r1 = [row("p1", 1, "text", "B", [3, 3, 3], 2, [5, 5, 5], 4),   # photo wins
      row("p2", 1, "photo", "tie", [4, 4, 4], 3, [4, 4, 4], 3),
      {"pair": "p3", "order": 1, "a_mode": "text", "b_mode": "photo", "identical": True}]
r2 = [row("p1", 2, "photo", "A", [5, 5, 5], 4, [3, 3, 3], 2),  # photo wins again
      row("p2", 2, "text", "A", [4, 4, 4], 3, [4, 4, 4], 3)]   # text wins: disagrees
txt = M.summary({1: r1, 2: r2})
check("| text | 3.50 | 12 | 2.50 | 4 |" in txt, txt)    # wearability (3*3+4*3+3*3+4*3)/12, variety (2+3+2+3)/4
check("| photo | 4.50 | 12 | 3.50 | 4 |" in txt, txt)
check("| all | 2 | 1 | 1 |" in txt and "| 1 | 1 | 1 | 0 |" in txt, txt)
check("agreement: 1/2 pairs" in txt and "identical pairs skipped 1" in txt, txt)
print(f"selftest_judge_modes: {n} checks OK")
