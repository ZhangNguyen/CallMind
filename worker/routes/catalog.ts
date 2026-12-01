import { Hono } from "hono";
import { ProductQuery, type ApiError } from "../../shared/contracts";
import { listProducts } from "../db/catalog";
import type { Env } from "../env";

export const catalog = new Hono<{ Bindings: Env }>();

catalog.get("/products", async (c) => {
	const parsed = ProductQuery.safeParse(c.req.query());
	if (!parsed.success) return c.json<ApiError>({ error: "VALIDATION", details: parsed.error.issues }, 400);
	return c.json(await listProducts(c.env.DB, parsed.data));
});
