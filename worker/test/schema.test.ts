import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "./helpers/db";

const fixture = `
INSERT INTO categories (id, slug, name, sort) VALUES (1, 'shirts', 'Shirts', 1);
INSERT INTO products (id, slug, name, category_id, gender, price, search_text)
  VALUES (1, 'oxford', 'Oxford shirt', 1, 'men', 450000, 'oxford shirt');
INSERT INTO variants (id, product_id, color, color_hex, size, sku, stock)
  VALUES (1, 1, 'White', '#ffffff', 'M', 'OXF-W-M', 1);
`;

const insertOrder = (code: string, status: string) =>
	env.DB.prepare(
		`INSERT INTO orders (code, customer_name, phone, address, status, subtotal, shipping_fee, total, channel)
		 VALUES (?, 'A', '0901234567', 'HCM', ?, 450000, 30000, 480000, 'web')`,
	)
		.bind(code, status)
		.run();

describe("schema", () => {
	beforeEach(() => resetDb(env, fixture));

	it("rejects negative stock", async () => {
		await expect(env.DB.prepare("UPDATE variants SET stock = -1").run()).rejects.toThrow();
	});

	it("rejects a duplicate sku", async () => {
		await expect(
			env.DB.prepare(
				"INSERT INTO variants (product_id, color, color_hex, size, sku, stock) VALUES (1, 'Black', '#000', 'L', 'OXF-W-M', 1)",
			).run(),
		).rejects.toThrow();
	});

	it("rejects an unknown order status", async () => {
		await expect(insertOrder("CM-AAAAAA", "foo")).rejects.toThrow();
		await expect(insertOrder("CM-AAAAAA", "pending")).resolves.toBeTruthy();
	});

	it("enforces foreign keys", async () => {
		await expect(env.DB.prepare("DELETE FROM categories").run()).rejects.toThrow();
	});

	it("has the graph catalog columns and tables (migration 0006)", async () => {
		await env.DB.batch([
			env.DB.prepare("UPDATE products SET ptype = 'Blazer', section = 'Mens Outerwear', vec = '[0.1]' WHERE id = 1"),
			env.DB.prepare("INSERT INTO graph_edges (a, b, w, n_ab) VALUES (1, 2, 1.5, 10)"),
			env.DB.prepare("INSERT INTO graph_pool (base_id, pool) VALUES (1, '{}')"),
			env.DB.prepare("INSERT INTO outfit_cache (key, base_id, context, outfits, created_at) VALUES ('k', 1, '{}', '[]', 'now')"),
			env.DB.prepare("INSERT INTO color_pairs VALUES ('men', 'top', 'bottom', 'Black', 'Beige', 20, 1.2)"),
			env.DB.prepare("INSERT INTO color_sales VALUES (1, 'White', 5)"),
		]);
		expect((await env.DB.prepare("SELECT is_set FROM graph_edges").first<{ is_set: number }>())?.is_set).toBe(0);
		await expect(env.DB.prepare("INSERT INTO graph_edges (a, b, w, n_ab) VALUES (1, 2, 2, 11)").run()).rejects.toThrow();
		await expect(env.DB.prepare("INSERT INTO color_sales VALUES (1, 'White', 6)").run()).rejects.toThrow();
		await expect(env.DB.prepare("INSERT INTO graph_pool (base_id, pool) VALUES (2, NULL)").run()).rejects.toThrow();
	});

	it("resetDb can be called repeatedly and leaves exactly the fixture", async () => {
		await insertOrder("CM-BBBBBB", "pending");
		await resetDb(env, fixture);
		const orders = await env.DB.prepare("SELECT COUNT(*) AS n FROM orders").first<{ n: number }>();
		const variants = await env.DB.prepare("SELECT COUNT(*) AS n FROM variants").first<{ n: number }>();
		expect([orders?.n, variants?.n]).toEqual([0, 1]);
	});
});
