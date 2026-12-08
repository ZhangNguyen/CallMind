import type { Order, Outfit, ProductDetail, ProductSummary } from "../../../shared/contracts";
import { normalizeVi } from "../../../shared/rules";
import { translate } from "../../i18n";
import { emptyCheckoutCard, HISTORY_MAX, initialStage, PAGE, shownCards, useStage, type CheckoutCard, type Reading, type SearchParams, type StageState } from "./store";

const get = useStage.getState;
/** useStage.setState, except that leaving the checkout view by any path also closes the confirmation card (place_order needs it open). */
function set(patch: Partial<StageState>) {
	const cur = get();
	if (cur.view === "checkout" && patch.view && patch.view !== "checkout") {
		useStage.setState({ ...patch, checkoutCard: { ...(patch.checkoutCard ?? cur.checkoutCard), open: false } });
		return;
	}
	useStage.setState(patch);
}
const sameName = (a: string, b: string) => normalizeVi(a) === normalizeVi(b);

/** The history with the current screen pushed (newest last, max 10); welcome, checkout (its card closes when left), success and lookup are not screens to return to. */
function pushed() {
	const { view, results, focus, outfit, highlighted, word, history } = get();
	// an outfit still loading (or failed) is not a screen to return to either
	return view === "welcome" || view === "checkout" || view === "success" || view === "lookup" || (view === "outfit" && !outfit) ? history : [...history, { view, results, focus, outfit, highlighted, word }].slice(-HISTORY_MAX);
}

/** The grid shows at most this many of the loaded items (numbers stay the same as in the loaded list). */
const GRID_MAX = 12;

export const actions = {
	showResults(items: ProductSummary[], opts: { color?: string; word: string; grid?: boolean; search?: SearchParams }) {
		const images = Object.fromEntries(
			items.map((p) => [p.id, (opts.color ? p.colors.find((c) => sameName(c.name, opts.color!))?.image : undefined) ?? p.image]),
		);
		set({ history: pushed(), view: "results", results: { items, page: 0, images, ...(opts.grid && { grid: true }), ...(opts.search && { search: opts.search }) }, highlighted: null, focus: null, word: opts.word.slice(0, 24), bloomAt: Date.now() });
	},

	showMore(): boolean {
		const { results } = get();
		if (get().view !== "results" || !results || results.grid || (results.page + 1) * PAGE >= results.items.length) return false;
		set({ history: pushed(), results: { ...results, page: results.page + 1 }, highlighted: null });
		return true;
	},

	/** One page back in the results (no history entry: it is the same screen). */
	prevPage(): boolean {
		const { view, results } = get();
		if (view !== "results" || !results || results.grid || results.page <= 0) return false;
		set({ results: { ...results, page: results.page - 1 }, highlighted: null });
		return true;
	},

	/** The loaded results as a numbered grid (first 12, same numbers as in the loaded list). */
	showGrid(): boolean {
		const { view, results } = get();
		if (view !== "results" || !results || results.grid || results.items.length <= PAGE) return false;
		set({ history: pushed(), results: { ...results, items: results.items.slice(0, GRID_MAX), page: 0, grid: true }, highlighted: null, bloomAt: Date.now() });
		return true;
	},

	highlight(n: number): boolean {
		if (!shownCards(get()).some((c) => c.position === n)) return false;
		set({ highlighted: n });
		return true;
	},

	focusProduct(product: ProductDetail, color?: string, askedSize?: string) {
		const c = product.colors.find((x) => color && sameName(x.name, color))?.name ?? product.colors[0]?.name ?? "";
		set({ history: pushed(), view: "focus", focus: { product, color: c, askedSize }, highlighted: null, word: askedSize ? translate("word.size", { size: askedSize }) : c, bloomAt: Date.now() });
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
		set({ history: pushed(), combo: null, view: "outfit", outfit, outfitLoad: null, highlighted: null, word: occasion || translate("word.outfit"), bloomAt: Date.now() });
	},

	/** The outfit view while the 3 outfits are built for `base` in `color` (a few seconds cold). */
	outfitLoading(base: ProductSummary, color: string) {
		set({ history: pushed(), combo: null, view: "outfit", outfit: null, outfitLoad: { base, color, error: null }, highlighted: null, word: translate("word.outfit"), bloomAt: Date.now() });
	},

	/** The build failed (502 JEV_FAILED / STYLE_FAILED, network, or no outfit): show the error, no outfits. */
	outfitFailed(error: string): boolean {
		const { view, outfitLoad } = get();
		if (view !== "outfit" || !outfitLoad) return false;
		set({ outfitLoad: { ...outfitLoad, error } });
		return true;
	},

	/** Return to the last screen, or the last one of that kind. False (history untouched) when there is none. */
	back(to?: "results" | "outfit" | "focus"): boolean {
		const { history } = get();
		const i = to ? history.findLastIndex((h) => h.view === to) : history.length - 1;
		if (i < 0) return false;
		set({ ...history[i], combo: null, outfitLoad: null, history: history.slice(0, i), bloomAt: Date.now() });
		return true;
	},

	showCombo(n: number): boolean {
		const { view, outfit } = get();
		if (view !== "outfit" || !outfit?.combos[n - 1]) return false;
		set({ combo: n });
		return true;
	},

	openCheckout(partial: Partial<CheckoutCard>) {
		// prepare_checkout runs again on edits: only the first call leaves a screen behind
		set({ ...(get().view !== "checkout" && { history: pushed() }), view: "checkout", checkoutCard: { ...get().checkoutCard, ...partial, open: true }, word: translate("word.checkout") });
	},

	/** Close the confirmation card (or the order screens) and go back; with no history, to the results if any, else the welcome screen. */
	closeCheckout(): boolean {
		if (!["checkout", "success", "lookup"].includes(get().view)) return false;
		if (actions.back()) return true;
		set({ view: get().results ? "results" : "welcome", bloomAt: Date.now() });
		return true;
	},

	updateCheckout(partial: Partial<CheckoutCard>) {
		set({ checkoutCard: { ...get().checkoutCard, ...partial } });
	},

	setReading(reading: Reading | null) {
		set({ checkoutCard: { ...get().checkoutCard, reading } });
	},

	showOrder(order: Order, view: "success" | "lookup") {
		set({ history: pushed(), view, order, checkoutCard: emptyCheckoutCard, word: view === "success" ? translate("word.success") : translate("word.lookup", { code: order.code }), bloomAt: Date.now() });
	},

	// callLive belongs to the voice session, not the stage content.
	resetStage() {
		set({ ...initialStage, callLive: get().callLive });
	},
};
