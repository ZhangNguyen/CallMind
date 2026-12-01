import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import cobuyJson from "../../seed/cobuy.json?raw";
import seedSql from "../../seed/seed.sql?raw";
import { isNeutral } from "../../shared/rules";
import { resetDb } from "./helpers/db";

const n = async (sql: string) => (await env.DB.prepare(sql).first<{ n: number }>())?.n ?? -1;
const rows = async <T>(sql: string) => (await env.DB.prepare(sql).all<T>()).results;

describe("seed catalog", () => {
	beforeAll(() => resetDb(env, seedSql)); // read-only tests, so seed once

	it("has at least 290 active products in 10 categories with the expected counts", async () => {
		expect(await n("SELECT COUNT(*) AS n FROM products WHERE is_active = 1")).toBeGreaterThanOrEqual(290);
		expect(await n("SELECT COUNT(*) AS n FROM categories")).toBe(10);
		const counts = await rows<{ slug: string; n: number }>("SELECT c.slug, COUNT(*) AS n FROM products p JOIN categories c ON c.id = p.category_id GROUP BY c.slug");
		// Counts after CATEGORY_FIX in seed/build.ts, not the 45/35/55/... of spec §7.9 (10 products were mis-sorted by Task 4d).
		expect(Object.fromEntries(counts.map((r) => [r.slug, r.n]))).toEqual({
			"ao-thun": 43, "ao-so-mi": 34, quan: 55, "vay-dam": 47, "ao-khoac": 30, "ao-len": 30, jumpsuit: 16, legging: 14, "do-boi": 15, "do-ngu": 16,
		});
	});

	it("keeps each category's price band and sizes from spec 7.9", async () => {
		const k = 1_000;
		const spec: Record<string, [number, number, string]> = {
			"ao-thun": [149 * k, 349 * k, "L,M,S,XL"], "ao-so-mi": [299 * k, 599 * k, "L,M,S,XL"], quan: [249 * k, 699 * k, "29,30,31,32,34"],
			"vay-dam": [299 * k, 899 * k, "L,M,S,XL"], "ao-khoac": [499 * k, 1_500 * k, "L,M,S,XL"], "ao-len": [299 * k, 699 * k, "L,M,S,XL"],
			jumpsuit: [399 * k, 799 * k, "L,M,S,XL"], legging: [149 * k, 349 * k, "L,M,S,XL"], "do-boi": [199 * k, 499 * k, "L,M,S,XL"], "do-ngu": [249 * k, 549 * k, "L,M,S,XL"],
		};
		const got = await rows<{ slug: string; lo: number; hi: number; sizes: string }>(`
			SELECT c.slug, MIN(p.price) AS lo, MAX(p.price) AS hi,
				(SELECT group_concat(size) FROM (SELECT DISTINCT v.size FROM variants v JOIN products q ON q.id = v.product_id WHERE q.category_id = c.id ORDER BY v.size)) AS sizes
			FROM categories c JOIN products p ON p.category_id = c.id GROUP BY c.id`);
		expect(got.length).toBe(10);
		for (const g of got) {
			const [lo, hi, sizes] = spec[g.slug];
			expect(g.lo, g.slug).toBeGreaterThanOrEqual(lo);
			expect(g.hi, g.slug).toBeLessThanOrEqual(hi);
			expect(g.sizes, g.slug).toBe(sizes);
		}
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
			expect(["top", "bottom", "dress", "outer", "other"]).toContain(p.role);
			expect([1, 2, 3]).toContain(p.formality);
			expect(["plain", "pattern"]).toContain(p.pattern);
			for (const l of ["vi", "en"]) expect(t[l].length >= 3 && t[l].length <= 6).toBe(true);
		}
		expect(await n("SELECT COUNT(*) AS n FROM products WHERE json_array_length(tags, '$.vi') != json_array_length(tags, '$.en')")).toBe(0);
		expect(await n("SELECT COUNT(*) AS n FROM categories WHERE name_en IS NULL OR name_en = ''")).toBe(0);
		expect(await n("SELECT COUNT(*) AS n FROM variants WHERE color_en IS NULL OR color_en = ''")).toBe(0);
	});

	it("has >=20 winter products, all jackets, coats and knitwear (one wool knit dress excepted)", async () => {
		const w = await rows<{ id: number; slug: string }>("SELECT p.id, c.slug FROM products p JOIN categories c ON c.id = p.category_id WHERE p.seasons LIKE '%mua-dong%'");
		expect(w.length).toBeGreaterThanOrEqual(20);
		// 828912 is a calf-length wool-blend knit dress (category vay-dam after CATEGORY_FIX), winter by its content.
		expect(w.filter((r) => !["ao-khoac", "ao-len"].includes(r.slug)).map((r) => r.id)).toEqual([828912]);
	});

	it("uses role other for swimwear and sleepwear and keeps it out of outfit_pairs", async () => {
		expect(await n("SELECT COUNT(*) AS n FROM products WHERE role = 'other'")).toBe(31);
		expect(await n("SELECT COUNT(*) AS n FROM products p JOIN categories c ON c.id = p.category_id WHERE (p.role = 'other') != (c.slug IN ('do-boi', 'do-ngu'))")).toBe(0);
		expect(await n("SELECT COUNT(*) AS n FROM outfit_pairs o JOIN products p ON p.id IN (o.product_id, o.partner_id) WHERE p.role = 'other'")).toBe(0);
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
		expect(await n("SELECT COUNT(*) AS n FROM outfit_pairs WHERE rule_score < 0 OR rule_score > 1")).toBe(0);
	});

	it("loads co-purchase lift only onto cross-role, same-gender pairs, with lift > 0", async () => {
		const { pairs } = JSON.parse(cobuyJson) as { pairs: { a: number; b: number; lift: number }[] };
		expect(pairs.length).toBeGreaterThanOrEqual(1);
		expect(await n("SELECT COUNT(*) AS n FROM outfit_pairs WHERE cobuy_lift IS NOT NULL")).toBe(2 * pairs.length);
		expect(await n("SELECT COUNT(*) AS n FROM outfit_pairs x JOIN outfit_pairs y ON y.product_id = x.partner_id AND y.partner_id = x.product_id WHERE x.cobuy_lift IS NOT y.cobuy_lift")).toBe(0);
		expect(await rows(`
			SELECT o.product_id, o.partner_id FROM outfit_pairs o JOIN products a ON a.id = o.product_id JOIN products b ON b.id = o.partner_id
			WHERE o.cobuy_lift IS NOT NULL AND (o.cobuy_lift <= 0 OR a.role = b.role OR a.role = 'other' OR b.role = 'other'
				OR (a.gender != b.gender AND a.gender != 'unisex' AND b.gender != 'unisex'))`)).toEqual([]);
	});

	it("gives each seeded color the same isNeutral result in Vietnamese and English", async () => {
		const pairs = await rows<{ color: string; color_en: string }>("SELECT DISTINCT color, color_en FROM variants");
		expect(pairs.length).toBeGreaterThan(60);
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
