import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Order, Outfit, ProductDetail, ProductSummary } from "../../../shared/contracts";
import { useCart, type CartLine } from "../../cart/store";
import { api, ApiRequestError } from "../../lib/api";
import { setTapSession } from "../../voice/tap";
import { StageShell } from "../layout/StageShell";
import { actions } from "../stage/actions";
import { initialStage, useStage } from "../stage/store";

// keep the real ApiRequestError so the view can read status / error / details
vi.mock("../../lib/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../lib/api")>()),
	api: { listProducts: vi.fn(), getProductById: vi.fn(), getOutfit: vi.fn(), createOrder: vi.fn(), getOrder: vi.fn() },
}));

const summary = (id: number, name: string, price = 4000): ProductSummary => ({
	id,
	slug: `p-${id}`,
	name,
	category: "Shirt",
	gender: "men",
	price,
	image: `/p/${id}-white.webp`,
	colors: [
		{ name: "White", hex: "#F4F2EE", image: `/p/${id}-white.webp` },
		{ name: "Black", hex: "#1D1B1A", image: `/p/${id}-black.webp` },
	],
	sizes: ["M", "L"],
	inStock: true,
});

const detail = (id: number, name = `Shirt ${id}`): ProductDetail => ({
	...summary(id, name),
	description: "",
	material: "Cotton",
	fit: "Regular",
	occasions: [],
	seasons: [],
	formality: 2,
	pattern: "plain",
	images: [],
	variants: [
		{ id: id * 10 + 1, color: "White", colorHex: "#F4F2EE", size: "M", sku: `${id}a`, stock: 2 },
		{ id: id * 10 + 2, color: "Black", colorHex: "#1D1B1A", size: "M", sku: `${id}b`, stock: 0 },
		{ id: id * 10 + 3, color: "Black", colorHex: "#1D1B1A", size: "L", sku: `${id}c`, stock: 4 },
	],
});

const line = (over: Partial<CartLine>): CartLine => ({
	variantId: 12,
	productId: 1,
	slug: "p-1",
	name: "White shirt",
	color: "White",
	colorHex: "#F4F2EE",
	size: "M",
	unitPrice: 2500,
	qty: 1,
	image: "/p/1-white.webp",
	...over,
});
const SHIRT = line({});
const PANTS = line({ variantId: 22, productId: 2, slug: "p-2", name: "Black trousers", color: "Black", colorHex: "#1D1B1A", size: "L", unitPrice: 3000, qty: 2, image: "/p/2-black.webp" });

const CUSTOMER = { name: "Jane Smith", phone: "0912345678", address: "12 Main Street, New York" };

const OUTFIT: Outfit = {
	base: summary(1, "White shirt"),
	color: "White",
	styles: ["Smart casual", "Office", "Minimal"],
	combos: [
		{
			items: [
				{ product: summary(11, "Black trousers"), color: "Black", role: "bottom" },
				{ product: summary(12, "Brown loafers"), color: "White", role: "other" },
				{ product: summary(13, "Leather belt"), color: "Black", role: "other" },
			],
			total: 12500,
			style: "Smart casual",
			reason: "Smart casual",
		},
	],
};

const ORDER: Order = {
	code: "CM-ABC234",
	status: "pending",
	customer: CUSTOMER,
	note: null,
	items: [{ variantId: 12, productName: "White shirt", color: "White", size: "M", unitPrice: 2500, qty: 1 }],
	subtotal: 2500,
	shippingFee: 499,
	total: 2999,
	channel: "web",
	callId: null,
	createdAt: "2026-12-02T10:00:00Z",
};

const scrollIntoView = vi.fn();

