import { Hono } from "hono";
import { OrderInput, type ApiError } from "../../shared/contracts";
import { createOrder, getOrder } from "../db/orders";
import type { Env } from "../env";

export const orders = new Hono<{ Bindings: Env }>();

orders.post("/", async (c) => {
	const parsed = OrderInput.safeParse(await c.req.json().catch(() => null));
	if (!parsed.success) return c.json<ApiError>({ error: "VALIDATION", details: parsed.error.issues }, 400);
	const r = await createOrder(c.env, parsed.data);
	if (r.ok) return c.json({ code: r.code, total: r.total }, 201);
	return c.json<ApiError>({ error: r.error, details: r.details }, r.error === "VALIDATION" ? 400 : 409);
});

// Strip spaces/dots/dashes, then +84 -> 0, so "+84 912-345-678" equals "0912345678".
const normPhone = (p: string) => p.replace(/[\s.-]/g, "").replace(/^\+84/, "0");

// Unknown code, wrong phone and missing phone share one 404 body so an order's existence does not leak.
orders.get("/:code", async (c) => {
	const phone = c.req.query("phone");
	const o = phone ? await getOrder(c.env, c.req.param("code").trim().toUpperCase()) : null;
	if (!o || normPhone(o.customer.phone) !== normPhone(phone!)) return c.json<ApiError>({ error: "NOT_FOUND" }, 404);
	return c.json(o);
});
