import { beforeEach, describe, expect, it } from "vitest";
import { useLang } from "../i18n";
import { detectLang, followCustomer } from "./language";

describe("detectLang", () => {
	it("Vietnamese sentences", () => {
		expect(detectLang("cho mình xem áo thun nữ")).toBe("vi");
		expect(detectLang("ok cảm ơn, giờ cho mình xem áo thun nữ")).toBe("vi");
		expect(detectLang("cho minh xem ao thun")).toBe("vi");
		expect(detectLang("Bạn có màu đen không?")).toBe("vi");
		expect(detectLang("đỏ")).toBe("vi");
	});
	it("English sentences", () => {
		expect(detectLang("great, thanks. Show me the next ones")).toBe("en");
		expect(detectLang("I would like a black dress")).toBe("en");
		expect(detectLang("what do you have for work?")).toBe("en");
	});
	it("short plain-ASCII English commands", () => {
		expect(detectLang("open number 1")).toBe("en");
		expect(detectLang("show me more")).toBe("en");
		expect(detectLang("add it to the bag")).toBe("en");
		expect(detectLang("size M please")).toBe("en");
	});
	it("unaccented Vietnamese commands", () => {
		expect(detectLang("cho minh xem ao")).toBe("vi");
		expect(detectLang("mo so 2")).toBe("vi");
	});
	it("a single word stays null, even an English one (documented choice)", () => {
		expect(detectLang("next")).toBeNull();
		expect(detectLang("open")).toBeNull();
	});
	it("a Vietnamese noun inside English stays English", () => {
		expect(detectLang("show me the áo thun")).toBe("en");
		expect(detectLang("I want the áo thun đen in size M")).toBe("en");
	});
	it("returns null when unsure", () => {
		expect(detectLang("ok")).toBeNull();
		expect(detectLang("M")).toBeNull();
		expect(detectLang("size M")).toBeNull();
		expect(detectLang("2")).toBeNull();
		expect(detectLang("")).toBeNull();
	});
});

describe("followCustomer", () => {
	beforeEach(() => useLang.setState({ lang: "vi" }));
	it("switches the shop language only when the line is clear", () => {
		followCustomer("ok");
		expect(useLang.getState().lang).toBe("vi");
		followCustomer("show me the next ones please");
		expect(useLang.getState().lang).toBe("en");
		followCustomer("size M");
		expect(useLang.getState().lang).toBe("en");
		followCustomer("cho mình xem cái khác");
		expect(useLang.getState().lang).toBe("vi");
	});
});
