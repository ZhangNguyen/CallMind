import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Outfit, ProductDetail, ProductSummary } from "../../../shared/contracts";
import { useCart } from "../../cart/store";
import { useLang } from "../../i18n";
import { api } from "../../lib/api";
import { actions } from "../../shop/stage/actions";
import { useStage } from "../../shop/stage/store";
import { tap, setTapSession } from "../tap";
import { useVoice } from "../store";
import { addToCart, checkStock, searchProducts, SIZE_WAIT, sizeHeard, suggestOutfit } from "./data";
import { placeOrder, prepareCheckout, refineResults, screenTool, showMore, updateCartItem } from "./ui";
import { changeColor, openItem, voiceTools } from "./voice";

// keep the real ApiRequestError so tools can map failures
vi.mock("../../lib/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../lib/api")>()),
	api: { listProducts: vi.fn(), getProductById: vi.fn(), getOutfit: vi.fn(), createOrder: vi.fn(), getOrder: vi.fn() },
}));

const product = (id: number, o: Partial<ProductSummary> = {}): ProductSummary => ({
	id, slug: `p${id}`, name: `P${id}`, category: "ao-thun", gender: "men", price: 100000 * id, image: `default${id}.webp`,
	colors: [{ name: "Đen", hex: "#000", image: `black${id}.webp` }, { name: "Trắng", hex: "#fff", image: `white${id}.webp` }],
	sizes: ["M"], inStock: true, ...o,
});
const detail = (id: number): ProductDetail => ({
	...product(id), description: "", material: "", fit: "", occasions: [], seasons: [], formality: 1, pattern: "plain", images: [],
	variants: [
		{ id: id * 10 + 1, color: "Đen", colorHex: "#000", size: "M", sku: "a", stock: 5 },
		{ id: id * 10 + 2, color: "Trắng", colorHex: "#fff", size: "M", sku: "b", stock: 5 },
	],
});
const outfit = (page = 1): Outfit => ({
	base: product(7),
	combos: [{ items: [{ product: product(8), color: "Đen", role: "top", reason: "r" }], total: 900000 }],
	page,
	more: true,
});

/** Calls a tool the way the model does: every key present (null = not given), JSON in, JSON out. */
async function call(t: { invoke: (ctx: never, input: string) => Promise<unknown> }, args: Record<string, unknown> = {}): Promise<Record<string, any>> {
	const out = await t.invoke(undefined as never, JSON.stringify(args));
	return typeof out === "string" ? JSON.parse(out) : (out as Record<string, any>);
}

const SEARCH = { query: null, category: null, gender: null, color: null, size: null, min_price: null, max_price: null, occasion: null, season: null, style: null, exclude_colors: null, sort: null };
const REFINE = { min_price: null, max_price: null, color: null, size: null, gender: null, sort: null, exclude_colors: null };
const OUTFIT = { base: null, color: null, occasion: null, query: null, base_category: null, gender: null, season: null, max_price: null, max_total: null, outer: null, page: null };
const CART = { size: null, color: null };
const NO_ID = /"(id|productId|variantId)"\s*:/;
const bagLine = { variantId: 11, productId: 1, slug: "p1", name: "P1", color: "Đen", colorHex: "#000", size: "M", unitPrice: 100000, qty: 1, image: "black1.webp" };
const said = (text: string) => useVoice.setState({ transcript: [{ role: "user", text, at: 1 }] });
const CUSTOMER = { customer_name: "An Nguyen", phone: "0901234567", address: "12 Le Loi, Quan 1, Ho Chi Minh" };

beforeEach(() => {
	useLang.setState({ lang: "vi" });
	actions.resetStage();
	useCart.setState({ lines: [], open: false });
	useVoice.setState({ toolLog: [], transcript: [] });
	SIZE_WAIT.ms = 30;
	vi.mocked(api.listProducts).mockReset().mockResolvedValue({ items: [product(1), product(2), product(3), product(4)], total: 4 });
	vi.mocked(api.getProductById).mockReset().mockImplementation(async (id) => detail(id));
	vi.mocked(api.getOutfit).mockReset().mockResolvedValue(outfit());
	vi.mocked(api.createOrder).mockReset().mockResolvedValue({ code: "CM-ABC234", total: 100000 });
	vi.mocked(api.getOrder).mockReset().mockRejectedValue(new Error("offline"));
});
afterEach(() => useCart.setState({ lines: [], open: false }));

