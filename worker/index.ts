import { Hono } from "hono";
import type { ApiError } from "../shared/contracts";
import type { Env } from "./env";
import { admin } from "./routes/admin";
import { brain } from "./routes/brain";
import { catalog } from "./routes/catalog";
import { orders } from "./routes/orders";
import { voice } from "./routes/voice";

const app = new Hono<{ Bindings: Env }>();

app.get("/api/health", (c) => c.json({ ok: true }));

app.route("/api", catalog);
app.route("/api/orders", orders);
app.route("/api/admin", admin);
app.route("/api", voice);
app.route("/api", brain);

app.notFound((c) => c.json<ApiError>({ error: "NOT_FOUND" }, 404));

app.onError((err, c) => {
	console.error(err);
	return c.json<ApiError>({ error: "INTERNAL" }, 500);
});

export default app;
