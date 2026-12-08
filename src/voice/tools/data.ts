import { tool } from "@openai/agents/realtime";
import { z } from "zod";
import type { ProductDetail } from "../../../shared/contracts";
import { cleanColor, resolveColor } from "../../../shared/colors";
import { normalizeVi, normPhone } from "../../../shared/rules";
import { STYLES, STYLE_UNION } from "../../../shared/styles";
import { useCart } from "../../cart/store";
import { api, ApiRequestError } from "../../lib/api";
import { actions } from "../../shop/stage/actions";
import { useStage, type SearchParams } from "../../shop/stage/store";
import { itemAt, onScreenNow } from "../screen";
import { useVoice } from "../store";
import { cents, dollars, isTapping, logged, ToolError } from "../toolLog";

const CATEGORIES = [
	"trousers", "sweater", "blouse", "skirt", "top", "t-shirt", "dress", "shirt", "shorts", "vest-top", "jacket", "blazer", "cardigan", "hoodie", "bodysuit",
	"leggings-tights", "coat", "polo-shirt", "jumpsuit-playsuit", "outdoor-waistcoat", "tailored-waistcoat",
] as const;

// Strict tool schemas need every key present, so optional params are nullable and null means "not given".
export const opt = <T>(v: T | null | undefined) => v ?? undefined;
export const same = (a: string, b: string) => normalizeVi(a) === normalizeVi(b);
/** Dollars the customer said (nullable tool param) to US cents, undefined when not given. */
const toCents = (usd: number | null | undefined) => (usd === null || usd === undefined ? undefined : cents(usd));

/** The sentence for a colour that is not available: lists what there is. `many` = about loaded results, not one product. */
export function unknownColor(said: string, available: string[], many = false): ToolError {
	const names = available.join(", ");
	const named = cleanColor(said) || said;
	return new ToolError(many ? `None of the loaded results come in ${named}. Available colours: ${names}.` : `This product does not come in ${named}. Available colours: ${names}.`);
}
// "any" = the customer said it does not matter; null = not known yet, so the search is refused until the voice asks.
// No "unisex": the catalogue has none, so the model picking it always found nothing.
const genderParam = z
	.enum(["men", "women", "any"])
	.nullable()
	.describe('Who it is for, from anything the customer said in this call. "any" only if they said it does not matter. null = not known: the tool refuses and you ask.');
const genderOf = (g: "men" | "women" | "any" | null) => (g === "any" ? undefined : opt(g));
// Not an error: a question for the voice to ask.
const askGender = () => ({ ask: "Is this for men or women?" });

/** Turns an API failure into a sentence the AI can say. */
export function fail(e: unknown, notFound: string): never {
	if (e instanceof ToolError) throw e;
	if (e instanceof ApiRequestError && e.status === 404) throw new ToolError(notFound);
	throw new ToolError("The shop system is busy, please try again.");
}

export const noProduct = "That product was not found.";

/** Loads a product, mapping a missing one to a sentence. */
export const load = (id: number): Promise<ProductDetail> => api.getProductById(id).catch((e) => fail(e, noProduct));

/** The variant for a colour + size, or a sentence saying what is wrong (colour/size unknown). */
export function variantOf(p: ProductDetail, color: string, size: string) {
	const ofColor = p.variants.filter((v) => same(v.color, color));
	if (!ofColor.length) {
		throw unknownColor(color, [...new Set(p.variants.map((v) => v.color))]);
	}
	const v = ofColor.find((x) => same(x.size, size));
	if (!v) {
		const sizes = ofColor.map((x) => x.size).join(", ");
		throw new ToolError(`${color} does not come in size ${size}. Available sizes: ${sizes}.`);
	}
	return v;
}

/** Splits normalised text into letter/digit tokens: "Size XL please" -> size xl please. */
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

const excludeParam = z.array(z.string()).nullable().describe('Colours the customer does NOT want ("not white", "except black"), as they said them. null = none.');

/** Resolves spoken colours with `resolve`; names it cannot place are dropped. Joined for the API (comma-separated). */
export const excludeOf = (said: string[] | null | undefined, resolve: (s: string) => string | null): string | undefined => {
	const names = [...new Set((said ?? []).map(resolve).filter((c): c is string => !!c))];
	return names.length ? names.join(",") : undefined;
};

