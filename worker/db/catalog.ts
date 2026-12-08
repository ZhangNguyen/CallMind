import type { ProductDetail, ProductQuery, ProductSummary } from "../../shared/contracts";
import { normalizeVi } from "../../shared/rules";
import type { Env } from "../env";
import detailPhotos from "../../seed/detail_photos.json";
import { rerank, type Candidate } from "../lib/rerank";

const ORDER_BY = {
	newest: "p.created_at DESC, p.id DESC",
	price_asc: "p.price ASC, p.id ASC",
	price_desc: "p.price DESC, p.id DESC",
};

// Letter sizes by garment order, then numeric (waist) sizes ascending. shortcut: unknown labels sort last, alphabetically.
const LETTERS = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "XXXL"];
const sizeRank = (s: string) => (LETTERS.includes(s) ? LETTERS.indexOf(s) : Number.isFinite(Number(s)) ? 100 + Number(s) : 1e6);
const bySize = (a: string, b: string) => sizeRank(a) - sizeRank(b) || a.localeCompare(b);

// The shop is English only: the _en column, falling back to the base column when it is NULL or empty (a draft row).
export const loc = (col: string) => `COALESCE(NULLIF(${col}_en, ''), ${col})`;

const STYLE_FORMALITY = { casual: 1, smart: 2, formal: 3 };

const marks = (n: number) => Array(n).fill("?").join(",");

export type Row = { id: number; slug: string; name: string; category: string; gender: ProductSummary["gender"]; price: number };
export type VariantRow = { product_id: number; vi: string; color: string; color_hex: string; size: string; stock: number };
export type ImageRow = { product_id: number; color: string | null; url: string };

const DETAIL = new Set<string>(detailPhotos);
/** True when the photo is an H&M detail shot (cuff, close-up, label), not the whole garment (seed/detail_photos.py). */
export const isDetailPhoto = (url: string) => DETAIL.has(url.slice(url.lastIndexOf("/") + 1));

// Summary fields from one product's own variants and images (list and detail share this).
export function summarize(r: Row, vv: VariantRow[], images: ImageRow[]): ProductSummary {
	const imgOf = (vi: string) => (images.find((i) => i.color === vi) ?? images.find((i) => i.color === null) ?? images[0])?.url ?? "";
	const colors = new Map<string, { name: string; hex: string; image: string }>();
	for (const v of vv) if (!colors.has(v.vi)) colors.set(v.vi, { name: v.color, hex: v.color_hex, image: imgOf(v.vi) });
	const list = [...colors.values()];
	return {
		...r,
		image: (list.find((c) => !isDetailPhoto(c.image)) ?? list[0])?.image ?? "", // the cover is a whole-garment photo when any colour has one
		colors: list,
		sizes: [...new Set(vv.map((v) => v.size))].sort(bySize),
		inStock: vv.some((v) => v.stock > 0),
	};
}

const CANDIDATES = 30;

// tags is JSON {vi, en}; a null or malformed row (hand-edited) must not break search.
export function parseTags(raw: string | null): { vi: string[]; en: string[] } {
	try {
		const t = JSON.parse(raw ?? "null");
		return { vi: Array.isArray(t?.vi) ? t.vi : [], en: Array.isArray(t?.en) ? t.en : [] };
	} catch {
		return { vi: [], en: [] };
	}
}

// Singular forms of a plural word (the FTS index has no stemmer); "-ies" gives both "-y" and "-ie" (hoodies, cities).
const singulars = (w: string): string[] =>
	w.length <= 3 ? [] : w.endsWith("ies") ? [w.slice(0, -3) + "y", w.slice(0, -1)] : /(ss|sh|ch|x)es$/.test(w) ? [w.slice(0, -2)] : w.endsWith("s") && !w.endsWith("ss") ? [w.slice(0, -1)] : [];

// Words become quoted FTS5 phrases (embedded quotes doubled) so user text cannot inject FTS syntax; each word is OR'ed with its singular forms.
export const ftsMatch = (words: string[]): string => words.flatMap((w) => [w, ...singulars(w)]).map((w) => `"${w.replaceAll('"', '""')}"`).join(" OR ");

