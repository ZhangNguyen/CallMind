import { tool } from "@openai/agents/realtime";
import { z } from "zod";
import type { ProductDetail } from "../../../shared/contracts";
import { normalizeVi } from "../../../shared/rules";
import { useCart } from "../../cart/store";
import { useLang, type Lang } from "../../i18n";
import { api, ApiRequestError } from "../../lib/api";
import { actions } from "../../shop/stage/actions";
import { logged, ToolError } from "../toolLog";

// Strict tool schemas need every key present, so optional params are nullable and null means "not given".
export const opt = <T>(v: T | null | undefined) => v ?? undefined;
export const same = (a: string, b: string) => normalizeVi(a) === normalizeVi(b);

export const langParam = z
	.enum(["vi", "en"])
	.nullable()
	.describe('Language the customer is speaking right now ("vi" or "en"). Error sentences come back in it. Defaults to the shop language.');
export const idParam = z.number().int().describe("Product id from a previous tool result.");
const occasionParam = z.enum(["di-lam", "di-choi", "du-tiec", "the-thao", "o-nha"]).nullable().describe("work, casual outing, party, sport, at home.");

export const say = (lang: Lang | null | undefined, vi: string, en: string) => ((lang ?? useLang.getState().lang) === "en" ? en : vi);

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
function variantOf(p: ProductDetail, color: string, size: string, lang: Lang | null | undefined) {
	const ofColor = p.variants.filter((v) => same(v.color, color));
	if (!ofColor.length) {
		const names = [...new Set(p.variants.map((v) => v.color))].join(", ");
		throw new ToolError(say(lang, `Sản phẩm này không có màu ${color}. Các màu có: ${names}.`, `This product does not come in ${color}. Available colours: ${names}.`));
	}
	const v = ofColor.find((x) => same(x.size, size));
	if (!v) {
		const sizes = ofColor.map((x) => x.size).join(", ");
		throw new ToolError(say(lang, `Màu ${color} không có size ${size}. Các size có: ${sizes}.`, `${color} does not come in size ${size}. Available sizes: ${sizes}.`));
	}
	return v;
}

export const searchProducts = tool({
	name: "search_products",
	description:
		'Search the catalogue. Call it whenever the customer wants to find or browse clothes ("áo sơ mi trắng nam", "anything for winter?"). ' +
		'Use the filters for what they said and put the rest in query. Money is integer VND, e.g. 500000: "dưới năm trăm nghìn" means max_price 500000. ' +
		'Map needs to filters: "mùa đông" -> season "mua-dong", "đi làm" -> occasion "di-lam". ' +
		"The first 3 results appear on screen; the result lists up to 6 with positions, and onScreen says how many are visible. Refer to items by position, never read out ids.",
	parameters: z.object({
		query: z.string().nullable().describe('Free words, e.g. "sơ mi" or "áo khoác len".'),
		category: z.string().nullable().describe("Category name or slug if the customer named one."),
		gender: z.enum(["men", "women", "unisex"]).nullable(),
		color: z.string().nullable().describe('Colour name as the customer said it, e.g. "trắng". The cards then show that colour\'s photo.'),
		size: z.string().nullable().describe('Clothing size, e.g. "M" or "30".'),
		min_price: z.number().int().nullable().describe("Minimum price, integer VND, e.g. 200000."),
		max_price: z.number().int().nullable().describe("Maximum price, integer VND, e.g. 500000."),
		occasion: occasionParam,
		season: z.enum(["mua-he", "mua-dong", "quanh-nam"]).nullable().describe("summer, winter, all year."),
		lang: langParam,
	}),
	execute: logged("search_products", async (a) => {
		const { items, total } = await api
			.listProducts({ q: opt(a.query), category: opt(a.category), gender: opt(a.gender), color: opt(a.color), size: opt(a.size), min_price: opt(a.min_price), max_price: opt(a.max_price), occasion: opt(a.occasion), season: opt(a.season), page: 1, limit: 12 })
			.catch((e) => fail(e, a.lang, ["", ""]));
		if (!items.length) return { total: 0, message: say(a.lang, "Không có sản phẩm nào khớp. Thử nới điều kiện giúp khách nhé.", "Nothing matches. Try loosening the filters.") };
		const word = a.query ?? ([a.category, a.color].filter(Boolean).join(" ") || a.occasion || a.season || "");
		actions.showResults(items, { color: opt(a.color), word });
		return {
			total,
			onScreen: Math.min(3, items.length),
			// `sizes` are all sizes the product comes in; real stock per size comes from get_product / check_stock.
			items: items.slice(0, 6).map((p, i) => ({ position: i + 1, id: p.id, name: p.name, price: p.price, colors: p.colors.map((c) => c.name), sizes: p.sizes })),
		};
	}),
});

