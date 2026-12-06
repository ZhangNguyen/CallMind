// LLM judge runner (the OWNER runs it on Windows; it needs the Codex login, no API key). No dependencies, Node >= 18.
// Reads the packets written by judge_export.py (.cache/reco/judge/{combo,pair}[_r2].jsonl), sends ONE request per base to the ChatGPT Codex backend
// (the same endpoint and token handling as vite.config.ts codexVoice / brain: ~/.codex/auth.json, no refresh; on 401 open Codex to refresh it)
// and writes .cache/reco/judge/out/<mode>_r<run>_<base>.json = { id, mode, run, model, effort, seconds, usage, text, parsed } for judge_score.py.
//
//   node bench/reco/judge_gpt.mjs --mode pair --dry-run          prints the first request body (no token needed)
//   node bench/reco/judge_gpt.mjs --mode pair                     pair mode (18 requests), run 1
//   node bench/reco/judge_gpt.mjs --mode combo --run 1            combo mode, first shuffle (30 requests)
//   node bench/reco/judge_gpt.mjs --mode combo --run 2            combo mode, second shuffle
// Flags: --mode combo|pair  --run 1|2  --limit N  --dry-run  --concurrency N (default 2)  --model (default gpt-6.2-sol)  --effort (default medium)  --dir DIR (default .cache/reco/judge)
// Resumable: a base whose out file already holds parsed JSON is skipped. 429 / 5xx / network errors are retried 3 times with backoff; 401 stops the run.
// The log shows only the base id, the status, the seconds and the token usage; the token is never printed. A 400 prints the first 300 characters of the server's error
// (so that a rejected `text.format` or `reasoning` field can be reported).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const URL_DEFAULT = "https://chatgpt.com/backend-api/codex/responses";
const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const val = (n, d) => {
	const i = args.indexOf(`--${n}`);
	return i >= 0 && i + 1 < args.length && !args[i + 1].startsWith("--") ? args[i + 1] : d;
};
const mode = val("mode", "combo");
const run = Number(val("run", "1"));
const limit = val("limit") === undefined ? Infinity : Number(val("limit"));
const concurrency = Math.max(1, Number(val("concurrency", "2")));
const model = val("model", "gpt-6.2-sol");
const effort = val("effort", "medium");
const dir = val("dir", path.join(".cache", "reco", "judge"));
const url = val("url", URL_DEFAULT); // for tests against a local mock server only
if (!["combo", "pair"].includes(mode) || ![1, 2].includes(run)) {
	console.error("usage: node bench/reco/judge_gpt.mjs --mode combo|pair [--run 1|2] [--limit N] [--dry-run] [--concurrency N] [--model M] [--effort E]");
	process.exit(2);
}

const file = path.join(dir, `${mode}${run === 2 ? "_r2" : ""}.jsonl`);
if (!existsSync(file)) {
	console.error(`${file} not found: run judge_export.py first`);
	process.exit(2);
}
const requests = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).slice(0, limit);

const bodyOf = (r) => ({
	model,
	reasoning: { effort },
	stream: true,
	store: false,
	instructions: r.instructions,
	input: [{ role: "user", content: [{ type: "input_text", text: r.input }] }],
	text: { format: { type: "json_schema", name: r.schema_name, strict: true, schema: r.schema } },
});

if (flag("dry-run")) {
	console.log(JSON.stringify(bodyOf(requests[0]), null, 2));
	console.error(`\n[dry-run] ${requests.length} request(s) in ${file}; body above = base ${requests[0].id}; nothing was sent, no token was read.`);
	process.exit(0);
}

let auth;
try {
	const f = path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex"), "auth.json");
	const { tokens } = JSON.parse(readFileSync(f, "utf8"));
	if (!tokens?.access_token || !tokens?.account_id) throw new Error("no tokens");
	auth = { token: tokens.access_token, account: tokens.account_id };
} catch {
	console.error("ChatGPT login not found. Sign in to Codex first (open Codex once), then run this again.");
	process.exit(1);
}

const outDir = path.join(dir, "out");
mkdirSync(outDir, { recursive: true });
const outFile = (r) => path.join(outDir, `${mode}_r${run}_${r.id}.json`);
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
let stop = false; // set by a 401

