import type { AdminProductInput, AdminVariantInput } from "../../shared/contracts";
import { pairRule, type OutfitItem } from "../../shared/outfit";
import { normalizeVi } from "../../shared/rules";
import { ftsTitle, searchText, type SearchInput } from "../../shared/search";
import type { Env } from "../env";
import { parseTags } from "./catalog";

export type AdminStats = { ordersToday: number; revenueToday: number; ordersTotal: number; voiceShare: number; callsToday: number };

const VN_OFFSET_MS = 7 * 3600_000; // shop day = Vietnam time (UTC+7, no DST)

export async function getStats(env: Env, now = Date.now()): Promise<AdminStats> {
	// Midnight Vietnam time as a UTC ISO string; stored timestamps are ISO, so string compare works.
	const since = new Date(Math.floor((now + VN_OFFSET_MS) / 86_400_000) * 86_400_000 - VN_OFFSET_MS).toISOString();
	const [o, c] = await env.DB.batch([
		env.DB.prepare(
			`SELECT COUNT(*) AS total, COALESCE(SUM(channel = 'voice'), 0) AS voice,
				COALESCE(SUM(created_at >= ?1), 0) AS today,
				COALESCE(SUM(CASE WHEN created_at >= ?1 AND status != 'cancelled' THEN total END), 0) AS revenue
			 FROM orders`,
		).bind(since),
		env.DB.prepare("SELECT COUNT(*) AS n FROM calls WHERE started_at >= ?").bind(since),
	]);
	const r = o.results[0] as { total: number; voice: number; today: number; revenue: number };
	return {
		ordersToday: r.today,
		revenueToday: r.revenue,
		ordersTotal: r.total,
		voiceShare: r.total ? r.voice / r.total : 0,
		callsToday: (c.results[0] as { n: number }).n,
	};
}

// ---- Products (Task 19) ----
// Every product write keeps three derived things in step, in the same D1 batch: products.search_text, the products_fts row (rowid = id) and the outfit_pairs rows.
export type Fail = { error: "NOT_FOUND" | "CATEGORY" | "CONFLICT" };
const CONFLICT: Fail = { error: "CONFLICT" };

export type AdminProduct = AdminProductInput & { id: number; slug: string; isActive: boolean; images: { url: string; color: string | null }[]; variants: (AdminVariantInput & { id: number })[] };

type ProductRow = {
	id: number; slug: string; name: string; name_en: string; description: string | null; description_en: string | null; material: string | null; material_en: string | null;
	fit: string | null; fit_en: string | null; category: string; gender: AdminProduct["gender"]; price: number; occasions: string; seasons: string; role: AdminProduct["role"];
	formality: number; pattern: AdminProduct["pattern"]; tags: string; is_active: number;
};
type VariantRow = { id: number; color: string; color_en: string; color_hex: string; size: string; sku: string; stock: number };

const SELECT_PRODUCT = `SELECT p.id, p.slug, p.name, p.name_en, p.description, p.description_en, p.material, p.material_en, p.fit, p.fit_en, c.slug AS category, p.gender, p.price,
	p.occasions, p.seasons, p.role, p.formality, p.pattern, p.tags, p.is_active FROM products p JOIN categories c ON c.id = p.category_id`;

export async function listAdminProducts(env: Env) {
	const { results } = await env.DB.prepare(
		`SELECT p.id, p.slug, p.name, p.name_en AS nameEn, c.slug AS category, p.gender, p.price, p.is_active AS isActive,
			COALESCE((SELECT SUM(stock) FROM variants v WHERE v.product_id = p.id), 0) AS stock,
			(SELECT url FROM product_images i WHERE i.product_id = p.id ORDER BY sort, id LIMIT 1) AS image
		 FROM products p JOIN categories c ON c.id = p.category_id ORDER BY p.id DESC`,
	).all<{ isActive: number }>();
	return results.map((r) => ({ ...r, isActive: r.isActive === 1 }));
}

export async function getAdminProduct(env: Env, id: number): Promise<AdminProduct | null> {
	const [p, vs, imgs] = await env.DB.batch([
		env.DB.prepare(`${SELECT_PRODUCT} WHERE p.id = ?`).bind(id),
		env.DB.prepare("SELECT id, color, color_en, color_hex, size, sku, stock FROM variants WHERE product_id = ? ORDER BY id").bind(id),
		env.DB.prepare("SELECT url, color FROM product_images WHERE product_id = ? ORDER BY sort, id").bind(id),
	]);
	const r = p.results[0] as ProductRow | undefined;
	if (!r) return null;
	return {
		id: r.id, slug: r.slug, isActive: r.is_active === 1,
		name: r.name, nameEn: r.name_en, description: r.description ?? "", descriptionEn: r.description_en ?? "", material: r.material ?? "", materialEn: r.material_en ?? "",
		fit: r.fit ?? "", fitEn: r.fit_en ?? "", category: r.category, gender: r.gender, price: r.price, occasions: JSON.parse(r.occasions), seasons: JSON.parse(r.seasons),
		role: r.role, formality: r.formality, pattern: r.pattern, tags: parseTags(r.tags),
		images: imgs.results as AdminProduct["images"],
		variants: (vs.results as VariantRow[]).map((v) => ({ id: v.id, color: v.color, colorEn: v.color_en, colorHex: v.color_hex, size: v.size, sku: v.sku, stock: v.stock })),
	} as AdminProduct;
}

