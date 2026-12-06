import { Hono, type Context, type MiddlewareHandler } from "hono";
import { ProductQuery, type ApiError } from "../../shared/contracts";
import { getProduct, listCategories, listProducts } from "../db/catalog";
import { isAlgo, OCCASIONS, suggestOutfit, type Algo } from "../db/outfit";
import type { Env } from "../env";

export const catalog = new Hono<{ Bindings: Env }>();

catalog.get("/products", async (c) => {
	const parsed = ProductQuery.safeParse(c.req.query());
	if (!parsed.success) return c.json<ApiError>({ error: "VALIDATION", details: parsed.error.issues }, 400);
	return c.json(await listProducts(c.env, parsed.data, new URL(c.req.url).origin));
});

const lang = (c: { req: { query(k: string): string | undefined } }) => (c.req.query("lang") === "en" ? "en" : "vi");

// Same lang rule as /products: anything but vi/en is a 400.
const validLang: MiddlewareHandler = async (c, next) => {
	const r = ProductQuery.shape.lang.safeParse(c.req.query("lang"));
	if (!r.success) return c.json<ApiError>({ error: "VALIDATION", details: r.error.issues }, 400);
	await next();
};
catalog.use("/categories", validLang);
catalog.use("/products/by-id/:id", validLang);
catalog.use("/products/:slug", validLang);
catalog.use("/products/:id/outfit", validLang);

catalog.get("/categories", async (c) => c.json(await listCategories(c.env.DB, lang(c))));

const notFound = (c: Context) => c.json<ApiError>({ error: "NOT_FOUND" }, 404);

catalog.get("/products/by-id/:id", async (c) => {
	const id = c.req.param("id");
	const p = /^\d+$/.test(id) ? await getProduct(c.env.DB, "id", Number(id), lang(c)) : null;
	return p ? c.json(p) : notFound(c);
});

catalog.get("/products/:slug", async (c) => {
	const p = await getProduct(c.env.DB, "slug", c.req.param("slug"), lang(c));
	return p ? c.json(p) : notFound(c);
});

catalog.get("/products/:id/outfit", async (c) => {
	const id = c.req.param("id");
	const { color, occasion } = c.req.query();
	if (occasion !== undefined && !OCCASIONS.includes(occasion)) return c.json<ApiError>({ error: "VALIDATION", details: [{ path: ["occasion"], message: `one of ${OCCASIONS.join(", ")}` }] }, 400);
	const { page } = c.req.query();
	if (page !== undefined && !/^[1-3]$/.test(page)) return c.json<ApiError>({ error: "VALIDATION", details: [{ path: ["page"], message: "integer 1..3" }] }, 400);
	const { max_total, outer } = c.req.query();
	if (max_total !== undefined && !/^[1-9]\d{0,11}$/.test(max_total)) return c.json<ApiError>({ error: "VALIDATION", details: [{ path: ["max_total"], message: "positive integer (VND)" }] }, 400);
	if (outer !== undefined && !/^[01]$/.test(outer)) return c.json<ApiError>({ error: "VALIDATION", details: [{ path: ["outer"], message: "0 or 1" }] }, 400);
	const { algo } = c.req.query();
	if (algo !== undefined && !isAlgo(algo)) return c.json<ApiError>({ error: "VALIDATION", details: [{ path: ["algo"], message: "v1 or v2" }] }, 400);
	const useAlgo: Algo = algo ?? (isAlgo(c.env.OUTFIT_ALGO) ? c.env.OUTFIT_ALGO : "v1"); // an unknown env value falls back to v1
	const r = /^\d+$/.test(id)
		? await suggestOutfit(c.env.DB, Number(id), { color, occasion, page: page ? Number(page) : undefined, lang: lang(c), maxTotal: max_total ? Number(max_total) : undefined, outer: outer === undefined ? undefined : outer === "1", algo: useAlgo })
		: null;
	if (!r) return notFound(c);
	return "invalid" in r ? c.json<ApiError>({ error: "VALIDATION", details: [{ path: ["color"], message: `one of ${r.invalid.join(", ")}` }] }, 400) : c.json(r);
});

catalog.get("/images/:key", async (c) => {
	const obj = await c.env.IMAGES.get(c.req.param("key"));
	if (!obj) return notFound(c);
	return new Response(obj.body, {
		headers: {
			"Content-Type": obj.httpMetadata?.contentType ?? "application/octet-stream",
			"Cache-Control": "public, max-age=31536000, immutable",
			"X-Content-Type-Options": "nosniff",
		},
	});
});
