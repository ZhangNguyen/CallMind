// Runs bench/brain/cases.js against the real brain and tools, in the dev page (Codex routes):
//   await (await import('/bench/brain/run.js')).run()   then read window.__out / window.__done.
// Each scenario starts a fresh brain and stage; turns in a scenario share the brain's history.
import { scenarios } from "./cases.js";
import { resetBrain, think } from "/src/voice/brain.ts";
import { actions } from "/src/shop/stage/actions.ts";
import { shownCards, useStage } from "/src/shop/stage/store.ts";
import { useVoice } from "/src/voice/store.ts";

const snap = (say) => {
	const s = useStage.getState();
	const items = shownCards({ view: "results", results: s.results, outfit: null }).map((c) => c.product);
	return {
		view: s.view,
		say,
		focus: s.focus ? { id: s.focus.product.id, color: s.focus.color, colors: s.focus.product.colors.map((c) => c.name) } : null,
		onScreen: items.map((p) => p.id),
		onScreenItems: items,
		highlighted: s.highlighted,
		images: s.results?.images,
	};
};

export async function run(ids) {
	window.__out = [];
	window.__done = false;
	window.__stop = null;
	for (const sc of ids ? scenarios.filter((x) => ids.includes(x.id)) : scenarios) {
		resetBrain();
		actions.resetStage();
		let prev = snap();
		let first = null;
		for (const t of sc.turns) {
			const n0 = useVoice.getState().toolLog.length;
			const t0 = Date.now();
			let out = {};
			let err = null;
			try {
				out = await think(t.say, new AbortController().signal);
			} catch (e) {
				err = String(e?.message ?? e);
			}
			const tools = useVoice.getState().toolLog.slice(n0).filter((x) => x.name !== "brain").map((x) => ({ name: x.name, args: x.args, ok: x.ok, result: x.ok ? undefined : x.result }));
			const s = snap(out?.say);
			let pass;
			try {
				pass = err ? false : t.check(s, prev, tools, first ?? s);
			} catch (e) {
				pass = "checkError:" + e.message;
			}
			window.__out.push({ id: sc.id, level: sc.level, say: t.say, want: t.want, pass, ms: Date.now() - t0, err, tools, ignored: useVoice.getState().toolLog.at(-1)?.result?.ignored, view: s.view, focus: s.focus, onScreen: s.onScreen, prevOnScreen: prev.onScreen });
			if (err && /429|quota|limit/i.test(err)) {
				window.__stop = err;
				window.__done = true;
				return;
			}
			if (!first && s.onScreen.length) first = s;
			prev = s;
		}
	}
	window.__done = true;
}
