import { Hono } from "hono";
import { OrderInput, type ApiError } from "../../shared/contracts";
import { createOrder } from "../db/orders";
import type { Env } from "../env";

export const orders = new Hono<{ Bindings: Env }>();

orders.post("/", async (c) => {
	const parsed = OrderInput.safeParse(await c.req.json().catch(() => null));
	if (!parsed.success) return c.json<ApiError>({ error: "VALIDATION", details: parsed.error.issues }, 400);
	const r = await createOrder(c.env, parsed.data);
	if (r.ok) return c.json({ code: r.code, total: r.total }, 201);
	return c.json<ApiError>({ error: r.error, details: r.details }, r.error === "VALIDATION" ? 400 : 409);
});
