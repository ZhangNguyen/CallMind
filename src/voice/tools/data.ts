import { tool } from "@openai/agents/realtime";
import { z } from "zod";
import type { ProductDetail } from "../../../shared/contracts";
import { cleanColor, colorEn, resolveColor, resolveShopColor } from "../../../shared/colors";
import { formatVnd, normalizeVi } from "../../../shared/rules";
import { useCart } from "../../cart/store";
import { useLang, type Lang } from "../../i18n";
import { api, ApiRequestError } from "../../lib/api";
import { actions } from "../../shop/stage/actions";
import { useStage, type SearchParams } from "../../shop/stage/store";
import { itemAt, onScreenNow } from "../screen";
import { useVoice } from "../store";
import { isTapping, logged, say, ToolError } from "../toolLog";

export { say };

const CATEGORIES = ["quan", "vay-dam", "ao-thun", "ao-so-mi", "ao-khoac", "ao-len", "jumpsuit", "do-ngu", "do-boi", "legging"] as const;

// Strict tool schemas need every key present, so optional params are nullable and null means "not given".
export const opt = <T>(v: T | null | undefined) => v ?? undefined;
export const same = (a: string, b: string) => normalizeVi(a) === normalizeVi(b);

/** A colour for the customer's ears: its English name when the reply language is English (the data keeps Vietnamese names). */
export const colorLabel = (vi: string) => (useLang.getState().lang === "en" ? colorEn(vi) : vi);
/** `{ colorEn }` next to a Vietnamese colour in a tool result, only when the reply language is English. */
export const colorEnOf = (vi: string) => (useLang.getState().lang === "en" ? { colorEn: colorEn(vi) } : {});

/** The sentence for a colour that is not available: lists what there is, in the reply language. `many` = about loaded results, not one product. */
export function unknownColor(said: string, available: string[], many = false): ToolError {
	const names = available.map(colorLabel).join(", ");
	const named = cleanColor(said) || said;
	return new ToolError(
		many
			? say(undefined, `Trong các kết quả đang có không món nào có màu ${named}. Các màu có: ${names}.`, `None of the loaded results come in ${named}. Available colours: ${names}.`)
			: say(undefined, `Sản phẩm này không có màu ${named}. Các màu có: ${names}.`, `This product does not come in ${named}. Available colours: ${names}.`),
	);
}
// "any" = the customer said it does not matter; null = not known yet, so the search is refused until the voice asks.
// No "unisex": the catalogue has none, so the model picking it always found nothing.
const genderParam = z
	.enum(["men", "women", "any"])
	.nullable()
	.describe('Who it is for, from anything the customer said in this call ("nữ" earlier still counts). "any" only if they said it does not matter. null = not known: the tool refuses and you ask.');
const genderOf = (g: "men" | "women" | "any" | null) => (g === "any" ? undefined : opt(g));
// Not an error: a question for the voice to ask.
const askGender = (lang: Lang | null | undefined) => ({
	ask: say(lang, "Anh/chị tìm cho nam hay nữ ạ?", "Is this for men or women?"),
});
const occasionParam = z.enum(["di-lam", "di-choi", "du-tiec", "the-thao", "o-nha"]).nullable().describe("work, casual outing, party, sport, at home.");

/** Turns an API failure into a sentence the AI can say. */
export function fail(e: unknown, lang: Lang | null | undefined, notFound: [string, string]): never {
	if (e instanceof ToolError) throw e;
	if (e instanceof ApiRequestError && e.status === 404) throw new ToolError(say(lang, ...notFound));
	throw new ToolError(say(lang, "Hệ thống đang bận, bạn thử lại giúp mình nhé.", "The shop system is busy, please try again."));
}

export const noProduct: [string, string] = ["Không tìm thấy sản phẩm này.", "That product was not found."];

/** Loads a product, mapping a missing one to a sentence. */
export const load = (id: number, lang: Lang | null | undefined): Promise<ProductDetail> => api.getProductById(id).catch((e) => fail(e, lang, noProduct));

