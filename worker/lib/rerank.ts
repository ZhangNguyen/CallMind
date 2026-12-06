import type { Env } from "../env";
import { jevKey, PARAMS, styleBody, type Ctx, type Item } from "./jev";

export type Candidate = { id: number; text: string; image?: string };
type ImagePart = { type: "image_url"; image_url: { url: string } };

const FALLBACK = 12;

/** An upstream call failed: `status` is the HTTP status, or "timeout" | "network" | "no_key" | ...; `reason` is a fixed short text from our own code. */
export class UpstreamError extends Error {
	status: number | string;
	reason: string;
	constructor(status: number | string, reason = "") {
		super(reason ? `${status}: ${reason}` : String(status));
		this.status = status;
		this.reason = reason;
	}
}

// One attempt, never a retry. An error carries only the status and a fixed reason of ours, never upstream text (it may echo a masked key).
async function send(url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal): Promise<Response> {
	let res: Response;
	try {
		res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal });
	} catch (e) {
		const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
		throw new UpstreamError(timedOut ? "timeout" : "network");
	}
	if (!res.ok) throw new UpstreamError(res.status);
	return res;
}

// VERIFY: Jev takes only base64 PNG/JPEG data URLs (256-1568 px per side). seed/jev_photos.py and bench/graph/images.py write a JPEG copy of
// each photo; R2 holds them under jev/g-<code>-<slug>.jpg (same R2 binding as /api/images). Dev and prod alike.
export async function photo(env: Env, key: string): Promise<ImagePart | null> {
	const obj = await env.IMAGES.get(key);
	if (!obj) return null;
	let bin = "";
	for (const b of new Uint8Array(await obj.arrayBuffer())) bin += String.fromCharCode(b);
	return { type: "image_url", image_url: { url: `data:image/jpeg;base64,${btoa(bin)}` } };
}

// VERIFY: request/response shape (noul question, answers.<id>.noul = P(yes), usage.cost; many candidates in one state object
// is our reading of the docs). A non-2xx -> BM25 fallback; fix here after the owner's real call.
async function ask(env: Env, query: string, cs: Candidate[], signal: AbortSignal) {
	const withPhotos = env.JEV_IMAGES === "1";
	const candidates: Record<string, unknown> = {};
	await Promise.all(
		cs.map(async (c) => {
			const p = withPhotos && c.image ? await photo(env, jevKey(c.image)) : null;
			candidates[`p${c.id}`] = p ? { details: c.text, photo: p } : { details: c.text };
		}),
	);
	const questions = Object.fromEntries(
		cs.map((c) => [`p${c.id}`, { type: "noul", instructions: `Does the product in state.candidates.p${c.id} (its details and photo) match what the shopper asked for in state.query?` }]),
	);
	const res = await fetch(PARAMS.jev.url, {
		method: "POST",
		headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
		body: JSON.stringify({ model: env.JEV_MODEL, state: { query, candidates }, questions }),
		signal,
	});
	if (!res.ok) throw new Error(`jev ${res.status}`);
	const json = (await res.json()) as { answers: Record<string, { noul?: number }>; usage?: { cost?: number } };
	return { p: (c: Candidate) => json.answers[`p${c.id}`]?.noul ?? 0, cost: json.usage?.cost };
}

/** Keeps the candidates Jev says match, best first. Any failure falls back to the BM25 order (top 12). */
export async function rerank<T extends Candidate>(env: Env, query: string, cs: T[]): Promise<{ items: T[]; path: "jev" | "bm25" }> {
	const t0 = Date.now();
	let path: "jev" | "bm25" = "bm25";
	let items = cs.slice(0, FALLBACK);
	let cost: number | undefined;
	const min = Number(env.JEV_MIN_SCORE);
	const timeout = Number(env.JEV_TIMEOUT_MS);
	if (env.OPENROUTER_API_KEY && cs.length && env.JEV_TIMEOUT_MS?.trim() && Number.isFinite(min) && Number.isFinite(timeout)) {
		try {
			const a = await ask(env, query, cs, AbortSignal.timeout(timeout));
			items = cs.filter((c) => a.p(c) >= min).sort((x, y) => a.p(y) - a.p(x));
			path = "jev";
			cost = a.cost;
		} catch (e) {
			console.warn(`rerank failed, using bm25: ${e instanceof Error ? e.message : e}`);
		}
	}
	console.log(`search path=${path} ms=${Date.now() - t0} cost=${cost ?? "-"}`);
	return { items, path };
}

