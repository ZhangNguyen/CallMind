// Mounted at `/api`: the voice session's text "brain" (spec §7.12), a thin proxy to the OpenAI Responses API.
import { Hono } from "hono";
import type { ApiError } from "../../shared/contracts";
import type { Env } from "../env";

export const brain = new Hono<{ Bindings: Env }>();

const MAX_BODY = 64_000;

brain.post("/brain", async (c) => {
	// Own bucket: one brain turn per user turn, far more than voice sessions.
	if (!(await c.env.BRAIN_LIMITER.limit({ key: "brain" })).success) return c.json<ApiError>({ error: "RATE_LIMITED" }, 429);
	const raw = await c.req.text();
	if (raw.length > MAX_BODY) return c.json<ApiError>({ error: "TOO_LARGE" }, 413);
	let json: unknown = null;
	try {
		json = JSON.parse(raw);
	} catch {}
	if (!json || typeof json !== "object" || Array.isArray(json)) return c.json<ApiError>({ error: "VALIDATION" }, 400);
	let r: Response | null = null;
	try {
		r = await fetch("https://api.openai.com/v1/responses", {
			method: "POST",
			headers: { authorization: `Bearer ${c.env.OPENAI_API_KEY}`, "content-type": "application/json" },
			body: JSON.stringify({ ...json, model: c.env.BRAIN_MODEL, store: false, stream: true, max_output_tokens: 600 }),
		});
	} catch (e) {
		console.error("brain upstream failure", e instanceof Error ? e.message : "unknown");
	}
	if (!r?.ok || !r.body) {
		if (r) console.error("brain upstream status", r.status);
		return c.json<ApiError>({ error: "UPSTREAM" }, 502);
	}
	return new Response(r.body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
});
