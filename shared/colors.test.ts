import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COLOR_NAMES, cleanColor, colorEn, resolveColor, resolveShopColor } from "./colors";

describe("COLOR_NAMES", () => {
	it("has every Vietnamese colour name of COLOURS in seed/build.ts", () => {
		const src = readFileSync(new URL("../seed/build.ts", import.meta.url), "utf8").replace(/\r/g, "");
		const block = src.slice(src.indexOf("const COLOURS"));
		const names = [...block.slice(0, block.indexOf("\n};")).matchAll(/\["([^"]+)", "[^"]+", "#/g)].map((m) => m[1]);
		expect(names.length).toBeGreaterThan(30);
		const have = new Set(COLOR_NAMES.map((c) => c.vi));
		expect(names.filter((n) => !have.has(n))).toEqual([]);
		expect(have.size).toBe(COLOR_NAMES.length);
	});
	it("colorEn gives the English name", () => {
		expect(colorEn("xanh nhạt")).toBe("light blue");
		expect(colorEn("không có")).toBe("không có");
	});
});

describe("resolveColor", () => {
	it("never turns one colour into another", () => {
		expect(resolveColor("xanh nhạt", ["hồng nhạt", "trắng"])).toBeNull();
		expect(resolveColor("màu trắng", ["trắng ngà"])).toBeNull();
		expect(resolveColor("trắng", ["trắng ngà", "đen"])).toBeNull();
	});
	it("exact Vietnamese names", () => {
		expect(resolveColor("trắng ngà", ["trắng ngà"])).toBe("trắng ngà");
		expect(resolveColor("màu trắng", ["trắng", "đen"])).toBe("trắng");
		expect(resolveColor("XANH NHAT", ["xanh nhạt"])).toBe("xanh nhạt");
	});
	it("English names map back to the Vietnamese one", () => {
		expect(resolveColor("light blue", ["hồng nhạt", "xanh nhạt"])).toBe("xanh nhạt");
		expect(resolveColor("Black colour", ["đen"])).toBe("đen");
		expect(resolveColor("light blue", ["hồng nhạt"])).toBeNull();
	});
	it("resolveShopColor knows the whole shop", () => {
		expect(resolveShopColor("mint green")).toBe("xanh bạc hà");
		expect(resolveShopColor("hồng đào")).toBe("hồng đào");
		expect(resolveShopColor("xanh")).toBeNull();
	});
});

describe("cleanColor", () => {
	it("drops the word màu/color/colour and keeps the name", () => {
		expect(cleanColor("màu đen")).toBe("đen");
		expect(cleanColor("Black colour")).toBe("black");
		expect(cleanColor("xanh navy")).toBe("xanh navy");
	});
});