describe("voice tools", () => {
	it("has exactly 18 tools and no ask_agent", () => {
		const names = voiceTools.map((t) => t.name);
		expect(names).toHaveLength(18);
		expect(new Set(names).size).toBe(18);
		expect(names).not.toContain("ask_agent");
	});

	it("voice tool outputs carry no id", async () => {
		const outs: unknown[] = [];
		outs.push(await call(searchProducts, { ...SEARCH, gender: "men" }));
		outs.push(await call(refineResults, { ...REFINE, sort: "price_desc" }));
		outs.push(await call(suggestOutfit, { ...OUTFIT, gender: "any", query: "quan tay" }));
		useCart.setState({ lines: [bagLine] });
		outs.push(await call(updateCartItem, { ...CART, line: 1, qty: 2 }));
		actions.focusProduct(detail(1), "Đen");
		outs.push(await call(checkStock, { size: "M", color: null, position: null }));
		for (const o of outs) {
			expect(o).not.toHaveProperty("error");
			expect(JSON.stringify(o)).not.toMatch(NO_ID);
		}
	});

	it("search_products stores the search it used, with gender any left out", async () => {
		await call(searchProducts, { ...SEARCH, query: "áo thun", category: "ao-thun", gender: "any" });
		expect(useStage.getState().results?.search).toEqual({ query: "áo thun", category: "ao-thun" });
		const out = await call(searchProducts, { ...SEARCH, gender: "men" });
		expect(out.cards[0]).toEqual({ position: 1, name: "P1", price: 100000 });
		expect(useStage.getState().results?.search).toEqual({ gender: "men" });
	});

	it("search_products and show_more return only what is on screen", async () => {
		vi.mocked(api.listProducts).mockResolvedValue({ items: [1, 2, 3, 4, 5, 6].map((i) => product(i)), total: 6 });
		const out = await call(searchProducts, { ...SEARCH, gender: "men" });
		expect(out.total).toBe(6);
		expect(out).not.toHaveProperty("items");
		expect(out.cards.map((c: { position: number }) => c.position)).toEqual([1, 2, 3]);
		expect(out.more).toBe(3);
		const next = await call(showMore);
		expect(next.cards.map((c: { position: number }) => c.position)).toEqual([4, 5, 6]);
		expect(next.more).toBe(0);
	});

	it("add_to_cart asks for the size when the customer never said it", async () => {
		actions.focusProduct(detail(1), "Đen");
		const out = await call(addToCart, { size: "M", color: null, qty: null, position: null });
		expect(out.error).toBeUndefined();
		expect(out.ask).toContain("M");
		expect(useCart.getState().lines).toHaveLength(0);
	});

	it("add_to_cart waits for a late transcript", async () => {
		actions.focusProduct(detail(1), "Đen");
		SIZE_WAIT.ms = 1000;
		const pending = call(addToCart, { size: "M", color: null, qty: null, position: null });
		setTimeout(() => said("size M"), 50);
		const out = await pending;
		expect(out.ask).toBeUndefined();
		expect(out.added).toEqual({ name: "P1", color: "Đen", size: "M", qty: 1 });
		expect(useCart.getState().lines).toHaveLength(1);
	});

	it("add_to_cart adds when the customer said the size", async () => {
		actions.focusProduct(detail(1), "Đen");
		said("lấy size M");
		const out = await call(addToCart, { size: "M", color: null, qty: null, position: null });
		expect(out.added).toEqual({ name: "P1", color: "Đen", size: "M", qty: 1 });
		expect(useCart.getState().lines).toHaveLength(1);
	});

	it("add_to_cart from a tap needs no spoken size", async () => {
		actions.focusProduct(detail(1), "Đen");
		setTapSession({ active: () => true, sendText: vi.fn() });
		try {
			const out = (await tap("add_to_cart", { size: "M", color: null, qty: null, position: null }, "thêm vào giỏ", () => undefined)) as Record<string, any>;
			expect(out.added).toEqual({ name: "P1", color: "Đen", size: "M", qty: 1 });
		} finally {
			setTapSession(null);
		}
	});

	it("size L is not heard in \"XL\"", () => {
		said("cho mình size XL nhé");
		expect(sizeHeard("L")).toBe(false);
		expect(sizeHeard("XL")).toBe(true);
		said("l nhé");
		expect(sizeHeard("XL")).toBe(false);
		expect(sizeHeard("L")).toBe(true);
		said("cỡ 30");
		expect(sizeHeard("30")).toBe(true);
	});

	it("add_to_cart with position null uses the open item and its shown colour", async () => {
		said("size M");
		actions.focusProduct(detail(1), "Trắng");
		const out = await call(addToCart, { size: "M", color: null, qty: null, position: null });
		expect(out.added).toEqual({ name: "P1", color: "Trắng", size: "M", qty: 1 });
		expect(useCart.getState().lines.map((l) => l.variantId)).toEqual([12]);
	});

	it("add_to_cart by card number uses the colour that card shows", async () => {
		said("size M");
		actions.showResults([product(1), product(2)], { color: "trắng", word: "x" });
		const out = await call(addToCart, { size: "M", color: null, qty: 2, position: 2 });
		expect(out.added).toEqual({ name: "P2", color: "Trắng", size: "M", qty: 2 });
		expect(useCart.getState().lines.map((l) => l.variantId)).toEqual([22]);
	});

	it("add_to_cart with no item open returns an error sentence", async () => {
		said("size M");
		const out = await call(addToCart, { size: "M", color: null, qty: null, position: null });
		expect(typeof out.error).toBe("string");
		expect(useCart.getState().lines).toHaveLength(0);
	});

	it("update_cart_item works by line number", async () => {
		useCart.setState({ lines: [bagLine, { ...bagLine, variantId: 22, productId: 2, name: "P2" }] });
		const out = await call(updateCartItem, { ...CART, line: 2, qty: 0 });
		expect(out.lines.map((l: { name: string }) => l.name)).toEqual(["P1"]);
		expect(typeof (await call(updateCartItem, { ...CART, line: 5, qty: 1 })).error).toBe("string");
	});

	it("update_cart_item swaps the size, keeps qty, and merges into an identical line", async () => {
		const withSizes = (id: number): ProductDetail => ({
			...detail(id),
			variants: [
				...detail(id).variants,
				{ id: id * 10 + 3, color: "Đen", colorHex: "#000", size: "L", sku: "c", stock: 5 },
				{ id: id * 10 + 4, color: "Đen", colorHex: "#000", size: "XL", sku: "d", stock: 0 },
			],
		});
		vi.mocked(api.getProductById).mockImplementation(async (id) => withSizes(id));
		useCart.setState({ lines: [{ ...bagLine, qty: 2 }] });
		const out = await call(updateCartItem, { ...CART, line: 1, qty: null, size: "L" });
		expect(out.lines).toEqual([expect.objectContaining({ size: "L", qty: 2 })]);
		expect(useCart.getState().lines[0].variantId).toBe(13);

		// out of stock and unknown sizes are sentences that list what exists
		expect(typeof (await call(updateCartItem, { ...CART, line: 1, qty: null, size: "XL" })).error).toBe("string");
		const unknown = await call(updateCartItem, { ...CART, line: 1, qty: null, size: "S" });
		expect(unknown.error).toContain("M");
		expect(useCart.getState().lines[0].size).toBe("L");

		// colour swap to a line that already exists merges the quantities
		useCart.setState({ lines: [{ ...bagLine, qty: 1 }, { ...bagLine, variantId: 12, color: "Trắng", colorHex: "#fff", qty: 2 }] });
		const merged = await call(updateCartItem, { ...CART, line: 1, qty: null, color: "trắng" });
		expect(merged.lines).toHaveLength(1);
		expect(merged.lines[0]).toEqual(expect.objectContaining({ color: "Trắng", qty: 3 }));
	});

	it("search_products passes style, exclude_colors and sort", async () => {
		await call(searchProducts, { ...SEARCH, gender: "women", query: "so mi", style: "smart", exclude_colors: ["trắng", "mầu lạ"], sort: "price_asc" });
		const q = vi.mocked(api.listProducts).mock.calls[0][0];
		expect(q).toMatchObject({ style: "smart", sort: "price_asc" });
		expect(q.exclude_colors).toMatch(/^Trắng$|^trắng$/i);
		expect(useStage.getState().results?.search).toMatchObject({ style: "smart", sort: "price_asc" });
		expect(useStage.getState().results?.search?.exclude_colors).toBeTruthy();
	});

	it("refine_results exclude_colors drops items that only come in that colour", async () => {
		const whiteOnly = product(5, { colors: [{ name: "Trắng", hex: "#fff", image: "w.webp" }] });
		actions.showResults([whiteOnly, product(1), product(2)], { word: "x", search: { query: "q" } });
		const out = await call(refineResults, { ...REFINE, exclude_colors: ["trắng"] });
		expect(out.total).toBe(2);
		expect(useStage.getState().results?.items.map((p) => p.id)).toEqual([1, 2]);
	});

	it("suggest_outfit passes max_total and outer and returns totals", async () => {
		const out = await call(suggestOutfit, { ...OUTFIT, base: 7, max_total: 1000000, outer: false });
		const args = vi.mocked(api.getOutfit).mock.calls[0];
		expect(args[4]).toBe(1000000);
		expect(args[5]).toBe(false);
		expect(out.reasons[0].total).toBe(900000);
	});

	it("suggest_outfit with no combo in budget says the cheapest total", async () => {
		vi.mocked(api.getOutfit).mockResolvedValue({ base: product(7), combos: [], page: 1, more: false, cheapest: { total: 620000 } });
		const out = await call(suggestOutfit, { ...OUTFIT, base: 7, max_total: 500000 });
		expect(out.combos).toBe(0);
		expect(out.cheapest_total).toBe(620000);
		expect(out.message).toContain("500.000");
		expect(out.message).toContain("620.000");
	});

	it("suggest_outfit for a dress with no outer layer explains the dress needs no partner", async () => {
		vi.mocked(api.getOutfit).mockResolvedValue({ base: product(7, { category: "vay-dam" }), combos: [], page: 1, more: false });
		const out = await call(suggestOutfit, { ...OUTFIT, base: 7, outer: false });
		expect(out.combos).toBe(0);
		expect(out.message).toMatch(/áo khoác/);
	});

	it("refine_results sorts loaded results by price", async () => {
		actions.showResults([product(3), product(1), product(2)], { word: "x", search: { query: "q" } });
		const out = await call(refineResults, { ...REFINE, sort: "price_asc" });
		expect(out.items.map((i: { price: number }) => i.price)).toEqual([100000, 200000, 300000]);
		expect(useStage.getState().results?.items.map((p) => p.id)).toEqual([1, 2, 3]);
		expect(useStage.getState().results?.search).toEqual({ query: "q" });
		expect(typeof (await call(refineResults, REFINE)).error).toBe("string");
	});

	it("suggest_outfit page 2 uses the outfit on screen", async () => {
		actions.showOutfit(outfit());
		await call(suggestOutfit, { ...OUTFIT, base: 3, page: 2 });
		expect(vi.mocked(api.getOutfit).mock.calls[0][0]).toBe(7);
		expect(vi.mocked(api.getOutfit).mock.calls[0][3]).toBe(2);
	});

	it("suggest_outfit page 2 without an outfit on screen returns an error sentence", async () => {
		const out = await call(suggestOutfit, { ...OUTFIT, page: 2 });
		expect(typeof out.error).toBe("string");
		expect(api.getOutfit).not.toHaveBeenCalled();
	});

	it("suggest_outfit base 0 builds around the open item", async () => {
		actions.focusProduct(detail(4), "Đen");
		await call(suggestOutfit, { ...OUTFIT, base: 0 });
		expect(vi.mocked(api.getOutfit).mock.calls[0][0]).toBe(4);
	});
});

