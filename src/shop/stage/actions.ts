import type { Order, Outfit, ProductDetail, ProductSummary } from "../../../shared/contracts";
import { normalizeVi } from "../../../shared/rules";
import { translate } from "../../i18n";
import { emptyCheckoutCard, initialStage, useStage, type CheckoutCard, type Reading } from "./store";

const set = useStage.setState;
const get = useStage.getState;
const PAGE = 3;
const sameName = (a: string, b: string) => normalizeVi(a) === normalizeVi(b);

/** Number of cards on screen that `highlight(n)` can point at. */
function visibleCount() {
	const { view, results, outfit } = get();
	if (view === "results" && results) return Math.min(PAGE, results.items.length - results.page * PAGE);
	return view === "outfit" && outfit ? outfit.items.length : 0;
}

export const actions = {
	showResults(items: ProductSummary[], opts: { color?: string; word: string }) {
		const kept = items.slice(0, 6);
		const images = Object.fromEntries(
			kept.map((p) => [p.id, (opts.color ? p.colors.find((c) => sameName(c.name, opts.color!))?.image : undefined) ?? p.image]),
		);
		set({ view: "results", results: { items: kept, page: 0, images }, highlighted: null, focus: null, word: opts.word.slice(0, 24), bloomAt: Date.now() });
	},

	showMore(): boolean {
		const { results } = get();
		if (!results || results.page === 1 || results.items.length <= PAGE) return false;
		set({ results: { ...results, page: 1 }, highlighted: null });
		return true;
	},

	highlight(n: number): boolean {
		if (!Number.isInteger(n) || n < 1 || n > visibleCount()) return false;
		set({ highlighted: n });
		return true;
	},

	focusProduct(product: ProductDetail, color?: string, askedSize?: string) {
		const c = product.colors.find((x) => color && sameName(x.name, color))?.name ?? product.colors[0]?.name ?? "";
		set({ view: "focus", focus: { product, color: c, askedSize }, highlighted: null, word: askedSize ? translate("word.size", { size: askedSize }) : c, bloomAt: Date.now() });
	},

	/** True when applied, else the colour names this product comes in. */
	setColor(name: string): string[] | true {
		const { focus } = get();
		if (!focus) return [];
		const found = focus.product.colors.find((c) => sameName(c.name, name));
		if (!found) return focus.product.colors.map((c) => c.name);
		set({ focus: { ...focus, color: found.name }, word: translate("word.color", { color: found.name }) });
		return true;
	},

	showOutfit(outfit: Outfit, occasion?: string) {
		set({ view: "outfit", outfit, highlighted: null, word: occasion || translate("word.outfit"), bloomAt: Date.now() });
	},

	openCheckout(partial: Partial<CheckoutCard>) {
		set({ view: "checkout", checkoutCard: { ...get().checkoutCard, ...partial, open: true }, word: translate("word.checkout") });
	},

	updateCheckout(partial: Partial<CheckoutCard>) {
		set({ checkoutCard: { ...get().checkoutCard, ...partial } });
	},

	setReading(reading: Reading | null) {
		set({ checkoutCard: { ...get().checkoutCard, reading } });
	},

	showOrder(order: Order, view: "success" | "lookup") {
		set({ view, order, checkoutCard: emptyCheckoutCard, word: view === "success" ? translate("word.success") : translate("word.lookup", { code: order.code }), bloomAt: Date.now() });
	},

	// callLive belongs to the voice session, not the stage content.
	resetStage() {
		set({ ...initialStage, callLive: get().callLive });
	},
};
