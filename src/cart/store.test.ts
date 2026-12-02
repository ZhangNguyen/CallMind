import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError, api } from "../lib/api";

// A fresh module per call reads localStorage again, like a page reload.
const load = async () => {
	vi.resetModules();
	return (await import("./store")).useCart;
};

const line = (o: Partial<import("./store").CartLine> = {}) => ({
	variantId: 1, productId: 1, slug: "a", name: "A", color: "Black", colorHex: "#000000", size: "M", unitPrice: 100000, qty: 1, image: "x.webp", ...o,
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	localStorage.clear();
});

describe("cart", () => {
	it("cart add same variant merges qty (max 10)", async () => {
		const useCart = await load();
		useCart.getState().add(line({ qty: 6 }));
		useCart.getState().add(line({ qty: 7 }));
		expect(useCart.getState().lines).toHaveLength(1);
		expect(useCart.getState().lines[0].qty).toBe(10);
		expect(useCart.getState().lastAdded?.variantId).toBe(1);
		useCart.getState().setQty(1, 0);
		expect(useCart.getState().lines).toHaveLength(0);
	});

	it("cart survives reload via localStorage and survives storage throwing", async () => {
		let useCart = await load();
		useCart.getState().add(line({ qty: 2 }));
		useCart = await load();
		expect(useCart.getState().lines[0].qty).toBe(2);

		vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		useCart = await load();
		expect(useCart.getState().lines).toEqual([]);
		useCart.getState().add(line());
		expect(useCart.getState().lines).toHaveLength(1);
	});

	it("subtotal sums lines", async () => {
		const useCart = await load();
		useCart.getState().add(line({ qty: 2, unitPrice: 100000 }));
		useCart.getState().add(line({ variantId: 2, qty: 1, unitPrice: 50000 }));
		expect(useCart.getState().subtotal()).toBe(250000);
	});
});

describe("api", () => {
	it("api throws ApiRequestError with server error code", async () => {
		const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ error: "NOT_FOUND" }), { status: 404 }));
		vi.stubGlobal("fetch", fetchMock);
		const err = await api.getProduct("nope").catch((e) => e);
		expect(err).toBeInstanceOf(ApiRequestError);
		expect(err).toMatchObject({ status: 404, error: "NOT_FOUND" });
		expect(String(fetchMock.mock.calls[0][0])).toContain("lang=vi");
	});
});