describe("language and colours", () => {
	it("no tool takes a lang parameter", () => {
		for (const t of voiceTools) expect(JSON.stringify(t.parameters)).not.toContain('"lang"');
	});

	it("every result carries speak, errors too, and follows the shop language", async () => {
		expect(await call(searchProducts, { ...SEARCH, gender: "men" })).toMatchObject({ speak: "vi" });
		const err = await call(addToCart, { size: "M", color: null, qty: null, position: null });
		expect(typeof err.error).toBe("string");
		expect(err.speak).toBe("vi");
		useLang.setState({ lang: "en" });
		expect(await call(showMore)).toMatchObject({ speak: "en" });
		expect((await call(screenTool, { action: "close" })).speak).toBe("en");
	});

	it("change_color matches exactly, in Vietnamese or English, and lists colours otherwise", async () => {
		actions.focusProduct(detail(1), "Đen");
		expect(await call(changeColor, { color: "trắng", position: null })).toMatchObject({ color: "Trắng" });
		expect(useStage.getState().focus?.color).toBe("Trắng");
		expect(await call(changeColor, { color: "black", position: null })).toMatchObject({ color: "Đen" });
		const out = await call(changeColor, { color: "xanh nhạt", position: null });
		expect(out.error).toContain("Đen, Trắng");
		expect(useStage.getState().focus?.color).toBe("Đen");
		useLang.setState({ lang: "en" });
		expect((await call(changeColor, { color: "xanh nhạt", position: null })).error).toBe("This product does not come in xanh nhạt. Available colours: black, white.");
		expect(await call(changeColor, { color: "white", position: null })).toMatchObject({ color: "Trắng", colorEn: "white" });
	});

	it("open_item refuses a colour the item does not have instead of opening another", async () => {
		actions.showResults([product(1)], { word: "x" });
		const out = await call(openItem, { position: 1, color: "hồng nhạt" });
		expect(typeof out.error).toBe("string");
		expect(useStage.getState().view).toBe("results");
		const ok = await call(openItem, { position: 1, color: "white" });
		expect(ok.shownColor).toBe("Trắng");
	});

	it("open_item adds colorsEn only in English", async () => {
		actions.showResults([product(1)], { word: "x" });
		expect(await call(openItem, { position: 1, color: null })).not.toHaveProperty("colorsEn");
		useLang.setState({ lang: "en" });
		expect(await call(openItem, { position: 1, color: null })).toMatchObject({ colors: ["Đen", "Trắng"], colorsEn: ["black", "white"] });
	});

	it("search_products resolves the colour in code; an unknown name goes into the query", async () => {
		await call(searchProducts, { ...SEARCH, gender: "men", color: "light blue" });
		expect(vi.mocked(api.listProducts).mock.calls[0][0]).toMatchObject({ color: "xanh nhạt" });
		await call(searchProducts, { ...SEARCH, gender: "men", query: "áo thun", color: "xanh lơ" });
		const q = vi.mocked(api.listProducts).mock.calls[1][0];
		expect(q.q).toBe("áo thun xanh lơ");
		expect(q.color).toBeUndefined();
	});

	it("refine_results never applies a near colour", async () => {
		actions.showResults([product(1), product(2)], { word: "x", search: { query: "q" } });
		expect(typeof (await call(refineResults, { ...REFINE, color: "Đen nhạt" })).error).toBe("string");
		expect(await call(refineResults, { ...REFINE, color: "white" })).toMatchObject({ total: 2 });
	});
});

