import { z } from "zod";
import { normPhone, PHONE_RE } from "./rules";

const Gender = z.enum(["men", "women", "unisex"]);

export const ProductSummary = z.object({
	id: z.number(),
	slug: z.string(),
	name: z.string(),
	category: z.string(),
	gender: Gender,
	price: z.number(), // US cents
	image: z.string(),
	colors: z.array(z.object({ name: z.string(), hex: z.string(), image: z.string() })),
	sizes: z.array(z.string()),
	inStock: z.boolean(),
});
export type ProductSummary = z.infer<typeof ProductSummary>;

export const Variant = z.object({
	id: z.number(),
	color: z.string(),
	colorHex: z.string(),
	size: z.string(),
	sku: z.string(),
	stock: z.number(),
});
export type Variant = z.infer<typeof Variant>;

export const ProductDetail = ProductSummary.extend({
	description: z.string(),
	material: z.string(),
	fit: z.string(),
	occasions: z.array(z.string()),
	seasons: z.array(z.string()),
	formality: z.number().int().min(1).max(3),
	pattern: z.enum(["plain", "pattern"]),
	images: z.array(z.object({ url: z.string(), color: z.string().nullable() })),
	variants: z.array(Variant),
});
export type ProductDetail = z.infer<typeof ProductDetail>;

export const Outfit = z.object({
	base: ProductSummary,
	color: z.string(), // the base colour the outfits were built for
	styles: z.array(z.string()), // the 3 styles asked for (voice) or picked by step 0 (UI tap), best first
	combos: z
		.array(
			z.object({
				items: z.array(z.object({ product: ProductSummary, color: z.string(), role: z.enum(["top", "bottom", "dress", "outer", "other"]) })),
				total: z.number(), // base price + every item in this combo (US cents)
				style: z.string(), // style label of the chain that built it
				reason: z.string(), // the style label, or "Matching set"
			}),
		)
		.max(3),
});
export type Outfit = z.infer<typeof Outfit>;

// Query-string values arrive as strings, hence z.coerce.
export const ProductQuery = z.object({
	q: z.string().optional(),
	category: z.string().optional(),
	gender: Gender.optional(),
	color: z.string().optional(),
	size: z.string().optional(),
	min_price: z.coerce.number().optional(), // US cents
	max_price: z.coerce.number().optional(), // US cents
	occasion: z.string().optional(),
	season: z.string().optional(),
	style: z.enum(["casual", "smart", "formal"]).optional(), // formality 1 | 2 | 3
	exclude_colors: z.string().optional(), // comma-separated colour names
	include_sold_out: z.enum(["0", "1"]).optional(), // "1": also list products with no stock at all (default hides them)
	lang: z.enum(["en"]).optional(), // accepted for old clients; English is the only language (anything else is a 400)
	sort: z.enum(["newest", "price_asc", "price_desc"]).optional(),
	page: z.coerce.number().int().min(1).default(1),
	limit: z.coerce.number().int().min(1).max(48).default(24),
});
export type ProductQuery = z.infer<typeof ProductQuery>;

const Customer = z.object({
	name: z.string().min(2).max(80),
	phone: z.string().transform(normPhone).pipe(z.string().regex(PHONE_RE)), // stored normalised, so lookup compares like with like
	address: z.string().min(10).max(300),
});

const Channel = z.enum(["web", "voice"]);

// Items carry no price: the server recomputes everything from the DB (extra keys are stripped).
export const OrderInput = z.object({
	customer: Customer,
	note: z.string().max(500).optional(),
	items: z.array(z.object({ variantId: z.number(), qty: z.number().int().min(1).max(10) })).min(1).max(20),
	channel: Channel,
	callId: z.uuid().optional(),
});
export type OrderInput = z.infer<typeof OrderInput>;

export const OrderStatus = z.enum(["pending", "confirmed", "shipping", "delivered", "cancelled"]);
export type OrderStatus = z.infer<typeof OrderStatus>;

