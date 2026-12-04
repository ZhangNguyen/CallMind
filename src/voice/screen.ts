import { colorEn } from "../../shared/colors";
import { FREE_SHIPPING_THRESHOLD, shippingFee } from "../../shared/rules";
import { useCart } from "../cart/store";
import { useLang, type Lang } from "../i18n";
import { availableVerbs } from "../shop/stage/controls";
import { shownCards, useStage } from "../shop/stage/store";
import { say, ToolError } from "./toolLog";

/** The cards the customer can point at, with the numbers printed on them: outfit = base 1 then the combo items, else the current results page or grid (kept in the focus view, so "go back to number 3" works). */
export const cardsOnScreen = () => shownCards(useStage.getState());

/** Loaded results that are not on screen yet: those after the page shown (results view only; the grid shows everything). */
export function moreCount(): number {
	const { view, results } = useStage.getState();
	if (view !== "results" || !results || results.grid) return 0;
	const last = cardsOnScreen().at(-1)?.position ?? 0;
	return Math.max(0, results.items.length - last);
}

/** What the voice may know of the cards: only those on screen (numbers printed on them, no ids) and how many loaded results are not shown. */
export const onScreenNow = () => ({
	cards: cardsOnScreen().map(({ position, combo, product: p }) => ({ position, ...(combo && { combo }), name: p.name, price: p.price })),
	more: moreCount(),
});

/** The card labelled n. In the results views any loaded result counts, not only the page shown. */
export function cardAt(n: number) {
	const { view, results } = useStage.getState();
	return view === "outfit" ? cardsOnScreen().find((c) => c.position === n)?.product : results?.items[n - 1];
}

/** Highest number `cardAt` accepts (0 = nothing on screen). */
export const lastPosition = () => (useStage.getState().view === "outfit" ? cardsOnScreen().length : (useStage.getState().results?.items.length ?? 0));

/** The sentence for a card number that is not on screen. */
export const noPosition = (position: number, lang: Lang | null | undefined) => {
	const n = lastPosition();
	return new ToolError(
		n === 0
			? say(lang, "Trên màn hình chưa có sản phẩm nào.", "There are no products on screen.")
			: say(lang, `Không có số ${position}. Các thẻ được đánh số từ 1 đến ${n}.`, `There is no number ${position}. The cards are numbered 1 to ${n}.`),
	);
};

/** The product id a tool argument means: null = the item that is open, n = the card printed n. The id never goes through the model. */
export function itemAt(position: number | null, lang: Lang | null | undefined): number {
	if (position === null) {
		const id = useStage.getState().focus?.product.id;
		if (id === undefined) throw new ToolError(say(lang, "Chưa mở món nào. Mở một thẻ trước, hoặc nói số thẻ.", "No item is open. Open a card first, or give its number."));
		return id;
	}
	const card = cardAt(position);
	if (!card) throw noPosition(position, lang);
	return card.id;
}

/** `colorsEn` next to `colors` (always Vietnamese: the tools take either) when the reply language is English. */
export const colorsEnOf = (names: string[]) => (useLang.getState().lang === "en" ? { colorsEn: names.map(colorEn) } : {});

/** What the customer sees right now, compact and without ids: the JSON of the SCREEN NOW system item (session.ts). */
export function screenSummary(): string {
	const st = useStage.getState();
	const { view, focus, history, results, outfit, checkoutCard } = st;
	const { lines, subtotal } = useCart.getState();
	const cards = cardsOnScreen();
	return JSON.stringify({
		speak: useLang.getState().lang,
		view,
		bagOpen: useCart.getState().open,
		can: availableVerbs(),
		back: [...history].reverse().map((h) => h.view),
		cards: cards.map(({ position, combo, product: p }) => ({ position, ...(combo && { combo }), name: p.name, price: p.price, colors: p.colors.map((c) => c.name), ...colorsEnOf(p.colors.map((c) => c.name)), sizes: p.sizes })),
		more: moreCount(),
		...(moreCount() > 0 && { partial: true }),
		search: results?.search ?? null,
		open: focus ? { name: focus.product.name, price: focus.product.price, shownColor: focus.color, colors: focus.product.colors.map((c) => c.name), ...colorsEnOf(focus.product.colors.map((c) => c.name)), sizes: focus.product.sizes } : null,
		outfit: outfit ? { page: outfit.page, more: outfit.more } : null,
		bag: { lines: lines.map((l, i) => ({ line: i + 1, name: l.name, color: l.color, size: l.size, qty: l.qty })), subtotal: subtotal(), shipping: shippingFee(subtotal()), free_ship_gap: Math.max(0, FREE_SHIPPING_THRESHOLD - subtotal()) },
		checkout: checkoutCard.open ? { open: true } : undefined,
	});
}