const categoryParam = z.enum(CATEGORIES).nullable().describe("Only if the customer named a kind of clothing.");
const colorParam = z.string().nullable().describe("Only a colour the customer named, as the shop spells it (Black, White, Dark Blue, Light Blue, Off White, Beige, Grey, Red, Dark Green...); the closest one for \"navy\" is Dark Blue. The cards then show that colour.");

/** Drops the keys that were not given, so `results.search` holds only what the search really used. */
const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

export const searchProducts = tool({
	name: "search_products",
	description:
		"Search the catalogue and show the first 3 results as numbered cards. Money is US dollars (max_price 50 = $50). " +
		"Returns total, the cards now on screen (the number printed on each) and more (loaded results not shown yet); refer to items by that number.",
	parameters: z.object({
		query: z.string().nullable().describe("English product words and concrete attributes, not generic words."),
		category: categoryParam,
		gender: genderParam,
		color: colorParam,
		size: z.string().nullable(),
		min_price: z.number().nullable().describe("US dollars."),
		max_price: z.number().nullable().describe("US dollars."),
		exclude_colors: excludeParam,
		sort: z.enum(["price_asc", "price_desc"]).nullable().describe('Order the results by price when the customer asks for the cheapest / most expensive. Applies to the whole search.'),
	}),
	execute: logged("search_products", async (a) => {
		if (a.gender === null) return askGender();
		const color = a.color ? cleanColor(a.color) : undefined;
		const search: SearchParams = defined({
			query: opt(a.query), category: opt(a.category), gender: genderOf(a.gender), color: opt(color), size: opt(a.size),
			min_price: toCents(a.min_price), max_price: toCents(a.max_price), exclude_colors: excludeOf(a.exclude_colors, (s) => cleanColor(s) || null), sort: opt(a.sort),
		});
		const { query: q, ...filters } = search;
		const { items, total } = await api.listProducts({ q, ...filters, page: 1, limit: 12 }).catch((e) => fail(e, ""));
		if (!items.length) return { total: 0, message: "Nothing matches. Try loosening the filters." };
		const word = a.query ?? ([a.category, color].filter(Boolean).join(" ") || "");
		actions.showResults(items, { color: opt(color), word, search });
		return { total, ...onScreenNow() };
	}),
});

const styleEnum = z.enum(STYLE_UNION as [string, ...string[]]);
const style1 = styleEnum.describe(`Best style. Women's labels: ${STYLES.women.join(", ")}. Men's labels: ${STYLES.men.join(", ")}. Use the base item's own list.`);