/** The variant for a colour + size, or a sentence saying what is wrong (colour/size unknown). */
export function variantOf(p: ProductDetail, color: string, size: string, lang: Lang | null | undefined) {
	const ofColor = p.variants.filter((v) => same(v.color, color));
	if (!ofColor.length) {
		throw unknownColor(color, [...new Set(p.variants.map((v) => v.color))]);
	}
	const v = ofColor.find((x) => same(x.size, size));
	if (!v) {
		const sizes = ofColor.map((x) => x.size).join(", ");
		throw new ToolError(say(lang, `Màu ${color} không có size ${size}. Các size có: ${sizes}.`, `${colorLabel(color)} does not come in size ${size}. Available sizes: ${sizes}.`));
	}
	return v;
}

/** Splits normalised text into letter/digit tokens: "Size XL nhé" -> size xl nhe. */
const tokens = (s: string) => normalizeVi(s).split(/[^a-z0-9]+/).filter(Boolean);

/** True when the customer said this size in this call: a tap (its arguments come from the touch), or a user line (spoken, typed or a tap note) holding it as a whole token. */
export function sizeHeard(size: string): boolean {
	if (isTapping()) return true;
	const want = tokens(size);
	if (!want.length) return false;
	const needle = ` ${want.join(" ")} `;
	return useVoice.getState().transcript.some((e) => e.role === "user" && ` ${tokens(e.text).join(" ")} `.includes(needle));
}

/** How long add_to_cart waits for the transcription of what the customer just said (it usually lands after the tool call). Tests shorten it. */
export const SIZE_WAIT = { ms: 1500 };

/** Resolves true as soon as the size is heard (re-checked on every voice store update), false after `ms`. */
export function waitForSize(size: string, ms = SIZE_WAIT.ms): Promise<boolean> {
	if (sizeHeard(size)) return Promise.resolve(true);
	return new Promise((resolve) => {
		const done = (ok: boolean) => {
			clearTimeout(timer);
			unsub();
			resolve(ok);
		};
		const unsub = useVoice.subscribe(() => {
			if (sizeHeard(size)) done(true);
		});
		const timer = setTimeout(() => done(sizeHeard(size)), ms);
	});
}

const styleParam = z.enum(["casual", "smart", "formal"]).nullable().describe("Dress code: casual (at home, relaxed), smart (interview, office, polished), formal (wedding, gala). null = not asked.");
const excludeParam = z.array(z.string()).nullable().describe('Colours the customer does NOT want ("not white", "except black"), as they said them. null = none.');

/** Resolves spoken colours with `resolve`; names it cannot place are dropped. Joined for the API (comma-separated). */
export const excludeOf = (said: string[] | null | undefined, resolve: (s: string) => string | null): string | undefined => {
	const names = [...new Set((said ?? []).map(resolve).filter((c): c is string => !!c))];
	return names.length ? names.join(",") : undefined;
};

const categoryParam = z.enum(CATEGORIES).nullable().describe("Only if the customer named a kind of clothing.");

/** Drops the keys that were not given, so `results.search` holds only what the search really used. */
const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

