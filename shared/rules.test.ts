import { describe, expect, it } from "vitest";
import { formatVnd, normalizeVi, ORDER_CODE_RE, PHONE_RE, shippingFee } from "./rules";

describe("rules", () => {
	it("charges shipping below the free threshold only", () => {
		expect(shippingFee(499_999)).toBe(30_000);
		expect(shippingFee(500_000)).toBe(0);
	});

	it("formats VND with dot separators", () => {
		expect(formatVnd(490000)).toBe("490.000₫");
		expect(formatVnd(1250000)).toBe("1.250.000₫");
		expect(formatVnd(0)).toBe("0₫");
	});

	it("normalizes Vietnamese text", () => {
		expect(normalizeVi("Áo Sơ Mi  Đen")).toBe("ao so mi den");
		expect(normalizeVi("Áo".normalize("NFD"))).toBe("ao");
	});

	it("matches VN phones and order codes", () => {
		expect(PHONE_RE.test("0912345678")).toBe(true);
		expect(PHONE_RE.test("+84912345678")).toBe(true);
		expect(PHONE_RE.test("0123456789")).toBe(false);
		expect(ORDER_CODE_RE.test("CM-A2B3C4")).toBe(true);
		expect(ORDER_CODE_RE.test("CM-A2B3C0")).toBe(false);
	});
});
