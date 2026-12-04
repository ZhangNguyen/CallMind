// Generates bench/reco/pairs.json: 30 blind pairwise items (production-style outfit vs random valid outfit).
// Run from the repo root: node --experimental-strip-types bench/reco/make_pairs.mjs
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { pairRule, colorHarmony } from "../../shared/outfit.ts";

const N = 30, SEED = 20261204;
const read = (p) => JSON.parse(readFileSync(p, "utf8"));

// seeded RNG (mulberry32)
function rng(seed) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
const rand = rng(SEED);
const shuffle = (xs) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pick = (xs) => xs[Math.floor(rand() * xs.length)];

// ---- data
const catalog = read("seed/catalog.json");
const meta = {};
for (const f of ["seed/products.vi.json", "seed/content/part-1.json", "seed/content/part-2.json", "seed/content/part-3.json"]) {
	if (existsSync(f)) for (const [k, v] of Object.entries(read(f))) meta[+k] = v;
}
// COLOURS table of seed/build.ts
const bt = readFileSync("seed/build.ts", "utf8");
const cs = bt.indexOf("const COLOURS"), ce = bt.indexOf("\n};", cs);
const COLOURS = {};
for (const m of bt.slice(cs, ce).matchAll(/(?:"([^"]+)"|([A-Za-z]+)):\s*\[\s*"([^"]+)"\s*,\s*"([^"]+)"\s*,\s*"(#[0-9A-Fa-f]{6})"\s*\]/g)) COLOURS[m[1] ?? m[2]] = { vi: m[3], en: m[4], hex: m[5] };
const lift = new Map();
for (const p of read("seed/cobuy.json").pairs) { lift.set(`${p.a}-${p.b}`, p.lift); lift.set(`${p.b}-${p.a}`, p.lift); }

const shop = new Map();
let missingImg = 0;
for (const p of catalog) {
	const m = meta[p.productCode];
	const colors = p.colors.map((c) => {
		const k = `${p.productCode} ${c.nameEn}` in COLOURS ? `${p.productCode} ${c.nameEn}` : c.nameEn;
		if (!existsSync("public" + c.image)) missingImg++;
		return { name: COLOURS[k].vi, hex: COLOURS[k].hex, image: c.image };
	});
	shop.set(p.productCode, { id: p.productCode, name: m.name, role: m.role, gender: p.gender, occasions: m.occasions, seasons: m.seasons, formality: m.formality, pattern: m.pattern, colors });
}
if (missingImg) throw new Error(`${missingImg} colour images missing under public/`);

// ---- scoring (port of worker/db/outfit.ts)
const W = { rule: 0.4, color: 0.3, cobuy: 0.3 }, LMIN = -0.33, LMAX = 5.35;
const cobuyNorm = (l) => (Math.min(Math.max(Math.log(l), LMIN), LMAX) - LMIN) / (LMAX - LMIN);
const blend = (r, c, l) => l == null ? (W.rule * r + W.color * c) / (W.rule + W.color) : W.rule * r + W.color * c + W.cobuy * cobuyNorm(l);
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const harm = (a, b) => colorHarmony(a.hex, b.hex, a.name, b.name).score;
const comboScore = (ps) => {
	const pairs = ps.flatMap((a, i) => ps.slice(i + 1).map((b) => harm(a.color, b.color)));
	return mean(ps.map((p) => p.score)) + (pairs.length ? 0.3 * mean(pairs) : 0);
};
// base role -> alternative cores (all roles required); optional outer ignored
const CORES = { top: [["bottom"]], bottom: [["top"]], dress: [["outer"]], outer: [["top", "bottom"], ["dress"]] };
const genderOk = (a, b) => a.gender === b.gender || a.gender === "unisex" || b.gender === "unisex";
const patternClash = (base, items) => [base, ...items].filter((x) => x.pattern === "pattern").length > 1;

function candidates(base, role) {
	const out = [];
	for (const it of shop.values()) {
		if (it.role !== role || it.id === base.id) continue;
		const rule = pairRule(base, it);
		if (rule === null) continue;
		let best = null;
		for (const c of it.colors) { const h = harm(base.colors[0], c); if (!best || h > best.h) best = { c, h }; }
		out.push({ item: it, color: best.c, rule, score: blend(rule, best.h, lift.get(`${base.id}-${it.id}`) ?? null) });
	}
	return out;
}
const compatible = (base, ps) => ps.every((p, i) => ps.slice(i + 1).every((q) => genderOk(p.item, q.item))) && !patternClash(base, ps.map((p) => p.item));
const product = (lists) => lists.reduce((acc, l) => acc.flatMap((p) => l.map((c) => [...p, c])), [[]]);

function algoOutfit(base) {
	let best = null;
	for (const roles of CORES[base.role]) {
		const lists = roles.map((r) => candidates(base, r).sort((a, b) => b.score - a.score || a.item.id - b.item.id).slice(0, 6));
		for (const combo of product(lists)) {
			if (!compatible(base, combo)) continue;
			const s = comboScore(combo);
			if (!best || s > best.s) best = { s, combo };
		}
	}
	return best?.combo ?? null;
}
function randomOutfit(base, avoid) {
	const opts = [];
	for (const roles of CORES[base.role]) {
		const lists = roles.map((r) => candidates(base, r));
		if (lists.every((l) => l.length)) opts.push(lists);
	}
	for (let tries = 0; tries < 200 && opts.length; tries++) {
		const lists = pick(opts);
		const combo = lists.map((l) => { const c = pick(l); return { ...c, color: pick(c.item.colors) }; });
		if (!compatible(base, combo)) continue;
		if (combo.some((p) => avoid.some((a) => a.item.id === p.item.id))) continue;
		return combo;
	}
	return null;
}

// ---- pick 30 bases: round-robin over (role, gender) buckets
const buckets = new Map();
for (const it of shop.values()) {
	if (!CORES[it.role]) continue;
	const k = `${it.role}/${it.gender}`;
	(buckets.get(k) ?? buckets.set(k, []).get(k)).push(it);
}
const queues = shuffle([...buckets.keys()]).map((k) => ({ k, items: shuffle(buckets.get(k)) }));
const items = [];
const used = new Set();
for (let guard = 0; items.length < N && guard < 5000; guard++) {
	const q = queues[guard % queues.length];
	const base = q.items.pop();
	if (!base || used.has(base.id)) continue;
	const A = algoOutfit(base);
	if (!A) continue;
	const B = randomOutfit(base, A);
	if (!B) continue;
	used.add(base.id);
	const show = (p) => ({ name: p.item.name, image: p.color.image, color: p.color.name, role: p.item.role });
	const algoLeft = rand() < 0.5;
	const [left, right] = algoLeft ? [A, B] : [B, A];
	items.push({
		id: items.length + 1,
		base: { name: base.name, image: base.colors[0].image, color: base.colors[0].name },
		left: left.map(show), right: right.map(show),
		aIs: algoLeft ? "algo" : "random", // truth: which side is the algorithm = "algo" means LEFT is algo
		_baseId: base.id, _role: base.role, _gender: base.gender,
	});
}
if (items.length < N) throw new Error(`only ${items.length} items`);
writeFileSync("bench/reco/pairs.json", JSON.stringify({ seed: SEED, note: "aIs: which algorithm is on the LEFT side ('algo' = production-style best partners on the left, 'random' = left is random, so the algorithm is on the right).", items }, null, 1));

const count = (f) => Object.entries(items.reduce((m, i) => ((m[f(i)] = (m[f(i)] ?? 0) + 1), m), {})).map(([k, v]) => `${k}:${v}`).join(" ");
console.log(`pairs.json: ${items.length} items, seed ${SEED}`);
console.log("roles  ", count((i) => i._role));
console.log("genders", count((i) => i._gender));
console.log("algo on left", count((i) => i.aIs));
console.log("partners per outfit", count((i) => i.left.length));
