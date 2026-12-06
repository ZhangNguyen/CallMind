import type { Order, OrderInput, Outfit, ProductDetail, ProductQuery, ProductSummary } from "../../shared/contracts";
import { useLang } from "../i18n";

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

const lang = () => useLang.getState().lang;

export const api = {
	listProducts: (q: ProductQuery) => request<{ items: ProductSummary[]; total: number }>(`/api/products?${qs({ ...q, lang: lang() })}`),
	getProduct: (slug: string) => request<ProductDetail>(`/api/products/${encodeURIComponent(slug)}?${qs({ lang: lang() })}`),
	getProductById: (id: number) => request<ProductDetail>(`/api/products/by-id/${id}?${qs({ lang: lang() })}`),
	listCategories: () => request<{ slug: string; name: string }[]>(`/api/categories?${qs({ lang: lang() })}`),
	/** Up to 3 outfits around a product in `color` (the one selected on screen). `styles`: exactly 3 labels (voice); omitted, the server picks them. */
	getOutfit: (id: number, o: { color?: string; occasion?: string; maxTotal?: number; styles?: string[] } = {}) =>
		request<Outfit>(`/api/products/${id}/outfit?${qs({ color: o.color, occasion: o.occasion, max_total: o.maxTotal, styles: o.styles?.join(","), lang: lang() })}`),
	createOrder: (input: OrderInput) =>
		request<{ code: string; total: number }>("/api/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }),
	getOrder: (code: string, phone: string) => request<Order>(`/api/orders/${encodeURIComponent(code)}?${qs({ phone })}`),
};
