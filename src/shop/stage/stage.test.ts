import { beforeEach, describe, expect, it } from "vitest";
import type { ProductSummary } from "../../../shared/contracts";
import { useLang } from "../../i18n";
import { actions } from "./actions";
import { shownCards, useStage } from "./store";

const product = (id: number, o: Partial<ProductSummary> = {}): ProductSummary => ({
	id, slug: `p${id}`, name: `P${id}`, category: "ao-thun", gender: "unisex", price: 1, image: `default${id}.webp`,
	colors: [{ name: "Đen", hex: "#000", image: `black${id}.webp` }, { name: "Trắng", hex: "#fff", image: `white${id}.webp` }],
	sizes: ["M"], inStock: true, ...o,
});
const items = (n: number) => Array.from({ length: n }, (_, i) => product(i + 1));
const detail = (id = 1) => ({ ...product(id), description: "", material: "", fit: "", occasions: [], seasons: [], formality: 1 as const, pattern: "plain" as const, images: [], variants: [] });

beforeEach(() => {
	useLang.setState({ lang: "vi" });
	actions.resetStage();
});

describe("stage actions", () => {
	it("showResults keeps everything, shows 3 and uses the image of the matched colour", () => {
		actions.showResults(items(9), { color: "den", word: "áo" });
		const s = useStage.getState();
		expect(s.view).toBe("results");
		expect(s.results?.items).toHaveLength(9);
		expect(s.results?.page).toBe(0);
		expect(s.results?.images[1]).toBe("black1.webp");
		actions.showResults(items(2), { color: "Hồng", word: "x" });
		expect(useStage.getState().results?.images[1]).toBe("default1.webp");
	});

	it("showMore pages by 3 until none are left", () => {
		actions.showResults(items(8), { word: "x" });
		expect(actions.showMore()).toBe(true);
		expect(useStage.getState().results?.page).toBe(1);
		expect(actions.showMore()).toBe(true);
		expect(useStage.getState().results?.page).toBe(2);
		expect(actions.showMore()).toBe(false);
		expect(useStage.getState().results?.page).toBe(2);
		actions.showResults(items(3), { word: "x" });
		expect(actions.showMore()).toBe(false);
	});

	it("highlight out of range returns false and keeps state", () => {
		actions.showResults(items(6), { word: "x" });
		expect(actions.highlight(2)).toBe(true);
		expect(actions.highlight(4)).toBe(false);
		expect(actions.highlight(0)).toBe(false);
		expect(useStage.getState().highlighted).toBe(2);
		actions.showMore();
		expect(actions.highlight(2)).toBe(false); // numbers are absolute: page 2 shows 4-6
		expect(actions.highlight(4)).toBe(true);
	});

	it("grid shows every item numbered 1..N and has no next page", () => {
		actions.showResults(items(8), { word: "", grid: true });
		expect(shownCards(useStage.getState()).map((c) => c.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
		expect(actions.showMore()).toBe(false);
		expect(actions.highlight(8)).toBe(true);
	});

	it("leaving checkout closes the card", () => {
		actions.showResults(items(3), { word: "x" });
		actions.openCheckout({});
		expect(useStage.getState().checkoutCard.open).toBe(true);
		expect(actions.back()).toBe(true);
		expect(useStage.getState().checkoutCard.open).toBe(false);
		actions.openCheckout({});
		expect(actions.closeCheckout()).toBe(true);
		expect(useStage.getState().checkoutCard.open).toBe(false);
		expect(useStage.getState().view).toBe("results");
	});

	it("closeCheckout without history goes to the results, or welcome when there are none", () => {
		actions.openCheckout({});
		expect(actions.closeCheckout()).toBe(true);
		expect(useStage.getState().view).toBe("welcome");
		expect(useStage.getState().checkoutCard.open).toBe(false);
		useStage.setState({ results: { items: items(3), page: 0, images: {} } });
		actions.openCheckout({});
		expect(actions.closeCheckout()).toBe(true);
		expect(useStage.getState().view).toBe("results");
		expect(useStage.getState().checkoutCard.open).toBe(false);
	});

	it("a new search from checkout closes the card", () => {
		actions.showResults(items(3), { word: "x" });
		actions.openCheckout({ name: "An" });
		actions.showResults(items(2), { word: "y" });
		const s = useStage.getState();
		expect(s.view).toBe("results");
		expect(s.checkoutCard.open).toBe(false);
		expect(s.checkoutCard.name).toBe("An");
		actions.openCheckout({});
		actions.focusProduct(detail(1));
		expect(useStage.getState().checkoutCard.open).toBe(false);
	});

	it("a search from checkout then back does not return to the closed checkout", () => {
		actions.focusProduct(detail(1));
		actions.openCheckout({});
		actions.showResults(items(3), { word: "x" });
		expect(actions.back()).toBe(true);
		const s = useStage.getState();
		expect(s.view).toBe("focus");
		expect(s.checkoutCard.open).toBe(false);
	});

	it("back from checkout returns to the screen before it", () => {
		actions.focusProduct(detail(2));
		actions.openCheckout({});
		actions.openCheckout({ name: "A" }); // an edit does not push again
		expect(useStage.getState().history).toHaveLength(1);
		expect(actions.back()).toBe(true);
		expect(useStage.getState().view).toBe("focus");
		expect(useStage.getState().focus?.product.id).toBe(2);
	});

	it("back with no history returns false and leaves the card alone", () => {
		actions.openCheckout({});
		useStage.setState({ history: [] });
		expect(actions.back()).toBe(false);
		expect(useStage.getState().checkoutCard.open).toBe(true);
	});

	it("showMore refuses outside results", () => {
		actions.showResults(items(8), { word: "x" });
		actions.focusProduct(detail(2));
		const history = useStage.getState().history;
		expect(actions.showMore()).toBe(false);
		expect(useStage.getState().history).toBe(history);
	});

	it("grid shows every loaded item with the same numbers", () => {
		actions.showResults(items(8), { word: "x" });
		const before = shownCards(useStage.getState());
		expect(actions.showGrid()).toBe(true);
		const grid = shownCards(useStage.getState());
		expect(grid.map((c) => c.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
		expect(grid.slice(0, 3).map((c) => c.product.id)).toEqual(before.map((c) => c.product.id));
		expect(useStage.getState().history).toHaveLength(1);
		expect(actions.showGrid()).toBe(false);
		actions.showResults(items(20), { word: "x" });
		actions.showGrid();
		expect(shownCards(useStage.getState())).toHaveLength(12);
		actions.showResults(items(3), { word: "x" });
		expect(actions.showGrid()).toBe(false);
	});

	it("prev goes back one page without a history entry", () => {
		actions.showResults(items(8), { word: "x" });
		expect(actions.prevPage()).toBe(false);
		actions.showMore();
		const history = useStage.getState().history;
		expect(actions.prevPage()).toBe(true);
		expect(useStage.getState().results?.page).toBe(0);
		expect(useStage.getState().history).toBe(history);
	});

	it("showResults stores the search and history snapshots carry it", () => {
		actions.showResults(items(3), { word: "x", search: { query: "áo", gender: "men" } });
		expect(useStage.getState().results?.search).toEqual({ query: "áo", gender: "men" });
		actions.focusProduct(detail(1));
		actions.back();
		expect(useStage.getState().results?.search?.query).toBe("áo");
	});

	it("setColor with an unknown colour returns the available names", () => {
		actions.focusProduct(detail());
		expect(actions.setColor("Hồng")).toEqual(["Đen", "Trắng"]);
		expect(useStage.getState().focus?.color).toBe("Đen");
		expect(actions.setColor("trang")).toBe(true);
		expect(useStage.getState().focus?.color).toBe("Trắng");
	});

	it("an outfit being built shows no cards, fails into an error and is never a screen to go back to", () => {
		actions.focusProduct(detail(1), "Trắng");
		actions.outfitLoading(product(1), "Trắng");
		let s = useStage.getState();
		expect(s.view).toBe("outfit");
		expect(s.outfitLoad).toEqual({ base: product(1), color: "Trắng", error: null });
		expect(shownCards(s)).toEqual([]);
		expect(actions.highlight(1)).toBe(false);
		expect(actions.outfitFailed("STYLE_FAILED")).toBe(true);
		expect(useStage.getState().outfitLoad?.error).toBe("STYLE_FAILED");
		actions.outfitLoading(product(1), "Trắng"); // retry
		const outfit = { base: product(1), color: "Trắng", styles: ["A", "B", "C"], combos: [1, 2, 3].map((i) => ({ items: [{ product: product(i + 1), color: "Đen", role: "bottom" as const }], total: 2, style: "A", reason: "A" })) };
		actions.showOutfit(outfit);
		s = useStage.getState();
		expect(s.outfitLoad).toBeNull();
		expect(s.history.map((h) => h.view)).toEqual(["focus"]);
		expect(shownCards(s).map((c) => c.combo)).toEqual([undefined, 1, 2, 3]);
		expect(actions.showCombo(3)).toBe(true);
		expect(actions.showCombo(4)).toBe(false);
		expect(actions.outfitFailed("JEV_FAILED")).toBe(false);
	});

	it("actions set the set word for each view", () => {
		const word = () => useStage.getState().word;
		actions.showResults(items(1), { word: "x".repeat(30) });
		expect(word()).toBe("x".repeat(24));
		actions.focusProduct(detail());
		expect(word()).toBe("Đen");
		actions.focusProduct(detail(), "Trắng", "L");
		expect(word()).toBe("Size L?");
		actions.setColor("Đen");
		expect(word()).toBe("Màu Đen");
		const outfit = { base: product(1), color: "Đen", styles: [], combos: [] };
		actions.showOutfit(outfit);
		expect(word()).toBe("Phối đồ");
		actions.showOutfit(outfit, "Đi làm");
		expect(word()).toBe("Đi làm");
		actions.openCheckout({});
		expect(useStage.getState().view).toBe("checkout");
		expect(word()).toBe("Đặt hàng");
		const order = { code: "CM123" } as never;
		actions.showOrder(order, "success");
		expect(word()).toBe("Cảm ơn!");
		actions.showOrder(order, "lookup");
		expect(word()).toBe("Đơn CM123");
		actions.resetStage();
		expect(word()).toBe("");
		expect(useStage.getState().view).toBe("welcome");
	});
});
