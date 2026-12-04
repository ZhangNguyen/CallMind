// Code mode (spec §7.12): model-written JS runs in a throwaway Web Worker loaded from /sandbox-worker.js, whose own CSP header blocks import(), fetch and XHR.
const TIMEOUT_MS = 1000;

/** Runs `code` as a function body over `data`; resolves to the parsed JSON result or `{ error }`. Never rejects. */
export function runSandboxed(code: string, data: unknown): Promise<unknown> {
	return new Promise((resolve) => {
		const w = new Worker('/sandbox-worker.js');
		const done = (v: unknown) => {
			clearTimeout(timer);
			w.terminate();
			resolve(v);
		};
		const timer = setTimeout(() => done({ error: `The code took longer than ${TIMEOUT_MS} ms and was stopped.` }), TIMEOUT_MS);
		w.onmessage = (e: MessageEvent<{ ok: boolean; text: string }>) => {
			if (!e.data.ok) return done({ error: e.data.text });
			try {
				done(JSON.parse(e.data.text));
			} catch {
				done({ error: "The result was cut at 4 kB or is not JSON. Return less." });
			}
		};
		w.onerror = (e) => done({ error: e.message || "The code failed to run." });
		try {
			w.postMessage({ code, data });
		} catch {
			done({ error: "The data could not be passed to the code." });
		}
	});
}
