import sys; from pathlib import Path; sys.path.insert(0, str(Path(__file__).resolve().parent))
import view_pilot as V
cat = [{"code": 1, "name": "<script>alert(1)</script>", "ptype": "T", "colours": [{"name": "Black", "image": "g-1-black.webp"}], "price": 999}]
row = {"id": "1/text", "base": 1, "mode": "text", "result": {"styles": ["S"], "styles_src": "step0",
       "outfits": [{"items": [{"code": 1, "role": "top", "colour": "Black"}], "style": "S", "reason": "<b>x</b>", "dup": True}]}}
h, n = V.build([row], cat, {}, "# x (mock)")
assert "<script>alert" not in h and "&lt;script&gt;" in h and "&lt;b&gt;x" in h and "$9.99" in h
assert 'class="na">not run' in h and n == 1  # photo mode missing
print("ok")
