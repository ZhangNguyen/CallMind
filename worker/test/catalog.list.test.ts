import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import seedSql from "../../seed/seed.sql?raw";
import type { ProductSummary } from "../../shared/contracts";
import { normalizeVi } from "../../shared/rules";
import app from "../index";
import { resetDb } from "./helpers/db";

type List = { items: ProductSummary[]; total: number };
const get = async (qs = "") => {
	const res = await app.request(`/api/products${qs}`, {}, env);
	return { res, body: (await res.json()) as List };
};
const marks = (n: number) => Array(n).fill("?").join(",");

describe("GET /api/products", () => {
	beforeAll(() => resetDb(env, seedSql), 120_000);

	it("filters category+gender+color+max_price", async () => {
		const { body } = await get("?category=shirt&gender=women&color=White&max_price=3500&limit=48");
		expect(body.items.length).toBeGreaterThan(0);
		for (const p of body.items) {
			expect(p.price).toBeLessThanOrEqual(3500);
			expect(p.gender).toBe("women");
			expect(p.category).toBe("Shirt");
			expect(p.colors.map((c) => c.name)).toContain("White");
		}
	});

	it("color filter ignores case and spacing; exact names only", async () => {
		const exact = await get("?color=Off%20White&limit=48");
		const loose = await get("?color=%20off%20%20WHITE%20&limit=48");
		expect(exact.body.total).toBeGreaterThan(0);
		expect(loose.body.total).toBe(exact.body.total);
		expect((await get("?color=white&limit=1")).body.total).not.toBe(exact.body.total); // "White" is not "Off White"
		expect((await get("?color=whit&limit=1")).body.total).toBe(0);
	});

	it("q matches the name", async () => {
		const { body } = await get("?q=blazer&limit=48");
		expect(body.total).toBeGreaterThan(0);
		expect(body.items.some((p) => normalizeVi(p.name).includes("blazer"))).toBe(true);
	});

	it("size filter only returns products with that size in stock", async () => {
		const { body } = await get("?size=XL&limit=48");
		expect(body.items.length).toBeGreaterThan(0);
		const ids = body.items.map((p) => p.id);
		const bad = await env.DB.prepare(
			`SELECT p.id FROM products p WHERE p.id IN (${marks(ids.length)})
			 AND NOT EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND v.size = 'XL' AND v.stock > 0)`,
		).bind(...ids).all();
		expect(bad.results).toEqual([]);
	});

	it("sort=price_asc is ascending", async () => {
		const { body } = await get("?sort=price_asc&limit=48");
		const prices = body.items.map((p) => p.price);
		expect(prices).toEqual([...prices].sort((a, b) => a - b));
	});

	it("page/limit/total are consistent", async () => {
		const p1 = await get("?limit=10&page=1&sort=price_asc");
		const p2 = await get("?limit=10&page=2&sort=price_asc");
		expect(p1.body.items).toHaveLength(10);
		expect(p2.body.items).toHaveLength(10);
		expect(p1.body.total).toBe(p2.body.total);
		expect(p1.body.total).toBeGreaterThan(5000); // 6,200 products, a few sold out
		const ids = new Set([...p1.body.items, ...p2.body.items].map((p) => p.id));
		expect(ids.size).toBe(20);
		const last = await get(`?limit=48&page=${Math.ceil(p1.body.total / 48)}`);
		expect(last.body.items).toHaveLength(p1.body.total % 48 || 48);
		expect((await get("?limit=48&page=999")).body.items).toEqual([]);
	});

	it("limit=49 returns 400 VALIDATION", async () => {
		const { res, body } = await get("?limit=49");
		expect(res.status).toBe(400);
		expect(body).toMatchObject({ error: "VALIDATION" });
		expect((body as unknown as { details: unknown }).details).toBeDefined();
	});

	it("hides inactive products", async () => {
		const before = (await get("?limit=1")).body.total;
		await env.DB.prepare("UPDATE products SET is_active = 0 WHERE id = (SELECT MIN(id) FROM products)").run();
		expect((await get("?limit=1")).body.total).toBe(before - 1);
		await env.DB.prepare("UPDATE products SET is_active = 1").run();
	});

	// The graph catalog carries no seasons or formality: the filters work on whatever the rows hold (a hand-edited row can set them).
	it("season filter", async () => {
		await env.DB.prepare("UPDATE products SET seasons = '[\"winter\"]' WHERE id IN (SELECT id FROM products ORDER BY id LIMIT 5)").run();
		try {
			const { body } = await get("?season=winter&limit=48");
			expect(body.total).toBeLessThanOrEqual(5);
			expect(body.items.length).toBeGreaterThan(0);
			const rows = await env.DB.prepare(
				`SELECT id FROM products WHERE id IN (${marks(body.items.length)}) AND NOT EXISTS (SELECT 1 FROM json_each(seasons) WHERE value = 'winter')`,
			).bind(...body.items.map((p) => p.id)).all();
			expect(rows.results).toEqual([]);
		} finally {
			await env.DB.prepare("UPDATE products SET seasons = '[]'").run();
		}
	});

	it("style maps casual/smart/formal to formality 1/2/3", async () => {
		await env.DB.batch([
			env.DB.prepare("UPDATE products SET formality = 2 WHERE id IN (SELECT id FROM products ORDER BY id LIMIT 3)"),
			env.DB.prepare("UPDATE products SET formality = 3 WHERE id IN (SELECT id FROM products ORDER BY id DESC LIMIT 3)"),
		]);
		try {
			for (const [style, f] of [["casual", 1], ["smart", 2], ["formal", 3]] as const) {
				const { body } = await get(`?style=${style}&limit=48`);
				const expected = (await env.DB.prepare("SELECT COUNT(*) AS n FROM products WHERE is_active = 1 AND formality = ? AND EXISTS (SELECT 1 FROM variants v WHERE v.product_id = products.id AND v.stock > 0)").bind(f).first<{ n: number }>())!.n;
				expect(body.total, style).toBe(expected);
				expect(body.total).toBeGreaterThan(0);
				const ids = body.items.map((p) => p.id);
				const bad = await env.DB.prepare(`SELECT id FROM products WHERE id IN (${marks(ids.length)}) AND formality != ?`).bind(...ids, f).all();
				expect(bad.results, style).toEqual([]);
			}
			expect((await get("?style=wild")).res.status).toBe(400);
		} finally {
			await env.DB.prepare("UPDATE products SET formality = 1").run();
		}
	});

	it("exclude_colors keeps only products with an in-stock variant in another colour (any case)", async () => {
		const all = (await get("?limit=48")).body.total;
		const a = await get("?exclude_colors=" + encodeURIComponent("Black, White") + "&limit=48");
		const b = await get("?exclude_colors=black,white&limit=48");
		expect(a.body.total).toBeLessThan(all);
		expect(b.body.total).toBe(a.body.total);
		const ids = a.body.items.map((p) => p.id);
		const bad = await env.DB.prepare(
			`SELECT p.id FROM products p WHERE p.id IN (${marks(ids.length)})
			 AND NOT EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND v.stock > 0 AND v.color NOT IN ('Black', 'White'))`,
		).bind(...ids).all();
		expect(bad.results).toEqual([]);
		expect((await get("?exclude_colors=nosuchcolour&limit=48")).body.total).toBe(all); // unknown names exclude nothing
	});

	// A product of the smallest category, so category + exact price lists it within one page of 48.
	const smallCategoryProduct = (extra = "") =>
		env.DB.prepare(
			`SELECT p.id, p.price, c.slug FROM products p JOIN categories c ON c.id = p.category_id WHERE 1 = 1 ${extra}
			 ORDER BY (SELECT COUNT(*) FROM products WHERE category_id = p.category_id), p.id LIMIT 1`,
		).first<{ id: number; price: number; slug: string }>();

	it("exclude_colors does not count a sold-out colour as an alternative", async () => {
		const p = (await smallCategoryProduct("AND (SELECT COUNT(DISTINCT color) FROM variants WHERE product_id = p.id) >= 2"))!;
		const colors = (await env.DB.prepare("SELECT DISTINCT color FROM variants WHERE product_id = ? ORDER BY color").bind(p.id).all<{ color: string }>()).results.map((r) => r.color);
		const saved = (await env.DB.prepare("SELECT id, stock FROM variants WHERE product_id = ?").bind(p.id).all<{ id: number; stock: number }>()).results;
		const listed = async (exclude: string) => (await get(`?category=${p.slug}&min_price=${p.price}&max_price=${p.price}&exclude_colors=${encodeURIComponent(exclude)}&limit=48`)).body.items.map((i) => i.id);
		try {
			await env.DB.prepare("UPDATE variants SET stock = 5 WHERE product_id = ?").bind(p.id).run();
			expect(await listed(colors[0])).toContain(p.id); // the other colour is in stock
			await env.DB.prepare("UPDATE variants SET stock = 0 WHERE product_id = ? AND color != ?").bind(p.id, colors[0]).run();
			expect(await listed(colors[0])).not.toContain(p.id); // the only other colour is sold out
		} finally {
			for (const v of saved) await env.DB.prepare("UPDATE variants SET stock = ? WHERE id = ?").bind(v.stock, v.id).run();
		}
	});

	it("sold-out products are hidden by default and listed with include_sold_out=1", async () => {
		const before = (await get("?limit=1")).body.total;
		const row = (await smallCategoryProduct("AND EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND v.stock > 0)"))!;
		const id = row.id;
		const stocks = await env.DB.prepare("SELECT id, stock FROM variants WHERE product_id = ?").bind(id).all<{ id: number; stock: number }>();
		await env.DB.prepare("UPDATE variants SET stock = 0 WHERE product_id = ?").bind(id).run();
		try {
			expect((await get("?limit=1")).body.total).toBe(before - 1);
			expect((await get("?limit=48&include_sold_out=0")).body.items.map((p) => p.id)).not.toContain(id);
			const shown = await get("?limit=1&include_sold_out=1");
			expect(shown.body.total).toBeGreaterThanOrEqual(before);
			const one = await get(`?category=${row.slug}&min_price=${row.price}&max_price=${row.price}&include_sold_out=1&limit=48`);
			expect(one.body.items.find((p) => p.id === id)?.inStock).toBe(false);
		} finally {
			for (const v of stocks.results) await env.DB.prepare("UPDATE variants SET stock = ? WHERE id = ?").bind(v.stock, v.id).run();
		}
	});

	it("sort=price_asc / price_desc also order a q search (BM25 path)", async () => {
		const asc = (await get("?q=jeans&sort=price_asc&limit=48")).body.items.map((p) => p.price);
		const desc = (await get("?q=jeans&sort=price_desc&limit=48")).body.items.map((p) => p.price);
		expect(asc.length).toBeGreaterThan(1);
		expect(asc).toEqual([...asc].sort((a, b) => a - b));
		expect(desc).toEqual([...desc].sort((a, b) => b - a));
		const relevance = (await get("?q=jeans&limit=48")).body.items.map((p) => p.id);
		expect(new Set((await get("?q=jeans&sort=price_asc&limit=48")).body.items.map((p) => p.id))).toEqual(new Set(relevance));
		expect((await get("?q=jeans&sort=newest&limit=48")).body.items.map((p) => p.id)).toEqual(relevance); // newest = rerank order
	});

	it("q matches the description and colour text", async () => {
		expect((await get("?q=padded&limit=48")).body.total).toBeGreaterThan(0);
		expect((await get("?q=greenish%20khaki&limit=48")).body.total).toBeGreaterThan(0);
	});

	it("lang=en is accepted and changes nothing: names, categories and colours are English", async () => {
		const plain = await get("?category=jacket&limit=1");
		const en = await get("?category=jacket&limit=1&lang=en");
		expect(en.body).toEqual(plain.body);
		expect(en.body.items[0].name).toMatch(/[a-z]/i);
		expect(en.body.items[0].category).toBe("Jacket");
		const colorEn = await env.DB.prepare("SELECT color_en FROM variants WHERE product_id = ?").bind(en.body.items[0].id).all<{ color_en: string }>();
		expect(colorEn.results.map((r) => r.color_en)).toContain(en.body.items[0].colors[0].name);
		expect((await get("?lang=vi")).res.status).toBe(400);
	});

	it("q=warm jacket matches the description words", async () => {
		const { body } = await get("?q=warm%20jacket&limit=48");
		expect(body.total).toBeGreaterThan(0);
	});

	it("item shape: image is first colour's image, sizes ordered, inStock", async () => {
		const { body } = await get("?category=trousers&limit=5");
		for (const p of body.items) {
			expect(p.image).toBe(p.colors[0].image);
			expect(p.sizes).toEqual([...p.sizes].sort((a, b) => Number(a) - Number(b)));
			expect(typeof p.inStock).toBe("boolean");
		}
		const tops = (await get("?category=t-shirt&limit=1")).body.items[0];
		expect(tops.sizes).toEqual(["S", "M", "L", "XL"].filter((s) => tops.sizes.includes(s)));
	});
});
