import type { Order, OrderInput, Outfit, ProductDetail, ProductQuery, ProductSummary } from "../../shared/contracts";

export class ApiRequestError extends Error {
	status: number;
	error: string;
	details?: unknown;
	constructor(status: number, error: string, details?: unknown) {
		super(`${status} ${error}`);
		this.status = status;
		this.error = error;
		this.details = details;
	}
}

const qs = (params: Record<string, unknown>) => {
	const p = new URLSearchParams();
	for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") p.set(k, String(v));
	return p.toString();
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
	const res = await fetch(path, init);
	const body = await res.json().catch(() => null);
	if (!res.ok) throw new ApiRequestError(res.status, body?.error ?? "UNKNOWN", body?.details);
	return body as T;
}

export type OutfitOptions = { color?: string; season?: string; occasion?: string; request?: string; requestRole?: string; keywords?: string[]; maxTotal?: number; styles?: string[]; keep?: { id: number; color: string }[] };

export const api = {
	listProducts: (q: ProductQuery) => request<{ items: ProductSummary[]; total: number }>(`/api/products?${qs(q)}`),
	getProduct: (slug: string) => request<ProductDetail>(`/api/products/${encodeURIComponent(slug)}`),
	getProductById: (id: number) => request<ProductDetail>(`/api/products/by-id/${id}`),
	listCategories: () => request<{ slug: string; name: string }[]>("/api/categories"),
	/** Up to 3 outfits around a product in `color` (the one selected on screen). `styles`: exactly 3 labels (voice); omitted, the server picks them. `maxTotal` is US cents. */
	getOutfit: (id: number, o: OutfitOptions = {}) =>
		request<Outfit>(`/api/products/${id}/outfit?${qs({ color: o.color, season: o.season, occasion: o.occasion, request: o.request, request_role: o.requestRole, keywords: o.keywords?.join(","), max_total: o.maxTotal, styles: o.styles?.join(","), keep: o.keep?.length ? o.keep.map((k) => `${k.id}:${k.color}`).join(",") : undefined })}`),
	createOrder: (input: OrderInput) =>
		request<{ code: string; total: number }>("/api/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }),
	getOrder: (code: string, phone: string) => request<Order>(`/api/orders/${encodeURIComponent(code)}?${qs({ phone })}`),
};
