import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Outfit, ProductDetail, ProductSummary } from "../../../shared/contracts";
import { STYLES, STYLE_UNION } from "../../../shared/styles";
import { useCart } from "../../cart/store";
import { api, ApiRequestError } from "../../lib/api";
import { actions } from "../../shop/stage/actions";
import { useStage } from "../../shop/stage/store";
import { tap, tellStylist, setTapSession } from "../tap";
import { useVoice } from "../store";
import { addToCart, checkStock, searchProducts, SIZE_WAIT, sizeHeard, suggestOutfit } from "./data";
import { placeOrder, prepareCheckout, refineResults, screenTool, showMore, updateCartItem } from "./ui";
import { changeColor, openItem, voiceTools } from "./voice";

// keep the real ApiRequestError so tools can map failures
vi.mock("../../lib/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../lib/api")>()),
	api: { listProducts: vi.fn(), getProductById: vi.fn(), getOutfit: vi.fn(), createOrder: vi.fn(), getOrder: vi.fn() },
}));

// Prices are US cents: product(n) costs $10 x n.
const product = (id: number, o: Partial<ProductSummary> = {}): ProductSummary => ({
	id, slug: `p${id}`, name: `P${id}`, category: "T-shirt", gender: "men", price: 1000 * id, image: `default${id}.webp`,
	colors: [{ name: "Black", hex: "#000", image: `black${id}.webp` }, { name: "White", hex: "#fff", image: `white${id}.webp` }],
	sizes: ["M"], inStock: true, ...o,
});
const detail = (id: number): ProductDetail => ({
	...product(id), description: "", material: "", fit: "", occasions: [], seasons: [], formality: 1, pattern: "plain", images: [],
	variants: [
		{ id: id * 10 + 1, color: "Black", colorHex: "#000", size: "M", sku: "a", stock: 5 },
		{ id: id * 10 + 2, color: "White", colorHex: "#fff", size: "M", sku: "b", stock: 5 },
	],
});
const outfit = (): Outfit => ({
	base: product(7),
	color: "Black",
	styles: ["Sporty", "Streetwear", "Relaxed weekend"],
	combos: ["Sporty", "Streetwear", "Relaxed weekend"].map((style, i) => ({ items: [{ product: product(8 + i), color: "Black", role: "top" as const }], total: 9000 + i, style, reason: style })),
});

/** Calls a tool the way the model does: every key present (null = not given), JSON in, JSON out. */
async function call(t: { invoke: (ctx: never, input: string) => Promise<unknown> }, args: Record<string, unknown> = {}): Promise<Record<string, any>> {
	const out = await t.invoke(undefined as never, JSON.stringify(args));
	return typeof out === "string" ? JSON.parse(out) : (out as Record<string, any>);
}

const SEARCH = { query: null, category: null, gender: null, color: null, size: null, min_price: null, max_price: null, exclude_colors: null, sort: null };
const REFINE = { min_price: null, max_price: null, color: null, size: null, gender: null, sort: null, exclude_colors: null };
const OUTFIT = {
	base: null, color: null, season: null, occasion: null, request: null, request_role: null, keywords: null,
	style1: "Sporty", style2: "Streetwear", style3: "Relaxed weekend",
	query: null, base_category: null, gender: null, max_price: null, max_total: null, keep: null,
};
const CART = { size: null, color: null };
const NO_ID = /"(id|productId|variantId)"\s*:/;
const bagLine = { variantId: 11, productId: 1, slug: "p1", name: "P1", color: "Black", colorHex: "#000", size: "M", unitPrice: 1000, qty: 1, image: "black1.webp" };
const said = (text: string) => useVoice.setState({ transcript: [{ role: "user", text, at: 1 }] });
const CUSTOMER = { customer_name: "An Nguyen", phone: "0901234567", address: "12 Main Street, Springfield" };

