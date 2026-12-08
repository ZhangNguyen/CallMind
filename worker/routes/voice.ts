// Routes are declared as `/voice/...` (mounted at `/api`).
import { Hono } from "hono";
import type { ApiError } from "../../shared/contracts";
import type { Env } from "../env";
import { mintClientSecret } from "../lib/openai";

export const voice = new Hono<{ Bindings: Env }>();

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
