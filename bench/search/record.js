// Records the search_products args the live voice really sends for each case in bench/search/cases.json.
// Run in the dev page (Codex routes):  await (await import('/bench/search/record.js')).run()   then read window.__args / window.__done.
// Save window.__args to a JSON file and feed it to:  python bench/search/run.py --modes model --model-args <file>
// Same method for any design: fresh call per case, fake mic, typed line. Each case maps to a LIST of search_products args (what run.py model mode reads, last one wins): [args] for a hit, [] when no search returned items.
import { startCall, endCall, sendText, isBusy } from "/src/voice/session.ts";
import { actions } from "/src/shop/stage/actions.ts";
import { useCart } from "/src/cart/store.ts";
import { useVoice } from "/src/voice/store.ts";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeMic() {
	navigator.mediaDevices.getUserMedia = async () => {
		const ac = new AudioContext();
		const d = ac.createMediaStreamDestination();
		const o = ac.createOscillator();
		const g = ac.createGain();
		g.gain.value = 0;
		o.connect(g).connect(d);
		o.start();
		return d.stream;
	};
}

/** Waits until the voice and its tools have been quiet for `quietMs` (max `maxMs`). */
async function settle(quietMs = 2500, maxMs = 45000) {
	const t0 = Date.now();
	let quietSince = Date.now();
	while (Date.now() - t0 < maxMs) {
		await sleep(250);
		if (isBusy()) quietSince = Date.now();
		else if (Date.now() - quietSince >= quietMs) return;
	}
}

/** Args of the first search_products call whose result has items (the gender `ask` has none); null args dropped, gender "any" = no filter. null when none. */
function firstHit() {
	const e = useVoice.getState().toolLog.find((x) => x.name === "search_products" && x.ok && Array.isArray(x.result?.items) && x.result.items.length);
	if (!e) return null;
	const args = Object.fromEntries(Object.entries(e.args ?? {}).filter(([, v]) => v !== null && v !== undefined));
	if (args.gender === "any") delete args.gender;
	return args;
}

export async function run(ids) {
	window.__args = {};
	window.__done = false;
	fakeMic();
	const { cases } = await (await fetch("/bench/search/cases.json")).json();
	for (const c of ids ? cases.filter((x) => ids.includes(x.id)) : cases) {
		actions.resetStage();
		useCart.getState().clear?.();
		await startCall({ audioElement: new Audio() });
		await settle(); // greeting
		sendText(c.say);
		await settle();
		if (!firstHit()) {
			// Probably the gender question: answer it once, the same for every design.
			sendText("nam hay nữ đều được");
			await settle();
		}
		const hit = firstHit();
		window.__args[c.id] = hit ? [hit] : [];
		await endCall("test");
		await sleep(500);
	}
	window.__done = true;
}
