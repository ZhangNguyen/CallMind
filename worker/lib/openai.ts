import type { Env } from "../env";

const OPENAI = "https://api.openai.com/v1";
// Throws on any non-2xx; the message carries the status only, never the body (it could echo the key).
export async function mintClientSecret(env: Env): Promise<{ value: string; expiresAt: number }> {
	const res = await fetch(`${OPENAI}/realtime/client_secrets`, {
		method: "POST",
		headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
		body: JSON.stringify({
			expires_after: { anchor: "created_at", seconds: 60 },
			session: { type: "realtime", model: env.VOICE_MODEL },
		}),
	});
	if (!res.ok) throw new Error(`openai client_secrets ${res.status}`);
	const j = (await res.json()) as { value?: string; expires_at?: number };
	if (typeof j.value !== "string" || typeof j.expires_at !== "number") throw new Error("openai client_secrets bad shape");
	return { value: j.value, expiresAt: j.expires_at };
}
