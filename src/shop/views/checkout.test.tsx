import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Order, Outfit, ProductDetail, ProductSummary } from "../../../shared/contracts";
import { useCart, type CartLine } from "../../cart/store";
import { api, ApiRequestError } from "../../lib/api";
import { StageShell } from "../layout/StageShell";
import { actions } from "../stage/actions";
import { initialStage, useStage } from "../stage/store";

// keep the real ApiRequestError so the view can read status / error / details
vi.mock("../../lib/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../lib/api")>()),
	api: { listProducts: vi.fn(), getProductById: vi.fn(), getOutfit: vi.fn(), createOrder: vi.fn(), getOrder: vi.fn() },
}));

const summary = (id: number, name: string, price = 400000): ProductSummary => ({
	id,
	slug: `p-${id}`,
	name,
	category: "Áo",
	gender: "men",
	price,
	image: `/p/${id}-white.webp`,
	colors: [
		{ name: "trắng", hex: "#F4F2EE", image: `/p/${id}-white.webp` },
		{ name: "đen", hex: "#1D1B1A", image: `/p/${id}-black.webp` },
	],
	sizes: ["M", "L"],
	inStock: true,
});

const detail = (id: number, name = `Áo sơ mi ${id}`): ProductDetail => ({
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
		{ id: id * 10 + 1, color: "trắng", colorHex: "#F4F2EE", size: "M", sku: `${id}a`, stock: 2 },
		{ id: id * 10 + 2, color: "đen", colorHex: "#1D1B1A", size: "M", sku: `${id}b`, stock: 0 },
		{ id: id * 10 + 3, color: "đen", colorHex: "#1D1B1A", size: "L", sku: `${id}c`, stock: 4 },
	],
});

const line = (over: Partial<CartLine>): CartLine => ({
	variantId: 12,
	productId: 1,
	slug: "p-1",
	name: "Áo sơ mi trắng",
	color: "trắng",
	colorHex: "#F4F2EE",
	size: "M",
	unitPrice: 250000,
	qty: 1,
	image: "/p/1-white.webp",
	...over,
});
const SHIRT = line({});
const PANTS = line({ variantId: 22, productId: 2, slug: "p-2", name: "Quần tây đen", color: "đen", colorHex: "#1D1B1A", size: "L", unitPrice: 300000, qty: 2, image: "/p/2-black.webp" });

const CUSTOMER = { name: "Nguyễn Văn A", phone: "0912345678", address: "12 Lê Lợi, Quận 1, TP. Hồ Chí Minh" };

