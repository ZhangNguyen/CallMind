import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import seedSql from "../../seed/seed.sql?raw";
import { isNeutral } from "../../shared/rules";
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

	it("has English name, a season, a valid role and >=3 tags per language on every product", async () => {
		const ps = await rows<{ name_en: string; seasons: string; role: string; formality: number; pattern: string; tags: string; description_en: string; material_en: string; fit_en: string }>("SELECT * FROM products");
		for (const p of ps) {
			const t = JSON.parse(p.tags);
			expect(p.name_en).not.toBe("");
			expect(p.description_en && p.material_en && p.fit_en).toBeTruthy();
			expect(JSON.parse(p.seasons).length).toBeGreaterThanOrEqual(1);
			expect(["top", "bottom", "dress", "outer"]).toContain(p.role);
			expect([1, 2, 3]).toContain(p.formality);
			expect(["plain", "pattern"]).toContain(p.pattern);
			for (const l of ["vi", "en"]) expect(t[l].length >= 3 && t[l].length <= 6).toBe(true);
		}
		expect(await n("SELECT COUNT(*) AS n FROM categories WHERE name_en IS NULL OR name_en = ''")).toBe(0);
		expect(await n("SELECT COUNT(*) AS n FROM variants WHERE color_en IS NULL OR color_en = ''")).toBe(0);
	});

	it("has >=3 winter products, all jackets and coats", async () => {
		const w = await rows<{ slug: string }>("SELECT c.slug FROM products p JOIN categories c ON c.id = p.category_id WHERE p.seasons LIKE '%mua-dong%'");
		expect(w.length).toBeGreaterThanOrEqual(3);
		expect(w.every((r) => r.slug === "ao-khoac")).toBe(true);
	});

	it("finds a winter coat by 'giu am' and 'warm' in search_text", async () => {
		const q = (t: string) => n(`SELECT COUNT(*) AS n FROM products WHERE seasons LIKE '%mua-dong%' AND search_text LIKE '%${t}%'`);
		expect(await q("giu am")).toBeGreaterThanOrEqual(3);
		expect(await q("warm")).toBeGreaterThanOrEqual(3);
	});

	it("gives every top a rule pair with a same-gender bottom, never joining two patterned items", async () => {
		const bad = await rows(`
			SELECT p.id FROM products p WHERE p.role = 'top' AND NOT EXISTS (
				SELECT 1 FROM outfit_pairs o JOIN products b ON b.id = o.partner_id
				WHERE o.product_id = p.id AND b.role = 'bottom' AND (b.gender = p.gender OR b.gender = 'unisex' OR p.gender = 'unisex'))`);
		expect(bad).toEqual([]);
		expect(await n("SELECT COUNT(*) AS n FROM outfit_pairs o JOIN products a ON a.id = o.product_id JOIN products b ON b.id = o.partner_id WHERE a.pattern = 'pattern' AND b.pattern = 'pattern'")).toBe(0);
		expect(await n("SELECT COUNT(*) AS n FROM outfit_pairs WHERE cobuy_lift IS NOT NULL OR rule_score < 0 OR rule_score > 1")).toBe(0);
	});

	it("gives each seeded color the same isNeutral result in Vietnamese and English", async () => {
		const pairs = await rows<{ color: string; color_en: string }>("SELECT DISTINCT color, color_en FROM variants");
		expect(pairs.length).toBeGreaterThan(20);
		expect(pairs.filter((p) => isNeutral(p.color) !== isNeutral(p.color_en))).toEqual([]);
	});

	it("isNeutral matches navy but not dark red, in both languages", () => {
		expect(isNeutral("xanh navy")).toBe(true);
		expect(isNeutral("đỏ đô")).toBe(false);
		expect(isNeutral("Cream")).toBe(true);
		expect(isNeutral("nâu lạc đà")).toBe(true);
		expect(isNeutral("xanh nhạt")).toBe(false);
	});
});
