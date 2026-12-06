import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import seedSql from "./helpers/seed.vi.sql?raw";
import type { ProductSummary } from "../../shared/contracts";
import { normalizeVi } from "../../shared/rules";
import app from "../index";
import { resetDb } from "./helpers/db";

type List = { items: ProductSummary[]; total: number };
const get = async (qs = "") => {
	const res = await app.request(`/api/products${qs}`, {}, env);
	return { res, body: (await res.json()) as List };
};

describe("GET /api/products", () => {
	beforeAll(() => resetDb(env, seedSql));

	it("filters category+gender+color+max_price", async () => {
		const { body } = await get(`?category=ao-so-mi&gender=men&color=${encodeURIComponent("trắng")}&max_price=500000&limit=48`);
		expect(body.items.length).toBeGreaterThan(0);
		for (const p of body.items) {
			expect(p.price).toBeLessThanOrEqual(500000);
			expect(p.gender).toBe("men");
			expect(p.colors.map((c) => c.name)).toContain("trắng");
		}
	});

	it("color filter is accent-insensitive and accepts English", async () => {
		const vi = await get("?color=trang&limit=48");
		const en = await get("?color=white&limit=48");
		expect(vi.body.total).toBeGreaterThan(0);
		expect(en.body.total).toBe(vi.body.total);
	});

	it("q matches name accent-insensitively", async () => {
		const { body } = await get("?q=so%20mi&limit=48");
		expect(body.total).toBeGreaterThan(0);
		expect(body.items.some((p) => normalizeVi(p.name).includes("so mi"))).toBe(true);
	});

	it("size filter only returns products with that size in stock", async () => {
		const { body } = await get("?size=XL&limit=48");
		expect(body.items.length).toBeGreaterThan(0);
		const ids = body.items.map((p) => p.id);
		const bad = await env.DB.prepare(
			`SELECT p.id FROM products p WHERE p.id IN (${ids.map(() => "?").join(",")})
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
		expect(p1.body.total).toBeGreaterThanOrEqual(290);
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

	it("season filter", async () => {
		const { body } = await get("?season=mua-dong&limit=48");
		expect(body.items.length).toBeGreaterThan(0);
		const rows = await env.DB.prepare(
			`SELECT id FROM products WHERE id IN (${body.items.map(() => "?").join(",")}) AND NOT EXISTS (SELECT 1 FROM json_each(seasons) WHERE value = 'mua-dong')`,
		).bind(...body.items.map((p) => p.id)).all();
		expect(rows.results).toEqual([]);
	});

	it("style maps casual/smart/formal to formality 1/2/3", async () => {
		for (const [style, f] of [["casual", 1], ["smart", 2], ["formal", 3]] as const) {
			const { body } = await get(`?style=${style}&limit=48`);
			const expected = (await env.DB.prepare("SELECT COUNT(*) AS n FROM products WHERE is_active = 1 AND formality = ?").bind(f).first<{ n: number }>())!.n;
			expect(body.total, style).toBe(expected);
			expect(body.total).toBeGreaterThan(0);
			const ids = body.items.map((p) => p.id);
			const bad = await env.DB.prepare(`SELECT id FROM products WHERE id IN (${ids.map(() => "?").join(",")}) AND formality != ?`).bind(...ids, f).all();
			expect(bad.results, style).toEqual([]);
		}
		expect((await get("?style=wild")).res.status).toBe(400);
	});

	it("exclude_colors keeps only products with an in-stock variant in another colour (vi or en, accent-insensitive)", async () => {
		const all = (await get("?limit=48")).body.total;
		const vi = await get("?exclude_colors=" + encodeURIComponent("đen, trắng") + "&limit=48");
		const en = await get("?exclude_colors=black,white&limit=48");
		expect(vi.body.total).toBeLessThan(all);
		expect(en.body.total).toBe(vi.body.total);
		const ids = vi.body.items.map((p) => p.id);
		const bad = await env.DB.prepare(
			`SELECT p.id FROM products p WHERE p.id IN (${ids.map(() => "?").join(",")})
			 AND NOT EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND v.stock > 0 AND v.color NOT IN ('đen', 'trắng'))`,
		).bind(...ids).all();
		expect(bad.results).toEqual([]);
		expect((await get("?exclude_colors=nosuchcolour&limit=48")).body.total).toBe(all); // unknown names exclude nothing
	});

	it("exclude_colors does not count a sold-out colour as an alternative", async () => {
		const p = (await env.DB.prepare("SELECT p.id, p.price, c.slug FROM products p JOIN categories c ON c.id = p.category_id WHERE (SELECT COUNT(DISTINCT color) FROM variants WHERE product_id = p.id) >= 2 LIMIT 1").first<{ id: number; price: number; slug: string }>())!;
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
		const id = (await env.DB.prepare("SELECT MIN(id) AS id FROM products").first<{ id: number }>())!.id;
		const stocks = await env.DB.prepare("SELECT id, stock FROM variants WHERE product_id = ?").bind(id).all<{ id: number; stock: number }>();
		await env.DB.prepare("UPDATE variants SET stock = 0 WHERE product_id = ?").bind(id).run();
		try {
			expect((await get("?limit=1")).body.total).toBe(before - 1);
			expect((await get("?limit=48&include_sold_out=0")).body.items.map((p) => p.id)).not.toContain(id);
			const shown = await get("?limit=1&include_sold_out=1");
			expect(shown.body.total).toBe(before);
			const row = (await env.DB.prepare("SELECT p.price, c.slug FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = ?").bind(id).first<{ price: number; slug: string }>())!;
			const one = await get(`?category=${row.slug}&min_price=${row.price}&max_price=${row.price}&include_sold_out=1&limit=48`);
			expect(one.body.items.find((p) => p.id === id)?.inStock).toBe(false);
		} finally {
			for (const v of stocks.results) await env.DB.prepare("UPDATE variants SET stock = ? WHERE id = ?").bind(v.stock, v.id).run();
		}
	});

	it("sort=price_asc / price_desc also order a q search (BM25 path)", async () => {
		const asc = (await get("?q=quan%20jean&sort=price_asc&limit=48")).body.items.map((p) => p.price);
		const desc = (await get("?q=quan%20jean&sort=price_desc&limit=48")).body.items.map((p) => p.price);
		expect(asc.length).toBeGreaterThan(1);
		expect(asc).toEqual([...asc].sort((a, b) => a - b));
		expect(desc).toEqual([...desc].sort((a, b) => b - a));
		const relevance = (await get("?q=quan%20jean&limit=48")).body.items.map((p) => p.id);
		expect(new Set((await get("?q=quan%20jean&sort=price_asc&limit=48")).body.items.map((p) => p.id))).toEqual(new Set(relevance));
		expect((await get("?q=quan%20jean&sort=newest&limit=48")).body.items.map((p) => p.id)).toEqual(relevance); // newest = rerank order
	});

	it("q matches the fit text (accent-insensitive, both languages)", async () => {
		const skinny = await get("?q=skinny&limit=48");
		expect(skinny.body.total).toBeGreaterThan(0);
		const oversized = await get("?q=oversized&limit=48");
		expect(oversized.body.total).toBeGreaterThan(0);
		const vi = await get("?q=" + encodeURIComponent("ôm dáng") + "&limit=48");
		expect(vi.body.total).toBeGreaterThan(0);
	});

	it("lang=en returns English names", async () => {
		const vi = await get("?category=ao-khoac&limit=1");
		const en = await get("?category=ao-khoac&limit=1&lang=en");
		expect(en.body.items[0].name).not.toBe(vi.body.items[0].name);
		expect(en.body.items[0].name).toMatch(/[a-z]/i);
		expect(en.body.items[0].category).toBe("Jackets & coats");
		const colorEn = await env.DB.prepare("SELECT color_en FROM variants WHERE product_id = ?").bind(en.body.items[0].id).all<{ color_en: string }>();
		expect(colorEn.results.map((r) => r.color_en)).toContain(en.body.items[0].colors[0].name);
	});

	it("q=warm jacket matches via English tags", async () => {
		const { body } = await get("?q=warm%20jacket&limit=48");
		expect(body.total).toBeGreaterThan(0);
	});

	it("item shape: image is first colour's image, sizes ordered, inStock", async () => {
		const { body } = await get("?category=quan&limit=5");
		for (const p of body.items) {
			expect(p.image).toBe(p.colors[0].image);
			expect(p.sizes).toEqual([...p.sizes].sort((a, b) => Number(a) - Number(b)));
			expect(typeof p.inStock).toBe("boolean");
		}
		const tops = (await get("?category=ao-thun&limit=1")).body.items[0];
		expect(tops.sizes).toEqual(["S", "M", "L", "XL"].filter((s) => tops.sizes.includes(s)));
	});
});
