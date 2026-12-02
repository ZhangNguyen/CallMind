import { create } from "zustand";

export interface CartLine {
	variantId: number;
	productId: number;
	slug: string;
	name: string;
	color: string;
	colorHex: string;
	size: string;
	unitPrice: number;
	qty: number;
	image: string;
}

const KEY = "cm_cart";
const MAX_QTY = 10;

// Storage can throw (private mode, blocked site data); the cart then just isn't remembered.
function stored(): CartLine[] {
	try {
		const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
		return Array.isArray(v) ? v : [];
	} catch {
		return [];
	}
}

interface CartState {
	lines: CartLine[];
	open: boolean;
	lastAddedAt: number;
	lastAdded: CartLine | null;
	add: (line: CartLine) => void;
	setQty: (variantId: number, qty: number) => void;
	clear: () => void;
	subtotal: () => number;
	setOpen: (open: boolean) => void;
}

export const useCart = create<CartState>((set, get) => ({
	lines: stored(),
	open: false,
	lastAddedAt: 0,
	lastAdded: null,
	add: (line) =>
		set((s) => {
			const found = s.lines.find((l) => l.variantId === line.variantId);
			const lines = found
				? s.lines.map((l) => (l === found ? { ...l, qty: Math.min(MAX_QTY, l.qty + line.qty) } : l))
				: [...s.lines, { ...line, qty: Math.min(MAX_QTY, line.qty) }];
			return { lines, lastAdded: line, lastAddedAt: Date.now() };
		}),
	setQty: (variantId, qty) =>
		set((s) => ({
			lines: qty <= 0 ? s.lines.filter((l) => l.variantId !== variantId) : s.lines.map((l) => (l.variantId === variantId ? { ...l, qty: Math.min(MAX_QTY, qty) } : l)),
		})),
	clear: () => set({ lines: [] }),
	subtotal: () => get().lines.reduce((sum, l) => sum + l.unitPrice * l.qty, 0),
	setOpen: (open) => set({ open }),
}));

useCart.subscribe((s, prev) => {
	if (s.lines === prev.lines) return;
	try {
		localStorage.setItem(KEY, JSON.stringify(s.lines));
	} catch {}
});
