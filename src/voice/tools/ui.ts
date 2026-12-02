import { tool } from "@openai/agents/realtime";
import { z } from "zod";
import { OrderInput } from "../../../shared/contracts";
import { shippingFee } from "../../../shared/rules";
import { useCart } from "../../cart/store";
import type { Lang } from "../../i18n";
import { api, ApiRequestError } from "../../lib/api";
import { actions, visibleCount } from "../../shop/stage/actions";
import { useStage, type CheckoutCard } from "../../shop/stage/store";
import { useVoice } from "../store";
import { logged, ToolError } from "../toolLog";
import { idParam, langParam, load, opt, same, say } from "./data";

type Field = "name" | "phone" | "address";
const FIELD_VI: Record<Field, string> = { name: "tên", phone: "số điện thoại", address: "địa chỉ" };
const FIELD_EN: Record<Field, string> = { name: "name", phone: "phone number", address: "address" };

/** Customer fields that fail the same validation the server applies (OrderInput). */
function badFields(c: Pick<CheckoutCard, Field>): Field[] {
	const r = OrderInput.shape.customer.safeParse({ name: c.name.trim(), phone: c.phone.replace(/\s/g, ""), address: c.address.trim() });
	return r.success ? [] : [...new Set(r.error.issues.map((i) => i.path[0] as Field))];
}

const listFields = (fields: Field[], lang: Lang | null | undefined) => fields.map((f) => say(lang, FIELD_VI[f], FIELD_EN[f])).join(", ");

/** The bag as plain data for the AI (and for the read-back). */
const bag = () => ({
	lines: useCart.getState().lines.map((l) => ({ productId: l.productId, name: l.name, color: l.color, size: l.size, qty: l.qty, unitPrice: l.unitPrice })),
	subtotal: useCart.getState().subtotal(),
});

let endCall: (() => void) | null = null;
/** Task 27 injects the hang-up here when a call starts and clears it when it ends. */
export const setEndCall = (fn: (() => void) | null) => {
	endCall = fn;
};

export const highlightProduct = tool({
	name: "highlight_product",
	description: 'Point at one card on screen by its position, 1-based ("cái thứ hai" = 2). Call it when the customer refers to a card by number. Returns an error sentence if there is no such position; say it.',
	parameters: z.object({ position: z.number().int().describe("1-based position of the card on screen."), lang: langParam }),
	execute: logged("highlight_product", async (a) => {
		if (!actions.highlight(a.position)) {
			const n = visibleCount();
			throw new ToolError(
				n === 0
					? say(a.lang, "Trên màn hình chưa có sản phẩm nào để chỉ.", "There are no products on screen to point at.")
					: say(a.lang, `Không có vị trí ${a.position}. Trên màn hình đang có ${n} sản phẩm, đánh số từ 1 đến ${n}.`, `There is no position ${a.position}. ${n} products are on screen, numbered 1 to ${n}.`),
			);
		}
		return { highlighted: a.position };
	}),
});

export const showColor = tool({
	name: "show_color",
	description: "Show a product in another colour: swaps the photo of its card, or of the product in focus. Returns the available colours if this product does not come in that colour.",
	parameters: z.object({ product_id: idParam, color: z.string().describe('Colour name as the customer said it, e.g. "đen".'), lang: langParam }),
	execute: logged("show_color", async (a) => {
		const { focus, results, view } = useStage.getState();
		const unknown = (names: string[]) =>
			new ToolError(say(a.lang, `Sản phẩm này không có màu ${a.color}. Các màu có: ${names.join(", ")}.`, `This product does not come in ${a.color}. Available colours: ${names.join(", ")}.`));
		if (focus?.product.id === a.product_id) {
			const r = actions.setColor(a.color);
			if (r !== true) throw unknown(r);
			return { color: a.color };
		}
		const card = view === "results" ? results?.items.find((p) => p.id === a.product_id) : undefined;
		if (card && results) {
			const c = card.colors.find((x) => same(x.name, a.color));
			if (!c) throw unknown(card.colors.map((x) => x.name));
			useStage.setState({ results: { ...results, images: { ...results.images, [card.id]: c.image } } });
			return { color: c.name };
		}
		const p = await load(a.product_id, a.lang);
		const c = p.colors.find((x) => same(x.name, a.color));
		if (!c) throw unknown(p.colors.map((x) => x.name));
		actions.focusProduct(p, c.name);
		return { color: c.name };
	}),
});

export const showMore = tool({
	name: "show_more",
	description: 'Replace the 3 cards on screen with the next 3 of the last search. Call it when the customer says "xem thêm" / "show me more". Returns an error sentence if there are no more.',
	parameters: z.object({ lang: langParam }),
	execute: logged("show_more", async (a) => {
		if (!actions.showMore()) throw new ToolError(say(a.lang, "Đã hết sản phẩm để xem thêm. Thử đổi điều kiện tìm nhé.", "That is everything for this search. Try changing the filters."));
		return { onScreen: visibleCount() };
	}),
});