const categoryOf = (env: Env, slug: string) => env.DB.prepare("SELECT id, name, name_en FROM categories WHERE slug = ?").bind(slug).first<{ id: number; name: string; name_en: string }>();

function ftsStatements(env: Env, id: number, s: SearchInput) {
	return [
		env.DB.prepare("DELETE FROM products_fts WHERE rowid = ?").bind(id),
		env.DB.prepare("INSERT INTO products_fts (rowid, title, body) VALUES (?, ?, ?)").bind(id, ftsTitle(s), searchText(s)),
	];
}

// Recomputes both directions of every pair this product is in; cobuy_lift of existing rows is kept (it comes from purchase data, not from rules).
async function pairStatements(env: Env, id: number, me: OutfitItem) {
	const [others, lifts] = await env.DB.batch([
		env.DB.prepare("SELECT id, gender, role, occasions, seasons, formality, pattern FROM products WHERE id != ?").bind(id),
		env.DB.prepare("SELECT product_id, partner_id, cobuy_lift FROM outfit_pairs WHERE (product_id = ?1 OR partner_id = ?1) AND cobuy_lift IS NOT NULL").bind(id),
	]);
	const lift = new Map((lifts.results as { product_id: number; partner_id: number; cobuy_lift: number }[]).map((l) => [`${l.product_id}-${l.partner_id}`, l.cobuy_lift]));
	const rows: (number | null)[][] = [];
	for (const o of others.results as (Omit<OutfitItem, "occasions" | "seasons"> & { id: number; occasions: string; seasons: string })[]) {
		const them: OutfitItem = { ...o, occasions: JSON.parse(o.occasions), seasons: JSON.parse(o.seasons) };
		const ab = pairRule(me, them), ba = pairRule(them, me);
		if (ab !== null) rows.push([id, o.id, ab, lift.get(`${id}-${o.id}`) ?? null]);
		if (ba !== null) rows.push([o.id, id, ba, lift.get(`${o.id}-${id}`) ?? null]);
	}
	// One JSON parameter: D1 allows only 100 bound values per statement.
	return [
		env.DB.prepare("DELETE FROM outfit_pairs WHERE product_id = ?1 OR partner_id = ?1").bind(id),
		...(rows.length
			? [env.DB.prepare("INSERT INTO outfit_pairs (product_id, partner_id, rule_score, cobuy_lift) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]') FROM json_each(?)").bind(JSON.stringify(rows))]
			: []),
	];
}

const searchInput = (p: AdminProductInput, cat: { name: string; name_en: string }, colors: { name: string; nameEn: string }[]): SearchInput => ({
	name: p.name, nameEn: p.nameEn, description: p.description, descriptionEn: p.descriptionEn, material: p.material, materialEn: p.materialEn, fit: p.fit, fitEn: p.fitEn,
	category: cat.name, categoryEn: cat.name_en, colors, tags: p.tags,
});

const imageStatements = (env: Env, id: number, images: { url: string; color: string | null }[]) => [
	env.DB.prepare("DELETE FROM product_images WHERE product_id = ?").bind(id),
	...images.map((i, n) => env.DB.prepare("INSERT INTO product_images (product_id, color, url, sort) VALUES (?, ?, ?, ?)").bind(id, i.color, i.url, n)),
];

const variantUpsert = (env: Env, id: number, v: AdminVariantInput) =>
	env.DB.prepare(
		`INSERT INTO variants (product_id, color, color_en, color_hex, size, sku, stock) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
		 ON CONFLICT(sku) DO UPDATE SET color = excluded.color, color_en = excluded.color_en, color_hex = excluded.color_hex, size = excluded.size, stock = excluded.stock
		 WHERE variants.product_id = excluded.product_id`,
	).bind(id, v.color, v.colorEn, v.colorHex, v.size, v.sku, v.stock);

async function run(env: Env, statements: D1PreparedStatement[]): Promise<Fail | null> {
	try {
		await env.DB.batch(statements);
		return null;
	} catch (e) {
		if (e instanceof Error && /UNIQUE|constraint/i.test(e.message)) return CONFLICT; // duplicate sku/slug/id; the batch rolled back
		throw e;
	}
}

const colorsOf = (vs: AdminVariantInput[]) => [...new Map(vs.map((v) => [v.color, { name: v.color, nameEn: v.colorEn }])).values()];

