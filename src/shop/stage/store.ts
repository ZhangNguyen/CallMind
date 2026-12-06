import { create } from "zustand";
import type { Order, Outfit, ProductDetail, ProductSummary } from "../../../shared/contracts";

export type View = "welcome" | "results" | "focus" | "outfit" | "checkout" | "success" | "lookup";
export type Reading = "items" | "total" | "name" | "phone" | "address" | "confirm" | "all";

export interface CheckoutCard {
	open: boolean;
	name: string;
	phone: string;
	address: string;
	readBack: string[];
	reading: Reading | null;
	/** The bag signature at the last prepare_checkout; place_order refuses when the bag no longer matches. */
	bagSig: string;
}

/** What a screen change can return to. */
export interface Snapshot {
	view: View;
	results: StageState["results"];
	focus: StageState["focus"];
	outfit: Outfit | null;
	highlighted: number | null;
	word: string;
}

export const HISTORY_MAX = 10;

/** The search a results screen came from (travels with history snapshots so refine/more can reuse it). */
export type SearchParams = {
	query?: string;
	category?: string;
	gender?: "men" | "women";
	color?: string;
	size?: string;
	min_price?: number;
	max_price?: number;
	occasion?: string;
	season?: string;
	style?: "casual" | "smart" | "formal";
	/** Comma-separated shop colour names the results must not be limited to (vi or en, as the API takes them). */
	exclude_colors?: string;
	sort?: "price_asc" | "price_desc";
};

export interface StageState {
	view: View;
	results: { items: ProductSummary[]; page: number; images: Record<number, string>; grid?: boolean; search?: SearchParams } | null;
	highlighted: number | null;
	focus: { product: ProductDetail; color: string; askedSize?: string } | null;
	outfit: Outfit | null;
	/** An outfit being built (no outfit yet) or that failed: the outfit view shows the wait, or the error with Retry. */
	outfitLoad: { base: ProductSummary; color: string; error: string | null } | null;
	/** The combo (1-based) the stylist is talking about in the outfit view. */
	combo: number | null;
	history: Snapshot[];
	checkoutCard: CheckoutCard;
	order: Order | null;
	word: string;
	bloomAt: number;
	callLive: boolean;
}

export const PAGE = 3;

export type ShownCard = { position: number; product: ProductSummary; combo?: number };

/** The cards on screen with the numbers printed on them: results page n = items n*3+1.., grid = 1..N, outfit = base 1 then the combo items in order. */
export function shownCards(s: Pick<StageState, "view" | "results" | "outfit">): ShownCard[] {
	if (s.view === "outfit") {
		if (!s.outfit) return [];
		const items = s.outfit.combos.flatMap((c, i) => c.items.map((x) => ({ product: x.product, combo: i + 1 })));
		return [{ product: s.outfit.base }, ...items].map((c, i) => ({ ...c, position: i + 1 }));
	}
	const r = s.results;
	if (!r) return [];
	const from = r.grid ? 0 : r.page * PAGE;
	return r.items.slice(from, r.grid ? undefined : from + PAGE).map((product, i) => ({ position: from + i + 1, product }));
}

export const emptyCheckoutCard: CheckoutCard = { open: false, name: "", phone: "", address: "", readBack: [], reading: null, bagSig: "" };

export const initialStage: StageState = {
	view: "welcome",
	results: null,
	highlighted: null,
	focus: null,
	outfit: null,
	outfitLoad: null,
	combo: null,
	history: [],
	checkoutCard: emptyCheckoutCard,
	order: null,
	word: "",
	bloomAt: 0,
	callLive: false,
};

export const useStage = create<StageState>(() => initialStage);
