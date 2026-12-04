// Size of what the voice gets at connect: VOICE_INSTRUCTIONS + the voice tool definitions (budget in the voice-only plan).
// Usage: node bench/voice/size.mjs   (spawns itself with the TypeScript loader flags; nothing to install)
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const BUDGET = 26000;

if (!process.env.SIZE_CHILD) {
	const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", pathToFileURL(resolve(here, "ts-register.mjs")).href, fileURLToPath(import.meta.url)], {
		stdio: "inherit",
		env: { ...process.env, SIZE_CHILD: "1" },
	});
	process.exit(r.status ?? 1);
}

// src/i18n touches storage and document at import.
const noop = () => {};
const storage = { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.localStorage = storage;
globalThis.sessionStorage = storage;
globalThis.document = { documentElement: { lang: "vi", setAttribute: noop }, querySelector: () => null, addEventListener: noop };
globalThis.window = globalThis;
globalThis.addEventListener = noop;
globalThis.removeEventListener = noop;

const { voiceTools } = await import(pathToFileURL(resolve(root, "src/voice/tools/voice.ts")).href);
const { VOICE_INSTRUCTIONS } = await import(pathToFileURL(resolve(root, "src/voice/prompt.ts")).href);

const est = (s) => {
	let ascii = 0;
	let other = 0;
	for (const ch of s) ch.charCodeAt(0) < 128 ? ascii++ : other++;
	return [Math.round(ascii / 4 + other / 2), Math.round(ascii / 3 + other / 1.5)];
};
const rows = voiceTools
	.map((t) => {
		const json = JSON.stringify({ type: t.type, name: t.name, description: t.description, parameters: t.parameters });
		return { name: t.name, chars: json.length, tok: est(json) };
	})
	.sort((a, b) => b.chars - a.chars);
const toolChars = rows.reduce((n, r) => n + r.chars, 0);
const toolTok = rows.reduce((n, r) => [n[0] + r.tok[0], n[1] + r.tok[1]], [0, 0]);
const instr = { chars: VOICE_INSTRUCTIONS.length, tok: est(VOICE_INSTRUCTIONS) };
const total = instr.chars + toolChars;
const totalTok = [instr.tok[0] + toolTok[0], instr.tok[1] + toolTok[1]];

const line = (name, chars, tok) => `${name.padEnd(28)}${String(chars).padStart(8)}   ~${tok[0]}-${tok[1]} tokens`;
console.log(line("VOICE_INSTRUCTIONS", instr.chars, instr.tok));
console.log(`voice tools (${rows.length}), largest first:`);
for (const r of rows) console.log(line("  " + r.name, r.chars, r.tok));
console.log(line("voice tools total", toolChars, toolTok));
console.log(line("TOTAL", total, totalTok));
console.log(`budget ${BUDGET} chars: ${total <= BUDGET ? "OK" : "OVER"} (${total - BUDGET >= 0 ? "+" : ""}${total - BUDGET})`);
process.exit(total <= BUDGET ? 0 : 1);
