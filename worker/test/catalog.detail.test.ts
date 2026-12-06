import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import seedSql from "./helpers/seed.vi.sql?raw";
import { ProductDetail } from "../../shared/contracts";
import app from "../index";
import { resetDb } from "./helpers/db";

const req = (path: string) => app.request(path, {}, env);
const detail = async (path: string) => ProductDetail.parse(await (await req(path)).json());
const ids = async (sql: string) => (await env.DB.prepare(sql).all<{ id: number }>()).results.map((r) => r.id);
// First product, one with several colours, one with a sold-out variant (all distinct).
const pickProducts = async () => {
	const [first, multi, soldOut] = await Promise.all([
		ids("SELECT MIN(id) AS id FROM products"),
		ids("SELECT product_id AS id FROM variants GROUP BY product_id ORDER BY COUNT(DISTINCT color) DESC, product_id LIMIT 1"),
		ids("SELECT DISTINCT product_id AS id FROM variants WHERE stock = 0 ORDER BY product_id LIMIT 1"),
	]);
	return [...new Set([first[0], multi[0], soldOut[0]])];
};
const slugOf = async (id: number) => (await env.DB.prepare("SELECT slug FROM products WHERE id = ?").bind(id).first<{ slug: string }>())!.slug;

describe("catalog detail API", () => {
	beforeAll(() => resetDb(env, seedSql));

	it("detail lang=en returns English description and colors", async () => {
		const differs = new Set<string>();
		for (const id of await pickProducts()) {
			const slug = await slugOf(id);
			const vi = await detail(`/api/products/${slug}`);
			const en = await detail(`/api/products/${slug}?lang=en`);
			const row = (await env.DB.prepare(
				"SELECT p.name, p.name_en, p.description, p.description_en, p.material, p.material_en, p.fit, p.fit_en, c.name AS cat, c.name_en AS cat_en FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = ?",
			).bind(id).first<Record<string, string>>())!;
			expect(en).toMatchObject({ name: row.name_en, description: row.description_en, material: row.material_en, fit: row.fit_en, category: row.cat_en });
			expect(vi).toMatchObject({ name: row.name, description: row.description, material: row.material, fit: row.fit, category: row.cat });
			for (const k of ["name", "description", "category"] as const) expect(en[k]).not.toBe(vi[k]);
			// some seed material/fit values are identical in both languages, so require a difference across the picks instead
			for (const k of ["material", "fit"] as const) if (en[k] !== vi[k]) differs.add(k);
			const colors = (await env.DB.prepare("SELECT DISTINCT color, color_en FROM variants WHERE product_id = ?").bind(id).all<{ color: string; color_en: string }>()).results;
			const names = colors.map((r) => r.color_en);
			expect(en.colors.map((c) => c.name).sort()).toEqual([...names].sort());
			expect(en.variants.every((v) => names.includes(v.color))).toBe(true);
			// images[].color is VI->EN through the variants; null stays null
			const toEn = new Map(colors.map((r) => [r.color, r.color_en]));
			expect(en.images.map((i) => i.color)).toEqual(vi.images.map((i) => (i.color === null ? null : toEn.get(i.color))));
			expect(["plain", "pattern"]).toContain(en.pattern);
			expect(en.seasons.length).toBeGreaterThan(0);
			expect(en.formality).toBeGreaterThanOrEqual(1);
		}
		expect([...differs].sort()).toEqual(["fit", "material"]);
	});

	it("detail has variants with stock and one image per color", async () => {
		const picks = await pickProducts();
		expect(picks.length).toBe(3);
		let zero = 0;
		let positive = 0;
		for (const id of picks) {
			const d = await detail(`/api/products/${await slugOf(id)}`);
			const rows = (await env.DB.prepare("SELECT id, color, color_hex, size, sku, stock FROM variants WHERE product_id = ? ORDER BY id").bind(id).all<{ id: number; color: string; color_hex: string; size: string; sku: string; stock: number }>()).results;
			expect(d.variants).toEqual(rows.map((r) => ({ id: r.id, color: r.color, colorHex: r.color_hex, size: r.size, sku: r.sku, stock: r.stock })));
			zero += d.variants.filter((v) => v.stock === 0).length;
			positive += d.variants.filter((v) => v.stock > 0).length;
			expect(d.inStock).toBe(d.variants.some((v) => v.stock > 0));
			for (const c of d.colors) expect(d.images.filter((i) => i.color === c.name)).toHaveLength(1);
			expect(d.occasions.length).toBeGreaterThan(0);
		}
		expect(zero).toBeGreaterThan(0);
		expect(positive).toBeGreaterThan(0);
		expect((await detail(`/api/products/${await slugOf(picks[1])}`)).colors.length).toBeGreaterThan(1);
	});

	it("by-id equals by-slug", async () => {
		for (const id of await pickProducts()) {
			const a = await detail(`/api/products/${await slugOf(id)}`);
			expect(a.id).toBe(id);
			expect(await detail(`/api/products/by-id/${id}`)).toEqual(a);
			expect(await detail(`/api/products/by-id/${id}?lang=en`)).toEqual(await detail(`/api/products/${a.slug}?lang=en`));
		}
	});

	it("unknown slug → 404 NOT_FOUND", async () => {
		for (const path of ["/api/products/khong-co", "/api/products/by-id/999999", "/api/products/by-id/abc"]) {
			const res = await req(path);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({ error: "NOT_FOUND" });
		}
	});

	it("inactive product → 404", async () => {
		const [id] = await pickProducts();
		const slug = await slugOf(id);
		await env.DB.prepare("UPDATE products SET is_active = 0 WHERE id = ?").bind(id).run();
		try {
			expect((await req(`/api/products/${slug}`)).status).toBe(404);
			expect((await req(`/api/products/by-id/${id}`)).status).toBe(404);
		} finally {
			await env.DB.prepare("UPDATE products SET is_active = 1 WHERE id = ?").bind(id).run();
		}
	});

	it("categories sorted", async () => {
		const cats = (await env.DB.prepare("SELECT id, slug, name, name_en, sort FROM categories ORDER BY id").all<{ id: number; slug: string; name: string; name_en: string; sort: number }>()).results;
		const first = cats[0];
		// Make the first category sort last, so rowid order differs from sort order; id breaks the tie.
		await env.DB.prepare("UPDATE categories SET sort = 999 WHERE id = ?").bind(first.id).run();
		try {
			const want = cats.map((c) => ({ ...c, sort: c.id === first.id ? 999 : c.sort })).sort((a, b) => a.sort - b.sort || a.id - b.id);
			expect(want[want.length - 1].id).toBe(first.id);
			expect(await (await req("/api/categories")).json()).toEqual(want.map((c) => ({ slug: c.slug, name: c.name })));
			const en = await (await req("/api/categories?lang=en")).json();
			expect(en).toEqual(want.map((c) => ({ slug: c.slug, name: c.name_en })));
			expect(want.some((c) => c.name === c.name_en)).toBe(false);
		} finally {
			await env.DB.prepare("UPDATE categories SET sort = ? WHERE id = ?").bind(first.sort, first.id).run();
		}
	});

	it("invalid lang → 400 VALIDATION on categories and detail", async () => {
		const [id] = await pickProducts();
		for (const path of ["/api/categories", `/api/products/${await slugOf(id)}`, `/api/products/by-id/${id}`, "/api/products/khong-co"]) {
			const res = await req(`${path}?lang=fr`);
			expect(res.status).toBe(400);
			expect(await res.json()).toMatchObject({ error: "VALIDATION", details: expect.anything() });
		}
	});

	it("lang=en falls back to Vietnamese when the English text is NULL or empty", async () => {
		const [id] = await pickProducts();
		const slug = await slugOf(id);
		const vi = await detail(`/api/products/${slug}`);
		const cat = (await env.DB.prepare("SELECT category_id AS id, c.name FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = ?").bind(id).first<{ id: number; name: string }>())!;
		const variant = (await env.DB.prepare("SELECT id, color_en FROM variants WHERE product_id = ? ORDER BY id LIMIT 1").bind(id).first<{ id: number; color_en: string }>())!;
		const en0 = await detail(`/api/products/${slug}?lang=en`);
		const orig = (await env.DB.prepare("SELECT p.name_en, p.description_en, c.name_en AS cat_en FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = ?").bind(id).first<Record<string, string>>())!;
		await env.DB.batch([
			env.DB.prepare("UPDATE products SET description_en = NULL, name_en = '' WHERE id = ?").bind(id),
			env.DB.prepare("UPDATE categories SET name_en = '' WHERE id = ?").bind(cat.id),
			env.DB.prepare("UPDATE variants SET color_en = '' WHERE id = ?").bind(variant.id),
		]);
		try {
			const en = await detail(`/api/products/${slug}?lang=en`);
			expect(en.description).toBe(vi.description);
			expect(en.name).toBe(vi.name);
			expect(en.category).toBe(cat.name);
			expect(en.variants[0].color).toBe(vi.variants[0].color);
			expect(en.material).toBe(en0.material); // untouched columns stay English
		} finally {
			await env.DB.batch([
				env.DB.prepare("UPDATE products SET description_en = ?, name_en = ? WHERE id = ?").bind(orig.description_en, orig.name_en, id),
				env.DB.prepare("UPDATE categories SET name_en = ? WHERE id = ?").bind(orig.cat_en, cat.id),
				env.DB.prepare("UPDATE variants SET color_en = ? WHERE id = ?").bind(variant.color_en, variant.id),
			]);
		}
	});

	it("image key missing → 404", async () => {
		const res = await req("/api/images/nope.png");
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ error: "NOT_FOUND" });
	});

	it("image streams from R2 with cache headers", async () => {
		await env.IMAGES.put("t.png", new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: "image/png" } });
		const res = await req("/api/images/t.png");
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("image/png");
		expect(res.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
		expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
	});

	it("q with 200 words returns 200, not 500", async () => {
		const res = await req(`/api/products?q=${Array(200).fill("ao").join("%20")}`);
		expect(res.status).toBe(200);
	});
});
