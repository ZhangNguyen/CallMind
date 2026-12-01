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
