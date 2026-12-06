import { describe, expect, it } from "vitest";
import { cleanColor, resolveColor } from "./colors";

const AVAILABLE = ["Black", "Dark Blue", "Blue", "Light Grey", "Greyish Beige"];

describe("resolveColor", () => {
	it("matches the exact name, ignoring case and the word colour", () => {
		expect(resolveColor("dark blue", AVAILABLE)).toBe("Dark Blue");
		expect(resolveColor("Blue colour", AVAILABLE)).toBe("Blue");
		expect(resolveColor("black color", AVAILABLE)).toBe("Black");
	});

	it("never matches partially and treats gray as grey", () => {
		expect(resolveColor("grey", AVAILABLE)).toBeNull();
		expect(resolveColor("light gray", AVAILABLE)).toBe("Light Grey");
		expect(resolveColor("", AVAILABLE)).toBeNull();
	});
});

describe("cleanColor", () => {
	it("drops colour and color", () => {
		expect(cleanColor("Dark Blue color")).toBe("dark blue");
	});
});