/** Parses the SSE stream of the Responses API: output_text deltas, the completed response (usage, final text) and error events. */
async function readStream(res) {
	const dec = new TextDecoder();
	let buf = "", deltas = "", completed = null, error = null;
	const handle = (block) => {
		const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
		if (!data || data === "[DONE]") return;
		let ev;
		try { ev = JSON.parse(data); } catch { return; }
		if (ev.type === "response.output_text.delta" && typeof ev.delta === "string") deltas += ev.delta;
		else if (ev.type === "response.completed") completed = ev.response;
		else if (ev.type === "response.failed" || ev.type === "error") error = ev.response?.error?.message ?? ev.message ?? ev.error?.message ?? JSON.stringify(ev).slice(0, 300);
	};
	for await (const chunk of res.body) {
		buf += dec.decode(chunk, { stream: true });
		let i;
		while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
			handle(buf.slice(0, i));
			buf = buf.slice(i).replace(/^\r?\n\r?\n/, "");
		}
	}
	if (buf.trim()) handle(buf);
	if (error) throw Object.assign(new Error(error), { status: 502 });
	let text = deltas;
	if (!text && completed?.output) text = completed.output.flatMap((o) => o.content ?? []).filter((c) => c.type === "output_text").map((c) => c.text).join("");
	return { text, usage: completed?.usage ?? null };
}

async function one(r) {
	const t0 = Date.now();
	for (let attempt = 0; attempt <= 3; attempt++) {
		if (stop) return "stopped";
		let status = 0;
		try {
			const res = await fetch(url, {
				method: "POST",
				headers: { authorization: `Bearer ${auth.token}`, "chatgpt-account-id": auth.account, originator: "codex_cli_rs", "content-type": "application/json", accept: "text/event-stream" },
				body: JSON.stringify(bodyOf(r)),
			});
			status = res.status;
			if (status === 401) {
				stop = true;
				console.error(`base ${r.id}: 401, the Codex token expired: open Codex to refresh it, then run this again (finished bases are kept).`);
				return "401";
			}
			if (status === 429 || status >= 500) throw Object.assign(new Error(`HTTP ${status}`), { status });
			if (!res.ok) {
				console.error(`base ${r.id}: HTTP ${status}: ${(await res.text()).slice(0, 300)}`);
				return `http${status}`;
			}
			const { text, usage } = await readStream(res);
			let parsed = null;
			try { parsed = JSON.parse(text); } catch { /* kept as raw text */ }
			const seconds = (Date.now() - t0) / 1000;
			writeFileSync(outFile(r), JSON.stringify({ id: r.id, mode, run, model, effort, seconds, usage, text, parsed }, null, 1));
			console.log(`base ${r.id}: ${parsed ? "ok" : "UNPARSEABLE (raw text saved)"} ${seconds.toFixed(1)}s tokens in ${usage?.input_tokens ?? "?"} out ${usage?.output_tokens ?? "?"}`);
			return parsed ? "ok" : "unparseable";
		} catch (e) {
			const retriable = status === 429 || status >= 500 || status === 0;
			if (!retriable || attempt === 3) {
				console.error(`base ${r.id}: failed (${e.message.slice(0, 200)}) after ${attempt + 1} attempt(s)`);
				return "failed";
			}
			const wait = 2000 * 3 ** attempt;
			console.error(`base ${r.id}: ${e.message.slice(0, 120)}, retry ${attempt + 1}/3 in ${wait / 1000}s`);
			await sleep(wait);
		}
	}
}

const todo = requests.filter((r) => {
	if (!existsSync(outFile(r))) return true;
	try { return JSON.parse(readFileSync(outFile(r), "utf8")).parsed == null; } catch { return true; }
});
console.log(`${mode} run ${run}: ${requests.length} requests, ${requests.length - todo.length} already done, sending ${todo.length} (model ${model}, effort ${effort}, concurrency ${concurrency})`);
const tally = {};
let next = 0;
await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, async () => {
	while (next < todo.length && !stop) {
		const r = todo[next++];
		const s = await one(r);
		tally[s] = (tally[s] ?? 0) + 1;
	}
}));
console.log("done:", JSON.stringify(tally));
if (stop) process.exit(1);
