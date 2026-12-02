import { shippingFee } from "../../shared/rules";
import type { Order } from "../../shared/contracts";
import { OrderInput } from "../../shared/contracts";
import type { Env } from "../env";
import { newOrderCode } from "../lib/orderCode";

export type CreateOrderResult =
	| { ok: true; code: string; total: number }
	| { ok: false; error: "VALIDATION"; details: { path: (string | number)[]; message: string }[] }
	| { ok: false; error: "OUT_OF_STOCK"; details: { variantId: number; available: number } };

type Line = { id: number; stock: number; color: string; size: string; name: string; price: number };

const message = (e: unknown) => String((e as { message?: string; cause?: { message?: string } })?.message) + String((e as { cause?: { message?: string } })?.cause?.message);

export async function createOrder(env: Env, input: OrderInput): Promise<CreateOrderResult> {
	const qtyById = new Map<number, number>();
	for (const { variantId, qty } of input.items) qtyById.set(variantId, (qtyById.get(variantId) ?? 0) + qty);
	const ids = [...qtyById.keys()];

	// Merging must not bypass the per-line qty cap of OrderInput.
	const qtyRule = OrderInput.shape.items.element.shape.qty;
	const over = ids.find((id) => !qtyRule.safeParse(qtyById.get(id)).success);
	if (over !== undefined) return { ok: false, error: "VALIDATION", details: [{ path: ["items", "qty"], message: `qty for variantId ${over} (merged lines) exceeds the per-line limit` }] };

	const linesStmt = () =>
		env.DB.prepare(
			`SELECT v.id, v.stock, v.color, v.size, p.name, p.price FROM variants v JOIN products p ON p.id = v.product_id WHERE p.is_active = 1 AND v.id IN (${ids.map(() => "?").join(",")})`,
		).bind(...ids);
	const lines = async () => (await linesStmt().all<Line>()).results;
	const outOfStock = (found: Line[]): CreateOrderResult | undefined => {
		const l = found.find((x) => x.stock < qtyById.get(x.id)!);
		return l && { ok: false, error: "OUT_OF_STOCK", details: { variantId: l.id, available: l.stock } };
	};

	// One round trip: the lines and (for a voice order) the call row the FK needs.
	const [lr, cr] = await env.DB.batch([linesStmt(), env.DB.prepare("SELECT 1 AS ok FROM calls WHERE id = ?").bind(input.callId ?? "")]);
	const found = lr.results as Line[];
	const missing = ids.find((id) => !found.some((l) => l.id === id));
	if (missing !== undefined) return { ok: false, error: "VALIDATION", details: [{ path: ["items", "variantId"], message: `unknown or unavailable variantId ${missing}` }] };
	if (input.callId && !cr.results.length) return { ok: false, error: "VALIDATION", details: [{ path: ["callId"], message: "unknown callId" }] };
	const short = outOfStock(found);
	if (short) return short;

	const subtotal = found.reduce((s, l) => s + l.price * qtyById.get(l.id)!, 0);
	const fee = shippingFee(subtotal);
	const total = subtotal + fee;
	const { customer } = input;

	for (let attempt = 1; ; attempt++) {
		const code = newOrderCode();
		try {
			await env.DB.batch([
				env.DB.prepare(
					"INSERT INTO orders (code, customer_name, phone, address, note, subtotal, shipping_fee, total, channel, call_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
				).bind(code, customer.name, customer.phone, customer.address, input.note ?? null, subtotal, fee, total, input.channel, input.callId ?? null),
				...found.map((l) =>
					env.DB.prepare(
						"INSERT INTO order_items (order_id, variant_id, product_name, color, size, unit_price, qty) VALUES ((SELECT id FROM orders WHERE code = ?), ?, ?, ?, ?, ?, ?)",
					).bind(code, l.id, l.name, l.color, l.size, l.price, qtyById.get(l.id)),
				),
				// A concurrent order can drain stock after the pre-check: the CHECK (stock >= 0) then fails and rolls the batch back.
				...found.map((l) => env.DB.prepare("UPDATE variants SET stock = stock - ? WHERE id = ?").bind(qtyById.get(l.id), l.id)),
			]);
			return { ok: true, code, total };
		} catch (e) {
			const m = message(e);
			if (/UNIQUE constraint failed: orders\.code/.test(m) && attempt < 3) continue;
			if (/CHECK constraint failed/.test(m)) {
				const lost = outOfStock(await lines());
				if (lost) return lost;
			}
			throw e;
		}
	}
}

type OrderRow = {
	id: number; code: string; status: Order["status"]; customer_name: string; phone: string; address: string; note: string | null;
	subtotal: number; shipping_fee: number; total: number; channel: Order["channel"]; call_id: string | null; created_at: string;
};
type ItemRow = { variant_id: number; product_name: string; color: string; size: string; unit_price: number; qty: number };

// Does not check the phone: the caller (route) does.
export async function getOrder(env: Env, code: string): Promise<Order | null> {
	const [o, i] = await env.DB.batch([
		env.DB.prepare("SELECT * FROM orders WHERE code = ?").bind(code),
		env.DB.prepare("SELECT i.* FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.code = ? ORDER BY i.id").bind(code),
	]);
	const r = (o.results as OrderRow[])[0];
	if (!r) return null;
	return {
		code: r.code,
		status: r.status,
		customer: { name: r.customer_name, phone: r.phone, address: r.address },
		note: r.note,
		items: (i.results as ItemRow[]).map((x) => ({ variantId: x.variant_id, productName: x.product_name, color: x.color, size: x.size, unitPrice: x.unit_price, qty: x.qty })),
		subtotal: r.subtotal,
		shippingFee: r.shipping_fee,
		total: r.total,
		channel: r.channel,
		callId: r.call_id,
		createdAt: r.created_at,
	};
}

// Adds each item's qty back to its variant. Does not touch the order status: the caller must guard against a double restock.
export async function restockOrder(env: Env, orderId: number): Promise<void> {
	const { results } = await env.DB.prepare("SELECT variant_id, qty FROM order_items WHERE order_id = ?").bind(orderId).all<{ variant_id: number; qty: number }>();
	if (results.length) await env.DB.batch(results.map((x) => env.DB.prepare("UPDATE variants SET stock = stock + ? WHERE id = ?").bind(x.qty, x.variant_id)));
}