export const updateCartItem = tool({
	name: "update_cart_item",
	description: "Change the quantity of an item already in the bag; qty 0 removes it. Returns the bag, or an error sentence if that item is not in the bag.",
	parameters: z.object({ product_id: idParam, color: z.string(), size: z.string(), qty: z.number().int().min(0).max(10), lang: langParam }),
	execute: logged("update_cart_item", async (a) => {
		const line = useCart.getState().lines.find((l) => l.productId === a.product_id && same(l.color, a.color) && same(l.size, a.size));
		if (!line) throw new ToolError(say(a.lang, "Món này không có trong giỏ.", "That item is not in the bag."));
		useCart.getState().setQty(line.variantId, a.qty);
		return bag();
	}),
});

export const viewCart = tool({
	name: "view_cart",
	description: "Open the bag on screen and return its lines and subtotal (integer VND). Call it when the customer asks what is in the bag.",
	parameters: z.object({ lang: langParam }),
	execute: logged("view_cart", async () => {
		useCart.getState().setOpen(true);
		return bag();
	}),
});

/** The sentences the AI reads aloud, in this fixed order: items, total, name, phone, address, confirm. */
function readBackSentences(card: Pick<CheckoutCard, Field>, lang: Lang | null | undefined): string[] {
	const { lines, subtotal } = bag();
	const fee = shippingFee(subtotal);
	const items = lines.map((l) => say(lang, `${l.qty} ${l.name} màu ${l.color} size ${l.size}`, `${l.qty} x ${l.name}, ${l.color}, size ${l.size}`)).join("; ");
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
	parameters: z.object({ customer_name: z.string().nullable(), phone: z.string().nullable(), address: z.string().nullable(), lang: langParam }),
	execute: logged("prepare_checkout", async (a) => {
		if (!useCart.getState().lines.length) throw new ToolError(say(a.lang, "Giỏ hàng đang trống, thêm sản phẩm trước đã.", "The bag is empty, add something first."));
		// Fields the customer typed into the card stay unless the AI was given a new value.
		const old = useStage.getState().checkoutCard;
		const card = { name: opt(a.customer_name)?.trim() ?? old.name, phone: opt(a.phone)?.replace(/\s/g, "") ?? old.phone, address: opt(a.address)?.trim() ?? old.address };
		const readBack = readBackSentences(card, a.lang);
		actions.openCheckout({ ...card, readBack, reading: null });
		return { missing: badFields(card), readBack };
	}),
});

export const placeOrder = tool({
	name: "place_order",
	description: "Place the order. Only after prepare_checkout, the read-back, and an explicit yes from the customer. Refuses (error sentence) if the card is closed, a field is invalid or the bag is empty.",
	parameters: z.object({ lang: langParam }),
	execute: logged("place_order", async (a) => {
		const { checkoutCard: card } = useStage.getState();
		const { lines } = useCart.getState();
		if (!card.open) throw new ToolError(say(a.lang, "Chưa mở phiếu xác nhận. Gọi prepare_checkout và đọc lại đơn cho khách trước.", "The confirmation card is not open. Call prepare_checkout and read the order back first."));
		const bad = badFields(card);
		if (bad.length) throw new ToolError(say(a.lang, `Còn thiếu hoặc sai: ${listFields(bad, a.lang)}. Hỏi lại khách.`, `Missing or invalid: ${listFields(bad, a.lang)}. Ask the customer again.`));
		if (!lines.length) throw new ToolError(say(a.lang, "Giỏ hàng đang trống.", "The bag is empty."));
		const customer = { name: card.name.trim(), phone: card.phone.replace(/\s/g, ""), address: card.address.trim() };
		const callId = useVoice.getState().callId ?? undefined;
		let code: string;
		let total: number;
		try {
			({ code, total } = await api.createOrder({ customer, items: lines.map((l) => ({ variantId: l.variantId, qty: l.qty })), channel: "voice", callId }));
		} catch (e) {
			if (e instanceof ApiRequestError && e.error === "OUT_OF_STOCK") {
				const name = lines.find((l) => l.variantId === (e.details as { variantId?: number } | undefined)?.variantId)?.name;
				throw new ToolError(say(a.lang, `${name ?? "Một món"} không còn đủ hàng. Nói với khách và đề nghị đổi size hoặc màu.`, `${name ?? "One item"} is not available in that quantity. Tell the customer and offer another size or colour.`));
			}
			throw new ToolError(say(a.lang, "Chưa đặt được đơn, bạn thử lại giúp mình nhé.", "The order could not be placed, please try again."));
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

export const endCallTool = tool({
	name: "end_call",
	description: "End the call. Call it only when the customer wants to stop; say a short goodbye first.",
	parameters: z.object({}),
	execute: logged("end_call", async () => {
		endCall?.();
		return { ended: true };
	}),
});

export const uiTools = [highlightProduct, showColor, showMore, updateCartItem, viewCart, prepareCheckout, placeOrder, endCallTool];