beforeEach(() => {
	actions.resetStage();
	useCart.setState({ lines: [], open: false });
	useVoice.setState({ toolLog: [], transcript: [] });
	SIZE_WAIT.ms = 30;
	vi.mocked(api.listProducts).mockReset().mockResolvedValue({ items: [product(1), product(2), product(3), product(4)], total: 4 });
	vi.mocked(api.getProductById).mockReset().mockImplementation(async (id) => detail(id));
	vi.mocked(api.getOutfit).mockReset().mockResolvedValue(outfit());
	vi.mocked(api.createOrder).mockReset().mockResolvedValue({ code: "CM-ABC234", total: 1000 });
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
		outs.push(await call(suggestOutfit, { ...OUTFIT, gender: "any", query: "blazer" }));
		useCart.setState({ lines: [bagLine] });
		outs.push(await call(updateCartItem, { ...CART, line: 1, qty: 2 }));
		actions.focusProduct(detail(1), "Black");
		outs.push(await call(checkStock, { size: "M", color: null, position: null }));
		for (const o of outs) {
			expect(o).not.toHaveProperty("error");
			expect(JSON.stringify(o)).not.toMatch(NO_ID);
		}
	});

	it("search_products stores the search it used (US cents), with gender any left out; the model reads dollars", async () => {
		await call(searchProducts, { ...SEARCH, query: "t-shirt", category: "t-shirt", gender: "any", max_price: 49.99 });
		expect(vi.mocked(api.listProducts).mock.calls[0][0]).toMatchObject({ q: "t-shirt", category: "t-shirt", max_price: 4999 });
		expect(useStage.getState().results?.search).toEqual({ query: "t-shirt", category: "t-shirt", max_price: 4999 });
		const out = await call(searchProducts, { ...SEARCH, gender: "men" });
		expect(out.cards[0]).toEqual({ position: 1, name: "P1", price: 10 });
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

	it("search_products asks for the gender first and says so when nothing matches", async () => {
		expect(await call(searchProducts, SEARCH)).toEqual({ ask: "Is this for men or women?" });
		expect(api.listProducts).not.toHaveBeenCalled();
		vi.mocked(api.listProducts).mockResolvedValue({ items: [], total: 0 });
		expect(await call(searchProducts, { ...SEARCH, gender: "men" })).toMatchObject({ total: 0, message: expect.stringContaining("Nothing matches") });
	});

	it("add_to_cart asks for the size when the customer never said it", async () => {
		actions.focusProduct(detail(1), "Black");
		const out = await call(addToCart, { size: "M", color: null, qty: null, position: null });
		expect(out.error).toBeUndefined();
		expect(out.ask).toContain("M");
		expect(useCart.getState().lines).toHaveLength(0);
	});

	it("add_to_cart waits for a late transcript", async () => {
		actions.focusProduct(detail(1), "Black");
		SIZE_WAIT.ms = 1000;
		const pending = call(addToCart, { size: "M", color: null, qty: null, position: null });
		setTimeout(() => said("size M"), 50);
		const out = await pending;
		expect(out.ask).toBeUndefined();
		expect(out.added).toEqual({ name: "P1", color: "Black", size: "M", qty: 1 });
		expect(out.subtotal).toBe(10);
		expect(useCart.getState().lines).toHaveLength(1);
	});

	it("add_to_cart adds when the customer said the size", async () => {
		actions.focusProduct(detail(1), "Black");
		said("I'll take size M");
		const out = await call(addToCart, { size: "M", color: null, qty: null, position: null });
		expect(out.added).toEqual({ name: "P1", color: "Black", size: "M", qty: 1 });
		expect(useCart.getState().lines).toHaveLength(1);
		expect(out.from_outfit).toBeUndefined();
	});

	it("add_to_cart flags an item picked from an outfit", async () => {
		actions.focusProduct(detail(1), "Black");
		useStage.setState((s) => ({ history: [...s.history.slice(0, -1), { ...s.history.at(-1)!, view: "outfit" }] }));
		said("add it in size M");
		const out = await call(addToCart, { size: "M", color: null, qty: null, position: null });
		expect(out.from_outfit).toBe(true);
	});

	it("add_to_cart from a tap needs no spoken size", async () => {
		actions.focusProduct(detail(1), "Black");
		setTapSession({ active: () => true, sendText: vi.fn() });
		try {
			const out = (await tap("add_to_cart", { size: "M", color: null, qty: null, position: null }, "added to the bag", () => undefined)) as Record<string, any>;
			expect(out.added).toEqual({ name: "P1", color: "Black", size: "M", qty: 1 });
		} finally {
			setTapSession(null);
		}
	});

	it("tellStylist reaches the stylist only during a call", () => {
		const sendText = vi.fn();
		tellStylist("Style it");
		setTapSession({ active: () => true, sendText });
		try {
			tellStylist("Style it on P1, Black: the 3 outfits are on screen");
		} finally {
			setTapSession(null);
		}
		expect(sendText).toHaveBeenCalledTimes(1);
		expect(sendText).toHaveBeenCalledWith("(customer tapped: Style it on P1, Black: the 3 outfits are on screen)");
	});

	it("size L is not heard in \"XL\"", () => {
		said("give me size XL please");
		expect(sizeHeard("L")).toBe(false);
		expect(sizeHeard("XL")).toBe(true);
		said("l please");
		expect(sizeHeard("XL")).toBe(false);
		expect(sizeHeard("L")).toBe(true);
		said("waist 30");
		expect(sizeHeard("30")).toBe(true);
	});

	it("add_to_cart with position null uses the open item and its shown colour", async () => {
		said("size M");
		actions.focusProduct(detail(1), "White");
		const out = await call(addToCart, { size: "M", color: null, qty: null, position: null });
		expect(out.added).toEqual({ name: "P1", color: "White", size: "M", qty: 1 });
		expect(useCart.getState().lines.map((l) => l.variantId)).toEqual([12]);
	});

	it("add_to_cart by card number uses the colour that card shows", async () => {
		said("size M");
		actions.showResults([product(1), product(2)], { color: "white", word: "x" });
		const out = await call(addToCart, { size: "M", color: null, qty: 2, position: 2 });
		expect(out.added).toEqual({ name: "P2", color: "White", size: "M", qty: 2 });
		expect(useCart.getState().lines.map((l) => l.variantId)).toEqual([22]);
	});

	it("add_to_cart with no item open returns an error sentence", async () => {
		said("size M");
		const out = await call(addToCart, { size: "M", color: null, qty: null, position: null });
		expect(typeof out.error).toBe("string");
		expect(useCart.getState().lines).toHaveLength(0);
	});

	it("update_cart_item works by line number and reads the bag in dollars", async () => {
		useCart.setState({ lines: [bagLine, { ...bagLine, variantId: 22, productId: 2, name: "P2" }] });
		const out = await call(updateCartItem, { ...CART, line: 2, qty: 0 });
		expect(out.lines.map((l: { name: string }) => l.name)).toEqual(["P1"]);
		expect(out).toMatchObject({ subtotal: 10, lines: [{ unitPrice: 10 }] });
		expect(typeof (await call(updateCartItem, { ...CART, line: 5, qty: 1 })).error).toBe("string");
	});

	it("update_cart_item swaps the size, keeps qty, and merges into an identical line", async () => {
		const withSizes = (id: number): ProductDetail => ({
			...detail(id),
			variants: [
				...detail(id).variants,
				{ id: id * 10 + 3, color: "Black", colorHex: "#000", size: "L", sku: "c", stock: 5 },
				{ id: id * 10 + 4, color: "Black", colorHex: "#000", size: "XL", sku: "d", stock: 0 },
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
		useCart.setState({ lines: [{ ...bagLine, qty: 1 }, { ...bagLine, variantId: 12, color: "White", colorHex: "#fff", qty: 2 }] });
		const merged = await call(updateCartItem, { ...CART, line: 1, qty: null, color: "white" });
		expect(merged.lines).toHaveLength(1);
		expect(merged.lines[0]).toEqual(expect.objectContaining({ color: "White", qty: 3 }));
	});

	it("check_stock with size null lists every size of the colour", async () => {
		vi.mocked(api.getProductById).mockImplementation(async (id) => ({ ...detail(id), variants: [...detail(id).variants, { id: id * 10 + 4, color: "Black", colorHex: "#000", size: "XL", sku: "d", stock: 0 }] }));
		actions.focusProduct(detail(1), "Black");
		const out = await call(checkStock, { size: null, color: null, position: null });
		expect(out).toEqual({ color: "Black", sizes: [{ size: "M", stock: 5, inStock: true }, { size: "XL", stock: 0, inStock: false }] });
		expect(typeof (await call(checkStock, { size: null, color: "plaid", position: null })).error).toBe("string");
	});

	it("search_products passes exclude_colors and sort, and no occasion, season or style", async () => {
		await call(searchProducts, { ...SEARCH, gender: "women", query: "shirt", exclude_colors: ["White", "odd colour"], sort: "price_asc" });
		const q = vi.mocked(api.listProducts).mock.calls[0][0];
		expect(q).toMatchObject({ sort: "price_asc", exclude_colors: "white,odd" });
		expect(useStage.getState().results?.search).toMatchObject({ sort: "price_asc" });
		const props = Object.keys((searchProducts.parameters as { properties: object }).properties);
		expect(props).not.toEqual(expect.arrayContaining(["occasion"]));
		expect(props).not.toEqual(expect.arrayContaining(["season"]));
		expect(props).not.toEqual(expect.arrayContaining(["style"]));
	});

	it("refine_results exclude_colors drops items that only come in that colour", async () => {
		const whiteOnly = product(5, { colors: [{ name: "White", hex: "#fff", image: "w.webp" }] });
		actions.showResults([whiteOnly, product(1), product(2)], { word: "x", search: { query: "q" } });
		const out = await call(refineResults, { ...REFINE, exclude_colors: ["white"] });
		expect(out.total).toBe(2);
		expect(useStage.getState().results?.items.map((p) => p.id)).toEqual([1, 2]);
	});

	it("refine_results sorts loaded results by price and filters by dollars", async () => {
		actions.showResults([product(3), product(1), product(2)], { word: "x", search: { query: "q" } });
		const out = await call(refineResults, { ...REFINE, sort: "price_asc" });
		expect(out.cards.map((c: { price: number }) => c.price)).toEqual([10, 20, 30]);
		expect(useStage.getState().results?.items.map((p) => p.id)).toEqual([1, 2, 3]);
		expect(useStage.getState().results?.search).toEqual({ query: "q" });
		expect(typeof (await call(refineResults, REFINE)).error).toBe("string");
		const cheap = await call(refineResults, { ...REFINE, max_price: 25 }); // $25 = 2500 cents: P1 and P2
		expect(cheap.total).toBe(2);
	});
});

describe("suggest_outfit", () => {
	// base N = the card printed N, so the results page holds products 1 to 7
	beforeEach(() => actions.showResults([1, 2, 3, 4, 5, 6, 7].map((i) => product(i)), { word: "x" }));

	it("sends exactly 3 styles in rank order, the colour and the context, and returns the 3 outfits in dollars", async () => {
		actions.focusProduct(detail(7), "Black");
		const out = await call(suggestOutfit, {
			...OUTFIT, base: 0, color: "black", season: "winter", occasion: "work", request: "winter coat", request_role: "outer", keywords: ["padded", "wool"], max_total: 150.5,
		});
		expect(vi.mocked(api.getOutfit)).toHaveBeenCalledWith(7, {
			color: "Black", season: "winter", occasion: "work", request: "winter coat", requestRole: "outer", keywords: ["padded", "wool"], maxTotal: 15050,
			styles: ["Sporty", "Streetwear", "Relaxed weekend"],
		});
		expect(out.combos.map((c: { combo: number; style: string; total: number }) => [c.combo, c.style, c.total])).toEqual([[1, "Sporty", 90], [2, "Streetwear", 90.01], [3, "Relaxed weekend", 90.02]]);
		expect(out.combos[0].items).toEqual([{ position: 2, color: "Black" }]);
		expect(out.cards.map((c: { position: number }) => c.position)).toEqual([1, 2, 3, 4]);
		expect(useStage.getState().view).toBe("outfit");
	});

	it("a bag line in keep is sent to the API as that line's product and colour, and the result names it", async () => {
		useCart.setState({ lines: [{ ...bagLine, productId: 9, name: "Blue Jeans", color: "Dark Blue" }] });
		const out = await call(suggestOutfit, { ...OUTFIT, base: 7, keep: [{ bag_line: 1, card: null }] });
		expect(vi.mocked(api.getOutfit).mock.calls[0][1]).toMatchObject({ keep: [{ id: 9, color: "Dark Blue" }] });
		expect(out.kept).toEqual(["Blue Jeans"]);
		vi.mocked(api.getOutfit).mockClear();
		expect((await call(suggestOutfit, { ...OUTFIT, base: 1, keep: [{ bag_line: 2, card: null }] })).error).toContain("no line 2");
		expect(api.getOutfit).not.toHaveBeenCalled();
	});

	it("takes the base colour as the customer named it, matched to the item's colours", async () => {
		await call(suggestOutfit, { ...OUTFIT, base: 7, color: "white" });
		expect(vi.mocked(api.getOutfit).mock.calls[0][1]).toMatchObject({ color: "White" });
		vi.mocked(api.getOutfit).mockClear();
		const out = await call(suggestOutfit, { ...OUTFIT, base: 1, color: "blue" });
		expect(out.error).toBe("This product does not come in blue. Available colours: Black, White.");
		expect(api.getOutfit).not.toHaveBeenCalled();
	});

	it("takes three style parameters, all from the labels of g_params.json, no page and no outer", () => {
		const schema = suggestOutfit.parameters as { properties: Record<string, { enum?: string[] }>; required: string[] };
		for (const k of ["style1", "style2", "style3"]) {
			expect(schema.required).toContain(k);
			expect(schema.properties[k].enum).toEqual(STYLE_UNION);
		}
		expect(Object.keys(schema.properties)).not.toEqual(expect.arrayContaining(["page"]));
		expect(Object.keys(schema.properties)).not.toEqual(expect.arrayContaining(["outer"]));
		expect(JSON.stringify(suggestOutfit.description) + JSON.stringify(schema)).toContain(STYLES.men.at(-1)!);
		expect(JSON.stringify(schema)).not.toMatch(/minItems|maxItems/);
	});

	it("a 502 says the outfits could not be put together now", async () => {
		vi.mocked(api.getOutfit).mockRejectedValue(new ApiRequestError(502, "JEV_FAILED"));
		const out = await call(suggestOutfit, { ...OUTFIT, base: 7 });
		expect(out).toEqual({ error: "I couldn't put outfits together just now." });
		expect(useStage.getState().view).not.toBe("outfit");
		expect(useVoice.getState().toolLog.at(-1)).toMatchObject({ name: "suggest_outfit", ok: false });
	});

	it("a 400 on styles names the valid labels; a 404 says the product was not found", async () => {
		vi.mocked(api.getOutfit).mockRejectedValue(new ApiRequestError(400, "VALIDATION", [{ path: ["styles"], message: `exactly 3 of ${STYLES.men.join(", ")}` }]));
		const bad = await call(suggestOutfit, { ...OUTFIT, base: 7, style3: "Boho" });
		expect(bad.error).toContain(STYLES.men.join(", "));
		vi.mocked(api.getOutfit).mockRejectedValue(new ApiRequestError(404, "NOT_FOUND"));
		expect(await call(suggestOutfit, { ...OUTFIT, base: 7 })).toEqual({ error: "That product was not found." });
	});

	it("an empty result is a sentence and leaves the screen alone", async () => {
		vi.mocked(api.getOutfit).mockResolvedValue({ ...outfit(), combos: [] });
		const out = await call(suggestOutfit, { ...OUTFIT, base: 7 });
		expect(out).toMatchObject({ combos: [], message: expect.stringContaining("Nothing pairs") });
		expect(useStage.getState().view).toBe("results");
	});

	it("with no base item it searches for one first, and asks for the gender", async () => {
		expect(await call(suggestOutfit, { ...OUTFIT, query: "blazer" })).toEqual({ ask: "Is this for men or women?" });
		await call(suggestOutfit, { ...OUTFIT, query: "blazer", gender: "men", max_price: 80 });
		expect(vi.mocked(api.listProducts).mock.calls[0][0]).toMatchObject({ q: "blazer", gender: "men", max_price: 8000 });
		expect(vi.mocked(api.getOutfit).mock.calls[0][0]).toBe(1);
	});

	it("base 0 builds around the open item", async () => {
		actions.focusProduct(detail(4), "Black");
		await call(suggestOutfit, { ...OUTFIT, base: 0 });
		expect(vi.mocked(api.getOutfit).mock.calls[0][0]).toBe(4);
	});
});

describe("colours", () => {
	it("no tool takes a lang parameter and results carry no speak key", async () => {
		for (const t of voiceTools) expect(JSON.stringify(t.parameters)).not.toContain('"lang"');
		expect(await call(searchProducts, { ...SEARCH, gender: "men" })).not.toHaveProperty("speak");
	});

	it("change_color matches the exact name (any case, gray is grey) and lists colours otherwise", async () => {
		actions.focusProduct(detail(1), "Black");
		expect(await call(changeColor, { color: "white", position: null })).toEqual({ color: "White" });
		expect(useStage.getState().focus?.color).toBe("White");
		expect(await call(changeColor, { color: "BLACK colour", position: null })).toEqual({ color: "Black" });
		const out = await call(changeColor, { color: "light blue", position: null });
		expect(out.error).toBe("This product does not come in light blue. Available colours: Black, White.");
		expect(useStage.getState().focus?.color).toBe("Black");
	});

	it("open_item refuses a colour the item does not have instead of opening another", async () => {
		actions.showResults([product(1)], { word: "x" });
		const out = await call(openItem, { position: 1, color: "light pink" });
		expect(typeof out.error).toBe("string");
		expect(useStage.getState().view).toBe("results");
		const ok = await call(openItem, { position: 1, color: "white" });
		expect(ok).toMatchObject({ shownColor: "White", price: 10, colors: ["Black", "White"] });
	});

	it("search_products sends the colour as the customer said it, without the word colour", async () => {
		await call(searchProducts, { ...SEARCH, gender: "men", color: "Dark Blue colour" });
		expect(vi.mocked(api.listProducts).mock.calls[0][0]).toMatchObject({ color: "dark blue" });
	});

	it("refine_results never applies a near colour", async () => {
		actions.showResults([product(1), product(2)], { word: "x", search: { query: "q" } });
		expect(typeof (await call(refineResults, { ...REFINE, color: "Dark Black" })).error).toBe("string");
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
		expect(out.error).toContain("see all as a grid");
	});
});

describe("checkout gates", () => {
	beforeEach(() => useCart.setState({ lines: [bagLine] }));

	it("place_order refuses when the card is closed", async () => {
		const out = await call(placeOrder);
		expect(typeof out.error).toBe("string");
		expect(api.createOrder).not.toHaveBeenCalled();
	});

	it("prepare_checkout reads the order back in dollars", async () => {
		const out = await call(prepareCheckout, CUSTOMER);
		expect(out.readBack[0]).toBe("Your order: 1 x P1, Black, size M.");
		expect(out.readBack[1]).toBe("Total $14.99, including $4.99 shipping, pay on delivery.");
		useCart.setState({ lines: [{ ...bagLine, qty: 5 }] });
		expect((await call(prepareCheckout, CUSTOMER)).readBack[1]).toBe("Total $50.00, free shipping, pay on delivery.");
	});

	it("prepare_checkout accepts a spoken US number and stores it normalised; a short one is reported missing", async () => {
		await call(prepareCheckout, { ...CUSTOMER, phone: "+1 (555) 123-4567" });
		expect(useStage.getState().checkoutCard.phone).toBe("+15551234567");
		const out = await call(prepareCheckout, { ...CUSTOMER, phone: "12345" });
		expect(out.missing).toEqual(["phone"]);
	});

	it("place_order refuses when the bag changed since prepare_checkout", async () => {
		await call(prepareCheckout, CUSTOMER);
		useCart.getState().setQty(11, 2);
		const out = await call(placeOrder);
		expect(out.error).toContain("prepare_checkout");
		expect(api.createOrder).not.toHaveBeenCalled();
		await call(prepareCheckout, { customer_name: null, phone: null, address: null }); // read back again: now it passes
		expect(await call(placeOrder)).toMatchObject({ code: "CM-ABC234", total: 10 });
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
