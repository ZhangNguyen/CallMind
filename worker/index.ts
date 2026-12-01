import { Hono } from "hono";
import type { Env } from "./env";
import { admin } from "./routes/admin";
import { catalog } from "./routes/catalog";
import { orders } from "./routes/orders";
import { voice } from "./routes/voice";

// Shape of every JSON error body the API returns.
export type ApiError = { error: string; details?: unknown };

const app = new Hono<{ Bindings: Env }>();

app.get("/api/health", (c) => c.json({ ok: true }));

app.route("/api", catalog);
app.route("/api/orders", orders);
app.route("/api/admin", admin);
app.route("/api", voice);

app.notFound((c) => c.json<ApiError>({ error: "NOT_FOUND" }, 404));

app.onError((err, c) => {
	console.error(err);
	return c.json<ApiError>({ error: "INTERNAL" }, 500);
});

export default app;
