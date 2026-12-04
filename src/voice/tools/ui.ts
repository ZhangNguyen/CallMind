import { tool } from "@openai/agents/realtime";
import { z } from "zod";
import { resolveColor } from "../../../shared/colors";
import { OrderInput } from "../../../shared/contracts";
import { shippingFee } from "../../../shared/rules";
import { bagSignature, useCart } from "../../cart/store";
import type { Lang } from "../../i18n";
import { api, ApiRequestError } from "../../lib/api";
import { actions } from "../../shop/stage/actions";
import { availableVerbs, runControl, VERBS, type Verb } from "../../shop/stage/controls";
import { shownCards, useStage, type CheckoutCard } from "../../shop/stage/store";
import { onScreenNow } from "../screen";
import { useVoice } from "../store";
import { logged, ToolError } from "../toolLog";
import { colorEnOf, colorLabel, excludeOf, load, opt, same, say, unknownColor, variantOf } from "./data";

type Field = "name" | "phone" | "address";
const FIELD_VI: Record<Field, string> = { name: "tên", phone: "số điện thoại", address: "địa chỉ" };
const FIELD_EN: Record<Field, string> = { name: "name", phone: "phone number", address: "address" };

/** Customer fields that fail the same validation the server applies (OrderInput). */
function badFields(c: Pick<CheckoutCard, Field>): Field[] {
	const r = OrderInput.shape.customer.safeParse({ name: c.name.trim(), phone: c.phone.replace(/\s/g, ""), address: c.address.trim() });
	return r.success ? [] : [...new Set(r.error.issues.map((i) => i.path[0] as Field))];
}

const listFields = (fields: Field[], lang: Lang | null | undefined) => fields.map((f) => say(lang, FIELD_VI[f], FIELD_EN[f])).join(", ");

/** The bag as plain data for the AI (and for the read-back): lines are numbered from 1, no ids. */
const bag = () => ({
	lines: useCart.getState().lines.map((l, i) => ({ line: i + 1, name: l.name, color: l.color, size: l.size, qty: l.qty, unitPrice: l.unitPrice })),
	subtotal: useCart.getState().subtotal(),
});

export { bagSignature };

/** The exact sentence place_order refuses with when the bag changed after prepare_checkout (the tap path matches it with isBagChangedError). */
const BAG_CHANGED = {
	vi: "Giỏ hàng vừa thay đổi, cần đọc lại đơn trước khi đặt. Gọi lại prepare_checkout và đọc lại đơn cho khách.",
	en: "The bag just changed, so the order must be read back again before placing it. Call prepare_checkout again and read the order to the customer.",
};
export const isBagChangedError = (e: unknown) => e === BAG_CHANGED.vi || e === BAG_CHANGED.en;

let endCall: (() => void) | null = null;
/** Task 27 injects the hang-up here when a call starts and clears it when it ends. */
export const setEndCall = (fn: (() => void) | null) => {
	endCall = fn;
};

export const highlightProduct = tool({
	name: "highlight_product",
	description: 'Point at one card on screen by the number printed on it ("number 5" = 5), without opening it. To open a card, use open_item. Returns an error sentence if there is no such position; say it.',
	parameters: z.object({ position: z.number().int().describe("Number printed on the card on screen.") }),
	execute: logged("highlight_product", async (a) => {
		if (!actions.highlight(a.position)) {
			const cards = shownCards(useStage.getState());
			const [first, last] = [cards[0]?.position, cards[cards.length - 1]?.position];
			throw new ToolError(
				!cards.length
					? say(undefined, "Trên màn hình chưa có sản phẩm nào để chỉ.", "There are no products on screen to point at.")
					: say(undefined, `Không có số ${a.position} trên màn hình. Các thẻ đang hiện được đánh số từ ${first} đến ${last}.`, `There is no number ${a.position} on screen. The cards shown are numbered ${first} to ${last}.`),
			);
		}
		return { highlighted: a.position };
	}),
});

