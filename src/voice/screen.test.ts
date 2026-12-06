import { beforeEach, describe, expect, it } from "vitest";
import type { Outfit, ProductDetail, ProductSummary } from "../../shared/contracts";
import { useCart } from "../cart/store";
import { useLang } from "../i18n";
import { actions } from "../shop/stage/actions";
import { screenSummary } from "./screen";

const product = (id: number): ProductSummary => ({
	id, slug: `p${id}`, name: `P${id}`, category: "ao-thun", gender: "men", price: 100000 * id, image: `default${id}.webp`,
	colors: [{ name: "Đen", hex: "#000", image: `black${id}.webp` }, { name: "Trắng", hex: "#fff", image: `white${id}.webp` }],
	sizes: ["M"], inStock: true,
});
const detail = (id: number): ProductDetail => ({
	...product(id), description: "", material: "", fit: "", occasions: [], seasons: [], formality: 1, pattern: "plain", images: [],
	variants: [{ id: id * 10 + 1, color: "Đen", colorHex: "#000", size: "M", sku: "a", stock: 5 }],
});
const outfit: Outfit = { base: product(7), color: "Đen", styles: ["Office", "Minimal", "Classic"], combos: [{ items: [{ product: product(8), color: "Đen", role: "top" }], total: 900000, style: "Office", reason: "Office" }] };
const bagLine = { variantId: 11, productId: 1, slug: "p1", name: "P1", color: "Đen", colorHex: "#000", size: "M", unitPrice: 100000, qty: 2, image: "black1.webp" };
const NO_ID = /"(id|productId|variantId)"\s*:/;
const items = (n: number) => Array.from({ length: n }, (_, i) => product(i + 1));
const screen = () => JSON.parse(screenSummary()) as Record<string, any>;

beforeEach(() => {
	actions.resetStage();
	useCart.setState({ lines: [bagLine], open: false });
});

describe("screenSummary speak", () => {
	it("speak is the first key and follows the shop language; colorsEn only in English", () => {
		actions.showResults(items(1), { word: "x" });
		expect(Object.keys(screen())[0]).toBe("speak");
		expect(screen().speak).toBe("vi");
		expect(screen().cards[0]).not.toHaveProperty("colorsEn");
		useLang.setState({ lang: "en" });
		expect(screenSummary().startsWith('{"speak":"en"')).toBe(true);
		expect(screen().cards[0].colorsEn).toEqual(["black", "white"]);
		useLang.setState({ lang: "vi" });
	});
});

describe("screenSummary", () => {
	it("screen item has no id", () => {
		const states: Array<() => void> = [
			() => actions.showResults(items(5), { word: "ao thun", search: { query: "ao thun", gender: "men" } }),
			() => actions.showGrid(),
			() => actions.focusProduct(detail(2), "Đen"),
			() => actions.showOutfit(outfit),
			() => actions.openCheckout({ name: "An", phone: "0901234567", address: "1 Le Loi", readBack: ["x"] }),
		];
		for (const apply of states) {
			apply();
			const text = screenSummary();
			expect(text).not.toMatch(NO_ID);
			expect(JSON.parse(text).bag.lines[0]).toEqual({ line: 1, name: "P1", color: "Đen", size: "M", qty: 2 });
		}
		expect(screen().checkout).toEqual({ open: true });
	});

	it("bag carries shipping and the gap to free shipping", () => {
		expect(screen().bag).toMatchObject({ subtotal: 200000, shipping: 30000, free_ship_gap: 300000 });
		useCart.setState({ lines: [{ ...bagLine, qty: 5 }] });
		expect(screen().bag).toMatchObject({ subtotal: 500000, shipping: 0, free_ship_gap: 0 });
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

		actions.focusProduct(detail(1), "Đen");
		expect(screen().more).toBe(0);
		expect(screen().checkout).toBeUndefined();
	});
});
