import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProductDetail, ProductSummary } from "../../../shared/contracts";
import { useCart, type CartLine } from "../../cart/store";
import { api } from "../../lib/api";
import { StageShell } from "../layout/StageShell";
import { actions } from "../stage/actions";
import { initialStage, useStage } from "../stage/store";

vi.mock("../../lib/api", () => ({ api: { listProducts: vi.fn(), getProductById: vi.fn(), getOutfit: vi.fn().mockRejectedValue(new Error("offline")) } }));

const shirt = (id: number): ProductSummary => ({
	id,
	slug: `ao-${id}`,
	name: `Shirt ${id}`,
	category: "Shirt",
	gender: "men",
	price: 4000 + id * 10,
	image: `/p/${id}-white.webp`,
	colors: [
		{ name: "White", hex: "#F4F2EE", image: `/p/${id}-white.webp` },
		{ name: "Black", hex: "#1D1B1A", image: `/p/${id}-black.webp` },
	],
	sizes: ["S", "M", "L"],
	inStock: true,
});
const SHIRTS = [1, 2, 3, 4, 5].map(shirt);

const detail = (id: number): ProductDetail => ({
	...shirt(id),
	description: "",
	material: "Cotton",
	fit: "Regular",
	occasions: [],
	seasons: [],
	formality: 2,
	pattern: "plain",
	images: [],
	variants: [
		{ id: 11, color: "White", colorHex: "#F4F2EE", size: "S", sku: "a", stock: 0 },
		{ id: 12, color: "White", colorHex: "#F4F2EE", size: "M", sku: "b", stock: 2 },
		{ id: 13, color: "White", colorHex: "#F4F2EE", size: "L", sku: "c", stock: 3 },
		{ id: 21, color: "Black", colorHex: "#1D1B1A", size: "S", sku: "d", stock: 0 },
		{ id: 22, color: "Black", colorHex: "#1D1B1A", size: "M", sku: "e", stock: 1 },
		{ id: 23, color: "Black", colorHex: "#1D1B1A", size: "L", sku: "f", stock: 4 },
	],
});

beforeEach(() => {
	useStage.setState(initialStage);
	useCart.setState({ lines: [], open: false, lastAddedAt: 0, lastAdded: null });
	vi.mocked(api.listProducts).mockResolvedValue({ items: SHIRTS, total: 5 });
	vi.mocked(api.getProductById).mockImplementation(async (id) => detail(id));
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	window.history.replaceState(null, "", "/");
});

const cards = () => screen.queryAllByRole("button", { name: /^Item \d/ });
// threads are portalled straight into body (see Thread in src/stage/Stage.tsx)
const threads = () => document.querySelectorAll("body > svg path");

async function typedSearch(text: string) {
	fireEvent.click(screen.getByRole("button", { name: "Type instead of speaking" }));
	fireEvent.change(screen.getByRole("textbox", { name: "Type instead of speaking" }), { target: { value: text } });
	fireEvent.click(screen.getByRole("button", { name: "Send" }));
	await waitFor(() => expect(cards().length).toBeGreaterThan(0));
}

async function focusCard2() {
	render(<StageShell />);
	await typedSearch("so mi trang");
	fireEvent.click(cards()[1]);
	await screen.findByRole("heading", { name: "Shirt 2" });
}

