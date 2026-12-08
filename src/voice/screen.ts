import { FREE_SHIPPING_THRESHOLD, shippingFee } from "../../shared/rules";
import { useCart } from "../cart/store";
import { availableVerbs } from "../shop/stage/controls";
import { shownCards, useStage, type SearchParams } from "../shop/stage/store";
import { dollars, ToolError } from "./toolLog";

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
	cards: cardsOnScreen().map(({ position, combo, product: p }) => ({ position, ...(combo && { combo }), ...(useStage.getState().view === "outfit" && { kind: p.category }), name: p.name, price: dollars(p.price) })),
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
export const noPosition = (position: number) => {
	const n = lastPosition();
	return new ToolError(
		n === 0
			? "There are no products on screen."
			: `There is no number ${position}. The cards are numbered 1 to ${n}.`,
	);
};

/** The product id a tool argument means: null = the item that is open, n = the card printed n. The id never goes through the model. */
export function itemAt(position: number | null): number {
	if (position === null) {
		const id = useStage.getState().focus?.product.id;
		if (id === undefined) throw new ToolError("No item is open. Open a card first, or give its number.");
		return id;
	}
	const card = cardAt(position);
	if (!card) throw noPosition(position);
	return card.id;
}

/** The search filters as the voice reads them: prices in dollars (the stage keeps US cents). */
const searchForVoice = (s: SearchParams | undefined) =>
	s && { ...s, ...(s.min_price !== undefined && { min_price: dollars(s.min_price) }), ...(s.max_price !== undefined && { max_price: dollars(s.max_price) }) };

/** What the customer sees right now, compact and without ids: the JSON of the SCREEN NOW system item (session.ts). Money is dollars. */
export function screenSummary(): string {
	const st = useStage.getState();
	const { view, focus, history, results, outfit, checkoutCard } = st;
	const { lines, subtotal } = useCart.getState();
	const cards = cardsOnScreen();
	return JSON.stringify({
		view,
		bagOpen: useCart.getState().open,
		can: availableVerbs(),
		back: [...history].reverse().map((h) => h.view),
		cards: cards.map(({ position, combo, product: p }) => ({ position, ...(combo && { combo }), name: p.name, price: dollars(p.price), colors: p.colors.map((c) => c.name), sizes: p.sizes })),
		more: moreCount(),
		...(moreCount() > 0 && { partial: true }),
		search: searchForVoice(results?.search) ?? null,
		open: focus ? { name: focus.product.name, price: dollars(focus.product.price), shownColor: focus.color, colors: focus.product.colors.map((c) => c.name), sizes: focus.product.sizes } : null,
		// the 3 outfits as shown: card numbers are in `cards` (base 1, then the combo items in order)
		outfit: outfit ? { color: outfit.color, styles: outfit.styles, combos: outfit.combos.map((c, i) => ({ combo: i + 1, style: c.style, reason: c.reason, total: dollars(c.total) })) } : null,
		bag: { lines: lines.map((l, i) => ({ line: i + 1, name: l.name, color: l.color, size: l.size, qty: l.qty })), subtotal: dollars(subtotal()), shipping: dollars(shippingFee(subtotal())), free_ship_gap: dollars(Math.max(0, FREE_SHIPPING_THRESHOLD - subtotal())) },
		checkout: checkoutCard.open ? { open: true } : undefined,
	});
}
