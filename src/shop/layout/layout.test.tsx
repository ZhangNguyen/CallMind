import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProductSummary } from "../../../shared/contracts";
import { useCart } from "../../cart/store";
import { api } from "../../lib/api";
import { initialStage, useStage } from "../stage/store";
import { Announcer, announce } from "./Announcer";
import { SetWord } from "./SetWord";
import { StageShell } from "./StageShell";

vi.mock("../../lib/api", () => ({ api: { listProducts: vi.fn() } }));

const shirt: ProductSummary = {
	id: 1,
	slug: "ao-1",
	name: "Áo sơ mi trắng",
	category: "Áo sơ mi",
	gender: "men",
	price: 479000,
	image: "/products/1.webp",
	colors: [{ name: "trắng", hex: "#F4F2EE", image: "/products/1.webp" }],
	sizes: ["M"],
	inStock: true,
};

beforeEach(() => {
	useStage.setState(initialStage);
	useCart.setState({ lines: [], open: false });
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

const bagPill = () => screen.getByRole("button", { name: /^Túi:/ });

describe("stage shell", () => {
	it("bag pill shows count and subtotal and opens the bag sheet", () => {
		useCart.setState({
			lines: [{ variantId: 9, productId: 1, slug: "ao-1", name: "Áo sơ mi trắng", color: "trắng", colorHex: "#fff", size: "M", unitPrice: 479000, qty: 2, image: "/p.webp" }],
		});
		render(<StageShell />);
		const pill = bagPill();
		expect(pill.textContent).toContain("2");
		expect(pill.textContent).toContain("958.000₫");
		expect(pill.getAttribute("aria-label")).toContain("958.000₫");
		fireEvent.click(pill);
		const sheet = screen.getByRole("dialog", { name: "Túi của bạn" });
		expect(sheet.textContent).toContain("Áo sơ mi trắng");
	});

	it("bag sheet traps focus and Esc closes it and returns focus to the bag pill", () => {
		render(<StageShell />);
		fireEvent.click(bagPill());
		const close = screen.getByRole("button", { name: "Đóng túi" });
		expect(document.activeElement).toBe(close);
		// the close button is the sheet's only focusable (first and last): Tab either way must be held inside.
		// fireEvent returns false when the handler called preventDefault (jsdom does not move focus on Tab itself).
		expect(fireEvent.keyDown(close, { key: "Tab" })).toBe(false);
		expect(document.activeElement).toBe(close);
		expect(fireEvent.keyDown(close, { key: "Tab", shiftKey: true })).toBe(false);
		expect(document.activeElement).toBe(close);
		fireEvent.keyDown(close, { key: "Escape" });
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(document.activeElement).toBe(bagPill());
	});

	it("typed line opens on T, ignores T while typing, Esc closes it", () => {
		render(
			<>
				<input aria-label="other" />
				<StageShell />
			</>,
		);
		const typeBtn = screen.getByRole("button", { name: "Gõ thay vì nói" });
		fireEvent.keyDown(document.body, { key: "t" });
		const input = screen.getByRole("textbox", { name: "Gõ thay vì nói" });
		expect(document.activeElement).toBe(input);
		fireEvent.keyDown(input, { key: "Escape" });
		expect(screen.queryByRole("textbox", { name: "Gõ thay vì nói" })).toBeNull();
		expect(document.activeElement).toBe(typeBtn);

		const other = screen.getByRole("textbox", { name: "other" });
		other.focus();
		fireEvent.keyDown(other, { key: "t" });
		expect(screen.queryByRole("textbox", { name: "Gõ thay vì nói" })).toBeNull();
	});

	it("typed line submits the text and calls listProducts with q", async () => {
		vi.mocked(api.listProducts).mockResolvedValue({ items: [shirt], total: 1 });
		render(<StageShell />);
		fireEvent.click(screen.getByRole("button", { name: "Gõ thay vì nói" }));
		fireEvent.change(screen.getByRole("textbox", { name: "Gõ thay vì nói" }), { target: { value: " áo trắng " } });
		fireEvent.click(screen.getByRole("button", { name: "Gửi" }));
		expect(api.listProducts).toHaveBeenCalledWith(expect.objectContaining({ q: "áo trắng" }));
		await waitFor(() => expect(useStage.getState().view).toBe("results"));
		expect(useStage.getState().word).toBe("áo trắng");
		expect(useStage.getState().results?.items).toEqual([shirt]);
	});

	it("typed search failure is announced politely", async () => {
		vi.mocked(api.listProducts).mockRejectedValue(new Error("offline"));
		const { container } = render(<StageShell />);
		fireEvent.click(screen.getByRole("button", { name: "Gõ thay vì nói" }));
		fireEvent.change(screen.getByRole("textbox", { name: "Gõ thay vì nói" }), { target: { value: "áo" } });
		fireEvent.click(screen.getByRole("button", { name: "Gửi" }));
		const region = container.ownerDocument.querySelector('[aria-live="polite"]')!;
		await waitFor(() => expect(region.textContent).toContain("Không tải được kết quả. Kiểm tra kết nối rồi gửi lại."));
		expect(useStage.getState().view).toBe("welcome");
	});

	it("announcer appends polite messages and keeps 6", () => {
		const { container } = render(<Announcer />);
		act(() => {
			for (let i = 1; i <= 8; i++) announce(`m${i}`);
		});
		const region = container.querySelector('[aria-live="polite"]')!;
		const texts = [...region.querySelectorAll("p")].map((p) => p.textContent);
		expect(texts).toEqual(["m3", "m4", "m5", "m6", "m7", "m8"]);
	});

	it("set word is aria-hidden and shows useStage.word", () => {
		useStage.setState({ word: "Áo trắng" });
		render(<SetWord />);
		expect(screen.getByText("Áo trắng").closest('[aria-hidden="true"]')).not.toBeNull();
	});

	it("no tool panel is rendered in the shop", () => {
		const { container } = render(<StageShell />);
		expect(screen.queryByRole("log")).toBeNull();
		expect(screen.queryByRole("complementary")).toBeNull();
		expect(container.textContent).not.toMatch(/tool|công cụ|stylist đang làm|search_products/i);
	});
});