export async function createProduct(env: Env, input: AdminProductInput & { variants: AdminVariantInput[] }): Promise<{ id: number; slug: string } | Fail> {
	const cat = await categoryOf(env, input.category);
	if (!cat) return { error: "CATEGORY" };
	// shortcut: MAX(id)+1 races with a second admin; a clash fails the batch as CONFLICT and the admin retries.
	const id = (await env.DB.prepare("SELECT COALESCE(MAX(id), 0) + 1 AS id FROM products").first<{ id: number }>())?.id ?? 1;
	const slug = `${normalizeVi(input.name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "product"}-${id}`;
	const si = searchInput(input, cat, colorsOf(input.variants));
	const failed = await run(env, [
		env.DB.prepare(
			`INSERT INTO products (id, slug, name, description, category_id, gender, price, material, fit, occasions, search_text, name_en, description_en, material_en, fit_en, seasons, role, formality, pattern, tags)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).bind(id, slug, input.name, input.description, cat.id, input.gender, input.price, input.material, input.fit, JSON.stringify(input.occasions), searchText(si),
			input.nameEn, input.descriptionEn, input.materialEn, input.fitEn, JSON.stringify(input.seasons), input.role, input.formality, input.pattern, JSON.stringify(input.tags)),
		...ftsStatements(env, id, si),
		...(await pairStatements(env, id, input)),
		...imageStatements(env, id, input.images ?? []),
		...input.variants.map((v) => variantUpsert(env, id, v)),
	]);
	return failed ?? { id, slug };
}

export async function updateProduct(env: Env, id: number, input: AdminProductInput, isActive?: boolean): Promise<null | Fail> {
	const [cat, exists, vs] = await Promise.all([
		categoryOf(env, input.category),
		env.DB.prepare("SELECT id FROM products WHERE id = ?").bind(id).first(),
		env.DB.prepare("SELECT DISTINCT color, color_en FROM variants WHERE product_id = ?").bind(id).all<{ color: string; color_en: string }>(),
	]);
	if (!exists) return { error: "NOT_FOUND" };
	if (!cat) return { error: "CATEGORY" };
	const si = searchInput(input, cat, vs.results.map((v) => ({ name: v.color, nameEn: v.color_en })));
	return run(env, [
		env.DB.prepare(
			`UPDATE products SET name = ?, description = ?, category_id = ?, gender = ?, price = ?, material = ?, fit = ?, occasions = ?, search_text = ?, name_en = ?, description_en = ?, material_en = ?,
			 fit_en = ?, seasons = ?, role = ?, formality = ?, pattern = ?, tags = ?, is_active = COALESCE(?, is_active) WHERE id = ?`,
		).bind(input.name, input.description, cat.id, input.gender, input.price, input.material, input.fit, JSON.stringify(input.occasions), searchText(si), input.nameEn, input.descriptionEn,
			input.materialEn, input.fitEn, JSON.stringify(input.seasons), input.role, input.formality, input.pattern, JSON.stringify(input.tags), isActive === undefined ? null : Number(isActive), id),
		...ftsStatements(env, id, si),
		...(await pairStatements(env, id, input)),
		...(input.images ? imageStatements(env, id, input.images) : []),
	]);
}

/** Soft delete: the product stays for order history and comes back if an admin sets isActive again. */
export async function deactivateProduct(env: Env, id: number): Promise<boolean> {
	const r = await env.DB.prepare("UPDATE products SET is_active = 0 WHERE id = ?").bind(id).run();
	return r.meta.changes > 0;
}

// Full replace by SKU: a kept SKU keeps its variant id. A removed SKU is deleted, unless an order references it (FK): then it stays with stock 0.
export async function replaceVariants(env: Env, id: number, variants: AdminVariantInput[]): Promise<AdminProduct["variants"] | Fail> {
	const cur = await getAdminProduct(env, id);
	if (!cur) return { error: "NOT_FOUND" };
	const skus = JSON.stringify(variants.map((v) => v.sku));
	const taken = await env.DB.prepare("SELECT sku FROM variants WHERE product_id != ? AND sku IN (SELECT value FROM json_each(?))").bind(id, skus).first();
	if (taken) return CONFLICT;
	const cat = (await categoryOf(env, cur.category))!;
	const gone = "product_id = ?1 AND sku NOT IN (SELECT value FROM json_each(?2))";
	const si = searchInput(cur, cat, colorsOf(variants));
	const failed = await run(env, [
		...variants.map((v) => variantUpsert(env, id, v)),
		env.DB.prepare(`UPDATE variants SET stock = 0 WHERE ${gone} AND id IN (SELECT variant_id FROM order_items)`).bind(id, skus),
		env.DB.prepare(`DELETE FROM variants WHERE ${gone} AND id NOT IN (SELECT variant_id FROM order_items)`).bind(id, skus),
		env.DB.prepare("UPDATE products SET search_text = ? WHERE id = ?").bind(searchText(si), id),
		...ftsStatements(env, id, si),
	]);
	return failed ?? (await getAdminProduct(env, id))!.variants;
}
