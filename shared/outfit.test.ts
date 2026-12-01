import { describe, expect, it } from "vitest";
import { colorHarmony, pairRule, type OutfitItem } from "./outfit";

const item = (o: Partial<OutfitItem>): OutfitItem => ({
	gender: "women", role: "top", occasions: ["di-lam"], seasons: ["quanh-nam"], formality: 2, pattern: "plain", ...o,
});

describe("colorHarmony", () => {
	it.each([
		["#FFFFFF", "#E0262B", "neutral"], // white + red
		["#A9C7E8", "#1F2A44", "tone"], // light blue + navy
		["#D9C8A9", "#A0522D", "analogous"], // beige + brown
		["#E0262B", "#00A878", "complementary"], // red + green
		["#E0262B", "#7B2D8E", "clash"], // red + purple
	])("%s + %s = %s", (a, b, kind) => {
		expect(colorHarmony(a, b).kind).toBe(kind);
	});

	it("orders tone > neutral > analogous > complementary > clash", () => {
		const s = [["#A9C7E8", "#1F2A44"], ["#FFFFFF", "#E0262B"], ["#D9C8A9", "#A0522D"], ["#E0262B", "#00A878"], ["#E0262B", "#7B2D8E"]]
			.map(([a, b]) => colorHarmony(a, b).score);
		expect([...s].sort((x, y) => y - x)).toEqual(s);
		expect(new Set(s).size).toBe(5);
	});

	it("scores two neutrals 0.75 and one neutral 0.85", () => {
		expect(colorHarmony("#FFFFFF", "#111111")).toEqual({ score: 0.75, kind: "neutral" });
		expect(colorHarmony("#FFFFFF", "#E0262B")).toEqual({ score: 0.85, kind: "neutral" });
	});

	it("scores same hue and similar lightness as low 'same'", () => {
		const h = colorHarmony("#E0262B", "#D9262E");
		expect(h.kind).toBe("same");
		expect(h.score).toBeLessThan(colorHarmony("#E0262B", "#00A878").score);
	});

	it("treats a neutral color name as neutral even when its hex is saturated", () => {
		expect(colorHarmony("#1F2A44", "#E0262B", "xanh navy", "đỏ").kind).toBe("neutral");
		expect(colorHarmony("#5E1F2E", "#E0262B", "đỏ đô", "đỏ").kind).not.toBe("neutral");
	});
});

describe("pairRule", () => {
	it("pairs complementary roles of the same gender", () => {
		expect(pairRule(item({}), item({ role: "bottom" }))).toBeGreaterThan(0);
		expect(pairRule(item({ role: "dress" }), item({ role: "outer" }))).not.toBeNull();
		expect(pairRule(item({ role: "outer" }), item({ role: "dress" }))).not.toBeNull();
	});
	it("drops same-role, dress+top, gender and double-pattern pairs", () => {
		expect(pairRule(item({}), item({}))).toBeNull();
		expect(pairRule(item({ role: "dress" }), item({ role: "top" }))).toBeNull();
		expect(pairRule(item({}), item({ role: "bottom", gender: "men" }))).toBeNull();
		expect(pairRule(item({ gender: "unisex" }), item({ role: "bottom", gender: "men" }))).not.toBeNull();
		expect(pairRule(item({ pattern: "pattern" }), item({ role: "bottom", pattern: "pattern" }))).toBeNull();
	});
	it("scores occasion, season and formality (best 1, worst 0)", () => {
		expect(pairRule(item({}), item({ role: "bottom" }))).toBe(1);
		const worst = pairRule(item({ seasons: ["mua-he"], occasions: ["o-nha"], formality: 1 }), item({ role: "bottom", seasons: ["mua-dong"], formality: 3 }));
		expect(worst).toBe(0);
	});
	it("never pairs role other with anything, in either direction", () => {
		for (const role of ["top", "bottom", "dress", "outer", "other"] as const) {
			expect(pairRule(item({ role: "other" }), item({ role }))).toBeNull();
			expect(pairRule(item({ role }), item({ role: "other" }))).toBeNull();
		}
	});
	it("uses the 0.5 step for a formality difference of 1", () => {
		expect(pairRule(item({ formality: 1 }), item({ role: "bottom", formality: 2 }))).toBe(0.833);
	});
	it("covers every role direction", () => {
		expect(pairRule(item({ role: "bottom" }), item({ role: "outer" }))).not.toBeNull();
		expect(pairRule(item({ role: "outer" }), item({ role: "top" }))).not.toBeNull();
		expect(pairRule(item({ role: "outer" }), item({ role: "outer" }))).toBeNull();
		expect(pairRule(item({ role: "top" }), item({ role: "top" }))).toBeNull();
	});
});

describe("colorHarmony edge cases", () => {
	it("wraps hue around 0/360", () => {
		// hue 344 vs 12: 28 degrees apart across 0/360
		expect(colorHarmony("#D91A4D", "#D9411A").kind).toBe("analogous");
	});
	it("treats low-saturation grey and white as neutral", () => {
		expect(colorHarmony("#8C8C8C", "#E0262B").kind).toBe("neutral");
		expect(colorHarmony("#FFFFFF", "#E0262B").kind).toBe("neutral");
	});
});
