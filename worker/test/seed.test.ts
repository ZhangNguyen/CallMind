import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import seedSql from "../../seed/seed.sql?raw";
import { resetDb } from "./helpers/db";

const n = async (sql: string) => (await env.DB.prepare(sql).first<{ n: number }>())?.n ?? -1;
const rows = async <T>(sql: string) => (await env.DB.prepare(sql).all<T>()).results;

describe("seed catalog", () => {
	beforeAll(() => resetDb(env, seedSql)); // read-only tests, so seed once

	it("has at least 40 active products in 5 categories", async () => {
		expect(await n("SELECT COUNT(*) AS n FROM products WHERE is_active = 1")).toBeGreaterThanOrEqual(40);
		expect(await n("SELECT COUNT(*) AS n FROM categories")).toBe(5);
	});

	it("gives every product >=2 colors, a variant per color and exactly one image per color", async () => {
		const bad = await rows(`
			SELECT p.id FROM products p WHERE
				(SELECT COUNT(DISTINCT color) FROM variants WHERE product_id = p.id) < 2
				OR (SELECT COUNT(*) FROM product_images WHERE product_id = p.id)
					!= (SELECT COUNT(DISTINCT color) FROM variants WHERE product_id = p.id)
				OR EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id
					AND v.color NOT IN (SELECT color FROM product_images WHERE product_id = p.id))`);
		expect(bad).toEqual([]);
	});

	it("has >=4 men's white shirts under 500k, one also in black", async () => {
		const white = await rows<{ id: number }>(`
			SELECT DISTINCT p.id FROM products p
			JOIN categories c ON c.id = p.category_id
			JOIN variants v ON v.product_id = p.id
			WHERE c.slug = 'ao-so-mi' AND p.gender = 'men' AND v.color = 'trắng' AND p.price < 500000`);
		expect(white.length).toBeGreaterThanOrEqual(4);
		const black = await n(`
			SELECT COUNT(DISTINCT p.id) AS n FROM products p JOIN variants v ON v.product_id = p.id
			WHERE p.id IN (${white.map((r) => r.id).join(",")}) AND v.color = 'đen'`);
		expect(black).toBeGreaterThanOrEqual(1);
	});

	it("has low-stock and sold-out variants for the demo", async () => {
		expect(await n("SELECT COUNT(*) AS n FROM variants WHERE stock = 0")).toBeGreaterThanOrEqual(5);
		expect(await n("SELECT COUNT(*) AS n FROM variants WHERE stock = 1")).toBeGreaterThanOrEqual(5);
	});

	it("keeps search_text ASCII lowercase and prices in whole thousands", async () => {
		expect(await n("SELECT COUNT(*) AS n FROM products WHERE search_text GLOB '*[^ -~]*' OR search_text != lower(search_text) OR price % 1000 != 0")).toBe(0);
	});
});
