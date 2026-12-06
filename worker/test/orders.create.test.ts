import { env } from "cloudflare:test";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ORDER_CODE_RE } from "../../shared/rules";
import { createOrder } from "../db/orders";
import type { Env } from "../env";
import app from "../index";
import { resetDb } from "./helpers/db";

// The orders API needs only a category to hang its fixture products on.
const seedSql = "INSERT INTO categories (id, slug, name, name_en, sort) VALUES (1, 'shirt', 'Shirt', 'Shirt', 1);\n";

// Fixture ids 9000+ (US cents).
const CALL = "11111111-1111-4111-8111-111111111111";
const V = { cheap: 9001, last: 9002, big: 9003, inactive: 9004, five: 9005 } as const; // $20 x20, $20 x1, $50 x10, inactive, $20 x5
const customer = { name: "Jane Smith", phone: "(555) 123-4567", address: "12 Main Street, New York" };
const post = (body: unknown) =>
	app.request("/api/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, env);
const order = (items: { variantId: number; qty: number }[], extra: object = {}) => ({ customer, items, channel: "web", ...extra });
const stock = async (id: number) => (await env.DB.prepare("SELECT stock FROM variants WHERE id = ?").bind(id).first<{ stock: number }>())!.stock;
const count = async (t: "orders" | "order_items") => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<{ n: number }>())!.n;
const row = (code: string) => env.DB.prepare("SELECT * FROM orders WHERE code = ?").bind(code).first<Record<string, unknown>>();

