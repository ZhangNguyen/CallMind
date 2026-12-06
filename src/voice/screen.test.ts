import { beforeEach, describe, expect, it } from "vitest";
import type { Outfit, ProductDetail, ProductSummary } from "../../shared/contracts";
import { useCart } from "../cart/store";
import { actions } from "../shop/stage/actions";
import { screenSummary } from "./screen";

const product = (id: number): ProductSummary => ({
	id, slug: `p${id}`, name: `P${id}`, category: "T-shirt", gender: "men", price: 1000 * id, image: `default${id}.webp`,
	colors: [{ name: "Black", hex: "#000", image: `black${id}.webp` }, { name: "White", hex: "#fff", image: `white${id}.webp` }],
	sizes: ["M"], inStock: true,
});
const detail = (id: number): ProductDetail => ({
	...product(id), description: "", material: "", fit: "", occasions: [], seasons: [], formality: 1, pattern: "plain", images: [],
	variants: [{ id: id * 10 + 1, color: "Black", colorHex: "#000", size: "M", sku: "a", stock: 5 }],
});
const outfit: Outfit = { base: product(7), color: "Black", styles: ["Office", "Minimal", "Classic"], combos: [{ items: [{ product: product(8), color: "Black", role: "top" }], total: 9000, style: "Office", reason: "Office" }] };
const bagLine = { variantId: 11, productId: 1, slug: "p1", name: "P1", color: "Black", colorHex: "#000", size: "M", unitPrice: 1000, qty: 2, image: "black1.webp" };
const NO_ID = /"(id|productId|variantId)"\s*:/;
const items = (n: number) => Array.from({ length: n }, (_, i) => product(i + 1));
const screen = () => JSON.parse(screenSummary()) as Record<string, any>;

beforeEach(() => {
	actions.resetStage();
	useCart.setState({ lines: [bagLine], open: false });
});

describe("screenSummary money and outfits", () => {
	it("reads money in dollars, filters included", () => {
		actions.showResults(items(2), { word: "x", search: { query: "x", max_price: 5000, min_price: 1999 } });
		expect(screen().cards[1]).toMatchObject({ position: 2, price: 20 });
		expect(screen().search).toEqual({ query: "x", max_price: 50, min_price: 19.99 });
	});

	it("shows the 3 outfits with their style, reason and total", () => {
		const three = { ...outfit, combos: ["Office", "Minimal", "Classic"].map((style) => ({ ...outfit.combos[0], style, reason: style })) };
		actions.showOutfit(three);
		expect(screen().outfit).toEqual({
			color: "Black",
			styles: ["Office", "Minimal", "Classic"],
			combos: [{ combo: 1, style: "Office", reason: "Office", total: 90 }, { combo: 2, style: "Minimal", reason: "Minimal", total: 90 }, { combo: 3, style: "Classic", reason: "Classic", total: 90 }],
		});
		expect(screen().cards.map((c: { position: number; combo?: number }) => [c.position, c.combo])).toEqual([[1, undefined], [2, 1], [3, 2], [4, 3]]);
	});
});

describe("screenSummary", () => {
	it("screen item has no id", () => {
		const states: Array<() => void> = [
			() => actions.showResults(items(5), { word: "ao thun", search: { query: "ao thun", gender: "men" } }),
			() => actions.showGrid(),
			() => actions.focusProduct(detail(2), "Black"),
			() => actions.showOutfit(outfit),
			() => actions.openCheckout({ name: "An", phone: "0901234567", address: "1 Le Loi", readBack: ["x"] }),
		];
		for (const apply of states) {
			apply();
			const text = screenSummary();
			expect(text).not.toMatch(NO_ID);
			expect(JSON.parse(text).bag.lines[0]).toEqual({ line: 1, name: "P1", color: "Black", size: "M", qty: 2 });
		}
		expect(screen().checkout).toEqual({ open: true });
	});

	it("bag carries shipping and the gap to free shipping", () => {
		expect(screen().bag).toMatchObject({ subtotal: 20, shipping: 4.99, free_ship_gap: 30 });
		useCart.setState({ lines: [{ ...bagLine, qty: 5 }] });
		expect(screen().bag).toMatchObject({ subtotal: 50, shipping: 0, free_ship_gap: 0 });
	});

	it("more counts the loaded items not shown", () => {
		actions.showResults(items(5), { word: "x", search: { query: "x" } });
		const paged = screen();
		expect(paged.cards.map((c: { position: number }) => c.position)).toEqual([1, 2, 3]);
		expect(paged.more).toBe(2);
		expect(paged.partial).toBe(true);
		expect(paged).not.toHaveProperty("loaded");
		expect(paged.search).toEqual({ query: "x" });
		expect(paged.can).toContain("grid");

		actions.showGrid();
		expect(screen().cards).toHaveLength(5);
		expect(screen().more).toBe(0);
		expect(screen()).not.toHaveProperty("partial");

		actions.resetStage();
		actions.showResults(items(3), { word: "x" });
		expect(screen().more).toBe(0);
		expect(screen()).not.toHaveProperty("partial");

		actions.focusProduct(detail(1), "Black");
		expect(screen().more).toBe(0);
		expect(screen().checkout).toBeUndefined();
	});
});