/** Shows a product in a colour: the focused product, a card on screen, or a freshly loaded product. Used by change_color. */
export async function setProductColor(productId: number, color: string, lang: Lang | null | undefined) {
	const { focus, results, view } = useStage.getState();
	// Exact match in code, on the Vietnamese or the English name; never a near one.
	const pick = (said: string, names: string[]) => {
		const c = resolveColor(said, names);
		if (!c) throw unknownColor(said, names);
		return c;
	};
	if (focus?.product.id === productId) {
		const c = pick(color, focus.product.colors.map((x) => x.name));
		const r = actions.setColor(c);
		if (r !== true) throw unknownColor(color, r);
		return { color: c, ...colorEnOf(c) };
	}
	const card = view === "results" ? results?.items.find((p) => p.id === productId) : undefined;
	if (card && results) {
		const c = card.colors.find((x) => x.name === pick(color, card.colors.map((y) => y.name)))!;
		useStage.setState({ results: { ...results, images: { ...results.images, [card.id]: c.image } } });
		return { color: c.name, ...colorEnOf(c.name) };
	}
	const p = await load(productId, lang);
	const c = p.colors.find((x) => x.name === pick(color, p.colors.map((y) => y.name)))!;
	actions.focusProduct(p, c.name);
	return { color: c.name, ...colorEnOf(c.name) };
}

export const showMore = tool({
	name: "show_more",
	description: 'Replace the 3 cards on screen with the next 3 of the last search ("show me more", "next"). Returns an error sentence if there are no more or the grid already shows everything.',
	parameters: z.object({}),
	execute: logged("show_more", async (a) => {
		if (!actions.showMore()) {
			const { view, results } = useStage.getState();
			if (view !== "results") throw new ToolError(say(undefined, "Không có danh sách nào trên màn hình để xem thêm.", "There is no list on screen to show more of."));
			throw new ToolError(say(undefined, results?.grid ? "Đã hiện tất cả rồi." : "Đã hết sản phẩm để xem thêm. Thử đổi điều kiện tìm nhé.", results?.grid ? "Everything is already shown." : "That is everything for this search. Try changing the filters."));
		}
		return onScreenNow();
	}),
});

export const updateCartItem = tool({
	name: "update_cart_item",
	description:
		"Change a bag line: its quantity (qty 0 removes it) and/or swap it to another size or colour of the same product (qty is kept; it merges into an identical line if there is one). " +
		'"Change the shirt in my bag to size L" is size "L" and qty null. Give only what changes; null = unchanged. Returns the bag, or an error sentence (no such line, or what sizes and colours exist and have stock).',
	parameters: z.object({
		line: z.number().int().describe("Bag line number from SCREEN NOW, from 1."),
		qty: z.number().int().min(0).max(10).nullable(),
		size: z.string().nullable().describe("New size, as the customer said it."),
		color: z.string().nullable().describe("New colour, as the customer said it."),
	}),
	execute: logged("update_cart_item", async (a) => {
		const target = useCart.getState().lines[a.line - 1];
		if (!target) throw new ToolError(say(undefined, "Không có dòng này trong giỏ.", "There is no such line in the bag."));
		if (a.qty === 0) {
			useCart.getState().setQty(target.variantId, 0);
			return bag();
		}
		if (a.size || a.color) {
			const p = await load(target.productId, undefined);
			let color = target.color;
			if (a.color) {
				const names = [...new Set(p.variants.map((v) => v.color))];
				const named = resolveColor(a.color, names);
				if (!named) throw unknownColor(a.color, names);
				color = named;
			}
			const v = variantOf(p, color, a.size ?? target.size, undefined);
			const lines = useCart.getState().lines;
			const into = lines.find((l) => l.variantId === v.id && l !== target);
			const qty = Math.min(10, (a.qty ?? target.qty) + (into?.qty ?? 0));
			if (v.stock < qty) {
				const sizes = p.variants.filter((x) => same(x.color, v.color) && x.stock > 0).map((x) => x.size).join(", ");
				throw new ToolError(
					say(
						undefined,
						`Màu ${v.color} size ${v.size} ${v.stock === 0 ? "đã hết hàng" : `chỉ còn ${v.stock} cái`}.${sizes ? ` Các size còn hàng: ${sizes}.` : ""}`,
						`${colorLabel(v.color)} in size ${v.size} ${v.stock === 0 ? "is out of stock" : `has only ${v.stock} left`}.${sizes ? ` In stock sizes: ${sizes}.` : ""}`,
					),
				);
			}
			useCart.getState().swapVariant(target.variantId, { ...target, variantId: v.id, color: v.color, colorHex: v.colorHex, size: v.size, image: p.colors.find((c) => same(c.name, v.color))?.image ?? target.image });
			if (a.qty !== null && a.qty !== target.qty) useCart.getState().setQty(v.id, qty);
			return bag();
		}
		if (a.qty === null) throw new ToolError(say(undefined, "Cần số lượng, size hoặc màu mới.", "Give a new quantity, size or colour."));
		useCart.getState().setQty(target.variantId, a.qty);
		return bag();
	}),
});