export async function listProducts(env: Env, q: ProductQuery): Promise<{ items: ProductSummary[]; total: number }> {
	const db = env.DB;
	const where = ["p.is_active = 1"];
	const args: (string | number)[] = [];
	const variantExists = (cond: string) => `EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND ${cond})`;

	// A word with no letter or digit is dropped.
	const words = normalizeVi(q.q ?? "").split(" ").filter((w) => /[a-z0-9]/.test(w)).slice(0, 8);
	const match = ftsMatch(words);
	if (q.category) (where.push("c.slug = ?"), args.push(q.category));
	if (q.gender) (where.push("p.gender = ?"), args.push(q.gender));
	if (q.min_price !== undefined) (where.push("p.price >= ?"), args.push(q.min_price));
	if (q.max_price !== undefined) (where.push("p.price <= ?"), args.push(q.max_price));
	if (q.occasion) (where.push("EXISTS (SELECT 1 FROM json_each(p.occasions) WHERE value = ?)"), args.push(q.occasion));
	if (q.season) (where.push("EXISTS (SELECT 1 FROM json_each(p.seasons) WHERE value = ?)"), args.push(q.season));
	if (q.size) (where.push(variantExists("v.size = ? AND v.stock > 0")), args.push(q.size.toUpperCase()));
	if (q.style) (where.push("p.formality = ?"), args.push(STYLE_FORMALITY[q.style]));
	if (q.include_sold_out !== "1") where.push(variantExists("v.stock > 0"));
	const excluded = (q.exclude_colors ?? "").split(",").map(normalizeVi).filter(Boolean);
	if (q.color || excluded.length) {
		// SQLite can't strip accents, so resolve the params to the exact stored names first.
		const { results } = await db.prepare("SELECT DISTINCT color, color_en FROM variants").all<{ color: string; color_en: string }>();
		const resolve = (wants: string[]) => results.filter((r) => wants.includes(normalizeVi(r.color)) || wants.includes(normalizeVi(r.color_en))).map((r) => r.color);
		if (q.color) {
			const names = resolve([normalizeVi(q.color)]);
			where.push(names.length ? variantExists(`v.color IN (${marks(names.length)})`) : "0");
			args.push(...names);
		}
		// Keep a product only when some in-stock variant has a colour outside the list; unknown names exclude nothing.
		const out = resolve(excluded);
		if (out.length) (where.push(variantExists(`v.stock > 0 AND v.color NOT IN (${marks(out.length)})`)), args.push(...out));
	}

	const cols = `p.id, p.slug, ${loc("p.name")} AS name, ${loc("c.name")} AS category, p.gender, p.price`;
	const join = `JOIN categories c ON c.id = p.category_id`;
	let rows: Row[];
	let total: number;
	if (match) {
		// BM25 candidates (title weighs 10x body); sort/page/limit apply after the rerank (price sorts only; otherwise the ranking is the order).
		const found = await db
			.prepare(`SELECT ${cols} FROM products_fts JOIN products p ON p.id = products_fts.rowid ${join} WHERE products_fts MATCH ? AND ${where.join(" AND ")} ORDER BY bm25(products_fts, 10, 1) LIMIT ${CANDIDATES}`)
			.bind(match, ...args)
			.all<Row>();
		rows = found.results;
		total = rows.length;
	} else {
		const from = `FROM products p ${join} WHERE ${where.join(" AND ")}`;
		const [page, count] = await db.batch<Row & { total?: number }>([
			db.prepare(`SELECT ${cols} ${from} ORDER BY ${ORDER_BY[q.sort ?? "newest"]} LIMIT ? OFFSET ?`).bind(...args, q.limit, (q.page - 1) * q.limit),
			db.prepare(`SELECT COUNT(*) AS total ${from}`).bind(...args),
		]);
		rows = page.results as Row[];
		total = (count.results[0] as { total: number }).total;
	}
	if (!rows.length) return { items: [], total };

	const ids = rows.map((r) => r.id);
	const [vs, imgs] = await db.batch([
		db
			.prepare(`SELECT product_id, color AS vi, ${loc("color")} AS color, color_hex, size, stock FROM variants WHERE product_id IN (${marks(ids.length)}) ORDER BY id`)
			.bind(...ids),
		db.prepare(`SELECT product_id, color, url FROM product_images WHERE product_id IN (${marks(ids.length)}) ORDER BY sort, id`).bind(...ids),
	]);
	const variants = vs.results as VariantRow[];
	const images = imgs.results as ImageRow[];

	const items = rows.map((r) => summarize(r, variants.filter((v) => v.product_id === r.id), images.filter((i) => i.product_id === r.id)));
	if (!match) return { items, total };

	// Jev reads the text that describes each product.
	const { results: extra } = await db
		.prepare(`SELECT id, name, name_en, description, material, fit, tags FROM products WHERE id IN (${marks(ids.length)})`)
		.bind(...ids)
		.all<{ id: number; name: string; name_en: string; description: string | null; material: string | null; fit: string | null; tags: string | null }>();
	const wantColor = q.color ? normalizeVi(q.color) : "";
	const candidates = items.map((it): Candidate & { it: ProductSummary } => {
		const x = extra.find((e) => e.id === it.id)!;
		const tags = parseTags(x.tags);
		const colors = variants.filter((v) => v.product_id === it.id);
		const text = [x.name_en || x.name, `category: ${it.category}`, `colours: ${[...new Set(colors.map((v) => v.color))].join(", ")}`, x.material, x.fit, tags.en.join(", "), x.description?.slice(0, 200)].filter(Boolean).join(" | ");
		const image = it.colors.find((c) => wantColor && normalizeVi(c.name) === wantColor)?.image ?? it.image;
		return { id: it.id, text, image: image || undefined, it };
	});
	const kept = (await rerank(env, q.q!, candidates)).items.map((c) => c.it);
	// price sorts apply after the rerank (stable); newest, or no sort, keeps the rerank order.
	if (q.sort === "price_asc") kept.sort((a, b) => a.price - b.price);
	else if (q.sort === "price_desc") kept.sort((a, b) => b.price - a.price);
	return { items: kept.slice((q.page - 1) * q.limit, q.page * q.limit), total: kept.length };
}

