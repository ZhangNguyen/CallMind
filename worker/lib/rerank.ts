import type { Env } from "../env";

export type Candidate = { id: number; text: string; image?: string };

const URL_ = "https://openrouter.ai/api/alpha/decisions";
const FALLBACK = 12;

// VERIFY: Jev takes only base64 PNG/JPEG data URLs (256-1568 px per side). seed/jev_photos.py writes a JPEG copy of each
// photo under /products/jev/; read it through the static assets and inline it. Dev and prod alike.
async function photo(path: string, origin: string): Promise<{ type: "image_url"; image_url: { url: string } } | null> {
	const jpg = path.replace(/^\/products\/(.+)\.\w+$/, "/products/jev/$1.jpg");
	const res = await fetch(new URL(jpg, origin).href).catch(() => null);
	if (!res?.ok) return null;
	let bin = "";
	for (const b of new Uint8Array(await res.arrayBuffer())) bin += String.fromCharCode(b);
	return { type: "image_url", image_url: { url: `data:image/jpeg;base64,${btoa(bin)}` } };
}

// VERIFY: request/response shape (noul question, answers.<id>.noul = P(yes), usage.cost; many candidates in one state object
// is our reading of the docs). A non-2xx -> BM25 fallback; fix here after the owner's real call.
async function ask(env: Env, query: string, cs: Candidate[], origin: string, signal: AbortSignal) {
	const withPhotos = env.JEV_IMAGES === "1";
	const candidates: Record<string, unknown> = {};
	await Promise.all(
		cs.map(async (c) => {
			const p = withPhotos && c.image ? await photo(c.image, origin) : null;
			candidates[`p${c.id}`] = p ? { details: c.text, photo: p } : { details: c.text };
		}),
	);
	const questions = Object.fromEntries(
		cs.map((c) => [`p${c.id}`, { type: "noul", instructions: `Does the product in state.candidates.p${c.id} (its details and photo) match what the shopper asked for in state.query?` }]),
	);
	const res = await fetch(URL_, {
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
export async function rerank<T extends Candidate>(env: Env, query: string, cs: T[], origin: string): Promise<{ items: T[]; path: "jev" | "bm25" }> {
	const t0 = Date.now();
	let path: "jev" | "bm25" = "bm25";
	let items = cs.slice(0, FALLBACK);
	let cost: number | undefined;
	const min = Number(env.JEV_MIN_SCORE);
	const timeout = Number(env.JEV_TIMEOUT_MS);
	if (env.OPENROUTER_API_KEY && cs.length && env.JEV_TIMEOUT_MS?.trim() && Number.isFinite(min) && Number.isFinite(timeout)) {
		try {
			const a = await ask(env, query, cs, origin, AbortSignal.timeout(timeout));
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