export const viewCart = tool({
	name: "view_cart",
	description: "Open the bag on screen and return its lines and subtotal (integer VND). Call it when the customer asks what is in the bag.",
	parameters: z.object({}),
	execute: logged("view_cart", async () => {
		useCart.getState().setOpen(true);
		return bag();
	}),
});

/** The sentences the AI reads aloud, in this fixed order: items, total, name, phone, address, confirm. */
function readBackSentences(card: Pick<CheckoutCard, Field>, lang: Lang | null | undefined): string[] {
	const { lines, subtotal } = bag();
	const fee = shippingFee(subtotal);
	const items = lines.map((l) => say(lang, `${l.qty} ${l.name} màu ${l.color} size ${l.size}`, `${l.qty} x ${l.name}, ${colorLabel(l.color)}, size ${l.size}`)).join("; ");
	const field = (v: string, vi: string, en: string) => (v.trim() ? say(lang, `${vi}: ${v.trim()}.`, `${en}: ${v.trim()}.`) : say(lang, `${vi}: chưa có.`, `${en}: not given yet.`));
	return [
		say(lang, `Đơn của bạn gồm: ${items}.`, `Your order: ${items}.`),
		say(
			lang,
			`Tổng cộng ${subtotal + fee} đồng, ${fee === 0 ? "miễn phí vận chuyển" : `đã gồm phí vận chuyển ${fee} đồng`}, thanh toán khi nhận hàng.`,
			`Total ${subtotal + fee} dong, ${fee === 0 ? "free shipping" : `including ${fee} dong shipping`}, pay on delivery.`,
		),
		field(card.name, "Tên người nhận", "Recipient name"),
		field(card.phone, "Số điện thoại", "Phone number"),
		field(card.address, "Địa chỉ giao hàng", "Delivery address"),
		say(lang, "Bạn xác nhận đặt đơn này chứ?", "Do you confirm this order?"),
	];
}

export const prepareCheckout = tool({
	name: "prepare_checkout",
	description:
		"Open the order confirmation card on screen, filled with what the customer said so far. Call it once you have name, phone and address (call it again to refresh after an edit). " +
		"Returns missing (fields still to ask) and readBack: read these sentences aloud IN ORDER, then wait for an explicit yes before place_order.",
	parameters: z.object({ customer_name: z.string().nullable(), phone: z.string().nullable(), address: z.string().nullable() }),
	execute: logged("prepare_checkout", async (a) => {
		if (!useCart.getState().lines.length) throw new ToolError(say(undefined, "Giỏ hàng đang trống, thêm sản phẩm trước đã.", "The bag is empty, add something first."));
		// Fields the customer typed into the card stay unless the AI was given a new value.
		const old = useStage.getState().checkoutCard;
		const card = { name: opt(a.customer_name)?.trim() ?? old.name, phone: opt(a.phone)?.replace(/\s/g, "") ?? old.phone, address: opt(a.address)?.trim() ?? old.address };
		const readBack = readBackSentences(card, undefined);
		actions.openCheckout({ ...card, readBack, reading: null, bagSig: bagSignature() });
		return { missing: badFields(card), readBack };
	}),
});

