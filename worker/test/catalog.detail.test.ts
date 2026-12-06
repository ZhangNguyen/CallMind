import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import seedSql from "../../seed/seed.sql?raw";
import { ProductDetail } from "../../shared/contracts";
import app from "../index";
import { resetDb } from "./helpers/db";

const req = (path: string) => app.request(path, {}, env);
const detail = async (path: string) => ProductDetail.parse(await (await req(path)).json());
const ids = async (sql: string) => (await env.DB.prepare(sql).all<{ id: number }>()).results.map((r) => r.id);
// First product, one with several colours, one with a sold-out variant (all distinct).
const pickProducts = async () => {
	const [first] = await ids("SELECT MIN(id) AS id FROM products");
	const [multi] = await ids(`SELECT product_id AS id FROM variants WHERE product_id != ${first} GROUP BY product_id ORDER BY COUNT(DISTINCT color) DESC, product_id LIMIT 1`);
	const [soldOut] = await ids(`SELECT DISTINCT product_id AS id FROM variants WHERE stock = 0 AND product_id NOT IN (${first}, ${multi}) ORDER BY product_id LIMIT 1`);
	return [first, multi, soldOut];
};
const slugOf = async (id: number) => (await env.DB.prepare("SELECT slug FROM products WHERE id = ?").bind(id).first<{ slug: string }>())!.slug;

describe("catalog detail API", () => {
	beforeAll(() => resetDb(env, seedSql), 120_000);

	it("detail returns the English text and colours of the row", async () => {
		for (const id of await pickProducts()) {
			const d = await detail(`/api/products/${await slugOf(id)}`);
			const row = (await env.DB.prepare(
				"SELECT p.name_en, p.description_en, c.name_en AS cat_en, p.ptype FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = ?",
			).bind(id).first<Record<string, string>>())!;
			expect(d).toMatchObject({ name: row.name_en, description: row.description_en, category: row.cat_en });
			expect(d.category).toBe(row.ptype);
			const names = (await env.DB.prepare("SELECT DISTINCT color_en FROM variants WHERE product_id = ?").bind(id).all<{ color_en: string }>()).results.map((r) => r.color_en);
			expect(d.colors.map((c) => c.name).sort()).toEqual([...names].sort());
			expect(d.variants.every((v) => names.includes(v.color))).toBe(true);
			expect(d.images.map((i) => i.color).sort()).toEqual([...names].sort());
			expect(["plain", "pattern"]).toContain(d.pattern);
		}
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
		for (const path of ["/api/products/no-such-shirt", "/api/products/by-id/999999", "/api/products/by-id/abc"]) {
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
			expect(await (await req("/api/categories")).json()).toEqual(want.map((c) => ({ slug: c.slug, name: c.name_en })));
			expect(await (await req("/api/categories?lang=en")).json()).toEqual(want.map((c) => ({ slug: c.slug, name: c.name_en })));
		} finally {
			await env.DB.prepare("UPDATE categories SET sort = ? WHERE id = ?").bind(first.sort, first.id).run();
		}
	});

	it("only lang=en is accepted: anything else → 400 VALIDATION on categories and detail", async () => {
		const [id] = await pickProducts();
		for (const path of ["/api/categories", `/api/products/${await slugOf(id)}`, `/api/products/by-id/${id}`, "/api/products/no-such-shirt"]) {
			for (const lang of ["fr", "vi"]) {
				const res = await req(`${path}?lang=${lang}`);
				expect(res.status, `${path} ${lang}`).toBe(400);
				expect(await res.json()).toMatchObject({ error: "VALIDATION", details: expect.anything() });
			}
		}
	});

	it("an empty _en column falls back to the base column (an admin draft)", async () => {
		const [id] = await pickProducts();
		const slug = await slugOf(id);
		const cat = (await env.DB.prepare("SELECT c.id, c.name, c.name_en FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = ?").bind(id).first<{ id: number; name: string; name_en: string }>())!;
		const orig = (await env.DB.prepare("SELECT name, name_en, description, description_en FROM products WHERE id = ?").bind(id).first<Record<string, string>>())!;
		await env.DB.batch([
			env.DB.prepare("UPDATE products SET name = 'Draft name', name_en = '', description_en = NULL, description = 'Draft text' WHERE id = ?").bind(id),
			env.DB.prepare("UPDATE categories SET name = 'Draft category', name_en = '' WHERE id = ?").bind(cat.id),
		]);
		try {
			const d = await detail(`/api/products/${slug}`);
			expect(d).toMatchObject({ name: "Draft name", description: "Draft text", category: "Draft category" });
		} finally {
			await env.DB.batch([
				env.DB.prepare("UPDATE products SET name = ?, name_en = ?, description = ?, description_en = ? WHERE id = ?").bind(orig.name, orig.name_en, orig.description, orig.description_en, id),
				env.DB.prepare("UPDATE categories SET name = ?, name_en = ? WHERE id = ?").bind(cat.name, cat.name_en, cat.id),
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
		const res = await req(`/api/products?q=${Array(200).fill("shirt").join("%20")}`);
		expect(res.status).toBe(200);
	});
});
