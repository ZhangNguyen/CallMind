// Routes are declared as `/voice/...` and `/calls/...` (mounted at `/api`).
import { Hono } from "hono";
import { CallEndInput, type ApiError } from "../../shared/contracts";
import type { Env } from "../env";
import { mintClientSecret, summarizeCall } from "../lib/openai";

export const voice = new Hono<{ Bindings: Env }>();

const MAX_BODY = 1_000_000;

voice.post("/voice/session", async (c) => {
	// One global bucket: the limiter is a cost guard for the OpenAI bill, not per-user fairness.
	if (!(await c.env.VOICE_LIMITER.limit({ key: "voice-session" })).success) return c.json<ApiError>({ error: "RATE_LIMITED" }, 429);
	let secret;
	try {
		secret = await mintClientSecret(c.env);
	} catch (e) {
		console.error("voice session upstream failure", e instanceof Error ? e.message : "unknown");
		return c.json<ApiError>({ error: "UPSTREAM" }, 502);
	}
	const callId = crypto.randomUUID();
	await c.env.DB.prepare("INSERT INTO calls (id) VALUES (?)").bind(callId).run();
	return c.json({ clientSecret: secret.value, expiresAt: secret.expiresAt, callId, model: c.env.VOICE_MODEL, voice: c.env.VOICE_NAME });
});

voice.post("/calls/:id/end", async (c) => {
	const id = c.req.param("id");
	// sendBeacon posts text/plain, so parse the raw text instead of using c.req.json().
	const raw = await c.req.text();
	if (raw.length > MAX_BODY) return c.json<ApiError>({ error: "TOO_LARGE" }, 413);
	let json: unknown = null;
	try {
		json = JSON.parse(raw);
	} catch {}
	const parsed = CallEndInput.safeParse(json);
	if (!parsed.success) return c.json<ApiError>({ error: "VALIDATION", details: parsed.error.issues }, 400);
	const { transcript, toolLog, orderCode } = parsed.data;

	// Atomic: only an open call can be ended, so a second request changes nothing.
	const r = await c.env.DB.prepare(
		"UPDATE calls SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), transcript = ?, tool_log = ?, order_code = ? WHERE id = ? AND ended_at IS NULL",
	)
		.bind(JSON.stringify(transcript), JSON.stringify(toolLog), orderCode ?? null, id)
		.run();
	if (!r.meta.changes) {
		const exists = await c.env.DB.prepare("SELECT 1 AS ok FROM calls WHERE id = ?").bind(id).first();
		return c.json<ApiError>({ error: exists ? "ALREADY_ENDED" : "NOT_FOUND" }, exists ? 409 : 404);
	}

	c.executionCtx.waitUntil(
		summarizeCall(c.env, transcript).then((s) => (s ? c.env.DB.prepare("UPDATE calls SET summary = ? WHERE id = ?").bind(s, id).run() : null)).catch(() => null),
	);
	return c.body(null, 204);
});