beforeEach(() => {
	useStage.setState(initialStage);
	useCart.setState({ lines: [], open: false, lastAddedAt: 0, lastAdded: null });
	sessionStorage.clear();
	// jsdom has no scrollIntoView
	Element.prototype.scrollIntoView = scrollIntoView;
	vi.mocked(api.getProductById).mockImplementation(async (id) => detail(id));
	vi.mocked(api.getOutfit).mockResolvedValue(OUTFIT);
	vi.mocked(api.createOrder).mockResolvedValue({ code: ORDER.code, total: ORDER.total });
	vi.mocked(api.getOrder).mockResolvedValue(ORDER);
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

const section = (name: string) => document.querySelector<HTMLElement>(`[data-section="${name}"]`)!;
const confirmBtn = () => screen.getByRole("button", { name: "Yes, place my order" });

function openCheckout(lines: CartLine[], fields: Partial<typeof CUSTOMER> = CUSTOMER) {
	useCart.setState({ lines });
	actions.openCheckout(fields);
	render(<StageShell />);
}

async function focusAndAdd() {
	actions.focusProduct(detail(2), "Black");
	render(<StageShell />);
	fireEvent.click(await screen.findByRole("button", { name: "L, 4 left" }));
	fireEvent.click(screen.getByRole("button", { name: "Add to bag" }));
}

describe("outfit, bag and checkout", () => {
	it("Outfit.tsx and Checkout.tsx export the Outfit and Checkout views", async () => {
		// variable paths so a missing file fails this test only, not the whole file at transform time
		const paths = ["./Outfit", "./Checkout"];
		const [o, c] = await Promise.all(paths.map((p) => import(/* @vite-ignore */ p)));
		expect(typeof o.Outfit).toBe("function");
		expect(typeof c.Checkout).toBe("function");
	});

	it("checkout totals use shippingFee rule", () => {
		openCheckout([SHIRT]);
		const items = within(section("items")).getAllByRole("listitem");
		expect(items).toHaveLength(1);
		expect(items[0].textContent).toContain("White shirt");
		expect(items[0].textContent).toContain("White");
		expect(items[0].textContent).toContain("M");
		expect(items[0].textContent).toContain("$25.00");
		// under $50: $4.99 shipping
		const total = () => section("total").textContent!;
		expect(total()).toContain("$25.00");
		expect(total()).toContain("$4.99");
		expect(total()).toContain("$29.99");
		expect(total()).not.toContain("Free");
		expect(screen.getByText("Cash on delivery (COD)")).toBeTruthy();
		// exactly $50: free, total = subtotal
		act(() => useCart.getState().setQty(12, 2));
		expect(total()).toContain("Free");
		expect(total()).toContain("$50.00");
		expect(total()).not.toContain("$4.99");
		expect(total()).not.toContain("$54.99");
	});

	it("invalid phone shows the phone error", () => {
		openCheckout([SHIRT]);
		const phone = screen.getByRole("textbox", { name: "Phone number" }) as HTMLInputElement;
		expect(phone.value).toBe(CUSTOMER.phone);
		fireEvent.change(phone, { target: { value: "12345" } });
		// edits go to the card in the store, so the stylist reads back what is on screen
		expect(useStage.getState().checkoutCard.phone).toBe("12345");
		fireEvent.click(confirmBtn());
		expect(screen.getByText("Invalid phone number (7 to 15 digits, e.g. (555) 123-4567 or +1 555 123 4567)")).toBeTruthy();
		expect(phone.getAttribute("aria-invalid")).toBe("true");
		expect(api.createOrder).not.toHaveBeenCalled();
	});

	it("server 409 shows inline out-of-stock message on that line", async () => {
		vi.mocked(api.createOrder).mockRejectedValueOnce(new ApiRequestError(409, "OUT_OF_STOCK", { variantId: 22, available: 1 }));
		openCheckout([SHIRT, PANTS]);
		fireEvent.click(confirmBtn());
		await screen.findByText("Not enough stock, only 1 left");
		const [shirtLine, pantsLine] = within(section("items")).getAllByRole("listitem");
		expect(pantsLine.textContent).toContain("Not enough stock, only 1 left");
		expect(shirtLine.textContent).not.toContain("Not enough stock");
		// nothing lost: cart and card stay
		expect(useCart.getState().lines).toHaveLength(2);
		expect(useStage.getState().view).toBe("checkout");
	});

	it("reading section gets the highlight and scrolls into view", () => {
		openCheckout([SHIRT]);
		expect(document.querySelector("[data-reading]")).toBeNull();
		act(() => actions.setReading("phone"));
		expect(section("phone").hasAttribute("data-reading")).toBe(true);
		expect(document.querySelectorAll("[data-reading]")).toHaveLength(1);
		expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
		expect(scrollIntoView.mock.contexts.at(-1)).toBe(section("phone"));
		act(() => actions.setReading("total"));
		expect(section("total").hasAttribute("data-reading")).toBe(true);
		expect(section("phone").hasAttribute("data-reading")).toBe(false);
		expect(scrollIntoView.mock.contexts.at(-1)).toBe(section("total"));
	});

	it("outfit shows partners with reasons and partner 1 has the stylist badge", () => {
		useCart.setState({ lastAdded: line({ productId: 1, color: "Black", size: "L" }) });
		actions.showOutfit(OUTFIT);
		render(<StageShell />);
		const base = document.querySelector<HTMLElement>("[data-outfit-base]")!;
		expect(base.textContent).toContain("Added to bag");
		expect(base.textContent).toContain("White shirt");
		expect(base.textContent).toContain("Black");
		expect(base.textContent).toContain("L");
		expect(within(base).getByRole("img")).toBeTruthy();
		expect(within(base).getByRole("button").getAttribute("aria-label")).toBe("Item 1: White shirt, $40.00");
		expect(screen.getByRole("heading", { name: "Combo 1" })).toBeTruthy();
		const partners = screen.getAllByRole("button", { name: /^Item \d/ }).slice(1);
		expect(partners.map((p) => p.getAttribute("aria-label"))).toEqual([
			"Item 2: Black trousers, $40.00",
			"Item 3: Brown loafers, $40.00",
			"Item 4: Leather belt, $40.00",
		]);
		const combo = document.querySelector<HTMLElement>('[data-combo="1"]')!;
		expect(combo.querySelector("[data-reason]")?.textContent).toBe("Smart casual");
		expect(within(combo).getByText("Total").textContent).toContain("$125.00");
		expect(within(partners[0]).getByText("Stylist's pick")).toBeTruthy();
		expect(within(partners[1]).queryByText("Stylist's pick")).toBeNull();
		expect(within(partners[2]).queryByText("Stylist's pick")).toBeNull();
	});

	it("tapping an outfit partner focuses it in that partner's colour", async () => {
		actions.showOutfit(OUTFIT);
		render(<StageShell />);
		fireEvent.click(screen.getByRole("button", { name: /^Item 4:/ }));
		await waitFor(() => expect(useStage.getState().focus?.product.id).toBe(13));
		expect(api.getProductById).toHaveBeenCalledWith(13);
		expect(useStage.getState().view).toBe("focus");
		expect(useStage.getState().focus?.color).toBe("Black");
	});

	it("tap path: add to bag fetches the outfit and shows it when no call is live", async () => {
		await focusAndAdd();
		await waitFor(() => expect(useStage.getState().view).toBe("outfit"));
		expect(vi.mocked(api.getOutfit).mock.calls[0]).toEqual([2, { color: "Black" }]);
		await waitFor(() => expect(useStage.getState().outfit).toEqual(OUTFIT));
	});

	it("tap path: an empty outfit says nothing pairs and offers only the way back", async () => {
		vi.mocked(api.getOutfit).mockResolvedValueOnce({ base: summary(2, "Shirt 2"), color: "Black", styles: [], combos: [] });
		await focusAndAdd();
		const alert = await screen.findByRole("alert");
		expect(alert.getAttribute("data-outfit-error")).toBe("EMPTY");
		expect(within(alert).queryByRole("button", { name: "Try again" })).toBeNull();
		await waitFor(() => expect(document.activeElement).toBe(within(alert).getByRole("button", { name: "Back to the item" })));
		fireEvent.click(within(alert).getByRole("button", { name: "Back to the item" }));
		expect(useStage.getState().view).toBe("focus");
		expect(useStage.getState().outfitLoad).toBeNull();
	});

	it("Style it sends the colour selected on the product page and shows a wait, then up to 3 combos with no paging", async () => {
		let resolve!: (o: Outfit) => void;
		vi.mocked(api.getOutfit).mockReturnValueOnce(new Promise((r) => (resolve = r)));
		actions.focusProduct(detail(2), "Black");
		render(<StageShell />);
		fireEvent.click(await screen.findByRole("button", { name: "White" }));
		fireEvent.click(screen.getByRole("button", { name: "Style it" }));
		expect(vi.mocked(api.getOutfit).mock.calls[0]).toEqual([2, { color: "White" }]);
		await waitFor(() => expect(document.querySelector("[data-outfit-wait]")?.textContent).toContain("in White"));
		// the wait is announced (the polite live region), not only painted
		expect(document.querySelector("[aria-live=polite]")?.textContent).toContain("The stylist is pairing pieces with the Shirt 2 in White");
		expect(screen.getByRole("heading", { name: "Styling three looks" })).toBeTruthy();
		const three = { ...OUTFIT, combos: [OUTFIT.combos[0], { ...OUTFIT.combos[0], style: "Office", reason: "Matching set" }, { items: [], total: 4000, style: "Minimal", reason: "Minimal" }] };
		await act(async () => resolve(three));
		expect(screen.getAllByRole("heading", { name: /^Combo \d$/ })).toHaveLength(3);
		expect(document.querySelector('[data-combo="2"] [data-reason]')?.textContent).toBe("Matching set");
		expect(document.querySelector('[data-combo="3"] [data-alone]')?.textContent).toContain("Worn on its own");
		expect(screen.queryByRole("button", { name: /page|more/i })).toBeNull();
	});

	it("a 429 RATE_LIMITED is handled like a 502: the same short message and Retry", async () => {
		vi.mocked(api.getOutfit).mockRejectedValueOnce(new ApiRequestError(429, "RATE_LIMITED"));
		actions.focusProduct(detail(2), "Black");
		render(<StageShell />);
		fireEvent.click(await screen.findByRole("button", { name: "Style it" }));
		const alert = await screen.findByRole("alert");
		expect(alert.getAttribute("data-outfit-error")).toBe("RATE_LIMITED");
		expect(alert.textContent).toContain("The stylist couldn't put outfits together this time");
		expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
	});

	it("a 502 JEV_FAILED shows a short message and Retry, no outfits; Retry asks again", async () => {
		vi.mocked(api.getOutfit).mockRejectedValueOnce(new ApiRequestError(502, "JEV_FAILED", "upstream 500"));
		actions.focusProduct(detail(2), "Black");
		render(<StageShell />);
		fireEvent.click(await screen.findByRole("button", { name: "Style it" }));
		const alert = await screen.findByRole("alert");
		expect(alert.getAttribute("data-outfit-error")).toBe("JEV_FAILED");
		expect(alert.textContent).toContain("The stylist couldn't put outfits together this time");
		expect(document.querySelector("[data-combo]")).toBeNull();
		// the tapped Style it button is gone: focus moves to Retry
		await waitFor(() => expect(document.activeElement).toBe(within(alert).getByRole("button", { name: "Try again" })));
		fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
		expect(api.getOutfit).toHaveBeenCalledTimes(2);
		expect(vi.mocked(api.getOutfit).mock.calls[1]).toEqual([2, { color: "Black" }]);
		await waitFor(() => expect(useStage.getState().outfit).toEqual(OUTFIT));
		expect(screen.queryByRole("alert")).toBeNull();
		expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Three ways to wear it" }));
		// the wait and the error are not screens to go back to
		expect(useStage.getState().history.map((h) => h.view)).toEqual(["focus"]);
	});

	it("Style it during a call tells the stylist when the 3 outfits are on screen, or that they failed", async () => {
		const sendText = vi.fn();
		setTapSession({ active: () => true, sendText });
		try {
			actions.focusProduct(detail(2), "Black");
			render(<StageShell />);
			fireEvent.click(await screen.findByRole("button", { name: "Style it" }));
			await waitFor(() => expect(useStage.getState().outfit).toEqual(OUTFIT));
			expect(sendText).toHaveBeenCalledTimes(1);
			expect(sendText).toHaveBeenLastCalledWith("(customer tapped: Style it on Shirt 2, Black: the 3 outfits are on screen)");

			vi.mocked(api.getOutfit).mockRejectedValueOnce(new ApiRequestError(502, "JEV_FAILED"));
			act(() => void actions.back());
			fireEvent.click(await screen.findByRole("button", { name: "Style it" }));
			await screen.findByRole("alert");
			expect(sendText).toHaveBeenCalledTimes(2);
			expect(sendText).toHaveBeenLastCalledWith("(customer tapped: Style it on Shirt 2, Black: the outfits could not be put together)");
		} finally {
			setTapSession(null);
		}
	});

	it("during a live call add to bag leaves the outfit to the stylist", async () => {
		useStage.setState({ callLive: true });
		await focusAndAdd();
		expect(useCart.getState().lines).toHaveLength(1);
		await act(async () => {});
		expect(api.getOutfit).not.toHaveBeenCalled();
		expect(useStage.getState().view).toBe("focus");
	});

	it("bag sheet changes a line's qty", () => {
		useCart.setState({ lines: [SHIRT], open: true });
		render(<StageShell />);
		const sheet = screen.getByRole("dialog", { name: "Your bag" });
		fireEvent.click(within(sheet).getByRole("button", { name: "Increase quantity of White shirt" }));
		expect(useCart.getState().lines[0].qty).toBe(2);
		fireEvent.click(within(sheet).getByRole("button", { name: "Decrease quantity of White shirt" }));
		expect(useCart.getState().lines[0].qty).toBe(1);
	});

	it('bag sheet "Check out" opens the checkout view', async () => {
		useCart.setState({ lines: [SHIRT], open: true });
		render(<StageShell />);
		fireEvent.click(within(screen.getByRole("dialog", { name: "Your bag" })).getByRole("button", { name: "Check out" }));
		expect(useCart.getState().open).toBe(false);
		expect(useStage.getState().view).toBe("checkout");
		expect(useStage.getState().checkoutCard.open).toBe(true);
		await screen.findByRole("button", { name: "Yes, place my order" }, { timeout: 3000 });
	});

	it("success clears the cart and shows the order view", async () => {
		openCheckout([SHIRT]);
		fireEvent.click(confirmBtn());
		await waitFor(() => expect(useStage.getState().view).toBe("success"));
		expect(vi.mocked(api.createOrder).mock.calls[0][0]).toEqual({ customer: CUSTOMER, items: [{ variantId: 12, qty: 1 }], channel: "web" });
		expect(useCart.getState().lines).toEqual([]);
		const order = useStage.getState().order!;
		expect(order.code).toBe("CM-ABC234");
		expect(order.total).toBe(2999);
		expect(order.customer.phone).toBe(CUSTOMER.phone);
		// remembered for the success / lookup views (Task 17)
		expect(sessionStorage.getItem("cm_phone")).toBe(CUSTOMER.phone);
	});
});
