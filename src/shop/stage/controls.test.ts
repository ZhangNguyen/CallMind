import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Outfit, ProductDetail, ProductSummary } from "../../../shared/contracts";
import { useCart } from "../../cart/store";
import { actions } from "./actions";
import { startBagAutoClose } from "./bagAutoClose";
import { availableVerbs, runControl } from "./controls";
import { useStage } from "./store";

const product = (id: number): ProductSummary => ({
	id, slug: `p${id}`, name: `P${id}`, category: "ao-thun", gender: "unisex", price: 1, image: `default${id}.webp`,
	colors: [{ name: "Black", hex: "#000", image: `black${id}.webp` }, { name: "White", hex: "#fff", image: `white${id}.webp` }],
	sizes: ["M"], inStock: true,
});
const items = (n: number) => Array.from({ length: n }, (_, i) => product(i + 1));
const detail = (id = 1): ProductDetail => ({ ...product(id), description: "", material: "", fit: "", occasions: [], seasons: [], formality: 1, pattern: "plain", images: [], variants: [] });
const outfit = (): Outfit => ({ base: product(1), combos: [{ items: [{ product: product(2) }, { product: product(3) }], total: 5000 }], page: 1, more: false }) as unknown as Outfit;

const snapshot = () => JSON.stringify({ ...useStage.getState(), bloomAt: 0 });
const bag = (open: boolean) => useCart.setState({ open });

beforeEach(() => {
	actions.resetStage();
	bag(false);
});
afterEach(() => bag(false));

describe("screen controls", () => {
	it("close with nothing open does not navigate", () => {
		actions.showResults(items(6), { word: "x" });
		const before = snapshot();
		expect(runControl("close")).toBe(false);
		expect(snapshot()).toBe(before);
	});

	it("close closes the bag first", () => {
		actions.showResults(items(6), { word: "x" });
		actions.focusProduct(detail(2));
		bag(true);
		expect(runControl("close")).toBe(true);
		expect(useCart.getState().open).toBe(false);
		expect(useStage.getState().view).toBe("focus");
	});

	it("close from focus returns to where it was opened", () => {
		actions.showResults(items(6), { word: "x" });
		actions.focusProduct(detail(2));
		expect(runControl("close")).toBe(true);
		expect(useStage.getState().view).toBe("results");
		actions.showOutfit(outfit());
		actions.focusProduct(detail(2));
		expect(runControl("close")).toBe(true);
		expect(useStage.getState().view).toBe("outfit");
	});

	it("close leaves the checkout card closed", () => {
		actions.showResults(items(6), { word: "x" });
		actions.openCheckout({});
		expect(runControl("close")).toBe(true);
		expect(useStage.getState().view).toBe("results");
		expect(useStage.getState().checkoutCard.open).toBe(false);
	});

	it("close and back leave the order screens for the screen before", () => {
		const order = { code: "CM1" } as never;
		actions.showResults(items(6), { word: "x" });
		actions.showOrder(order, "lookup");
		expect(availableVerbs()).toContain("close");
		expect(runControl("close")).toBe(true);
		expect(useStage.getState().view).toBe("results");
		actions.showOrder(order, "success");
		expect(actions.back()).toBe(true);
		expect(useStage.getState().view).toBe("results");
	});

	it("close from an order screen with no history goes to welcome", () => {
		actions.showOrder({ code: "CM1" } as never, "lookup");
		expect(runControl("close")).toBe(true);
		expect(useStage.getState().view).toBe("welcome");
	});

	it("close_bag only applies while the bag is open", () => {
		expect(runControl("close_bag")).toBe(false);
		bag(true);
		expect(runControl("close_bag")).toBe(true);
		expect(useCart.getState().open).toBe(false);
	});

	it("prev goes back one page", () => {
		actions.showResults(items(8), { word: "x" });
		expect(runControl("prev")).toBe(false);
		actions.showMore();
		actions.showMore();
		expect(runControl("prev")).toBe(true);
		expect(useStage.getState().results?.page).toBe(1);
		expect(runControl("prev")).toBe(true);
		expect(runControl("prev")).toBe(false);
		expect(useStage.getState().results?.page).toBe(0);
	});

	it("grid control shows the loaded items as a grid", () => {
		actions.showResults(items(8), { word: "x" });
		expect(runControl("grid")).toBe(true);
		expect(useStage.getState().results?.grid).toBe(true);
		expect(runControl("grid")).toBe(false);
	});

	it("availableVerbs lists only what applies", () => {
		expect(availableVerbs()).toEqual([]);
		actions.showResults(items(2), { word: "x" });
		expect(availableVerbs()).toEqual([]); // two items fit one page
		actions.showResults(items(8), { word: "x" });
		expect(availableVerbs()).toEqual(["grid"]);
		actions.showMore();
		expect(availableVerbs()).toEqual(["prev", "grid"]);
		actions.focusProduct(detail(2));
		expect(availableVerbs()).toEqual(["close"]);
		bag(true);
		expect(availableVerbs()).toEqual(["close", "close_bag"]);
	});
});

describe("bag auto close", () => {
	it("a view change closes the bag", () => {
		const stop = startBagAutoClose();
		try {
			actions.focusProduct(detail(1));
			bag(true);
			actions.setColor("White");
			expect(useCart.getState().open).toBe(true);
			actions.showResults(items(3), { word: "x" });
			expect(useCart.getState().open).toBe(false);
			bag(true);
			actions.showOutfit(outfit());
			expect(useCart.getState().open).toBe(false);
		} finally {
			stop();
		}
	});

	it("highlight and quantity changes keep the bag open", () => {
		const stop = startBagAutoClose();
		try {
			actions.showResults(items(6), { word: "x" });
			bag(true);
			actions.highlight(2);
			expect(useCart.getState().open).toBe(true);
		} finally {
			stop();
		}
	});
});