export const placeOrder = tool({
	name: "place_order",
	description: "Place the order. Only after prepare_checkout, the read-back, and an explicit yes from the customer. Refuses (error sentence) if the card is closed, the bag changed since prepare_checkout, a field is invalid or the bag is empty.",
	parameters: z.object({}),
	execute: logged("place_order", async (a) => {
		const { checkoutCard: card } = useStage.getState();
		const { lines } = useCart.getState();
		if (!card.open) throw new ToolError(say(undefined, "Chưa mở phiếu xác nhận. Gọi prepare_checkout và đọc lại đơn cho khách trước.", "The confirmation card is not open. Call prepare_checkout and read the order back first."));
		if (card.bagSig !== bagSignature()) throw new ToolError(say(undefined, BAG_CHANGED.vi, BAG_CHANGED.en));
		const bad = badFields(card);
		if (bad.length) throw new ToolError(say(undefined, `Còn thiếu hoặc sai: ${listFields(bad, undefined)}. Hỏi lại khách.`, `Missing or invalid: ${listFields(bad, undefined)}. Ask the customer again.`));
		if (!lines.length) throw new ToolError(say(undefined, "Giỏ hàng đang trống.", "The bag is empty."));
		const customer = { name: card.name.trim(), phone: card.phone.replace(/\s/g, ""), address: card.address.trim() };
		const callId = useVoice.getState().callId ?? undefined;
		let code: string;
		let total: number;
		try {
			({ code, total } = await api.createOrder({ customer, items: lines.map((l) => ({ variantId: l.variantId, qty: l.qty })), channel: "voice", callId }));
		} catch (e) {
			if (e instanceof ApiRequestError && e.error === "OUT_OF_STOCK") {
				const name = lines.find((l) => l.variantId === (e.details as { variantId?: number } | undefined)?.variantId)?.name;
				throw new ToolError(say(undefined, `${name ?? "Một món"} không còn đủ hàng. Nói với khách và đề nghị đổi size hoặc màu.`, `${name ?? "One item"} is not available in that quantity. Tell the customer and offer another size or colour.`));
			}
			throw new ToolError(say(undefined, "Chưa đặt được đơn, bạn thử lại giúp mình nhé.", "The order could not be placed, please try again."));
		}
		// The order exists now: never let it be placed twice.
		useCart.getState().clear();
		useVoice.setState({ lastOrderCode: code });
		try {
			sessionStorage.setItem("cm_phone", customer.phone);
		} catch {}
		try {
			actions.showOrder(await api.getOrder(code, customer.phone), "success");
		} catch {
			// placed but the detail did not load: the AI can still give the code
		}
		return { code, total };
	}),
});

