import { beforeEach, describe, expect, it } from "vitest";
import type { ProductSummary } from "../../../shared/contracts";
import { useLang } from "../../i18n";
import { actions } from "./actions";
import { useStage } from "./store";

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
		expect(actions.highlight(4)).toBe(false);
	});

	it("setColor with an unknown colour returns the available names", () => {
		actions.focusProduct(detail());
		expect(actions.setColor("Hồng")).toEqual(["Đen", "Trắng"]);
		expect(useStage.getState().focus?.color).toBe("Đen");
		expect(actions.setColor("trang")).toBe(true);
		expect(useStage.getState().focus?.color).toBe("Trắng");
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
		const outfit = { base: product(1), items: [] };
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