export const suggestOutfit = tool({
	name: "suggest_outfit",
	description:
		"Build 3 outfits around one item and show them as numbered cards (the base is number 1). " +
		"Send exactly 3 different styles, best first (the customer's named style first), all from the base item's gender list. Describe each outfit from the result with its style; never invent reasons.",
	parameters: z.object({
		base: z.number().int().nullable().describe("Card number of the base item; 0 = the open item; null = describe it in query."),
		color: z.string().nullable().describe("Colour of the base item: the open item's shown colour (SCREEN NOW open.shownColor), or the colour the customer named. null = not known."),
		season: z.enum(["spring", "summer", "autumn", "winter"]).nullable().describe("Only if the customer gave one."),
		occasion: z.string().nullable().describe('Short, e.g. "work" or "wedding". null = none.'),
		request: z.string().nullable().describe('The piece the customer asked to pair with it, max 80 characters, e.g. "winter coat". null = none.'),
		request_role: z.enum(["top", "bottom", "dress", "outer"]).nullable().describe("What kind of piece the request is. null = no request."),
		keywords: z.array(z.string()).nullable().describe('Up to 12 lowercase product words that expand the request or season, e.g. winter: padded, wool, knit, coat, lined, puffer. null = none.'),
		style1,
		style2: styleEnum.describe("Second best, different."),
		style3: styleEnum.describe("Third best, different."),
		query: z.string().nullable().describe("English description of the base item; used only when base is null."),
		base_category: categoryParam,
		gender: genderParam,
		max_price: z.number().nullable().describe("US dollars. Price of the BASE item when it is chosen from a description (base null); never the budget of the whole outfit."),
		max_total: z.number().nullable().describe('US dollars. Budget for the WHOLE outfit (base plus partners): "outfit under 150 dollars" is 150. null = no budget.'),
		keep: z.array(z.object({ bag_line: z.number().int().nullable().describe("Line number in SCREEN NOW bag."), card: z.number().int().nullable().describe("Card number on screen.") })).nullable()
			.describe('At most 2 pieces the customer wants in every outfit besides the base ("with the trousers I just bought" = their bag line). null = none.'),
	}),
	execute: logged("suggest_outfit", async (a) => {
		let baseId: number;
		if (a.base !== null) {
			baseId = itemAt(a.base === 0 ? null : a.base);
		} else {
			if (a.gender === null) return askGender();
			// same search as search_products: BM25 + rerank when there is a query
			const { items } = await api
				.listProducts({ q: opt(a.query), category: opt(a.base_category), gender: genderOf(a.gender), max_price: toCents(a.max_price), page: 1, limit: 12 })
				.catch((e) => fail(e, ""));
			if (!items.length) throw new ToolError("No item found to build an outfit around. Try loosening the filters.");
			baseId = items[0].id;
		}
		let color: string | undefined;
		if (a.color) {
			const names = (await load(baseId)).colors.map((c) => c.name);
			color = resolveColor(a.color, names) ?? undefined;
			if (!color) throw unknownColor(a.color, names);
		}
		const kept = await Promise.all((a.keep ?? []).map(async (k) => {
			if (k.bag_line !== null) {
				const line = useCart.getState().lines[k.bag_line - 1];
				if (!line) throw new ToolError(`There is no line ${k.bag_line} in the bag.`);
				return { id: line.productId, color: line.color, name: line.name };
			}
			const t = await target(k.card, null);
			return { id: t.p.id, color: t.color, name: t.p.name };
		}));
		const outfit = await api
			.getOutfit(baseId, {
				color,
				season: opt(a.season),
				occasion: opt(a.occasion)?.slice(0, 40),
				request: opt(a.request)?.slice(0, 80),
				requestRole: opt(a.request_role),
				keywords: opt(a.keywords)?.slice(0, 12),
				maxTotal: toCents(a.max_total),
				styles: [a.style1, a.style2, a.style3],
				keep: kept.length ? kept.map((k) => ({ id: k.id, color: k.color })) : undefined,
			})
			.catch(outfitFail);
		if (!outfit.combos.length) return { base: { position: 1, name: outfit.base.name }, combos: [], message: a.max_total === null ? "Nothing pairs well with this piece yet." : "No outfit fits that budget; offer a higher one." };
		actions.showOutfit(outfit, opt(a.occasion));
		let position = 1; // the base is number 1, then the combo items in order
		return {
			...onScreenNow(),
			color: outfit.color,
			...(kept.length ? { kept: kept.map((k) => k.name) } : {}),
			combos: outfit.combos.map((c, i) => ({ combo: i + 1, style: c.style, reason: c.reason, total: dollars(c.total), items: c.items.map((x) => ({ position: ++position, color: x.color })) })),
		};
	}),
});

/** An outfit request that failed: the sentences the stylist says (400 styles, 502 build failure, 404 product). */
function outfitFail(e: unknown): never {
	if (e instanceof ApiRequestError && e.status === 400) {
		const first = (e.details as { path?: string[]; message?: string }[] | undefined)?.[0];
		if (first?.path?.[0] === "styles") throw new ToolError(`The 3 styles must be different labels from the base item's list: ${first.message ?? `exactly 3 of ${STYLE_UNION.join(", ")}`}. Ask again with valid labels.`);
		if (first?.path?.[0] === "keep") throw new ToolError(first.message ?? "Those pieces cannot be kept in the outfit.");
	}
	if (e instanceof ApiRequestError && e.status === 502) throw new ToolError("I couldn't put outfits together just now.");
	return fail(e, noProduct);
}

