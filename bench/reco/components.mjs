// Per-judged-pair components (rule, colour, lift, cobuy_norm) -> .cache/reco/judged_components.json
// Run from repo root: node --experimental-strip-types bench/reco/components.mjs
// Logic copied from make_pool.mjs (which is NOT imported: it rewrites pool.json).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { pairRule, colorHarmony } from "../../shared/outfit.ts";
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const catalog = read("seed/catalog.json");
const meta = {};
for (const f of ["seed/products.vi.json", "seed/content/part-1.json", "seed/content/part-2.json", "seed/content/part-3.json"])
	if (existsSync(f)) for (const [k, v] of Object.entries(read(f))) meta[+k] = v;
const bt = readFileSync("seed/build.ts", "utf8");
const cs = bt.indexOf("const COLOURS"), ce = bt.indexOf("\n};", cs);
const COLOURS = {};
for (const m of bt.slice(cs, ce).matchAll(/(?:"([^"]+)"|([A-Za-z]+)):\s*\[\s*"([^"]+)"\s*,\s*"([^"]+)"\s*,\s*"(#[0-9A-Fa-f]{6})"\s*\]/g)) COLOURS[m[1] ?? m[2]] = { vi: m[3], en: m[4], hex: m[5] };
const lift = new Map();
for (const p of read("seed/cobuy.json").pairs) { lift.set(`${p.a}-${p.b}`, p.lift); lift.set(`${p.b}-${p.a}`, p.lift); }
const shop = new Map();
for (const p of catalog) {
	const m = meta[p.productCode];
	const colors = p.colors.map((c) => {
		const k = `${p.productCode} ${c.nameEn}` in COLOURS ? `${p.productCode} ${c.nameEn}` : c.nameEn;
		return { name: COLOURS[k].vi, hex: COLOURS[k].hex, image: c.image };
	});
	shop.set(p.productCode, { id: p.productCode, name: m.name, role: m.role, gender: p.gender, occasions: m.occasions, seasons: m.seasons, formality: m.formality, pattern: m.pattern, colors });
}
const LMIN = -0.33, LMAX = 5.35;
const cobuyNorm = (l) => (Math.min(Math.max(Math.log(l), LMIN), LMAX) - LMIN) / (LMAX - LMIN);
const harm = (a, b) => colorHarmony(a.hex, b.hex, a.name, b.name).score;
const J = read("bench/reco/judgments.json").judgments, P = read("bench/reco/pool.json");
const shown = new Map(); // "basePC-partner" -> colour name shown
for (const b of P.bases) for (const c of b.candidates) shown.set(`${b.baseProductId}-${+c.key.split(":")[1]}`, c.color);
const out = []; let mism = 0;
for (const j of J) {
	const base = shop.get(j.base), it = shop.get(j.partner);
	const rule = pairRule(base, it);
	let best = null;
	for (const c of it.colors) { const h = harm(base.colors[0], c); if (!best || h > best.h) best = { c, h }; }
	const sh = shown.get(`${j.base}-${j.partner}`);
	if (sh !== best.c.name) mism++;
	const l = lift.get(`${j.base}-${j.partner}`) ?? null;
	out.push({ base: j.base, partner: j.partner, label: j.label, rule, colour: best.h, colour_name: best.c.name, pool_colour_name: sh ?? null, lift: l, cobuy_norm: l == null ? null : cobuyNorm(l) });
}
mkdirSync(".cache/reco", { recursive: true });
writeFileSync(".cache/reco/judged_components.json", JSON.stringify(out, null, 1));
console.log(`${out.length} judged pairs; null rule: ${out.filter((o) => o.rule == null).length}; null lift: ${out.filter((o) => o.lift == null).length}; colour-name mismatches vs pool: ${mism}`);