describe("create order API", () => {
	beforeAll(async () => {
		await resetDb(env, seedSql);
		const p = (id: number, price: number, active: number) =>
			env.DB.prepare(
				"INSERT INTO products (id, slug, name, name_en, category_id, gender, price, search_text, is_active) VALUES (?, ?, ?, ?, (SELECT MIN(id) FROM categories), 'unisex', ?, 'x', ?)",
			).bind(id, `t7-${id}`, `Shirt ${id}`, `Shirt ${id}`, price, active);
		const v = (id: number, pid: number, stock: number) =>
			env.DB.prepare("INSERT INTO variants (id, product_id, color, color_en, color_hex, size, sku, stock) VALUES (?, ?, 'Black', 'Black', '#000000', 'M', ?, ?)").bind(id, pid, `T7-${id}`, stock);
		await env.DB.batch([
			p(9001, 2000, 1), p(9002, 5000, 1), p(9003, 1000, 0),
			v(V.cheap, 9001, 20), v(V.last, 9001, 1), v(V.big, 9002, 10), v(V.inactive, 9003, 5), v(V.five, 9001, 5),
			env.DB.prepare("INSERT INTO calls (id) VALUES (?)").bind(CALL),
		]);
	});
	afterAll(() =>
		env.DB.batch([
			env.DB.prepare("DELETE FROM order_items WHERE variant_id BETWEEN 9000 AND 9999"),
			env.DB.prepare("DELETE FROM orders WHERE id NOT IN (SELECT order_id FROM order_items)"),
			env.DB.prepare("DELETE FROM calls WHERE id = ?").bind(CALL),
			env.DB.prepare("DELETE FROM variants WHERE id BETWEEN 9000 AND 9999"),
			env.DB.prepare("DELETE FROM products WHERE id BETWEEN 9000 AND 9999"),
		]),
	);

	it("creates order and decrements stock", async () => {
		const res = await post(order([{ variantId: V.cheap, qty: 2 }]));
		expect(res.status).toBe(201);
		const { code, total } = await res.json<{ code: string; total: number }>();
		expect(total).toBe(4499);
		expect(await row(code)).toMatchObject({ customer_name: "Jane Smith", phone: "5551234567", status: "pending", subtotal: 4000, shipping_fee: 499, total, channel: "web", call_id: null, payment_method: "cod" });
		const items = (await env.DB.prepare("SELECT i.* FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.code = ?").bind(code).all()).results;
		expect(items).toMatchObject([{ variant_id: V.cheap, product_name: "Shirt 9001", color: "Black", size: "M", unit_price: 2000, qty: 2 }]);
		expect(await stock(V.cheap)).toBe(18);
	});

	it("ignores client-sent prices", async () => {
		const res = await post(order([{ variantId: V.cheap, qty: 1, unitPrice: 1, price: 1 } as never], { total: 1, subtotal: 1 }));
		expect(res.status).toBe(201);
		const { code, total } = await res.json<{ code: string; total: number }>();
		expect(total).toBe(2499);
		const item = await env.DB.prepare("SELECT i.unit_price FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.code = ?").bind(code).first<{ unit_price: number }>();
		expect(item!.unit_price).toBe(2000);
	});

	it("shipping fee 499 under $50, 0 at $50", async () => {
		const under = await post(order([{ variantId: V.cheap, qty: 2 }])); // $40
		const at = await post(order([{ variantId: V.big, qty: 1 }])); // $50
		expect((await row((await under.json<{ code: string }>()).code))!.shipping_fee).toBe(499);
		const a = await at.json<{ code: string; total: number }>();
		expect((await row(a.code))!.shipping_fee).toBe(0);
		expect(a.total).toBe(5000);
	});

	it("out of stock → 409 with variantId and stock unchanged", async () => {
		const [o, i] = [await count("orders"), await count("order_items")];
		const before = await stock(V.cheap);
		const res = await post(order([{ variantId: V.cheap, qty: 1 }, { variantId: V.last, qty: 2 }]));
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: "OUT_OF_STOCK", details: { variantId: V.last, available: 1 } });
		expect(await stock(V.cheap)).toBe(before);
		expect(await stock(V.last)).toBe(1);
		expect([await count("orders"), await count("order_items")]).toEqual([o, i]);
	});

	it("concurrent orders on last unit: one succeeds", async () => {
		const [o, i] = [await count("orders"), await count("order_items")];
		const res = await Promise.all([post(order([{ variantId: V.last, qty: 1 }])), post(order([{ variantId: V.last, qty: 1 }]))]);
		expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
		const loser = res.find((r) => r.status === 409)!;
		expect(await loser.json()).toEqual({ error: "OUT_OF_STOCK", details: { variantId: V.last, available: 0 } });
		expect(await stock(V.last)).toBe(0);
		// the losing batch rolled back whole: exactly one order and one item were added
		expect([await count("orders"), await count("order_items")]).toEqual([o + 1, i + 1]);
	});

	it("invalid phone → 400", async () => {
		const res = await post(order([{ variantId: V.cheap, qty: 1 }], { customer: { ...customer, phone: "123" } }));
		expect(res.status).toBe(400);
		expect(await res.json()).toMatchObject({ error: "VALIDATION" });
	});

	it("voice order stores channel and callId", async () => {
		const res = await post(order([{ variantId: V.cheap, qty: 1 }], { channel: "voice", callId: CALL }));
		expect(res.status).toBe(201);
		expect(await row((await res.json<{ code: string }>()).code)).toMatchObject({ channel: "voice", call_id: CALL });
	});

	it("code matches ORDER_CODE_RE", async () => {
		const res = await post(order([{ variantId: V.cheap, qty: 1 }]));
		expect((await res.json<{ code: string }>()).code).toMatch(ORDER_CODE_RE);
	});

	it("duplicate variant lines are merged", async () => {
		const before = await stock(V.cheap);
		const res = await post(order([{ variantId: V.cheap, qty: 2 }, { variantId: V.cheap, qty: 3 }]));
		expect(res.status).toBe(201);
		const { code, total } = await res.json<{ code: string; total: number }>();
		expect(total).toBe(10_000);
		const items = (await env.DB.prepare("SELECT i.qty FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.code = ?").bind(code).all()).results;
		expect(items).toEqual([{ qty: 5 }]);
		expect(await stock(V.cheap)).toBe(before - 5);
	});

	it("merged duplicate lines count against stock together", async () => {
		const res = await post(order([{ variantId: V.five, qty: 3 }, { variantId: V.five, qty: 3 }]));
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: "OUT_OF_STOCK", details: { variantId: V.five, available: 5 } });
	});

	it("merged duplicate lines respect the per-line qty cap", async () => {
		const before = await stock(V.cheap);
		const res = await post(order([{ variantId: V.cheap, qty: 6 }, { variantId: V.cheap, qty: 6 }]));
		expect(res.status).toBe(400);
		const body = await res.json<{ error: string; details: unknown }>();
		expect(body.error).toBe("VALIDATION");
		expect(JSON.stringify(body.details)).toContain(String(V.cheap));
		expect(await stock(V.cheap)).toBe(before);
	});

	it("unknown callId → 400 VALIDATION naming callId, nothing written", async () => {
		const [o, before] = [await count("orders"), await stock(V.cheap)];
		const res = await post(order([{ variantId: V.cheap, qty: 1 }], { channel: "voice", callId: "22222222-2222-4222-8222-222222222222" }));
		expect(res.status).toBe(400);
		const body = await res.json<{ error: string; details: unknown }>();
		expect(body.error).toBe("VALIDATION");
		expect(JSON.stringify(body.details)).toContain("callId");
		expect([await count("orders"), await stock(V.cheap)]).toEqual([o, before]);
	});

	it("stock drained after the pre-check → OUT_OF_STOCK from the batch, no rows left", async () => {
		const [o, i, before] = [await count("orders"), await count("order_items"), await stock(V.cheap)];
		// 1st batch = the read (pre-check passes); drain the stock just before the 2nd (the write).
		let batches = 0;
		const DB = {
			prepare: (q: string) => env.DB.prepare(q),
			batch: async (s: D1PreparedStatement[]) => {
				if (++batches === 2) await env.DB.prepare("UPDATE variants SET stock = 0 WHERE id = ?").bind(V.cheap).run();
				return env.DB.batch(s);
			},
		};
		try {
			const r = await createOrder({ DB } as unknown as Env, { customer, items: [{ variantId: V.cheap, qty: 1 }], channel: "web" });
			expect(r).toEqual({ ok: false, error: "OUT_OF_STOCK", details: { variantId: V.cheap, available: 0 } });
			expect([await count("orders"), await count("order_items")]).toEqual([o, i]);
		} finally {
			await env.DB.prepare("UPDATE variants SET stock = ? WHERE id = ?").bind(before, V.cheap).run();
		}
	});

	describe("order code collisions", () => {
		afterEach(() => vi.restoreAllMocks());
		const insertTaken = () =>
			env.DB.prepare("INSERT INTO orders (code, customer_name, phone, address, subtotal, shipping_fee, total, channel) VALUES ('CM-222222', 'x', '5551234567', 'x', 0, 0, 0, 'web')").run();
		const body = { customer, items: [{ variantId: V.cheap, qty: 1 }], channel: "web" as const };

		it("retries when the first generated code is taken", async () => {
			await insertTaken();
			vi.spyOn(crypto, "getRandomValues").mockImplementationOnce((a) => (new Uint8Array(a.buffer).fill(0), a)); // bytes 0 → "CM-222222"
			const r = await createOrder(env as unknown as Env, body);
			expect(r.ok && r.code).toMatch(ORDER_CODE_RE);
			expect(r.ok && r.code).not.toBe("CM-222222");
		});

		it("gives up after 3 collisions", async () => {
			await env.DB.prepare("DELETE FROM orders WHERE code = 'CM-222222'").run();
			await insertTaken();
			vi.spyOn(crypto, "getRandomValues").mockImplementation((a) => (new Uint8Array(a.buffer).fill(0), a));
			await expect(createOrder(env as unknown as Env, body)).rejects.toThrow(/UNIQUE/);
		});
	});

	it("unknown or inactive variant → 400 naming the variantId", async () => {
		for (const variantId of [9999, V.inactive]) {
			const res = await post(order([{ variantId: V.cheap, qty: 1 }, { variantId, qty: 1 }]));
			expect(res.status).toBe(400);
			const body = await res.json<{ error: string; details: unknown }>();
			expect(body.error).toBe("VALIDATION");
			expect(JSON.stringify(body.details)).toContain(String(variantId));
		}
	});
});
