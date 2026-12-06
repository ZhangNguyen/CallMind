import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import seedSql from "./helpers/seed.vi.sql?raw";
import type { ProductSummary } from "../../shared/contracts";
import { normalizeVi } from "../../shared/rules";
import app from "../index";
import { resetDb } from "./helpers/db";

const get = async (qs: string) => {
	const res = await app.request(`/api/products${qs}`, {}, env);
	return { res, body: (await res.json()) as { items: ProductSummary[]; total: number } };
};
const names = (items: ProductSummary[]) => items.map((p) => normalizeVi(p.name));

describe("BM25 search (no OPENROUTER_API_KEY, so the BM25 path)", () => {
	beforeAll(() => resetDb(env, seedSql));

	it("quan jean puts jeans first", async () => {
		const { body } = await get("?q=quan%20jean&limit=48");
		const top = names(body.items).slice(0, 3);
		expect(top).toHaveLength(3);
		for (const n of top) expect(n).toMatch(/quan.*jean|jean.*quan/);
	});

	it("filters still apply with q", async () => {
		const { body } = await get("?q=quan%20jean&gender=men&max_price=900000&limit=48");
		expect(body.items.length).toBeGreaterThan(0);
		for (const p of body.items) {
			expect(p.gender).toBe("men");
			expect(p.price).toBeLessThanOrEqual(900000);
		}
	});

	it("user text with FTS syntax (quotes, *, OR) does not error", async () => {
		for (const q of ['"so mi', "so* OR mi", "NEAR(a b) -x", '"', "*", "a:b", "(((", "áo AND NOT"]) {
			const { res } = await get(`?q=${encodeURIComponent(q)}`);
			expect(res.status, q).toBe(200);
		}
	});
});

describe("q with lang, paging and bad rows", () => {
	beforeAll(() => resetDb(env, seedSql));

	it("lang=en with q returns English names", async () => {
		const { res, body } = await get("?q=jeans&lang=en&limit=48");
		expect(res.status).toBe(200);
		expect(body.items.length).toBeGreaterThan(0);
		expect(body.items[0].name).toMatch(/jeans/i);
	});

	it("total and page=2 work with q", async () => {
		const p1 = await get("?q=quan%20jean&limit=5&page=1");
		const p2 = await get("?q=quan%20jean&limit=5&page=2");
		expect(p1.body.total).toBe(12); // BM25 fallback keeps 12
		expect(p2.body.total).toBe(12);
		expect(p1.body.items).toHaveLength(5);
		expect(p2.body.items).toHaveLength(5);
		expect(new Set([...p1.body.items, ...p2.body.items].map((p) => p.id)).size).toBe(10);
		expect((await get("?q=quan%20jean&limit=5&page=3")).body.items).toHaveLength(2);
	});

	it("a product with null or malformed tags does not break q", async () => {
		const { body: before } = await get("?q=quan%20jean&limit=48");
		for (const id of before.items.slice(0, 2).map((p) => p.id)) await env.DB.prepare("UPDATE products SET tags = 'not json' WHERE id = ?").bind(id).run();
		await env.DB.prepare("UPDATE products SET tags = 'null' WHERE id = ?").bind(before.items[2].id).run();
		const { res, body } = await get("?q=quan%20jean&limit=48");
		expect(res.status).toBe(200);
		expect(body.items.length).toBe(before.items.length);
	});
});

// The skirt repeats the words in its body; only the 10x title weight puts the shirt first.
const fixture = `
INSERT INTO categories (id, slug, name, sort) VALUES (1, 'ao-so-mi', 'Áo sơ mi', 1), (2, 'vay', 'Váy', 2);
INSERT INTO products (id, slug, name, category_id, gender, price, search_text) VALUES
  (1, 'skirt', 'Chân váy xếp ly', 2, 'women', 300000, 'x'),
  (2, 'shirt', 'Áo sơ mi trắng', 1, 'women', 300000, 'x');
INSERT INTO products_fts (rowid, title, body) VALUES
  (1, 'chan vay xep ly vay', 'phoi voi ao so mi trang ao so mi trang ao so mi trang ao so mi trang'),
  (2, 'ao so mi trang ao so mi', 'ao so mi trang');
`;

describe("BM25 weighting", () => {
	beforeAll(() => resetDb(env, fixture));
	it("bm25 ranks a name match above a description-only match", async () => {
		const { body } = await get("?q=so%20mi%20trang&include_sold_out=1"); // the fixture has no variants
		expect(body.items.map((p) => p.id)).toEqual([2, 1]);
	});
});
