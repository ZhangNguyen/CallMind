// Dumps the page 1-3 combos of v1 and v2 for every base, computed by the REAL production functions (buildCombos, blend, bestColor, blendV2 from
// worker/db/outfit.ts, pairRule from shared/outfit.ts), so the LLM judge never grades a re-implementation.
// -> .cache/reco/judge/combos_v1v2.json
// Run from the repo root (Node >= 22.6; the repo's resolve hook adds the missing .ts suffixes):
//   node --import ./bench/voice/ts-register.mjs bench/reco/dump_combos.ts
// Same assumptions as the Python reference: stock ignored (every colour counts as in stock), base colour = the first catalogue colour, no budget, no occasion, outer allowed.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { buildCombos, blend, bestColor, blendV2, COMBOS_PER_PAGE, type Scored } from "../../worker/db/outfit.ts";
import { V2_PARAMS } from "../../worker/db/outfit_v2_params.ts";
import { pairRule, type OutfitItem } from "../../shared/outfit.ts";

const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const catalog = read("seed/catalog.json");
const meta: Record<number, any> = {};
for (const f of ["seed/products.vi.json", "seed/content/part-1.json", "seed/content/part-2.json", "seed/content/part-3.json"])
	for (const [k, v] of Object.entries(read(f))) meta[+k] = v;
// COLOURS table of seed/build.ts (same regex as components.mjs).
const bt = readFileSync("seed/build.ts", "utf8");
const cs = bt.indexOf("const COLOURS"), ce = bt.indexOf("\n};", cs);
const COLOURS: Record<string, { vi: string; en: string; hex: string }> = {};
for (const m of bt.slice(cs, ce).matchAll(/(?:"([^"]+)"|([A-Za-z]+)):\s*\[\s*"([^"]+)"\s*,\s*"([^"]+)"\s*,\s*"(#[0-9A-Fa-f]{6})"\s*\]/g)) COLOURS[m[1] ?? m[2]] = { vi: m[3], en: m[4], hex: m[5] };
const lift = new Map<string, number>();
for (const p of read("seed/cobuy.json").pairs) { lift.set(`${p.a}-${p.b}`, p.lift); lift.set(`${p.b}-${p.a}`, p.lift); }
const v2 = read("seed/outfit_v2.json") as { pairs: Record<string, [number, number][]> };

type Shop = OutfitItem & { id: number; colors: { name: string; en: string; hex: string }[] };
const shop = new Map<number, Shop>();
for (const p of catalog) {
	const m = meta[p.productCode];
	const colors = p.colors.map((c: any) => {
		const k = `${p.productCode} ${c.nameEn}` in COLOURS ? `${p.productCode} ${c.nameEn}` : c.nameEn;
		const x = COLOURS[k];
		if (!x) throw new Error(`unmapped colour ${k}`);
		return { name: x.vi, en: x.en, hex: x.hex };
	});
	shop.set(p.productCode, { id: p.productCode, gender: p.gender, role: m.role, occasions: m.occasions, seasons: m.seasons, formality: m.formality, pattern: m.pattern, colors });
}

type Row = Scored & { ranker: number | null };
const view = (s: Scored) => {
	const e = shop.get(s.id)!.colors.find((c) => c.name === s.color.name)!;
	return { id: s.id, role: s.role, colorVi: s.color.name, colorEn: e.en, hex: s.color.hex };
};
const out: Record<string, any> = {};
let basesWithPartners = 0, mismatch = 0;
for (const [id, b] of shop) {
	const rankers = new Map<number, number>((v2.pairs[String(id)] ?? []) as [number, number][]);
	const base = b.colors[0]; // the first catalogue colour
	const scored: Row[] = [];
	for (const [pid, p] of shop) {
		if (pid === id) continue;
		const rule = pairRule(b, p);
		if (rule === null) continue;
		const best = bestColor({ name: base.name, hex: base.hex }, p.colors.map((c) => ({ name: c.name, hex: c.hex })));
		if (!best) continue;
		const l = lift.get(`${id}-${pid}`) ?? null;
		scored.push({ id: pid, role: p.role, pattern: p.pattern, rule, lift: l, score: blend(rule, best.harmony.score, l), ...best, ranker: rankers.get(pid) ?? null });
	}
	if (scored.length !== rankers.size) mismatch++; // the partner set must equal outfit_v2.json's
	if (!scored.length) continue;
	basesWithPartners++;
	const v1 = buildCombos(scored, b.role, b.pattern);
	const v2s = scored.map((s) => ({ ...s }));
	const z = blendV2(v2s.map((s) => ({ score: s.score, ranker: s.ranker })), V2_PARAMS);
	v2s.forEach((s, i) => (s.score = z[i]));
	const v2c = buildCombos(v2s, b.role, b.pattern);
	out[id] = { base: { id, role: b.role, gender: b.gender, colorVi: base.name, colorEn: base.en, hex: base.hex }, v1: v1.map((c) => c.map(view)), v2: v2c.map((c) => c.map(view)) };
}
mkdirSync(".cache/reco/judge", { recursive: true });
const file = ".cache/reco/judge/combos_v1v2.json";
writeFileSync(file, JSON.stringify({ generator: "bench/reco/dump_combos.ts", combosPerPage: COMBOS_PER_PAGE, v2Params: V2_PARAMS, assumptions: "stock ignored, base colour = first catalogue colour, no budget, no occasion", bases: out }));
const n = (k: "v1" | "v2") => Object.values(out).reduce((s: number, x: any) => s + x[k].length, 0);
console.log(`${basesWithPartners} bases with partners, v1 combos ${n("v1")}, v2 combos ${n("v2")}; partner-set mismatches vs outfit_v2.json: ${mismatch} -> ${file}`);
