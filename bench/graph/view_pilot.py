"""Build .cache/graph/pilot/view.html: static viewer of the pilot results (photos by relative path)."""
import json, re, sys
from html import escape as e
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".cache" / "graph"


def card(it, cat):
    c = cat.get(it["code"])
    if not c:
        return f'<div class="it"><div class="ph"></div><b>#{e(str(it["code"]))}</b></div>'
    col = next((x for x in c["colours"] if x["name"] == it.get("colour")), c["colours"][0] if c["colours"] else None)
    img = f'<img loading="lazy" src="../img/{e(col["image"][2:])}">' if col and col.get("image") else '<div class="ph"></div>'
    return (f'<div class="it">{img}<b>{e(c["name"])}</b><span>{e(c["ptype"])} · {e(str(it.get("colour", "")))}</span>'
            f'<span>${c["price"] / 100:.2f}</span></div>')


def outfits(row, cat):
    if not row:
        return '<p class="na">not run</p>'
    r = row["result"]
    out = [f'<p class="st">styles ({e(str(r.get("styles_src")))}): {e(", ".join(map(str, r.get("styles", []))))}</p>']
    for o in r.get("outfits", []):
        dup = ' <i class="dup">dup</i>' if o.get("dup") else ""
        out.append(f'<div class="of"><div class="lb">{e(str(o.get("style", "")))}{dup}'
                   f' <small>{e(str(o.get("reason", "")))}</small></div><div class="row">'
                   + "".join(card(i, cat) for i in o.get("items", [])) + "</div></div>")
    return "".join(out) if r.get("outfits") else out[0] + '<p class="na">no outfits</p>'


def build(rows, cat, ctxs, title):
    byid = {r["id"]: r for r in rows}
    cat = {c["code"]: c for c in cat}
    bases = list(dict.fromkeys(r["base"] for r in rows))
    live = "(live)" in title
    ban = ("LIVE run" if live else "MOCK run: random picks, not real results")
    groups = []
    for b in bases:
        for suf in ("", "+ctx"):
            t, p = byid.get(f"{b}{suf}/text"), byid.get(f"{b}{suf}/photo")
            if not (t or p):
                continue
            ctx = ctxs.get(str(b)) if suf else None
            basecol = next((i.get("colour") for r in (t, p) if r for o in r["result"].get("outfits", [])
                            for i in o["items"] if i["code"] == b), None)
            base = card({"code": b, "colour": (ctx or {}).get("colour") or basecol}, cat)
            cl = (f'with context: {e(json.dumps(ctx, ensure_ascii=False))}' if ctx else "no context")
            groups.append(f'<section class="g {"c" if ctx else "n"}"><div class="hd">{base}<div><h3>{b}{suf}</h3><p>{cl}</p></div></div>'
                          f'<div class="cols"><div><h4>text only</h4>{outfits(t, cat)}</div>'
                          f'<div><h4>text + photo</h4>{outfits(p, cat)}</div></div></section>')
    css = ("body{font:14px system-ui;margin:0;background:#f6f5f2;color:#222}header{padding:10px 16px;position:sticky;top:0;background:#fff;border-bottom:1px solid #ddd;z-index:1}"
           ".ban{padding:6px;font-weight:700;color:#fff;background:" + ("#2a7" if live else "#c33") + "}.g{margin:14px 16px;background:#fff;border:1px solid #ddd;border-radius:8px;padding:12px}"
           ".hd{display:flex;gap:12px;align-items:center}.cols{display:grid;grid-template-columns:1fr 1fr;gap:16px}.row{display:flex;gap:8px}"
           ".it{width:110px;font-size:12px;display:flex;flex-direction:column}.it img,.ph{width:110px;height:140px;object-fit:cover;background:#eee}"
           ".it span{color:#666}.lb{font-weight:600;margin:8px 0 4px}.dup{background:#fb3;font-size:10px;padding:0 4px;border-radius:3px;font-style:normal}"
           ".na{color:#999;font-style:italic}.st{color:#555}small{font-weight:400;color:#777}h3,h4,p{margin:2px 0}")
    js = ("document.getElementById('f').onchange=function(){document.querySelectorAll('.g').forEach(function(g){"
          "g.style.display=(this.value=='all'||g.classList.contains(this.value))?'':'none'}.bind(this))}")
    return (f'<!doctype html><meta charset="utf-8"><title>Pilot viewer</title><style>{css}</style><div class="ban">{e(ban)}</div>'
            f'<header>{len(groups)} request groups · show <select id="f"><option value="all">all</option><option value="n">no-context</option>'
            f'<option value="c">with-context</option></select></header>{"".join(groups)}<script>{js}</script>'), len(groups)


def main():
    d = CACHE / "pilot"
    rows = [json.loads(l) for l in (d / "results.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
    cat = json.loads((CACHE / "catalog.json").read_text(encoding="utf-8"))
    ctxs = json.loads((Path(__file__).parent / "pilot_contexts.json").read_text(encoding="utf-8")).get("contexts", {})
    title = (d / "report.md").read_text(encoding="utf-8").splitlines()[0] if (d / "report.md").exists() else ""
    html, n = build(rows, cat, ctxs, title)
    (d / "view.html").write_text(html, encoding="utf-8")
    print(f"view.html: {len(html)} bytes, {n} groups")


if __name__ == "__main__":
    main()
