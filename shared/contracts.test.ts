import { describe, expect, it } from "vitest";
import { CallEndInput, NEXT_STATUSES, OrderInput, ProductQuery } from "./contracts";

const validOrder = {
	customer: { name: "Nguyen Van A", phone: "0912345678", address: "12 Le Loi, Quan 1, TP HCM" },
	items: [{ variantId: 1, qty: 2 }],
	channel: "web",
};

describe("OrderInput", () => {
	it("accepts US and international phones and stores them normalised", () => {
		expect(OrderInput.safeParse(validOrder).success).toBe(true);
		for (const [phone, want] of [["+1 555-123-4567", "+15551234567"], ["(555) 123 4567", "5551234567"], ["555.123.4567", "5551234567"], ["+84912345678", "+84912345678"]]) {
			const r = OrderInput.safeParse({ ...validOrder, customer: { ...validOrder.customer, phone } });
			expect(r.success && r.data.customer.phone, phone).toBe(want);
		}
	});

	it("rejects an invalid phone", () => {
		for (const phone of ["123456", "1234567890123456", "555-CALL-NOW", "++15551234567", ""]) {
			const bad = { ...validOrder, customer: { ...validOrder.customer, phone } };
			expect(OrderInput.safeParse(bad).success, phone).toBe(false);
		}
	});

	it("strips client-sent prices", () => {
		const parsed = OrderInput.parse({ ...validOrder, items: [{ variantId: 1, qty: 2, unitPrice: 1 }] });
		expect(parsed.items[0]).toEqual({ variantId: 1, qty: 2 });
	});
});

describe("ProductQuery", () => {
	it("coerces query strings and applies defaults", () => {
		const parsed = ProductQuery.parse({ min_price: "500000" });
		expect(parsed.min_price).toBe(500000);
		expect(parsed.page).toBe(1);
		expect(parsed.limit).toBe(24);
	});

	it("rejects limit above 48", () => {
		expect(ProductQuery.safeParse({ limit: "49" }).success).toBe(false);
	});
});

describe("NEXT_STATUSES", () => {
	it("is terminal after delivered", () => {
		expect(NEXT_STATUSES.delivered).toEqual([]);
	});

	it("allows cancel before delivered", () => {
		expect(NEXT_STATUSES.shipping).toContain("cancelled");
	});
});

describe("CallEndInput", () => {
	it("accepts a tool log entry without args or result", () => {
		const input = { transcript: [], toolLog: [{ name: "end_call", ok: true, ms: 1, at: 1 }] };
		expect(CallEndInput.safeParse(input).success).toBe(true);
	});
});