export const searchProducts = tool({
	name: "search_products",
	description:
		"Search the catalogue and show the first 3 results as numbered cards. Money is integer VND. " +
		"Returns total, the cards now on screen (the number printed on each) and more (loaded results not shown yet); refer to items by that number.",
	parameters: z.object({
		query: z.string().nullable().describe("Vietnamese product words and concrete attributes, not generic words."),
		category: categoryParam,
		gender: genderParam,
		color: z.string().nullable().describe("Only a colour the customer named; the cards then show that colour."),
		size: z.string().nullable(),
		min_price: z.number().int().nullable(),
		max_price: z.number().int().nullable(),
		occasion: occasionParam,
		season: z.enum(["mua-he", "mua-dong", "quanh-nam"]).nullable().describe("summer, winter, all year."),
		style: styleParam,
		exclude_colors: excludeParam,
		sort: z.enum(["price_asc", "price_desc"]).nullable().describe('Order the results by price when the customer asks for the cheapest / most expensive ("rẻ nhất", "đắt nhất"). Applies to the whole search.'),
	}),
	execute: logged("search_products", async (a) => {
		if (a.gender === null) return askGender(undefined);
		// A colour is resolved exactly in code; a name the shop does not have goes into the query words instead.
		const color = a.color ? resolveShopColor(a.color) : null;
		const query = a.color && !color ? [a.query, a.color].filter(Boolean).join(" ") : a.query;
		const search: SearchParams = defined({ query: opt(query), category: opt(a.category), gender: genderOf(a.gender), color: opt(color), size: opt(a.size), min_price: opt(a.min_price), max_price: opt(a.max_price), occasion: opt(a.occasion), season: opt(a.season), style: opt(a.style), exclude_colors: excludeOf(a.exclude_colors, resolveShopColor), sort: opt(a.sort) });
		const { query: q, ...filters } = search;
		const { items, total } = await api.listProducts({ q, ...filters, page: 1, limit: 12 }).catch((e) => fail(e, undefined, ["", ""]));
		if (!items.length) return { total: 0, message: say(undefined, "Không có sản phẩm nào khớp. Thử nới điều kiện giúp khách nhé.", "Nothing matches. Try loosening the filters.") };
		const word = query ?? ([a.category, color].filter(Boolean).join(" ") || a.occasion || a.season || "");
		actions.showResults(items, { color: opt(color), word, search });
		return { total, ...onScreenNow() };
	}),
});