export const NEXT_STATUSES: Record<OrderStatus, OrderStatus[]> = {
	pending: ["confirmed", "cancelled"],
	confirmed: ["shipping", "cancelled"],
	shipping: ["delivered", "cancelled"],
	delivered: [],
	cancelled: [],
};

export const Order = z.object({
	code: z.string(),
	status: OrderStatus,
	customer: Customer,
	note: z.string().nullable(),
	items: z.array(
		z.object({
			variantId: z.number(),
			productName: z.string(),
			color: z.string(),
			size: z.string(),
			unitPrice: z.number(), // US cents
			qty: z.number(),
		}),
	),
	subtotal: z.number(), // US cents
	shippingFee: z.number(),
	total: z.number(),
	channel: Channel,
	callId: z.string().nullable(),
	createdAt: z.string(),
});
export type Order = z.infer<typeof Order>;

export const TranscriptEntry = z.object({ role: z.enum(["user", "assistant"]), text: z.string(), at: z.number() });
export type TranscriptEntry = z.infer<typeof TranscriptEntry>;

export const ToolLogEntry = z.object({
	name: z.string(),
	args: z.unknown().optional(),
	result: z.unknown().optional(),
	ok: z.boolean(),
	ms: z.number(),
	at: z.number(),
});
export type ToolLogEntry = z.infer<typeof ToolLogEntry>;

export const CallEndInput = z.object({
	transcript: z.array(TranscriptEntry).max(500),
	toolLog: z.array(ToolLogEntry).max(300),
	orderCode: z.string().optional(),
});
export type CallEndInput = z.infer<typeof CallEndInput>;

// Admin product write payloads (Task 19). Unknown keys are stripped; copy fields default to empty so a draft can be saved.
const Copy = (max: number) => z.string().max(max).default("");
const TagList = z.array(z.string().min(1).max(40)).max(6).default([]);

export const AdminImage = z.object({ url: z.string().regex(/^\/[\w./-]+$/).max(200), color: z.string().max(60).nullable().default(null) });

export const AdminVariantInput = z.object({
	color: z.string().min(1).max(60),
	colorEn: Copy(60),
	colorHex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
	size: z.string().min(1).max(10),
	sku: z.string().regex(/^[\w.-]{1,80}$/),
	stock: z.number().int().min(0).max(100_000),
});
export const AdminVariants = z
	.array(AdminVariantInput)
	.max(80)
	.refine((v) => new Set(v.map((x) => x.sku)).size === v.length, "duplicate sku");
export type AdminVariantInput = z.infer<typeof AdminVariantInput>;

export const AdminProductInput = z.object({
	name: z.string().min(1).max(120),
	nameEn: Copy(120),
	description: Copy(2000),
	descriptionEn: Copy(2000),
	material: Copy(300),
	materialEn: Copy(300),
	fit: Copy(300),
	fitEn: Copy(300),
	category: z.string().min(1), // categories.slug
	gender: Gender,
	price: z.number().int().min(0).max(1_000_000_000), // US cents
	occasions: z.array(z.enum(["di-lam", "di-choi", "du-tiec", "the-thao", "o-nha"])).default([]),
	seasons: z.array(z.enum(["mua-he", "mua-dong", "quanh-nam"])).default([]),
	role: z.enum(["top", "bottom", "dress", "outer", "other"]),
	formality: z.number().int().min(1).max(3),
	pattern: z.enum(["plain", "pattern"]),
	tags: z.object({ vi: TagList, en: TagList }).default({ vi: [], en: [] }),
	images: z.array(AdminImage).max(30).optional(), // on update: replaces the product's images when present
});
export type AdminProductInput = z.infer<typeof AdminProductInput>;
export const AdminProductCreate = AdminProductInput.extend({ variants: AdminVariants.default([]) });
export const AdminProductUpdate = AdminProductInput.extend({ isActive: z.boolean().optional() });

// Shape of every JSON error body the API returns.
export type ApiError = { error: string; details?: unknown };