type DetailRow = Row & { description: string | null; material: string | null; fit: string | null; occasions: string; seasons: string; formality: number; pattern: ProductDetail["pattern"] };

export async function getProduct(db: D1Database, by: "slug" | "id", key: string | number, ): Promise<ProductDetail | null> {
	const mine = `product_id = (SELECT id FROM products WHERE is_active = 1 AND ${by} = ?)`;
	const [prod, vs, imgs] = await db.batch([
		db
			.prepare(
				`SELECT p.id, p.slug, ${loc("p.name")} AS name, ${loc("c.name")} AS category, p.gender, p.price, ${loc("p.description")} AS description, ${loc("p.material")} AS material, ${loc("p.fit")} AS fit, p.occasions, p.seasons, p.formality, p.pattern FROM products p JOIN categories c ON c.id = p.category_id WHERE p.is_active = 1 AND p.${by} = ?`,
			)
			.bind(key),
		db.prepare(`SELECT id, product_id, color AS vi, ${loc("color")} AS color, color_hex, size, sku, stock FROM variants WHERE ${mine} ORDER BY id`).bind(key),
		db.prepare(`SELECT product_id, color, url FROM product_images WHERE ${mine} ORDER BY sort, id`).bind(key),
	]);
	const r = prod.results[0] as DetailRow | undefined;
	if (!r) return null;
	const variants = vs.results as (VariantRow & { id: number; sku: string })[];
	const images = imgs.results as ImageRow[];
	const { description, material, fit, occasions, seasons, formality, pattern, ...row } = r;
	const name = new Map(variants.map((v) => [v.vi, v.color])); // image colours use the base column, variants may show the _en name
	return {
		...summarize(row, variants, images),
		formality,
		pattern,
		description: description ?? "",
		material: material ?? "",
		fit: fit ?? "",
		occasions: JSON.parse(occasions),
		seasons: JSON.parse(seasons),
		images: images.map((i) => ({ url: i.url, color: i.color === null ? null : (name.get(i.color) ?? i.color) })),
		variants: variants.map((v) => ({ id: v.id, color: v.color, colorHex: v.color_hex, size: v.size, sku: v.sku, stock: v.stock })),
	};
}

export async function listCategories(db: D1Database): Promise<{ slug: string; name: string }[]> {
	const { results } = await db.prepare(`SELECT slug, ${loc("name")} AS name FROM categories ORDER BY sort, id`).all<{ slug: string; name: string }>();
	return results;
}
