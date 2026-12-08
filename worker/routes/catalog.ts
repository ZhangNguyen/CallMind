import { Hono, type Context, type MiddlewareHandler } from "hono";
import { ProductQuery, type ApiError } from "../../shared/contracts";
import { getProduct, listCategories, listProducts } from "../db/catalog";
import { ROLES, SEASONS, suggestOutfitGraph } from "../db/outfit";
import type { Ctx } from "../lib/jev";
import { STYLE_UNION } from "../../shared/styles";
import type { Env } from "../env";

export const catalog = new Hono<{ Bindings: Env }>();

catalog.get("/products", async (c) => {
	const parsed = ProductQuery.safeParse(c.req.query());
	if (!parsed.success) return c.json<ApiError>({ error: "VALIDATION", details: parsed.error.issues }, 400);
	return c.json(await listProducts(c.env, parsed.data));
});

// Same lang rule as /products: `lang` is accepted for old clients, but only en; anything else is a 400.
const validLang: MiddlewareHandler = async (c, next) => {
	const r = ProductQuery.shape.lang.safeParse(c.req.query("lang"));
	if (!r.success) return c.json<ApiError>({ error: "VALIDATION", details: r.error.issues }, 400);
	await next();
};
catalog.use("/categories", validLang);
catalog.use("/products/by-id/:id", validLang);
catalog.use("/products/:slug", validLang);
catalog.use("/products/:id/outfit", validLang);

catalog.get("/categories", async (c) => c.json(await listCategories(c.env.DB)));

const notFound = (c: Context) => c.json<ApiError>({ error: "NOT_FOUND" }, 404);

catalog.get("/products/by-id/:id", async (c) => {
	const id = c.req.param("id");
	const p = /^\d+$/.test(id) ? await getProduct(c.env.DB, "id", Number(id)) : null;
	return p ? c.json(p) : notFound(c);
});

catalog.get("/products/:slug", async (c) => {
	const p = await getProduct(c.env.DB, "slug", c.req.param("slug"));
	return p ? c.json(p) : notFound(c);
});

const bad = (c: Context, path: string, message: string) => c.json<ApiError>({ error: "VALIDATION", details: [{ path: [path], message }] }, 400);

catalog.get("/products/:id/outfit", async (c) => {
	const id = c.req.param("id");
	const { color, season, occasion, request, request_role, keywords, max_total, styles, keep } = c.req.query();
	if (season !== undefined && season !== "" && !SEASONS.includes(season)) return bad(c, "season", `one of ${SEASONS.join(", ")}`);
	if (occasion !== undefined && occasion.length > 40) return bad(c, "occasion", "at most 40 characters");
	if (request !== undefined && request.length > 80) return bad(c, "request", "at most 80 characters");
	if (request_role !== undefined && request_role !== "" && !ROLES.includes(request_role)) return bad(c, "request_role", `one of ${ROLES.join(", ")}`);
	const kw = (keywords ?? "").split(",").map((k) => k.trim().toLowerCase().slice(0, 40)).filter(Boolean);
	if (kw.length > 12) return bad(c, "keywords", "at most 12 comma-separated words");
	if (max_total !== undefined && !/^[1-9]\d{0,11}$/.test(max_total)) return bad(c, "max_total", "positive integer (US cents)");
	const given = styles === undefined ? undefined : styles.split(",").map((s) => s.trim());
	if (given && (given.length !== 3 || new Set(given).size !== 3 || given.some((s) => !STYLE_UNION.includes(s)))) return bad(c, "styles", `exactly 3 of ${STYLE_UNION.join(", ")}`);
	const kept = keep ? keep.split(",").map((k) => k.trim()) : [];
	const pins = kept.map((k) => ({ id: k.slice(0, Math.max(k.indexOf(":"), 0)), colour: k.slice(k.indexOf(":") + 1).trim() }));
	if (pins.length > 2 || pins.some((k) => !/^\d+$/.test(k.id) || !k.colour || k.colour.length > 30)) return bad(c, "keep", "at most 2 entries, each id:Colour");
	const ctx: Ctx = { season: season || null, occasion: occasion || null, budget: max_total ? Number(max_total) : null, request: request || null, request_role: request_role || null, keywords: [...new Set(kw)] };
	const r = /^\d+$/.test(id) ? await suggestOutfitGraph(c.env, Number(id), color, ctx, given, new URL(c.req.url).origin, pins.map((k) => ({ id: Number(k.id), colour: k.colour }))) : null;
	if (!r) return notFound(c);
	if ("invalid" in r) return bad(c, "color", `one of ${r.invalid.join(", ")}`);
	if ("invalidStyles" in r) return bad(c, "styles", `exactly 3 of ${r.invalidStyles.join(", ")}`);
	if ("invalidKeep" in r) return bad(c, "keep", r.invalidKeep);
	if ("limited" in r) return c.json<ApiError>({ error: "RATE_LIMITED" }, 429);
	if ("failed" in r) return c.json<ApiError>({ error: r.failed, details: typeof r.status === "number" ? `upstream ${r.status}` : r.reason ? `${r.status}: ${r.reason}` : r.status }, 502);
	return c.json(r);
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
