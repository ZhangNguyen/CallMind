// Code mode worker (spec §7.12). Served with its own CSP (public/_headers, vite.config.ts in dev) that blocks import(), fetch and XHR.
// Second layer: the network and storage globals are removed before the model's code runs.
const removed = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "indexedDB", "caches", "BroadcastChannel", "Worker"];
for (const k of removed) {
	for (const o of [self, WorkerGlobalScope.prototype]) {
		try { delete o[k]; } catch {}
		try { if (k in o) Object.defineProperty(o, k, { value: undefined, configurable: true }); } catch {}
	}
}
self.onmessage = (e) => {
	try {
		const out = new Function("data", e.data.code)(e.data.data);
		postMessage({ ok: true, text: String(JSON.stringify(out === undefined ? null : out)).slice(0, 4000) });
	} catch (err) {
		postMessage({ ok: false, text: String(err && err.message ? err.message : err).slice(0, 500) });
	}
};