const OUTFIT: Outfit = {
	base: summary(1, "Áo sơ mi trắng"),
	color: "trắng",
	styles: ["Smart casual", "Office", "Minimal"],
	combos: [
		{
			items: [
				{ product: summary(11, "Quần tây đen"), color: "đen", role: "bottom" },
				{ product: summary(12, "Giày loafer nâu"), color: "trắng", role: "other" },
				{ product: summary(13, "Thắt lưng da"), color: "đen", role: "other" },
			],
			total: 1250000,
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
	items: [{ variantId: 12, productName: "Áo sơ mi trắng", color: "trắng", size: "M", unitPrice: 250000, qty: 1 }],
	subtotal: 250000,
	shippingFee: 30000,
	total: 280000,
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
const confirmBtn = () => screen.getByRole("button", { name: "Đúng rồi, đặt hàng" });

function openCheckout(lines: CartLine[], fields: Partial<typeof CUSTOMER> = CUSTOMER) {
	useCart.setState({ lines });
	actions.openCheckout(fields);
	render(<StageShell />);
}

async function focusAndAdd() {
	actions.focusProduct(detail(2), "đen");
	render(<StageShell />);
	fireEvent.click(await screen.findByRole("button", { name: "L, còn 4" }));
	fireEvent.click(screen.getByRole("button", { name: "Thêm vào túi" }));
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
		expect(items[0].textContent).toContain("Áo sơ mi trắng");
		expect(items[0].textContent).toContain("trắng");
		expect(items[0].textContent).toContain("M");
		expect(items[0].textContent).toContain("250.000₫");
		// under 500k: 30k shipping
		const total = () => section("total").textContent!;
		expect(total()).toContain("250.000₫");
		expect(total()).toContain("30.000₫");
		expect(total()).toContain("280.000₫");
		expect(total()).not.toContain("Miễn phí");
		expect(screen.getByText("Thanh toán khi nhận hàng (COD)")).toBeTruthy();
		// exactly 500k: free, total = subtotal
		act(() => useCart.getState().setQty(12, 2));
		expect(total()).toContain("Miễn phí");
		expect(total()).toContain("500.000₫");
		expect(total()).not.toContain("30.000₫");
		expect(total()).not.toContain("530.000₫");
	});

	it("invalid phone shows Vietnamese error", () => {
		openCheckout([SHIRT]);
		const phone = screen.getByRole("textbox", { name: "Số điện thoại" }) as HTMLInputElement;
		expect(phone.value).toBe(CUSTOMER.phone);
		fireEvent.change(phone, { target: { value: "0123456789" } });
		// edits go to the card in the store, so the stylist reads back what is on screen
		expect(useStage.getState().checkoutCard.phone).toBe("0123456789");
		fireEvent.click(confirmBtn());
		expect(screen.getByText("Số điện thoại không hợp lệ (10 số, bắt đầu bằng 0 hoặc +84)")).toBeTruthy();
		expect(phone.getAttribute("aria-invalid")).toBe("true");
		expect(api.createOrder).not.toHaveBeenCalled();
	});

	it("server 409 shows inline out-of-stock message on that line", async () => {
		vi.mocked(api.createOrder).mockRejectedValueOnce(new ApiRequestError(409, "OUT_OF_STOCK", { variantId: 22, available: 1 }));
		openCheckout([SHIRT, PANTS]);
		fireEvent.click(confirmBtn());
		await screen.findByText("Không đủ hàng, chỉ còn 1");
		const [shirtLine, pantsLine] = within(section("items")).getAllByRole("listitem");
		expect(pantsLine.textContent).toContain("Không đủ hàng, chỉ còn 1");
		expect(shirtLine.textContent).not.toContain("Không đủ hàng");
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
		useCart.setState({ lastAdded: line({ productId: 1, color: "đen", size: "L" }) });
		actions.showOutfit(OUTFIT);
		render(<StageShell />);
		const base = document.querySelector<HTMLElement>("[data-outfit-base]")!;
		expect(base.textContent).toContain("Đã vào túi");
		expect(base.textContent).toContain("Áo sơ mi trắng");
		expect(base.textContent).toContain("đen");
		expect(base.textContent).toContain("L");
		expect(within(base).getByRole("img")).toBeTruthy();
		expect(within(base).getByRole("button").getAttribute("aria-label")).toBe("Mẫu 1: Áo sơ mi trắng, 400.000₫");
		expect(screen.getByRole("heading", { name: "Combo 1" })).toBeTruthy();
		const partners = screen.getAllByRole("button", { name: /^Mẫu \d/ }).slice(1);
		expect(partners.map((p) => p.getAttribute("aria-label"))).toEqual([
			"Mẫu 2: Quần tây đen, 400.000₫",
			"Mẫu 3: Giày loafer nâu, 400.000₫",
			"Mẫu 4: Thắt lưng da, 400.000₫",
		]);
		const combo = document.querySelector<HTMLElement>('[data-combo="1"]')!;
		expect(combo.querySelector("[data-reason]")?.textContent).toBe("Smart casual");
		expect(within(combo).getByText("Tổng").textContent).toContain("1.250.000");
		expect(within(partners[0]).getByText("Stylist gợi ý")).toBeTruthy();
		expect(within(partners[1]).queryByText("Stylist gợi ý")).toBeNull();
		expect(within(partners[2]).queryByText("Stylist gợi ý")).toBeNull();
	});

	it("tapping an outfit partner focuses it in that partner's colour", async () => {
		actions.showOutfit(OUTFIT);
		render(<StageShell />);
		fireEvent.click(screen.getByRole("button", { name: /^Mẫu 4:/ }));
		await waitFor(() => expect(useStage.getState().focus?.product.id).toBe(13));
		expect(api.getProductById).toHaveBeenCalledWith(13);
		expect(useStage.getState().view).toBe("focus");
		expect(useStage.getState().focus?.color).toBe("đen");
	});

	it("tap path: add to bag fetches the outfit and shows it when no call is live", async () => {
		await focusAndAdd();
		await waitFor(() => expect(useStage.getState().view).toBe("outfit"));
		expect(vi.mocked(api.getOutfit).mock.calls[0]).toEqual([2, { color: "đen" }]);
		await waitFor(() => expect(useStage.getState().outfit).toEqual(OUTFIT));
	});

	it("tap path: an empty outfit says nothing pairs and offers only the way back", async () => {
		vi.mocked(api.getOutfit).mockResolvedValueOnce({ base: summary(2, "Áo sơ mi 2"), color: "đen", styles: [], combos: [] });
		await focusAndAdd();
		const alert = await screen.findByRole("alert");
		expect(alert.getAttribute("data-outfit-error")).toBe("EMPTY");
		expect(within(alert).queryByRole("button", { name: "Thử lại" })).toBeNull();
		await waitFor(() => expect(document.activeElement).toBe(within(alert).getByRole("button", { name: "Quay lại món đồ" })));
		fireEvent.click(within(alert).getByRole("button", { name: "Quay lại món đồ" }));
		expect(useStage.getState().view).toBe("focus");
		expect(useStage.getState().outfitLoad).toBeNull();
	});

	it("Style it sends the colour selected on the product page and shows a wait, then up to 3 combos with no paging", async () => {
		let resolve!: (o: Outfit) => void;
		vi.mocked(api.getOutfit).mockReturnValueOnce(new Promise((r) => (resolve = r)));
		actions.focusProduct(detail(2), "đen");
		render(<StageShell />);
		fireEvent.click(await screen.findByRole("button", { name: "trắng" }));
		fireEvent.click(screen.getByRole("button", { name: "Phối đồ" }));
		expect(vi.mocked(api.getOutfit).mock.calls[0]).toEqual([2, { color: "trắng" }]);
		await waitFor(() => expect(document.querySelector("[data-outfit-wait]")?.textContent).toContain("màu trắng"));
		// the wait is announced (the polite live region), not only painted
		expect(document.querySelector("[aria-live=polite]")?.textContent).toContain("Stylist đang chọn món hợp với Áo sơ mi 2, màu trắng");
		expect(screen.getByRole("heading", { name: "Đang phối ba bộ" })).toBeTruthy();
		const three = { ...OUTFIT, combos: [OUTFIT.combos[0], { ...OUTFIT.combos[0], style: "Office", reason: "Matching set" }, { items: [], total: 400000, style: "Minimal", reason: "Minimal" }] };
		await act(async () => resolve(three));
		expect(screen.getAllByRole("heading", { name: /^Combo \d$/ })).toHaveLength(3);
		expect(document.querySelector('[data-combo="2"] [data-reason]')?.textContent).toBe("Matching set");
		expect(document.querySelector('[data-combo="3"] [data-alone]')?.textContent).toContain("Mặc riêng là đủ");
		expect(screen.queryByRole("button", { name: /trang|more|thêm bộ/i })).toBeNull();
	});

	it("a 502 JEV_FAILED shows a short message and Retry, no outfits; Retry asks again", async () => {
		vi.mocked(api.getOutfit).mockRejectedValueOnce(new ApiRequestError(502, "JEV_FAILED", "upstream 500"));
		actions.focusProduct(detail(2), "đen");
		render(<StageShell />);
		fireEvent.click(await screen.findByRole("button", { name: "Phối đồ" }));
		const alert = await screen.findByRole("alert");
		expect(alert.getAttribute("data-outfit-error")).toBe("JEV_FAILED");
		expect(alert.textContent).toContain("Stylist chưa phối được bộ nào");
		expect(document.querySelector("[data-combo]")).toBeNull();
		// the tapped Style it button is gone: focus moves to Retry
		await waitFor(() => expect(document.activeElement).toBe(within(alert).getByRole("button", { name: "Thử lại" })));
		fireEvent.click(within(alert).getByRole("button", { name: "Thử lại" }));
		expect(api.getOutfit).toHaveBeenCalledTimes(2);
		expect(vi.mocked(api.getOutfit).mock.calls[1]).toEqual([2, { color: "đen" }]);
		await waitFor(() => expect(useStage.getState().outfit).toEqual(OUTFIT));
		expect(screen.queryByRole("alert")).toBeNull();
		expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Ba cách phối" }));
		// the wait and the error are not screens to go back to
		expect(useStage.getState().history.map((h) => h.view)).toEqual(["focus"]);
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
		const sheet = screen.getByRole("dialog", { name: "Túi của bạn" });
		fireEvent.click(within(sheet).getByRole("button", { name: "Tăng số lượng Áo sơ mi trắng" }));
		expect(useCart.getState().lines[0].qty).toBe(2);
		fireEvent.click(within(sheet).getByRole("button", { name: "Giảm số lượng Áo sơ mi trắng" }));
		expect(useCart.getState().lines[0].qty).toBe(1);
	});

	it('bag sheet "Đặt hàng" opens the checkout view', async () => {
		useCart.setState({ lines: [SHIRT], open: true });
		render(<StageShell />);
		fireEvent.click(within(screen.getByRole("dialog", { name: "Túi của bạn" })).getByRole("button", { name: "Đặt hàng" }));
		expect(useCart.getState().open).toBe(false);
		expect(useStage.getState().view).toBe("checkout");
		expect(useStage.getState().checkoutCard.open).toBe(true);
		await screen.findByRole("button", { name: "Đúng rồi, đặt hàng" }, { timeout: 3000 });
	});

	it("success clears the cart and shows the order view", async () => {
		openCheckout([SHIRT]);
		fireEvent.click(confirmBtn());
		await waitFor(() => expect(useStage.getState().view).toBe("success"));
		expect(vi.mocked(api.createOrder).mock.calls[0][0]).toEqual({ customer: CUSTOMER, items: [{ variantId: 12, qty: 1 }], channel: "web" });
		expect(useCart.getState().lines).toEqual([]);
		const order = useStage.getState().order!;
		expect(order.code).toBe("CM-ABC234");
		expect(order.total).toBe(280000);
		expect(order.customer.phone).toBe(CUSTOMER.phone);
		// remembered for the success / lookup views (Task 17)
		expect(sessionStorage.getItem("cm_phone")).toBe(CUSTOMER.phone);
	});
});
