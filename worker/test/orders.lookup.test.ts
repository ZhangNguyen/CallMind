import { env } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Order } from "../../shared/contracts";
import { createOrder, getOrder, restockOrder } from "../db/orders";
import type { Env } from "../env";
import app from "../index";
import { resetDb } from "./helpers/db";

// The orders API needs only a category to hang its fixture products on.
const seedSql = "INSERT INTO categories (id, slug, name, name_en, sort) VALUES (1, 'shirt', 'Shirt', 'Shirt', 1);\n";

// Fixture ids 9000+ (US cents).
const V = { a: 9011, b: 9012 } as const; // $20 x20, $50 x10
const customer = { name: "Jane Smith", phone: "5551234567", address: "12 Main Street, New York" };
const get = (code: string, phone?: string) => app.request(`/api/orders/${code}${phone === undefined ? "" : `?phone=${encodeURIComponent(phone)}`}`, {}, env);
const stock = async (id: number) => (await env.DB.prepare("SELECT stock FROM variants WHERE id = ?").bind(id).first<{ stock: number }>())!.stock;

describe("order lookup API", () => {
	let code: string;
	let orderId: number;
	beforeAll(async () => {
		await resetDb(env, seedSql);
		const p = (id: number, price: number) =>
			env.DB.prepare(
				"INSERT INTO products (id, slug, name, name_en, category_id, gender, price, search_text) VALUES (?, ?, ?, ?, (SELECT MIN(id) FROM categories), 'unisex', ?, 'x')",
			).bind(id, `t8-${id}`, `Shirt ${id}`, `Shirt ${id}`, price);
		const v = (id: number, pid: number, size: string, stock: number) =>
			env.DB.prepare("INSERT INTO variants (id, product_id, color, color_en, color_hex, size, sku, stock) VALUES (?, ?, 'Black', 'Black', '#000000', ?, ?, ?)").bind(id, pid, size, `T8-${id}`, stock);
		await env.DB.batch([p(9011, 2000), p(9012, 5000), v(V.a, 9011, "M", 20), v(V.b, 9012, "L", 10)]);
		const r = await createOrder(env as unknown as Env, { customer, note: "call before delivery", items: [{ variantId: V.a, qty: 2 }, { variantId: V.b, qty: 1 }], channel: "web" });
		if (!r.ok) throw new Error("fixture order failed");
		code = r.code;
		orderId = (await env.DB.prepare("SELECT id FROM orders WHERE code = ?").bind(code).first<{ id: number }>())!.id;
	});
	afterAll(() =>
		env.DB.batch([
			env.DB.prepare("DELETE FROM order_items WHERE variant_id BETWEEN 9000 AND 9999"),
			env.DB.prepare("DELETE FROM orders WHERE id NOT IN (SELECT order_id FROM order_items)"),
			env.DB.prepare("DELETE FROM variants WHERE id BETWEEN 9000 AND 9999"),
			env.DB.prepare("DELETE FROM products WHERE id BETWEEN 9000 AND 9999"),
		]),
	);

	it("lookup with right phone returns order with items and totals", async () => {
		const res = await get(code, customer.phone);
		expect(res.status).toBe(200);
		const o = Order.parse(await res.json());
		expect(o).toMatchObject({ code, status: "pending", customer, note: "call before delivery", subtotal: 9000, shippingFee: 0, total: 9000, channel: "web", callId: null });
		expect(o.items).toEqual([
			{ variantId: V.a, productName: "Shirt 9011", color: "Black", size: "M", unitPrice: 2000, qty: 2 },
			{ variantId: V.b, productName: "Shirt 9012", color: "Black", size: "L", unitPrice: 5000, qty: 1 },
		]);
	});

	it("phone is compared after normalising (spaces, dashes, dots, parentheses)", async () => {
		for (const phone of ["(555) 123 4567", "555-123-4567", "555.123.4567", " 555 123 4567 "]) expect((await get(code, phone)).status).toBe(200);
		expect((await get(code, "+1 555-123-4567")).status).toBe(404); // no country-code guessing: the + form is a different number
	});

	it("code is matched case-insensitively and trimmed", async () => {
		expect((await get(code.toLowerCase(), customer.phone)).status).toBe(200);
		expect((await get(encodeURIComponent(` ${code} `), customer.phone)).status).toBe(200);
	});

	it("wrong phone → 404", async () => {
		const res = await get(code, "5559876543");
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ error: "NOT_FOUND" });
	});

	it("missing or empty phone → 404 NOT_FOUND", async () => {
		for (const phone of [undefined, ""]) {
			const res = await get(code, phone);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({ error: "NOT_FOUND" });
		}
	});

	it("unknown code → 404 same body", async () => {
		const unknown = await get("CM-ZZZZZZ", customer.phone);
		const wrong = await get(code, "5559876543");
		expect(unknown.status).toBe(404);
		expect(await unknown.text()).toBe(await wrong.text());
	});

	it("getOrder returns null for an unknown code", async () => {
		expect(await getOrder(env as unknown as Env, "CM-ZZZZZZ")).toBeNull();
	});

	it("restockOrder restores stock", async () => {
		const [a, b] = [await stock(V.a), await stock(V.b)];
		try {
			await restockOrder(env as unknown as Env, orderId);
			expect([await stock(V.a), await stock(V.b)]).toEqual([a + 2, b + 1]);
		} finally {
			await env.DB.batch([
				env.DB.prepare("UPDATE variants SET stock = ? WHERE id = ?").bind(a, V.a),
				env.DB.prepare("UPDATE variants SET stock = ? WHERE id = ?").bind(b, V.b),
			]);
		}
	});
});
