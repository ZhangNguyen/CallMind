import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import seedSql from "../../seed/seed.sql?raw";
import { isNeutral } from "../../shared/rules";
import { resetDb } from "./helpers/db";

const n = async (sql: string) => (await env.DB.prepare(sql).first<{ n: number }>())?.n ?? -1;
const rows = async <T>(sql: string) => (await env.DB.prepare(sql).all<T>()).results;

// The English graph catalog (seed/graph_catalog.json -> seed/build.ts). Counts are the measured ones of the 2026-12-06 export.
describe("seed catalog", () => {
	beforeAll(() => resetDb(env, seedSql), 120_000); // read-only tests, so seed once

	it("has 6,200 active products in 21 product-type categories, by gender and role", async () => {
		expect(await n("SELECT COUNT(*) AS n FROM products WHERE is_active = 1")).toBe(6200);
		expect(await n("SELECT COUNT(*) AS n FROM categories WHERE name = name_en AND name_en != ''")).toBe(21);
		expect(await n("SELECT COUNT(*) AS n FROM products p JOIN categories c ON c.id = p.category_id WHERE c.name = p.ptype")).toBe(6200);
		const by = (col: string) => rows<{ k: string; n: number }>(`SELECT ${col} AS k, COUNT(*) AS n FROM products GROUP BY ${col}`).then((r) => Object.fromEntries(r.map((x) => [x.k, x.n])));
		expect(await by("gender")).toEqual({ women: 5409, men: 791 });
		expect(await by("role")).toEqual({ top: 3198, bottom: 1887, outer: 742, dress: 373 });
	});

	it("prices are US cents ending in .99, $8.99 to $149.99", async () => {
		expect(await n("SELECT COUNT(*) AS n FROM products WHERE price % 100 != 99 OR price < 899 OR price > 14999")).toBe(0);
	});

	it("gives every product a variant per colour and size, and exactly one image per colour", async () => {
		const bad = await rows(`
			SELECT p.id FROM products p WHERE
				(SELECT COUNT(DISTINCT color) FROM variants WHERE product_id = p.id) < 1
				OR (SELECT COUNT(*) FROM product_images WHERE product_id = p.id) != (SELECT COUNT(DISTINCT color) FROM variants WHERE product_id = p.id)
				OR EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND v.color NOT IN (SELECT color FROM product_images WHERE product_id = p.id))
				OR EXISTS (SELECT 1 FROM product_images i WHERE i.product_id = p.id AND i.url NOT LIKE '/api/images/g-' || p.id || '-%.webp')`);
		expect(bad).toEqual([]);
		expect(await n("SELECT COUNT(*) AS n FROM product_images")).toBe(13871);
		const sizes = await rows<{ ptype: string; sizes: string }>(
			"SELECT p.ptype, group_concat(DISTINCT v.size) AS sizes FROM variants v JOIN products p ON p.id = v.product_id GROUP BY p.ptype",
		);
		for (const s of sizes) expect(s.sizes.split(",").sort().join(), s.ptype).toBe(["Trousers", "Shorts"].includes(s.ptype) ? "29,30,31,32,34" : "L,M,S,XL");
	});

	it("has low-stock and sold-out variants for the demo", async () => {
		expect(await n("SELECT COUNT(*) AS n FROM variants WHERE stock = 0")).toBeGreaterThanOrEqual(5);
		expect(await n("SELECT COUNT(*) AS n FROM variants WHERE stock = 1")).toBeGreaterThanOrEqual(5);
	});

	it("is English only: _en columns repeat the text, colour names are H&M English, search_text is lowercase with no accented letters", async () => {
		expect(await n("SELECT COUNT(*) AS n FROM products WHERE name_en != name OR description_en IS NOT description OR name = ''")).toBe(0);
		expect(await n("SELECT COUNT(*) AS n FROM variants WHERE color != color_en OR color = ''")).toBe(0);
		expect(await n("SELECT COUNT(*) AS n FROM products WHERE search_text != lower(search_text)")).toBe(0);
		// ™, ® and typographic dashes survive normalisation; letters must not.
		const text = (await rows<{ search_text: string }>("SELECT search_text FROM products WHERE search_text GLOB '*[^ -~]*'")).map((r) => r.search_text).join(" ");
		expect([...text.matchAll(/[^\x00-\x7f]/g)].filter((m) => /\p{L}/u.test(m[0]))).toEqual([]);
	});

	it("has a BM25 row per product that finds a blazer", async () => {
		expect(await n("SELECT COUNT(*) AS n FROM products_fts")).toBe(6200);
		const hit = await rows<{ ptype: string }>("SELECT p.ptype FROM products_fts f JOIN products p ON p.id = f.rowid WHERE products_fts MATCH '\"blazer\"' ORDER BY bm25(products_fts, 10, 1) LIMIT 5");
		expect(hit.map((h) => h.ptype)).toEqual(Array(5).fill("Blazer"));
	});

	it("stores type, section and a 32-d vector on every product", async () => {
		expect(await n("SELECT COUNT(*) AS n FROM products WHERE ptype IS NULL OR section IS NULL OR vec IS NULL OR json_array_length(vec) != 32")).toBe(0);
		expect(await n("SELECT COUNT(*) AS n FROM products WHERE section IN ('H&M+', 'Mama', 'Womens Nightwear, Socks & Tigh', 'Men Underwear', 'Womens Swimwear, beachwear')")).toBe(0);
	});

	it("loads the co-purchase network in both directions between catalog products", async () => {
		expect(await n("SELECT COUNT(*) AS n FROM graph_edges")).toBe(236558);
		expect(await n("SELECT COUNT(*) AS n FROM graph_edges e LEFT JOIN graph_edges r ON r.a = e.b AND r.b = e.a AND r.w = e.w AND r.n_ab = e.n_ab AND r.is_set = e.is_set WHERE r.a IS NULL")).toBe(0);
		expect(await n("SELECT COUNT(*) AS n FROM graph_edges WHERE a NOT IN (SELECT id FROM products) OR b NOT IN (SELECT id FROM products) OR a = b OR n_ab < 5")).toBe(0);
		expect(await n("SELECT COUNT(*) AS n FROM graph_edges WHERE is_set = 1")).toBe(2 * 213);
	});

	it("loads one candidate pool per product: 20 existing candidates per slot", async () => {
		expect(await n("SELECT COUNT(*) AS n FROM graph_pool WHERE base_id NOT IN (SELECT id FROM products)")).toBe(0);
		const ids = new Set((await rows<{ id: number }>("SELECT id FROM products")).map((r) => r.id));
		const pools = await rows<{ pool: string }>("SELECT pool FROM graph_pool");
		expect(pools.length).toBe(6200);
		for (const { pool } of pools) {
			const slots = Object.values(JSON.parse(pool) as Record<string, [number, number, string][]>);
			expect(slots.length).toBeGreaterThanOrEqual(1);
			for (const s of slots) {
				expect(s.length).toBe(20);
				expect(s.every(([code, cos, src]) => ids.has(code) && cos > -1 && cos <= 1.0001 && ["neighbour", "near", "fallback"].includes(src))).toBe(true);
			}
		}
	});

	it("loads colour pairs and per-colour sales that match the variants", async () => {
		expect(await n("SELECT COUNT(*) AS n FROM color_pairs WHERE n_ab < 20 OR lift <= 0 OR gender NOT IN ('men', 'women')")).toBe(0);
		expect(await n("SELECT COUNT(*) AS n FROM color_pairs")).toBe(10076);
		expect(await n("SELECT COUNT(*) AS n FROM color_sales")).toBe(13871);
		expect(await n("SELECT COUNT(*) AS n FROM (SELECT DISTINCT product_id, color FROM variants) v LEFT JOIN color_sales s ON s.product_id = v.product_id AND s.color = v.color WHERE s.n IS NULL")).toBe(0);
		expect(await n("SELECT COUNT(*) AS n FROM outfit_cache")).toBe(0);
	});

	it("isNeutral matches H&M neutrals but not dark red", () => {
		expect(isNeutral("Off White")).toBe(true);
		expect(isNeutral("Greyish Beige")).toBe(true);
		expect(isNeutral("Dark Red")).toBe(false);
	});
});