export const suggestOutfit = tool({
	name: "suggest_outfit",
	description:
		"Build an outfit around one product. Call it right after the customer adds something to the bag, or when they ask how to wear or pair an item. " +
		"The base item plus up to 3 partners appear on screen. Suggest ONE pairing and say its reason from the result; do not invent reasons.",
	parameters: z.object({ product_id: idParam, color: z.string().nullable().describe("Colour of the base item, if known."), occasion: occasionParam, lang: langParam }),
	execute: logged("suggest_outfit", async (a) => {
		const outfit = await api.getOutfit(a.product_id, opt(a.color), opt(a.occasion)).catch((e) => fail(e, a.lang, noProduct));
		if (!outfit.items.length) return { base: outfit.base.name, items: [], message: say(a.lang, "Chưa có món nào hợp để phối.", "No good pairing found.") };
		actions.showOutfit(outfit, opt(a.occasion));
		return {
			base: outfit.base.name,
			items: outfit.items.map((x, i) => ({ position: i + 1, id: x.product.id, name: x.product.name, price: x.product.price, color: x.color, reason: x.reason })),
		};
	}),
});

export const getProduct = tool({
	name: "get_product",
	description: "Open one product on screen. Call it when the customer wants details or asks about colours, sizes or stock of an item. Returns the stock of every colour and size; never state stock without a tool result.",
	parameters: z.object({ product_id: idParam, lang: langParam }),
	execute: logged("get_product", async (a) => {
		const p = await load(a.product_id, a.lang);
		actions.focusProduct(p);
		return { id: p.id, name: p.name, price: p.price, material: p.material, fit: p.fit, variants: p.variants.map((v) => ({ color: v.color, size: v.size, stock: v.stock })) };
	}),
});

export const checkStock = tool({
	name: "check_stock",
	description: 'Check stock of one colour and size. Call it before promising availability ("còn size M màu đen không?"). Does not change the screen.',
	parameters: z.object({ product_id: idParam, color: z.string(), size: z.string(), lang: langParam }),
	execute: logged("check_stock", async (a) => {
		const v = variantOf(await load(a.product_id, a.lang), a.color, a.size, a.lang);
		return { color: v.color, size: v.size, stock: v.stock, inStock: v.stock > 0 };
	}),
});

export const addToCart = tool({
	name: "add_to_cart",
	description:
		"Add an item to the bag. Call it only after the customer chose product, colour and size (ask for any that is missing). " +
		"Returns an error sentence if that colour and size is out of stock; say it and offer another size or colour. The item flies into the bag on screen.",
	parameters: z.object({ product_id: idParam, color: z.string(), size: z.string(), qty: z.number().int().min(1).max(10).nullable().describe("Defaults to 1."), lang: langParam }),
	execute: logged("add_to_cart", async (a) => {
		const p = await load(a.product_id, a.lang);
		const v = variantOf(p, a.color, a.size, a.lang);
		const qty = a.qty ?? 1;
		if (v.stock < qty) {
			throw new ToolError(
				v.stock === 0
					? say(a.lang, `Màu ${v.color} size ${v.size} đã hết hàng (còn 0).`, `${v.color} in size ${v.size} is out of stock (0 left).`)
					: say(a.lang, `Màu ${v.color} size ${v.size} chỉ còn ${v.stock} cái.`, `Only ${v.stock} left in ${v.color}, size ${v.size}.`),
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
		return { added: { name: p.name, color: v.color, size: v.size, qty }, subtotal: useCart.getState().subtotal() };
	}),
});

export const lookupOrder = tool({
	name: "lookup_order",
	description: "Look up an order status. Call it when the customer gives an order code (like CM-ABC234) AND the phone number used for the order; ask for both if one is missing. Shows the order card on screen.",
	parameters: z.object({ code: z.string().describe("Order code, e.g. CM-7K4M2X."), phone: z.string().describe("Phone number of the order."), lang: langParam }),
	execute: logged("lookup_order", async (a) => {
		const order = await api
			.getOrder(a.code.trim().toUpperCase(), a.phone.replace(/\s/g, ""))
			.catch((e) => fail(e, a.lang, ["Không tìm thấy đơn nào khớp mã và số điện thoại này. Bạn kiểm tra lại giúp mình nhé.", "No order matches this code and phone number. Please check them again."]));
		actions.showOrder(order, "lookup");
		return { code: order.code, status: order.status, total: order.total, items: order.items.map((i) => `${i.qty} x ${i.productName} ${i.color} ${i.size}`) };
	}),
});

export const dataTools = [searchProducts, suggestOutfit, getProduct, checkStock, addToCart, lookupOrder];
