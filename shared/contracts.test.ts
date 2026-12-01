import { describe, expect, it } from "vitest";
import { CallEndInput, NEXT_STATUSES, OrderInput, ProductQuery } from "./contracts";

const validOrder = {
	customer: { name: "Nguyen Van A", phone: "0912345678", address: "12 Le Loi, Quan 1, TP HCM" },
	items: [{ variantId: 1, qty: 2 }],
	channel: "web",
};

describe("OrderInput", () => {
	it("accepts valid VN phones", () => {
		expect(OrderInput.safeParse(validOrder).success).toBe(true);
		const plus84 = { ...validOrder, customer: { ...validOrder.customer, phone: "+84912345678" } };
		expect(OrderInput.safeParse(plus84).success).toBe(true);
	});

	it("rejects an invalid phone", () => {
		const bad = { ...validOrder, customer: { ...validOrder.customer, phone: "0123456789" } };
		expect(OrderInput.safeParse(bad).success).toBe(false);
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
