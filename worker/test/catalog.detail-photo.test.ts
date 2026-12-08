import { describe, expect, it } from "vitest";
import detailPhotos from "../../seed/detail_photos.json";
import { isDetailPhoto, summarize } from "../db/catalog";

describe("detail photos", () => {
	it("the cover is the first colour whose photo shows the whole garment", () => {
		const detail = `/api/images/${detailPhotos[0]}`;
		const whole = "/api/images/g-1-whole.webp";
		expect(isDetailPhoto(detail)).toBe(true);
		expect(isDetailPhoto(whole)).toBe(false);
		const row = { id: 1, slug: "x", name: "X", category: "Shirt", gender: "women" as const, price: 1 };
		const vv = ["A", "B"].map((c) => ({ product_id: 1, vi: c, color: c, color_hex: "#000", size: "M", stock: 1 }));
		const s = summarize(row, vv, [{ product_id: 1, color: "A", url: detail }, { product_id: 1, color: "B", url: whole }]);
		expect(s.image).toBe(whole);
		expect(s.colors.map((c) => c.name)).toEqual(["A", "B"]);
	});
});