/** Loads a product and opens it on screen (the colour named, else the one its card shows). Used by open_item. */
export async function openProduct(id: number, color: string | undefined) {
	const p = await load(id);
	const names = p.colors.map((c) => c.name);
	const named = color ? resolveColor(color, names) : null;
	if (color && !named) throw unknownColor(color, names);
	// No colour named: open it in the colour its card shows (e.g. after a "light blue" search).
	const card = useStage.getState().results?.images[p.id];
	actions.focusProduct(p, named ?? p.colors.find((c) => c.image === card)?.name);
	return p;
}

/** The product a tool call means (card number, null = the open item) and the colour to use: the one named, else the one shown, else the first. */
async function target(position: number | null, color: string | null) {
	const id = itemAt(position);
	const p = await load(id);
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
	description: "Check the stock of one colour and size; size null = every size of that colour in one list (\"which sizes are left in black?\"). Does not change the screen. Never promise availability without it.",
	parameters: z.object({ size: z.string().nullable().describe("null = list every size."), color: z.string().nullable().describe("null = the colour shown."), position: positionParam }),
	execute: logged("check_stock", async (a) => {
		const t = await target(a.position, a.color);
		if (a.size === null) {
			const list = t.p.variants.filter((x) => same(x.color, t.color));
			if (!list.length) variantOf(t.p, t.color, ""); // unknown colour: throws the colour sentence
			return { color: t.color, sizes: list.map((x) => ({ size: x.size, stock: x.stock, inStock: x.stock > 0 })) };
		}
		const v = variantOf(t.p, t.color, a.size);
		return { color: v.color, size: v.size, stock: v.stock, inStock: v.stock > 0 };
	}),
});

export const addToCart = tool({
	name: "add_to_cart",
	description:
		"Add an item to the bag only when the customer asked to add, take or buy it (a size or colour alone is not), and only after they chose the colour and said the size: never choose a size yourself. Without a size the customer said, nothing is added and an ask comes back: put it to the customer. Returns an error sentence when that colour and size lacks stock; say it and offer another.",
	parameters: z.object({ size: z.string(), color: z.string().nullable().describe("null = the colour shown."), qty: z.number().int().min(1).max(10).nullable().describe("Defaults to 1."), position: positionParam }),
	execute: logged("add_to_cart", async (a) => {
		const t = await target(a.position, a.color);
		const p = t.p;
		if (!(await waitForSize(a.size))) {
			const sizes = [...new Set(p.variants.filter((x) => same(x.color, t.color) && x.stock > 0).map((x) => x.size))];
			if (!sizes.length) variantOf(p, t.color, a.size); // unknown colour: throws the colour sentence
			if (!sizes.length) throw new ToolError(`${t.color} is out of stock in every size.`);
			return { ask: `Which size would you like? ${t.color} comes in: ${sizes.join(", ")}.` };
		}
		const v = variantOf(p, t.color, a.size);
		const qty = a.qty ?? 1;
		if (v.stock < qty) throw new ToolError(v.stock === 0 ? `${v.color} in size ${v.size} is out of stock (0 left).` : `Only ${v.stock} left in ${v.color}, size ${v.size}.`);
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
		// picked from an outfit (still on screen, or the screen just before): the voice offers those outfits again instead of building new ones
		const st = useStage.getState();
		const fromOutfit = st.view === "outfit" || st.history.at(-1)?.view === "outfit";
		return { added: { name: p.name, color: v.color, size: v.size, qty }, subtotal: dollars(useCart.getState().subtotal()), ...(fromOutfit && { from_outfit: true }) };
	}),
});

export const lookupOrder = tool({
	name: "lookup_order",
	description: "Look up an order status. Call it when the customer gives an order code (like CM-ABC234) AND the phone number used for the order; ask for both if one is missing. Shows the order card on screen. Total is in US dollars.",
	parameters: z.object({ code: z.string().describe("Order code, e.g. CM-7K4M2X."), phone: z.string().describe("Phone number of the order.") }),
	execute: logged("lookup_order", async (a) => {
		const order = await api
			.getOrder(a.code.trim().toUpperCase(), normPhone(a.phone))
			.catch((e) => fail(e, "No order matches this code and phone number. Please check them again."));
		actions.showOrder(order, "lookup");
		return { code: order.code, status: order.status, total: dollars(order.total), items: order.items.map((i) => `${i.qty} x ${i.productName} ${i.color} ${i.size}`) };
	}),
});
