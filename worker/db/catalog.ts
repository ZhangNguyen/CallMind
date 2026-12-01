import type { ProductQuery, ProductSummary } from "../../shared/contracts";
import { normalizeVi } from "../../shared/rules";

const ORDER_BY = {
	newest: "p.created_at DESC, p.id DESC",
	price_asc: "p.price ASC, p.id ASC",
	price_desc: "p.price DESC, p.id DESC",
};

// Letter sizes by garment order, then numeric (waist) sizes ascending. shortcut: unknown labels sort last, alphabetically.
const LETTERS = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "XXXL"];
const sizeRank = (s: string) => (LETTERS.includes(s) ? LETTERS.indexOf(s) : Number.isFinite(Number(s)) ? 100 + Number(s) : 1e6);
const bySize = (a: string, b: string) => sizeRank(a) - sizeRank(b) || a.localeCompare(b);

const marks = (n: number) => Array(n).fill("?").join(",");

type Row = { id: number; slug: string; name: string; category: string; gender: ProductSummary["gender"]; price: number };
type VariantRow = { product_id: number; vi: string; color: string; color_hex: string; size: string; stock: number };
type ImageRow = { product_id: number; color: string | null; url: string };

export async function listProducts(db: D1Database, q: ProductQuery): Promise<{ items: ProductSummary[]; total: number }> {
	const en = q.lang === "en";
	const where = ["p.is_active = 1"];
	const args: (string | number)[] = [];
	const variantExists = (cond: string) => `EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND ${cond})`;

	for (const w of normalizeVi(q.q ?? "").split(" ").filter(Boolean)) {
		where.push("p.search_text LIKE ? ESCAPE '!'");
		args.push(`%${w.replace(/[!%_]/g, "!$&")}%`);
	}
	if (q.category) (where.push("c.slug = ?"), args.push(q.category));
	if (q.gender) (where.push("p.gender = ?"), args.push(q.gender));
	if (q.min_price !== undefined) (where.push("p.price >= ?"), args.push(q.min_price));
	if (q.max_price !== undefined) (where.push("p.price <= ?"), args.push(q.max_price));
	if (q.occasion) (where.push("EXISTS (SELECT 1 FROM json_each(p.occasions) WHERE value = ?)"), args.push(q.occasion));
	if (q.season) (where.push("EXISTS (SELECT 1 FROM json_each(p.seasons) WHERE value = ?)"), args.push(q.season));
	if (q.size) (where.push(variantExists("v.size = ? AND v.stock > 0")), args.push(q.size.toUpperCase()));
	if (q.color) {
		// SQLite can't strip accents, so resolve the param to the exact stored names (either language) first.
		const want = normalizeVi(q.color);
		const { results } = await db.prepare("SELECT DISTINCT color, color_en FROM variants").all<{ color: string; color_en: string }>();
		const names = results.filter((r) => normalizeVi(r.color) === want || normalizeVi(r.color_en) === want).map((r) => r.color);
		where.push(names.length ? variantExists(`v.color IN (${marks(names.length)})`) : "0");
		args.push(...names);
	}

	const from = `FROM products p JOIN categories c ON c.id = p.category_id WHERE ${where.join(" AND ")}`;
	const [page, count] = await db.batch<Row & { total?: number }>([
		db
			.prepare(
				`SELECT p.id, p.slug, ${en ? "p.name_en" : "p.name"} AS name, ${en ? "c.name_en" : "c.name"} AS category, p.gender, p.price ${from} ORDER BY ${ORDER_BY[q.sort ?? "newest"]} LIMIT ? OFFSET ?`,
			)
			.bind(...args, q.limit, (q.page - 1) * q.limit),
		db.prepare(`SELECT COUNT(*) AS total ${from}`).bind(...args),
	]);
	const rows = page.results as Row[];
	const total = (count.results[0] as { total: number }).total;
	if (!rows.length) return { items: [], total };

	const ids = rows.map((r) => r.id);
	const [vs, imgs] = await db.batch([
		db
			.prepare(`SELECT product_id, color AS vi, ${en ? "color_en" : "color"} AS color, color_hex, size, stock FROM variants WHERE product_id IN (${marks(ids.length)}) ORDER BY id`)
			.bind(...ids),
		db.prepare(`SELECT product_id, color, url FROM product_images WHERE product_id IN (${marks(ids.length)}) ORDER BY sort, id`).bind(...ids),
	]);
	const variants = vs.results as VariantRow[];
	const images = imgs.results as ImageRow[];

	const items = rows.map((r): ProductSummary => {
		const vv = variants.filter((v) => v.product_id === r.id);
		const imgOf = (vi: string) => (images.find((i) => i.product_id === r.id && i.color === vi) ?? images.find((i) => i.product_id === r.id && i.color === null) ?? images.find((i) => i.product_id === r.id))?.url ?? "";
		const colors = new Map<string, { name: string; hex: string; image: string }>();
		for (const v of vv) if (!colors.has(v.vi)) colors.set(v.vi, { name: v.color, hex: v.color_hex, image: imgOf(v.vi) });
		const list = [...colors.values()];
		return {
			...r,
			image: list[0]?.image ?? "",
			colors: list,
			sizes: [...new Set(vv.map((v) => v.size))].sort(bySize),
			inStock: vv.some((v) => v.stock > 0),
		};
	});
	return { items, total };
}
