// Multi-turn test through a live call (spec §7.13): the voice hears typed lines, decides, calls its tools / the agent, and speaks.
// Run in the dev page (Codex routes):  await (await import('/bench/voice/run.js')).run()   then read window.__out / window.__done.
// A silent fake mic is installed so the call connects; each turn is sent as a typed line (sendText), so no speech-to-text is involved.
import { scenarios as defaultScenarios, isVi, isEn, mentionsHidden } from "./cases.js";
import { startCall, endCall, sendText, isBusy } from "/src/voice/session.ts";
import { actions } from "/src/shop/stage/actions.ts";
import { shownCards, useStage } from "/src/shop/stage/store.ts";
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

/** Waits for the voice to start (isBusy, max `startMs`: gpt-realtime-2.1 reasons before it speaks), then until it and its tools have been quiet for `quietMs`; `maxMs` in all. */
async function settle(quietMs = 3000, maxMs = 60000, startMs = 15000) {
	const t0 = Date.now();
	while (Date.now() - t0 < startMs && !isBusy()) await sleep(100);
	let quietSince = Date.now();
	while (Date.now() - t0 < maxMs) {
		await sleep(250);
		if (isBusy()) quietSince = Date.now();
		else if (Date.now() - quietSince >= quietMs) return;
	}
}

/** A tool result as text, cut to 300 chars: what the model saw (successes and failures). */
const clip = (r) => (typeof r === "string" ? r : JSON.stringify(r ?? null) ?? "null").slice(0, 300);

const snap = () => {
	const s = useStage.getState();
	const shownPositions = shownCards(s).map((c) => c.position);
	const items = shownCards({ view: "results", results: s.results, outfit: null }).map((c) => c.product);
	return {
		view: s.view,
		focus: s.focus ? { id: s.focus.product.id, price: s.focus.product.price, color: s.focus.color, colors: s.focus.product.colors.map((c) => c.name), sizes: s.focus.product.sizes ?? [], description: s.focus.product.description } : null,
		onScreen: items.map((p) => p.id),
		onScreenItems: items,
		loaded: s.results?.items.map((p) => p.id) ?? [],
		loadedItems: s.results?.items ?? [],
		grid: !!s.results?.grid,
		combos: s.outfit?.combos.map((c) => c.items.map((x) => ({ id: x.product.id, role: x.role }))) ?? null,
		comboTotals: s.outfit?.combos.map((c) => c.total) ?? null,
		outfitBase: s.outfit?.base.id ?? null,
		highlighted: s.highlighted,
		images: s.results?.images,
		bag: useCart.getState().lines.length,
		bagQty: useCart.getState().lines.reduce((n, l) => n + l.qty, 0),
		bagLines: useCart.getState().lines.map((l) => ({ name: l.name, color: l.color, size: l.size, qty: l.qty })),
		bagTotal: useCart.getState().subtotal(),
		bagOpen: !!useCart.getState().open,
		checkoutOpen: !!s.checkoutCard?.open,
		orderCode: useVoice.getState().lastOrderCode,
		shownPositions,
		maxShown: shownPositions.length ? Math.max(...shownPositions) : 0,
	};
};

export async function run(ids, file) {
	const scenarios = file ? (await import(file)).scenarios : defaultScenarios;
	window.__out = [];
	window.__done = false;
	fakeMic();
	for (const sc of ids ? scenarios.filter((x) => ids.includes(x.id)) : scenarios) {
		actions.resetStage();
		useCart.getState().clear?.();
		await startCall({ audioElement: new Audio() });
		await settle(); // greeting
		let prev = snap();
		let first = null;
		for (const t of sc.turns) {
			const say = typeof t.say === "function" ? t.say(prev) : t.say; // a turn may build its line from the screen (e.g. the card that has the colours under test)
			if (say == null) {
				window.__out.push({ id: sc.id, level: sc.level, say: null, want: t.want, pass: "skip", ms: 0, skipped: "no matching card on screen" });
				continue;
			}
			const n0 = useVoice.getState().toolLog.length;
			const tr0 = useVoice.getState().transcript.length;
			const u0 = { ...useVoice.getState().usage };
			const t0 = Date.now();
			sendText(say);
			await settle();
			const u1 = useVoice.getState().usage;
			const usage = { input: u1.input - u0.input, cached: u1.cached - u0.cached, output: u1.output - u0.output, responses: u1.responses - u0.responses };
			const log = useVoice.getState().toolLog.slice(n0);
			const tools = log.filter((x) => x.name !== "brain").map((x) => ({ name: x.name, args: x.args, ok: x.ok, ms: x.ms, result: clip(x.result) }));
			const spoke = useVoice.getState().transcript.slice(tr0).filter((x) => x.role === "assistant").map((x) => x.text).join(" ");
			const s = { ...snap(), say: spoke };
			let pass;
			try {
				pass = t.check(s, prev, tools, first ?? s);
			} catch (e) {
				pass = "checkError:" + e.message;
			}
			const agent = log.filter((x) => x.name === "brain").map((x) => ({ request: x.args?.text, ms: x.ms, ok: x.ok, ignored: x.result?.ignored }));
			const lang = { vi: isVi(spoke), en: isEn(spoke), hidden: mentionsHidden(s) };
			const { bagOpen, checkoutOpen, orderCode, bagQty, shownPositions, maxShown } = s;
			window.__out.push({ id: sc.id, level: sc.level, say, want: t.want, pass, ms: Date.now() - t0, usage, lang, tools, agent, spoke, view: s.view, focus: s.focus, prevOnScreen: prev.onScreen, bag: s.bag, bagQty, bagOpen, checkoutOpen, orderCode, shownPositions, maxShown });
			if (!first && s.onScreen.length) first = s;
			prev = s;
		}
		await endCall("test");
		await sleep(500);
	}
	window.__done = true;
}
