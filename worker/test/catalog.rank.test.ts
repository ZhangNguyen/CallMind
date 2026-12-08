import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import seedSql from "../../seed/seed.sql?raw";
import type { ProductSummary } from "../../shared/contracts";
import { normalizeVi } from "../../shared/rules";
import app from "../index";
import { resetDb } from "./helpers/db";

const get = async (qs: string) => {
	const res = await app.request(`/api/products${qs}`, {}, env);
	return { res, body: (await res.json()) as { items: ProductSummary[]; total: number } };
};
const names = (items: ProductSummary[]) => items.map((p) => normalizeVi(p.name));

describe("BM25 search on the English catalog (no OPENROUTER_API_KEY, so the BM25 path)", () => {
	beforeAll(() => resetDb(env, seedSql), 120_000);

	it("a product-type query puts that type first", async () => {
		const { body } = await get("?q=blazer&limit=48");
		expect(body.items.length).toBeGreaterThanOrEqual(3);
		for (const p of body.items.slice(0, 3)) expect(normalizeVi(`${p.name} ${p.category}`)).toContain("blazer");
	});

	it("filters still apply with q", async () => {
		const { body } = await get("?q=jacket&gender=men&max_price=6000&limit=48");
		expect(body.items.length).toBeGreaterThan(0);
		for (const p of body.items) {
			expect(p.gender).toBe("men");
			expect(p.price).toBeLessThanOrEqual(6000);
		}
	});

	it("user text with FTS syntax (quotes, *, OR) does not error", async () => {
		for (const q of ['"shirt', "shirt* OR coat", "NEAR(a b) -x", '"', "*", "a:b", "(((", "shirt AND NOT"]) {
			const { res } = await get(`?q=${encodeURIComponent(q)}`);
			expect(res.status, q).toBe(200);
		}
	});

	it("lang=en with q is accepted and returns English names", async () => {
		const { res, body } = await get("?q=jeans&lang=en&limit=48");
		expect(res.status).toBe(200);
		expect(body.items.length).toBeGreaterThan(0);
		expect(names(body.items).join(" ")).toMatch(/jeans/);
	});

	it("total and page=2 work with q", async () => {
		const p1 = await get("?q=jacket&limit=5&page=1");
		const p2 = await get("?q=jacket&limit=5&page=2");
		const total = p1.body.total;
		expect(total).toBeGreaterThan(10); // BM25 keeps up to 30 candidates
		expect(p2.body.total).toBe(total);
		expect(p1.body.items).toHaveLength(5);
		expect(p2.body.items).toHaveLength(5);
		expect(new Set([...p1.body.items, ...p2.body.items].map((p) => p.id)).size).toBe(10);
		expect((await get(`?q=jacket&limit=5&page=${Math.ceil(total / 5) + 1}`)).body.items).toHaveLength(0);
	});

	it("a product with null or malformed tags does not break q", async () => {
		const { body: before } = await get("?q=jacket&limit=48");
		for (const id of before.items.slice(0, 2).map((p) => p.id)) await env.DB.prepare("UPDATE products SET tags = 'not json' WHERE id = ?").bind(id).run();
		await env.DB.prepare("UPDATE products SET tags = 'null' WHERE id = ?").bind(before.items[2].id).run();
		const { res, body } = await get("?q=jacket&limit=48");
		expect(res.status).toBe(200);
		expect(body.items.length).toBe(before.items.length);
	});
});

// The skirt repeats the words in its body; only the 10x title weight puts the shirt first.
const fixture = `
INSERT INTO categories (id, slug, name, sort) VALUES (1, 'shirt', 'Shirt', 1), (2, 'skirt', 'Skirt', 2);
INSERT INTO products (id, slug, name, category_id, gender, price, search_text) VALUES
  (1, 'skirt', 'Pleated skirt', 2, 'women', 3000, 'x'),
  (2, 'shirt', 'White shirt', 1, 'women', 3000, 'x');
INSERT INTO products_fts (rowid, title, body) VALUES
  (1, 'pleated skirt skirt', 'goes with white shirt white shirt white shirt white shirt'),
  (2, 'white shirt white shirt', 'white shirt');
`;

describe("BM25 weighting", () => {
	beforeAll(() => resetDb(env, fixture));
	it("bm25 ranks a name match above a description-only match", async () => {
		const { body } = await get("?q=white%20shirt&include_sold_out=1"); // the fixture has no variants
		expect(body.items.map((p) => p.id)).toEqual([2, 1]);
	});
	it("a plural query finds the singular-titled product", async () => {
		const { body } = await get("?q=skirts&include_sold_out=1");
		expect(body.items.map((p) => p.id)).toEqual([1]);
	});
});
