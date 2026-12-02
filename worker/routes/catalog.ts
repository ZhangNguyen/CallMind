import { Hono, type Context, type MiddlewareHandler } from "hono";
import { ProductQuery, type ApiError } from "../../shared/contracts";
import { getProduct, listCategories, listProducts } from "../db/catalog";
import type { Env } from "../env";

export const catalog = new Hono<{ Bindings: Env }>();

catalog.get("/products", async (c) => {
	const parsed = ProductQuery.safeParse(c.req.query());
	if (!parsed.success) return c.json<ApiError>({ error: "VALIDATION", details: parsed.error.issues }, 400);
	return c.json(await listProducts(c.env.DB, parsed.data));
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
