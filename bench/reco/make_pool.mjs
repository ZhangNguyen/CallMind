// Generates bench/reco/pool.json: pooled candidates (TREC-style) per base product for graded relevance judging.
// Run from the repo root: node --experimental-strip-types bench/reco/make_pool.mjs
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { pairRule, colorHarmony } from "../../shared/outfit.ts";

const SEED = 20261204, CAP = 10;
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
const PRICE = {};
for (const m of bt.matchAll(/^\s*"?([a-z-]+)"?:\s*\{\s*name:[^\n]*?price:\s*\[([\d_]+),\s*([\d_]+)\]/gm)) PRICE[m[1]] = [+m[2].replace(/_/g, ""), +m[3].replace(/_/g, "")];
const fnv = (s) => { let h = 0x811c9dc5; for (const ch of s) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193); return h >>> 0; }; // same as seed/build.ts
const priceOf = (code, cat) => { const [min, max] = PRICE[cat]; return min + (fnv(String(code)) % (Math.floor((max - min) / 10000) + 1)) * 10000; };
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
	shop.set(p.productCode, { id: p.productCode, price: priceOf(p.productCode, p.category), name: m.name, role: m.role, gender: p.gender, occasions: m.occasions, seasons: m.seasons, formality: m.formality, pattern: m.pattern, colors });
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

const PARTNER_ROLES = { top: ["bottom"], bottom: ["top"], dress: ["outer"], outer: ["top", "bottom", "dress"] };
const genderOk = (a, b) => a.gender === b.gender || a.gender === "unisex" || b.gender === "unisex";

// every valid partner of a base, scored by each system
function partners(base) {
	const out = [];
	for (const it of shop.values()) {
		if (!PARTNER_ROLES[base.role].includes(it.role) || it.id === base.id || !genderOk(base, it)) continue;
		if (it.pattern === "pattern" && base.pattern === "pattern") continue;
		const rule = pairRule(base, it);
		if (rule === null) continue;
		let best = null;
		for (const c of it.colors) { const h = harm(base.colors[0], c); if (!best || h > best.h) best = { c, h }; }
		const l = lift.get(`${base.id}-${it.id}`) ?? null;
		out.push({ item: it, color: best.c, rule, harmony: best.h, lift: l, algo: blend(rule, best.h, l) });
	}
	return out;
}
const topBy = (xs, f, n) => [...xs].sort((a, b) => f(b) - f(a) || a.item.id - b.item.id).slice(0, n);

// ---- pick 20 bases by (role, gender) quota
const QUOTA = [["top", "women", 3], ["top", "men", 3], ["bottom", "women", 3], ["bottom", "men", 3], ["outer", "women", 1], ["outer", "men", 3], ["dress", "women", 4]];
const bases = [], used = new Set();
for (const [role, gender, n] of QUOTA) {
	const pool = shuffle([...shop.values()].filter((it) => it.role === role && it.gender === gender));
	let got = 0;
	for (const b of pool) {
		if (got >= n) break;
		if (partners(b).length >= 6) { bases.push(b); used.add(b.id); got++; }
	}
	if (got < n) console.warn(`quota short for ${role}/${gender}: ${got}/${n}`);
}
const bases20 = shuffle(bases);

const SYSTEMS = [
	["algo", 3, (ps) => topBy(ps, (p) => p.algo, 3)],
	["cobuy", 3, (ps) => topBy(ps.filter((p) => p.lift != null), (p) => p.lift, 3)],
	["colour", 2, (ps) => topBy(ps, (p) => p.harmony, 2)],
	["rule", 2, (ps) => topBy(ps, (p) => p.rule, 2)],
	["random", 1, (ps) => [pick(ps)]],
];
const outBases = [], sources = {};
let multi = 0, total = 0, cobuyItems = 0;
for (const base of bases20) {
	const ps = partners(base);
	const props = new Map(); // partner id -> {p, srcs}
	for (const [system, , fn] of SYSTEMS) {
		fn(ps).forEach((p, i) => {
			const e = props.get(p.item.id) ?? props.set(p.item.id, { p, srcs: [] }).get(p.item.id);
			e.srcs.push({ system, rank: i + 1 });
		});
	}
	const picked = shuffle([...props.values()]).slice(0, CAP);
	const id = outBases.length + 1;
	const candidates = picked.map(({ p, srcs }) => {
		sources[`${id}:${p.item.id}`] = srcs;
		total++; if (srcs.length > 1) multi++; if (srcs.some((s) => s.system === "cobuy")) cobuyItems++;
		return { key: `${id}:${p.item.id}`, name: p.item.name, image: p.color.image, color: p.color.name, role: p.item.role, price: p.item.price };
	});
	outBases.push({ id, baseProductId: base.id, base: { name: base.name, image: base.colors[0].image, color: base.colors[0].name, role: base.role }, candidates });
}
for (const b of outBases) for (const c of [b.base, ...b.candidates]) if (!existsSync("public" + c.image)) throw new Error("missing image " + c.image);
writeFileSync("bench/reco/pool.json", JSON.stringify({ seed: SEED, bases: outBases, sources }, null, 1));

const cnt = (f) => Object.entries(bases20.reduce((m, b) => ((m[f(b)] = (m[f(b)] ?? 0) + 1), m), {})).map(([k, v]) => `${k}:${v}`).join(" ");
console.log(`pool.json: ${outBases.length} bases, ${total} candidates, seed ${SEED}`);
console.log("roles  ", cnt((b) => b.role), "| genders", cnt((b) => b.gender));
console.log("candidates per base", outBases.map((b) => b.candidates.length).join(","));
console.log(`candidates from >1 system: ${multi}; candidates proposed by cobuy: ${cobuyItems}`);