describe("results and focus views", () => {
	it('typed search shows at most 3 cards with number tags and a "more" line', async () => {
		render(<StageShell />);
		await typedSearch("so mi trang");
		const shown = cards();
		expect(shown).toHaveLength(3);
		shown.forEach((c, i) => {
			expect(c.getAttribute("aria-label")).toMatch(new RegExp(`^Item ${i + 1}: Shirt ${i + 1}`));
			expect(c.querySelector(`[data-tag="${i + 1}"]`)).not.toBeNull();
		});
		expect(screen.getByText(/2 more\. Say/)).toBeTruthy();
		// one ink thread per card
		expect([...threads()].map((p) => p.getAttribute("stroke"))).toEqual(Array(3).fill("var(--color-ink)"));
	});

	it("cards show the image of the colour the search asked for", () => {
		actions.showResults(SHIRTS, { color: "Black", word: "black shirt" });
		render(<StageShell />);
		const imgs = cards().map((c) => within(c).getByRole("img").getAttribute("src"));
		expect(imgs).toEqual(["/p/1-black.webp", "/p/2-black.webp", "/p/3-black.webp"]);
	});

	it("tapping card 2 focuses it and shows sizes with stock from the API", async () => {
		await focusCard2();
		expect(api.getProductById).toHaveBeenCalledWith(2);
		expect(useStage.getState().focus?.product.id).toBe(2);
		const sizes = screen.getByRole("group", { name: "Size" });
		expect(within(sizes).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["S, sold out", "M, 2 left", "L, 3 left"]);
		// the three cards stay on stage as the contact strip
		expect(cards()).toHaveLength(3);
		expect(screen.queryByText(/2 more\. Say/)).toBeNull();
	});

	it("a slow detail for a tapped card is dropped once the cards on stage changed", async () => {
		let resolve!: (d: ProductDetail) => void;
		vi.mocked(api.getProductById).mockImplementationOnce(() => new Promise((r) => (resolve = r)));
		render(<StageShell />);
		await typedSearch("so mi trang");
		fireEvent.click(cards()[1]);
		act(() => actions.showResults(SHIRTS.slice(2), { word: "other shirt" }));
		await act(async () => resolve(detail(2)));
		expect(useStage.getState().view).toBe("results");
		expect(useStage.getState().focus).toBeNull();
	});

	it("a failed detail fetch clears the highlight", async () => {
		vi.mocked(api.getProductById).mockRejectedValueOnce(new Error("offline"));
		render(<StageShell />);
		await typedSearch("so mi trang");
		fireEvent.click(cards()[1]);
		expect(useStage.getState().highlighted).toBe(2);
		await waitFor(() => expect(useStage.getState().highlighted).toBeNull());
	});

	it("leaving the results view vanishes its cards before the focus view appears", async () => {
		const { container } = render(<StageShell />);
		await typedSearch("so mi trang");
		// a product that is not on stage (voice or replay): the cards go back into the orb first
		act(() => actions.focusProduct(detail(9), "White"));
		expect(container.querySelectorAll("[data-card]")).toHaveLength(3);
		expect(screen.queryByRole("heading", { name: "Shirt 9" })).toBeNull();
		await screen.findByRole("heading", { name: "Shirt 9" }, { timeout: 3000 });
		expect(container.querySelectorAll("[data-card]")).toHaveLength(0);
	});

	it("colour chip swaps the photo to that colour's image", async () => {
		await focusCard2();
		const photo = () => [...document.querySelectorAll("[data-focus-photo] img")].map((i) => i.getAttribute("src"));
		expect(photo()).toEqual(["/p/2-white.webp"]);
		fireEvent.click(within(screen.getByRole("group", { name: "Colour" })).getByRole("button", { name: "Black" }));
		expect(useStage.getState().focus?.color).toBe("Black");
		await waitFor(() => expect(photo()).toEqual(["/p/2-black.webp"]), { timeout: 3000 });
	});

	it("size with stock 0 cannot be picked", async () => {
		await focusCard2();
		const s = screen.getByRole("button", { name: "S, sold out" });
		expect((s as HTMLButtonElement).disabled).toBe(true);
		fireEvent.click(s);
		expect(s.getAttribute("aria-pressed")).toBe("false");
		expect((screen.getByRole("button", { name: "Add to bag" }) as HTMLButtonElement).disabled).toBe(true);
	});

	it("add to bag adds the right variant with its colorHex", async () => {
		await focusCard2();
		fireEvent.click(screen.getByRole("button", { name: "Black" }));
		fireEvent.click(screen.getByRole("button", { name: "L, 4 left" }));
		fireEvent.click(screen.getByRole("button", { name: "Add to bag" }));
		expect(useCart.getState().lines).toEqual([
			{ variantId: 23, productId: 2, slug: "ao-2", name: "Shirt 2", color: "Black", colorHex: "#1D1B1A", size: "L", unitPrice: 4020, qty: 1, image: "/p/2-black.webp" },
		]);
	});

	it("any cart add (even from outside the view) flies into the bag and bumps it", async () => {
		render(<StageShell />);
		const line: CartLine = { variantId: 7, productId: 7, slug: "x", name: "X", color: "Black", colorHex: "#000", size: "M", unitPrice: 1, qty: 1, image: "/p/7.webp" };
		act(() => useCart.getState().add(line));
		const flight = () => document.querySelector("[data-flight]");
		expect(flight()?.getAttribute("src")).toBe("/p/7.webp");
		const bag = screen.getByRole("button", { name: /^Bag:/ });
		await waitFor(() => expect(bag.style.transform).toMatch(/scale\((?!1\))/), { timeout: 3000, interval: 20 });
		expect(flight()).toBeNull();
	});

	it("reduced motion renders no thread paths", async () => {
		window.history.replaceState(null, "", "/?motion=reduce");
		render(<StageShell />);
		await typedSearch("so mi trang");
		expect(cards()).toHaveLength(3);
		expect(threads()).toHaveLength(0);
		act(() => useCart.getState().add({ variantId: 1, productId: 1, slug: "x", name: "X", color: "Black", colorHex: "#000", size: "M", unitPrice: 1, qty: 1, image: "/p/1.webp" }));
		expect(document.querySelector("[data-flight]")).toBeNull();
	});
});