describe("screen tool", () => {
	it("screen close with nothing open returns an error sentence and does not navigate", async () => {
		actions.showResults([product(1), product(2)], { word: "x" });
		const before = JSON.stringify({ ...useStage.getState(), bloomAt: 0 });
		const out = await call(screenTool, { action: "close" });
		expect(typeof out.error).toBe("string");
		expect(out.error).not.toBe("");
		expect(JSON.stringify({ ...useStage.getState(), bloomAt: 0 })).toBe(before);
	});

	it("screen close closes the bag", async () => {
		actions.showResults([product(1)], { word: "x" });
		useCart.setState({ open: true });
		expect(await call(screenTool, { action: "close" })).toMatchObject({ done: "close" });
		expect(useCart.getState().open).toBe(false);
	});

	it("the error sentence names what is possible", async () => {
		actions.showResults([product(1), product(2), product(3), product(4)], { word: "x" });
		const out = await call(screenTool, { action: "prev" });
		expect(out.error).toContain("xem tất cả dạng lưới");
	});
});

describe("checkout gates", () => {
	beforeEach(() => useCart.setState({ lines: [bagLine] }));

	it("place_order refuses when the card is closed", async () => {
		const out = await call(placeOrder);
		expect(typeof out.error).toBe("string");
		expect(api.createOrder).not.toHaveBeenCalled();
	});

	it("place_order refuses when the bag changed since prepare_checkout", async () => {
		await call(prepareCheckout, CUSTOMER);
		useCart.getState().setQty(11, 2);
		const out = await call(placeOrder);
		expect(out.error).toContain("prepare_checkout");
		expect(api.createOrder).not.toHaveBeenCalled();
		await call(prepareCheckout, { customer_name: null, phone: null, address: null }); // read back again: now it passes
		expect(await call(placeOrder)).toMatchObject({ code: "CM-ABC234", total: 100000 });
		expect(api.createOrder).toHaveBeenCalledTimes(1);
	});

	it("place_order refuses after a new search left the checkout view", async () => {
		await call(prepareCheckout, CUSTOMER);
		await call(searchProducts, { ...SEARCH, gender: "men" });
		expect(useStage.getState().checkoutCard.open).toBe(false);
		expect(typeof (await call(placeOrder)).error).toBe("string");
		expect(api.createOrder).not.toHaveBeenCalled();
	});
});
