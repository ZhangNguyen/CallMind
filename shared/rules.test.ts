import { describe, expect, it } from "vitest";
import { formatUsd, normalizeVi, normPhone, ORDER_CODE_RE, PHONE_RE, shippingFee } from "./rules";

describe("rules", () => {
	it("charges $4.99 shipping below $50 only", () => {
		expect(shippingFee(4_999)).toBe(499);
		expect(shippingFee(5_000)).toBe(0);
	});

	it("formats US cents as dollars", () => {
		expect(formatUsd(1299)).toBe("$12.99");
		expect(formatUsd(125_000)).toBe("$1,250.00");
		expect(formatUsd(5)).toBe("$0.05");
		expect(formatUsd(0)).toBe("$0.00");
	});

	it("normalizes Vietnamese text", () => {
		expect(normalizeVi("Áo Sơ Mi  Đen")).toBe("ao so mi den");
		expect(normalizeVi("Áo".normalize("NFD"))).toBe("ao");
	});

	it("matches phones (after normPhone) and order codes", () => {
		expect(PHONE_RE.test(normPhone("+1 555-123-4567"))).toBe(true);
		expect(PHONE_RE.test(normPhone("(555) 123 4567"))).toBe(true);
		expect(PHONE_RE.test("0912345678")).toBe(true);
		expect(PHONE_RE.test("123456")).toBe(false);
		expect(PHONE_RE.test("5551234567890123")).toBe(false);
		expect(normPhone(" +1 (555) 123-4567.")).toBe("+15551234567");
		expect(ORDER_CODE_RE.test("CM-A2B3C4")).toBe(true);
		expect(ORDER_CODE_RE.test("CM-A2B3C0")).toBe(false);
	});
});
