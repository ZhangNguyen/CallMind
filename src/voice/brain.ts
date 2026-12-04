// The agent (spec §7.12, §7.13): a text model that only calls tools (or code mode) for the voice stylist's requests; it never talks to the customer.
import { useCart } from "../cart/store";
import { useLang } from "../i18n";
import { shownCards, useStage } from "../shop/stage/store";
import { AGENT_INSTRUCTIONS } from "./prompt";
import { useVoice } from "./store";
import { buildTools } from "./tools";

export interface BrainResult {
	/** Tool outputs for the voice to read; absent when no tool ran. */
	results?: { name: string; output: unknown }[];
	/** True when no tool ran: the voice apologises. */
	cannot?: true;
}

const MAX_EXTRA_ROUNDS = 2;

type Item = Record<string, unknown>;

/** The agent's whole conversation for this call: stylist requests, tool calls and outputs. Not the STAGE (only the latest is sent). */
// shortcut: grows for the whole call (max 10 min) with no trimming, trim old tool outputs if latency or token cost climbs.
let history: Item[] = [];

/** New call, new conversation. */
export function resetBrain(): void {
	history = [];
}

/** What the customer sees and has: compact on purpose (ids, names, prices, colour names, sizes). */
function snapshot() {
	const { view, results, focus, outfit } = useStage.getState();
	let n = 1; // the outfit base is number 1
	const p = (x: { id: number; name: string; price: number; colors: { name: string }[]; sizes: string[] }) => ({ id: x.id, name: x.name, price: x.price, colors: x.colors.map((c) => c.name), sizes: x.sizes });
	const onScreen = shownCards({ view: "results", results, outfit: null });
	return {
		lang: useLang.getState().lang,
		view,
		// Kept in the focus view too, so "quay lại mẫu số 3" still maps to an id.
		onScreen: onScreen.map((x) => ({ position: x.position, id: x.product.id })),
		grid: !!results?.grid,
		loadedResults: results?.items.map((x, i) => ({ position: i + 1, ...p(x) })) ?? [],
		focus: focus ? { ...p(focus.product), shownColor: focus.color } : null,
		outfit: outfit
			? {
					base: { position: 1, ...p(outfit.base) },
					page: outfit.page,
					more: outfit.more,
					combos: outfit.combos.map((c, ci) => ({ combo: ci + 1, items: c.items.map((x) => ({ position: ++n, ...p(x.product), color: x.color })) })),
				}
			: null,
		bag: useCart.getState().lines.map((l) => ({ productId: l.productId, name: l.name, color: l.color, size: l.size, qty: l.qty, unitPrice: l.unitPrice })),
	};
}

/** Reads the streamed Responses API body; returns the finished output items. */
async function readItems(res: Response): Promise<Item[]> {
	const items: Item[] = [];
	const reader = res.body!.getReader();
	const dec = new TextDecoder();
	let buf = "";
	let failure: string | undefined;
	const take = (line: string) => {
		if (!line.startsWith("data: ")) return;
		try {
			const e = JSON.parse(line.slice(6));
			if (e.type === "response.output_item.done" && e.item) items.push(e.item);
			// A failure inside a 200 stream would otherwise look like "no tool needed".
			else if (e.type === "response.failed" || e.type === "error") failure = e.response?.error?.message ?? e.message ?? e.type;
		} catch {}
	};
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		buf += dec.decode(value, { stream: true });
		const lines = buf.split("\n");
		buf = lines.pop()!;
		lines.forEach(take);
	}
	take(buf);
	if (failure) throw new Error(`brain stream: ${failure}`);
	return items;
}

const failed = (o: unknown) => !!o && typeof o === "object" && ("error" in o || (o as { total?: unknown }).total === 0);

async function run(text: string, signal: AbortSignal): Promise<BrainResult & { tools: string[]; ignored?: string }> {
	// The agent never hangs up; only the voice may end the call.
	const tools = buildTools().filter((t) => t.type === "function" && t.name !== "end_call");
	const url = import.meta.env.DEV ? "/api/brain/codex" : "/api/brain";
	// The request is kept even if this turn is aborted; its tool calls are kept only when it finishes.
	history.push({ role: "user", content: [{ type: "input_text", text: `REQUEST (from the stylist):\n${text}` }] });
	const turnItems: Item[] = [];
	const stage: Item = { role: "user", content: [{ type: "input_text", text: `STAGE (now):\n${JSON.stringify(snapshot())}` }] };
	const input = () => [...history, stage, ...turnItems];
	const results: { name: string; output: unknown }[] = [];
	let ignored = "";
	for (let round = 0; round <= MAX_EXTRA_ROUNDS; round++) {
		const res = await fetch(url, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			signal,
			body: JSON.stringify({
				model: "gpt-6-luna", // forced again by the server
				instructions: AGENT_INSTRUCTIONS,
				input: input(),
				tools: tools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: t.parameters, strict: t.strict })),
				tool_choice: "auto",
				parallel_tool_calls: true,
				reasoning: { effort: "low" },
				store: false,
				stream: true,
			}),
		});
		if (!res.ok || !res.body) throw new Error(`brain ${res.status}`);
		const items = await readItems(res);
		// Text the model writes never reaches the customer (the brain acts only through tools, ask_customer to ask); kept in the log to spot a question it should have asked.
		ignored += items
			.filter((i) => i.type === "message")
			.flatMap((i) => (i.content as { type: string; text?: string }[]) ?? [])
			.map((c) => (c.type === "output_text" ? c.text : ""))
			.join("");
		const calls = items.filter((i) => i.type === "function_call");
		if (!calls.length) break;
		let bad = false;
		for (const c of calls) {
			if (signal.aborted) throw new DOMException("aborted", "AbortError");
			const t = tools.find((x) => x.name === c.name);
			let output: unknown = { error: "unknown tool" };
			if (t) {
				const out = await t.invoke(undefined as never, String(c.arguments ?? "{}"));
				try {
					output = typeof out === "string" ? JSON.parse(out) : out;
				} catch {
					output = out;
				}
			}
			bad ||= failed(output);
			// The category list is for the brain only; the voice should not read it out.
			if (c.name !== "list_categories") results.push({ name: String(c.name), output });
			turnItems.push({ type: "function_call", call_id: c.call_id, name: c.name, arguments: c.arguments }, { type: "function_call_output", call_id: c.call_id, output: JSON.stringify(output) });
		}
		// Another round only when a tool failed or found nothing, or it only looked up categories; otherwise the voice phrases the results.
		if (!bad && !calls.every((c) => c.name === "list_categories")) break;
	}
	if (signal.aborted) throw new DOMException("aborted", "AbortError");
	history.push(...turnItems);
	return { ...(results.length ? { results } : { cannot: true as const }), tools: results.map((r) => r.name), ignored: ignored.trim() || undefined };
}

/** One agent turn. Rejects on abort or upstream failure; every finished turn is logged as `brain`. */
export async function think(text: string, signal: AbortSignal): Promise<BrainResult> {
	const at = Date.now();
	try {
		const { tools, ignored, ...out } = await run(text, signal);
		useVoice.setState((s) => ({ toolLog: [...s.toolLog, { name: "brain", args: { text }, result: { tools, ignored }, ok: true, ms: Date.now() - at, at }] }));
		return out;
	} catch (e) {
		if (!signal.aborted) useVoice.setState((s) => ({ toolLog: [...s.toolLog, { name: "brain", args: { text }, result: { error: e instanceof Error ? e.message : "failed" }, ok: false, ms: Date.now() - at, at }] }));
		throw e;
	}
}