export const suggestOutfit = tool({
	name: "suggest_outfit",
	description:
		"Build up to 3 combos around one item and show them as numbered cards (the base is number 1). " +
		"Page 2 or 3 gives more combos of the outfit on screen. Describe each combo from the result; never invent reasons.",
	parameters: z.object({
		base: z.number().int().nullable().describe("Card number of the base item; 0 = the open item; null = describe it in query."),
		color: z.string().nullable().describe("Colour of the base item, if known."),
		occasion: occasionParam,
		query: z.string().nullable().describe("Vietnamese description of the base item; used only when base is null."),
		base_category: categoryParam,
		gender: genderParam,
		season: z.enum(["mua-he", "mua-dong", "quanh-nam"]).nullable(),
		max_price: z.number().int().nullable().describe("Integer VND. Price of the BASE item when it is chosen from a description (base null); never the budget of the whole combo."),
		max_total: z.number().int().nullable().describe('Integer VND. Budget for the WHOLE combo (base plus partners): "combo under 500k" is 500000. null = no budget.'),
		outer: z.boolean().nullable().describe('false = no jacket/cardigan layer ("không cần áo khoác"). null = default.'),
		page: z.number().int().min(1).max(3).nullable().describe("2 or 3 for more combos; null = the first ones."),
	}),
	execute: logged("suggest_outfit", async (a) => {
		const page = opt(a.page);
		let baseId: number;
		if (page !== undefined && page > 1) {
			const shown = useStage.getState().outfit;
			if (!shown) throw new ToolError(say(undefined, "Chưa có bộ đồ nào trên màn hình để xem thêm.", "There is no outfit on screen to show more of."));
			baseId = shown.base.id;
		} else if (a.base !== null) {
			baseId = itemAt(a.base === 0 ? null : a.base, undefined);
		} else {
			if (a.gender === null) return askGender(undefined);
			// same search as search_products: BM25 + rerank when there is a query
			const { items } = await api
				.listProducts({ q: opt(a.query), category: opt(a.base_category), gender: genderOf(a.gender), occasion: opt(a.occasion), season: opt(a.season), max_price: opt(a.max_price), page: 1, limit: 12 })
				.catch((e) => fail(e, undefined, ["", ""]));
			if (!items.length) throw new ToolError(say(undefined, "Không tìm được món nào để làm gốc cho bộ đồ. Thử nới điều kiện nhé.", "No item found to build an outfit around. Try loosening the filters."));
			baseId = items[0].id;
		}
		let color: string | undefined;
		if (a.color) {
			const names = (await load(baseId, undefined)).colors.map((c) => c.name);
			color = resolveColor(a.color, names) ?? undefined;
			if (!color) throw unknownColor(a.color, names);
		}
		const outfit = await api.getOutfit(baseId, color, opt(a.occasion), page, opt(a.max_total), opt(a.outer)).catch((e) => fail(e, undefined, noProduct));
		if (!outfit.combos.length && outfit.cheapest) {
			const total = outfit.cheapest.total;
			const budget = a.max_total === null ? "" : formatVnd(a.max_total);
			return {
				base: { position: 1, name: outfit.base.name },
				combos: 0,
				cheapest_total: total,
				message: budget
					? say(undefined, `Không có combo nào dưới ${budget}; combo rẻ nhất là ${formatVnd(total)}.`, `No combo under ${budget}; the cheapest combo is ${formatVnd(total)}.`)
					: say(undefined, `Combo rẻ nhất là ${formatVnd(total)}.`, `The cheapest combo is ${formatVnd(total)}.`),
			};
		}
		if (!outfit.combos.length && a.outer === false && outfit.base.category === "vay-dam") {
			return { base: { position: 1, name: outfit.base.name }, combos: 0, message: say(undefined, "Váy đầm đã đủ một mình, không cần món phối thêm; chỉ có thể phối thêm áo khoác. Bạn muốn xem kèm áo khoác không?", "A dress stands on its own and only pairs with a jacket. Want to see it with a jacket?") };
		}
		if (!outfit.combos.length) return { base: { position: 1, name: outfit.base.name }, combos: [], more: false, message: say(undefined, "Chưa có món nào hợp để phối.", "No good pairing found.") };
		actions.showOutfit(outfit, opt(a.occasion));
		let position = 1; // the base is number 1, then the combo items in order
		return {
			...onScreenNow(),
			combos: outfit.combos.length,
			more_combos: outfit.more,
			reasons: outfit.combos.map((c, i) => ({ combo: i + 1, total: c.total, items: c.items.map((x) => ({ position: ++position, color: x.color, reason: x.reason })) })),
		};
	}),
});

/** Loads a product and opens it on screen (the colour named, else the one its card shows). Used by open_item. */
export async function openProduct(id: number, color: string | undefined, lang: Lang | null | undefined) {
	const p = await load(id, lang);
	const names = p.colors.map((c) => c.name);
	const named = color ? resolveColor(color, names) : null;
	if (color && !named) throw unknownColor(color, names);
	// No colour named: open it in the colour its card shows (e.g. after a "xanh nhạt" search).
	const card = useStage.getState().results?.images[p.id];
	actions.focusProduct(p, named ?? p.colors.find((c) => c.image === card)?.name);
	return p;
}

/** The product a tool call means (card number, null = the open item) and the colour to use: the one named, else the one shown, else the first. */
async function target(position: number | null, color: string | null, lang: Lang | null | undefined) {
	const id = itemAt(position, lang);
	const p = await load(id, lang);
	const { focus, results } = useStage.getState();
	const shown = position === null ? focus?.color : p.colors.find((c) => c.image === results?.images[id])?.name;
	const names = p.colors.map((c) => c.name);
	const named = color ? resolveColor(color, names) : null;
	if (color && !named) throw unknownColor(color, names);
	return { p, color: named ?? shown ?? p.colors[0]?.name ?? "" };
}

const positionParam = z.number().int().nullable().describe("Card number; null = the item that is open.");

