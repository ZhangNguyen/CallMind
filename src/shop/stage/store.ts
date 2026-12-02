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
}

export interface StageState {
	view: View;
	results: { items: ProductSummary[]; page: number; images: Record<number, string> } | null;
	highlighted: number | null;
	focus: { product: ProductDetail; color: string; askedSize?: string } | null;
	outfit: Outfit | null;
	checkoutCard: CheckoutCard;
	order: Order | null;
	word: string;
	bloomAt: number;
	callLive: boolean;
}

export const emptyCheckoutCard: CheckoutCard = { open: false, name: "", phone: "", address: "", readBack: [], reading: null };

export const initialStage: StageState = {
	view: "welcome",
	results: null,
	highlighted: null,
	focus: null,
	outfit: null,
	checkoutCard: emptyCheckoutCard,
	order: null,
	word: "",
	bloomAt: 0,
	callLive: false,
};

export const useStage = create<StageState>(() => initialStage);