/** One Jev `choice` question (core, layer): the probability of every option id of the body, and the cost. */
export async function decide(env: Env, body: { questions: { pick: { criteria: Record<string, string> } } }, signal: AbortSignal): Promise<{ probs: Record<string, number>; cost?: number }> {
	const key = env.OPENROUTER_API_KEY;
	if (!key) throw new UpstreamError("no_key", "OPENROUTER_API_KEY is not set");
	const res = await send(PARAMS.jev.url, { Authorization: `Bearer ${key}` }, body, signal);
	const json = (await res.json().catch(() => null)) as { answers?: { pick?: { probabilities?: Record<string, unknown> } }; usage?: { cost?: unknown } } | null;
	const p = json?.answers?.pick?.probabilities;
	const probs: Record<string, number> = {};
	for (const id of Object.keys(body.questions.pick.criteria)) {
		const v = p?.[id];
		if (typeof v !== "number" || !Number.isFinite(v)) throw new UpstreamError("malformed", "answer or option probability missing");
		probs[id] = v;
	}
	return { probs, cost: typeof json?.usage?.cost === "number" ? json.usage.cost : undefined };
}

const isPlaceholder = (k: string | undefined) => !k || k.startsWith("sk-replace");

// Responses API event stream -> the streamed text and the usage of response.completed; response.failed / error raise.
function sse(txt: string): { text: string; usage: unknown } {
	let text = "", usage: unknown;
	for (const block of txt.split(/\r?\n\r?\n/)) {
		const data = block.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
		let ev: { type?: string; delta?: string; response?: { usage?: unknown } };
		try {
			ev = data && data !== "[DONE]" ? JSON.parse(data) : {};
		} catch {
			continue;
		}
		if (ev.type === "response.output_text.delta") text += ev.delta ?? "";
		else if (ev.type === "response.completed") usage = ev.response?.usage;
		else if (ev.type === "response.failed" || ev.type === "error") throw new UpstreamError("stream_error");
	}
	return { text, usage };
}

/**
 * Step 0 (UI taps only; the voice brain sends its 3 styles itself): the 3 best styles of `labels` for the base item, photo and context.
 * Production: api.openai.com with the OPENAI_API_KEY secret. Local dev without a real key (empty or "sk-replace...") goes through the vite dev
 * proxy /api/brain/codex of the same origin (ChatGPT login, streamed, local-only); the deployed Worker must have the key.
 */
export async function pickStyles(env: Env, base: Item, colour: string, ctx: Ctx, labels: string[], signal: AbortSignal, origin = ""): Promise<{ styles: string[]; usage: unknown }> {
	const key = jevKey(base.colours.find((c) => c.name === colour)!.image);
	const ph = await photo(env, key);
	if (!ph) throw new UpstreamError("missing_photo", key);
	const body = styleBody(base, colour, ctx, labels, env.BRAIN_MODEL, ph.image_url.url);
	let text: string, usage: unknown;
	if (isPlaceholder(env.OPENAI_API_KEY)) {
		const res = await send(new URL("/api/brain/codex", origin).href, {}, { ...body, stream: true, instructions: "Answer with the JSON the schema asks for." }, signal);
		({ text, usage } = sse(await res.text()));
	} else {
		const res = await send(PARAMS.style.url, { Authorization: `Bearer ${env.OPENAI_API_KEY}` }, body, signal);
		const json = (await res.json().catch(() => null)) as { output?: { type?: string; content?: { type?: string; text?: string }[] }[]; usage?: unknown } | null;
		text = json?.output?.find((o) => o.type === "message")?.content?.find((p) => p.type === "output_text")?.text ?? "";
		usage = json?.usage;
	}
	let out: unknown[];
	try {
		const d = JSON.parse(text);
		out = [d.first, d.second, d.third];
	} catch {
		throw new UpstreamError("malformed", "style answer unreadable");
	}
	if (!out.every((x): x is string => typeof x === "string") || new Set(out).size !== 3 || out.some((s) => !labels.includes(s as string))) throw new UpstreamError("malformed", "style answer not 3 distinct allowed labels");
	return { styles: out as string[], usage };
}