export const checkStock = tool({
	name: "check_stock",
	description: "Check the stock of one colour and size. Does not change the screen. Never promise availability without it.",
	parameters: z.object({ size: z.string(), color: z.string().nullable().describe("null = the colour shown."), position: positionParam }),
	execute: logged("check_stock", async (a) => {
		const t = await target(a.position, a.color, undefined);
		const v = variantOf(t.p, t.color, a.size, undefined);
		return { color: v.color, ...colorEnOf(v.color), size: v.size, stock: v.stock, inStock: v.stock > 0 };
	}),
});

export const addToCart = tool({
	name: "add_to_cart",
	description:
		"Add an item to the bag, only after the customer chose the colour and said the size: never choose a size yourself. Without a size the customer said, nothing is added and an ask comes back: put it to the customer. Returns an error sentence when that colour and size lacks stock; say it and offer another.",
	parameters: z.object({ size: z.string(), color: z.string().nullable().describe("null = the colour shown."), qty: z.number().int().min(1).max(10).nullable().describe("Defaults to 1."), position: positionParam }),
	execute: logged("add_to_cart", async (a) => {
		const t = await target(a.position, a.color, undefined);
		const p = t.p;
		if (!(await waitForSize(a.size))) {
			const sizes = [...new Set(p.variants.filter((x) => same(x.color, t.color) && x.stock > 0).map((x) => x.size))];
			if (!sizes.length) variantOf(p, t.color, a.size, undefined); // unknown colour: throws the colour sentence
			if (!sizes.length) throw new ToolError(say(undefined, `Màu ${t.color} đã hết hàng ở mọi size.`, `${colorLabel(t.color)} is out of stock in every size.`));
			return { ask: say(undefined, `Bạn mặc size nào ạ? Màu ${t.color} có: ${sizes.join(", ")}.`, `Which size would you like? ${colorLabel(t.color)} comes in: ${sizes.join(", ")}.`) };
		}
		const v = variantOf(p, t.color, a.size, undefined);
		const qty = a.qty ?? 1;
		if (v.stock < qty) {
			throw new ToolError(
				v.stock === 0
					? say(undefined, `Màu ${v.color} size ${v.size} đã hết hàng (còn 0).`, `${colorLabel(v.color)} in size ${v.size} is out of stock (0 left).`)
					: say(undefined, `Màu ${v.color} size ${v.size} chỉ còn ${v.stock} cái.`, `Only ${v.stock} left in ${colorLabel(v.color)}, size ${v.size}.`),
			);
		}
		useCart.getState().add({
			variantId: v.id,
			productId: p.id,
			slug: p.slug,
			name: p.name,
			color: v.color,
			colorHex: v.colorHex,
			size: v.size,
			unitPrice: p.price,
			qty,
			image: p.colors.find((c) => same(c.name, v.color))?.image ?? p.image,
		});
		return { added: { name: p.name, color: v.color, ...colorEnOf(v.color), size: v.size, qty }, subtotal: useCart.getState().subtotal() };
	}),
});

export const lookupOrder = tool({
	name: "lookup_order",
	description: "Look up an order status. Call it when the customer gives an order code (like CM-ABC234) AND the phone number used for the order; ask for both if one is missing. Shows the order card on screen.",
	parameters: z.object({ code: z.string().describe("Order code, e.g. CM-7K4M2X."), phone: z.string().describe("Phone number of the order.") }),
	execute: logged("lookup_order", async (a) => {
		const order = await api
			.getOrder(a.code.trim().toUpperCase(), a.phone.replace(/\s/g, ""))
			.catch((e) => fail(e, undefined, ["Không tìm thấy đơn nào khớp mã và số điện thoại này. Bạn kiểm tra lại giúp mình nhé.", "No order matches this code and phone number. Please check them again."]));
		actions.showOrder(order, "lookup");
		return { code: order.code, status: order.status, total: order.total, items: order.items.map((i) => `${i.qty} x ${i.productName} ${i.color} ${i.size}`) };
	}),
});