export const refineResults = tool({
	name: "refine_results",
	description: "Answers questions about ALL loaded results — cheapest, most expensive, how many under/over a price, only a colour/size — by sorting or filtering them onto the screen. Call it before answering such a question whenever more > 0. No new search; give at least one filter or sort. Money is integer VND. Returns total, the cards now on screen and more.",
	parameters: z.object({
		min_price: z.number().int().nullable(),
		max_price: z.number().int().nullable(),
		color: z.string().nullable(),
		size: z.string().nullable(),
		gender: z.enum(["men", "women", "unisex"]).nullable(),
		sort: z.enum(["price_asc", "price_desc"]).nullable().describe("Cheapest first / most expensive first."),
		exclude_colors: z.array(z.string()).nullable().describe('Colours the customer does not want ("not white"): drops items that only come in them. null = none.'),
	}),
	execute: logged("refine_results", async (a) => {
		const results = useStage.getState().results;
		if (!results?.items.length) throw new ToolError(say(undefined, "Chưa có kết quả tìm kiếm nào. Hãy tìm trước.", "There are no search results yet. Search first."));
		const asked = opt(a.color);
		let color: string | undefined;
		if (asked) {
			const names = [...new Set(results.items.flatMap((p) => p.colors.map((c) => c.name)))];
			color = resolveColor(asked, names) ?? undefined;
			if (!color) throw unknownColor(asked, names, true);
		}
		const size = opt(a.size);
		const min = opt(a.min_price);
		const max = opt(a.max_price);
		const gender = opt(a.gender);
		const sort = opt(a.sort);
		const loadedColors = [...new Set(results.items.flatMap((p) => p.colors.map((c) => c.name)))];
		const excluded = excludeOf(a.exclude_colors, (s) => resolveColor(s, loadedColors))?.split(",");
		if (min === undefined && max === undefined && !color && !size && !gender && !sort && !excluded) throw new ToolError(say(undefined, "Cần ít nhất một điều kiện lọc hoặc cách sắp xếp.", "Give at least one filter or a sort order."));
		const found = results.items.filter(
			(p) =>
				(min === undefined || p.price >= min) &&
				(max === undefined || p.price <= max) &&
				(!color || p.colors.some((c) => same(c.name, color))) &&
				(!size || p.sizes.some((s) => same(s, size))) &&
				(!gender || p.gender === gender) &&
				(!excluded || p.colors.some((c) => !excluded.some((x) => same(x, c.name)))),
		);
		if (!found.length) throw new ToolError(say(undefined, "Trong các kết quả đang có không món nào khớp. Thử nới điều kiện hoặc tìm mới.", "None of the loaded results match. Loosen the filters or search again."));
		const shown = sort ? [...found].sort((x, y) => (sort === "price_asc" ? x.price - y.price : y.price - x.price)) : found;
		const search = excluded ? { ...results.search, exclude_colors: [...new Set([...(results.search?.exclude_colors?.split(",") ?? []), ...excluded])].join(",") } : results.search;
		actions.showResults(shown, { color: color ?? results.search?.color, word: color ?? useStage.getState().word, search });
		return { total: shown.length, ...onScreenNow() };
	}),
});

const VERB_WORDS: Record<Verb, [string, string]> = {
	close: ["đóng", "close"],
	close_bag: ["đóng giỏ", "close the bag"],
	prev: ["về trang trước", "previous page"],
	grid: ["xem tất cả dạng lưới", "see all as a grid"],
};

export const screenTool = tool({
	name: "screen",
	description: "Operate the screen: close what is open (the bag, the order card, an open item), close the bag only, previous page of results, or show all loaded results as a grid. Returns an error sentence saying what is possible now when the action does not apply.",
	parameters: z.object({ action: z.enum(VERBS) }),
	execute: logged("screen", async (a) => {
		if (!runControl(a.action)) {
			const can = availableVerbs().map((v) => say(undefined, ...VERB_WORDS[v]));
			if (useStage.getState().history.length) can.push(say(undefined, "quay lại màn trước", "go back to the previous screen"));
			throw new ToolError(
				can.length
					? say(undefined, `Việc đó không làm được lúc này. Bạn có thể: ${can.join(", ")}.`, `That is not possible right now. You can: ${can.join(", ")}.`)
					: say(undefined, "Không có gì để làm trên màn hình lúc này.", "There is nothing to do on the screen right now."),
			);
		}
		return { done: a.action, view: useStage.getState().view, ...onScreenNow() };
	}),
});

export const endCallTool = tool({
	name: "end_call",
	description: 'End the call (hangs up). Only when the customer clearly says goodbye or asks to stop ("bye", "that is all"); never on a greeting like "hello".',
	parameters: z.object({}),
	execute: logged("end_call", async () => {
		endCall?.();
		return { ended: true };
	}),
});
