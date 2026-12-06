// Turns seed/graph_catalog.json (bench/graph/export_seed.py: English H&M catalog, vectors, graph, pools, colour pairs) into seed.sql.
// Run with plain Node: `npm run seed:build`. Deterministic: same input, same bytes out.
import { readFileSync, writeFileSync } from "node:fs";
import { normalizeVi } from "../shared/rules.ts";
import { ftsTitle, searchText as searchTextOf } from "../shared/search.ts";

type Row = (string | number | null)[];
type Colour = { name: string; hex: string; image: string; n: number };
type Product = {
	code: number; slug: string; name: string; ptype: string; role: string; gender: string; section: string; appearance: string;
	desc: string; price: number; vec: number[]; colours: Colour[];
};
type Graph = {
	products: Product[]; edges: [number, number, number, number, number][]; pools: Record<string, unknown>; colourPairs: Row[];
};

// Waist sizes for trousers and shorts, letters for the rest (as the old catalog).
const NUMERIC = new Set(["Trousers", "Shorts"]);
const SIZES = ["S", "M", "L", "XL"];
const WAIST = ["29", "30", "31", "32", "34"];
// "Plain" = a solid, marl or denim fabric; anything else carries a print or structure.
const PLAIN = new Set(["Solid", "Melange", "Denim"]);

// FNV-1a: cheap, stable integer hash so stock looks random but never changes between builds.
const hash = (s: string) => {
	let h = 0x811c9dc5;
	for (const ch of s) h = Math.imul(h ^ ch.codePointAt(0)!, 0x01000193);
	return h >>> 0;
};
// ~6% sold out, ~6% last unit (the voice demo needs both), otherwise 2..20.
const stock = (key: string) => {
	const r = hash(key) % 50;
	return r < 3 ? 0 : r < 6 ? 1 : 2 + ((r - 6) % 19);
};
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const sql = (v: string | number | null) => (v === null ? "NULL" : typeof v === "number" ? String(v) : `'${v.replaceAll("'", "''")}'`);
// One statement per line: resetDb splits on ";\n", so no literal may contain a newline. Chunked: D1 caps a statement at 100 KB.
const insert = (table: string, cols: string, rows: Row[], size = 100) => {
	let out = "";
	for (let i = 0; i < rows.length; i += size) {
		const chunk = rows.slice(i, i + size);
		for (const v of chunk.flat()) if (typeof v === "string" && v.includes("\n")) throw new Error(`newline in ${table} value: ${v}`);
		out += `INSERT INTO ${table} (${cols}) VALUES ${chunk.map((r) => `(${r.map(sql).join(", ")})`).join(", ")};\n`;
	}
	return out;
};

const dir = import.meta.dirname;
const g: Graph = JSON.parse(readFileSync(`${dir}/graph_catalog.json`, "utf8"));

// Categories = product types, biggest first (id and sort follow that order).
const count = new Map<string, number>();
for (const p of g.products) count.set(p.ptype, (count.get(p.ptype) ?? 0) + 1);
const ptypes = [...count.keys()].sort((a, b) => count.get(b)! - count.get(a)! || a.localeCompare(b));
let out = insert("categories", "id, slug, name, name_en, sort", ptypes.map((t, i) => [i + 1, slugify(t), t, t, i + 1]));

const products: Row[] = [], fts: Row[] = [], variants: Row[] = [], images: Row[] = [], sales: Row[] = [];
for (const p of g.products) {
	const colours = p.colours.map((c) => ({ ...c, slug: c.image.replace(`g-${p.code}-`, "").replace(/\.webp$/, "") }));
	if (!colours.length || colours.some((c) => c.image !== `g-${p.code}-${c.slug}.webp`)) throw new Error(`${p.code}: bad colour image keys`);
	const names = colours.map((c) => c.name);
	const input = { name: p.name, nameEn: "", description: p.desc, descriptionEn: "", category: p.ptype, categoryEn: "", colors: names.map((name) => ({ name, nameEn: "" })), tags: { vi: [], en: [] } };
	products.push([p.code, p.slug, p.name, p.desc, ptypes.indexOf(p.ptype) + 1, p.gender, p.price, searchTextOf(input), p.name, p.desc, p.role, PLAIN.has(p.appearance) ? "plain" : "pattern", p.ptype, p.section, JSON.stringify(p.vec)]);
	// BM25 index (migration 0003), same text as bench/graph/bm25.py: title = name + product type, body = description + colour names.
	fts.push([p.code, ftsTitle(input), normalizeVi([p.desc, ...names].join(" "))]);
	for (const c of colours) {
		for (const size of NUMERIC.has(p.ptype) ? WAIST : SIZES) {
			const sku = `${p.code}-${c.slug}-${size}`;
			variants.push([p.code, c.name, c.name, c.hex, size, sku, stock(sku)]);
		}
		sales.push([p.code, c.name, c.n]);
	}
	colours.forEach((c, i) => images.push([p.code, c.name, `/api/images/${c.image}`, i]));
}
out += insert("products", "id, slug, name, description, category_id, gender, price, search_text, name_en, description_en, role, pattern, ptype, section, vec", products, 25);
out += insert("products_fts", "rowid, title, body", fts);
out += insert("variants", "product_id, color, color_en, color_hex, size, sku, stock", variants);
out += insert("product_images", "product_id, color, url, sort", images);
// Both directions, so a product's neighbours are one lookup on a.
out += insert("graph_edges", "a, b, w, n_ab, is_set", g.edges.flatMap(([a, b, n, w, s]) => [[a, b, w, n, s], [b, a, w, n, s]]), 200);
out += insert("graph_pool", "base_id, pool", Object.entries(g.pools).map(([id, pool]) => [Number(id), JSON.stringify(pool)]), 20);
out += insert("color_pairs", "gender, base_role, cand_role, base_color, cand_color, n_ab, lift", g.colourPairs, 200);
out += insert("color_sales", "product_id, color, n", sales, 200);
writeFileSync(`${dir}/seed.sql`, out);
console.log(`seed.sql: ${(out.length / 1e6).toFixed(1)} MB, ${out.split("\n").length - 1} statements, ${g.products.length} products, ${variants.length} variants, ${g.edges.length * 2} edge rows`);
