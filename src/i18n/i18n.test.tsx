import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Each test loads a fresh module so the store reads localStorage again, like a page reload.
const load = async () => {
	vi.resetModules();
	return import("./index");
};

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	localStorage.clear();
});

describe("i18n", () => {
	it("toggle switches text and html lang", async () => {
		const { useT } = await load();
		const { LangToggle } = await import("./LangToggle");
		function Demo() {
			const t = useT();
			return (
				<>
					<LangToggle />
					<p>{t("badge.stylistPick")}</p>
				</>
			);
		}
		render(<Demo />);
		expect(screen.getByText("Stylist gợi ý")).toBeTruthy();
		expect(document.documentElement.lang).toBe("vi");
		expect(screen.getByRole("button", { name: "VI" }).getAttribute("aria-pressed")).toBe("true");

		fireEvent.click(screen.getByRole("button", { name: "EN" }));
		expect(screen.getByText("Stylist's pick")).toBeTruthy();
		expect(document.documentElement.lang).toBe("en");
		expect(screen.getByRole("button", { name: "EN" }).getAttribute("aria-pressed")).toBe("true");
	});

	it("choice survives reload and storage throwing", async () => {
		let m = await load();
		act(() => m.useLang.getState().setLang("en"));
		expect(localStorage.getItem("cm_lang")).toBe("en");

		m = await load();
		expect(m.useLang.getState().lang).toBe("en");
		expect(document.documentElement.lang).toBe("en");

		vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		m = await load();
		expect(m.useLang.getState().lang).toBe("vi");
		expect(() => m.useLang.getState().setLang("en")).not.toThrow();
		expect(m.useLang.getState().lang).toBe("en");
	});

	it("t interpolates {vars}", async () => {
		const { translate, useLang } = await load();
		expect(translate("card.label", { n: 2, name: "Áo", price: "479.000 ₫" })).toBe("Mẫu 2: Áo, 479.000 ₫");
		act(() => useLang.getState().setLang("en"));
		expect(translate("size.left", { n: 3 })).toBe("3 left");
	});
});
