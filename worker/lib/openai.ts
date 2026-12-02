import type { Env } from "../env";

const OPENAI = "https://api.openai.com/v1";
const SUMMARY_PROMPT =
	"Summarize this shop voice call in 3-5 short bullet lines (start each with '- '), in the same language the customer spoke: " +
	"the customer's need, the products discussed, and the outcome (include the order code if there is one). Plain text only.";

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

// Never throws: returns null on any failure.
export async function summarizeCall(env: Env, transcript: { role: string; text: string }[]): Promise<string | null> {
	try {
		if (!transcript.length) return null;
		const res = await fetch(`${OPENAI}/responses`, {
			method: "POST",
			headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				model: env.SUMMARY_MODEL,
				instructions: SUMMARY_PROMPT,
				input: transcript.map((t) => `${t.role}: ${t.text}`).join("\n").slice(0, 30_000),
				max_output_tokens: 600,
				store: false,
			}),
		});
		if (!res.ok) return null;
		const j = (await res.json()) as { output?: { type?: string; content?: { type?: string; text?: string }[] }[] };
		const text = (j.output ?? [])
			.filter((o) => o.type === "message")
			.flatMap((o) => o.content ?? [])
			.filter((p) => p.type === "output_text")
			.map((p) => p.text ?? "")
			.join("")
			.trim();
		return text || null;
	} catch {
		return null;
	}
}
