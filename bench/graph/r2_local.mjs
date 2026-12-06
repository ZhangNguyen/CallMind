// Fills the LOCAL R2 bucket (.wrangler/state/v3/r2, the one `wrangler dev` and `npm run dev` read) with the catalog photos:
//   g-<code>-<slug>.webp      from .cache/graph/img/<code>-<slug>.webp   (served at /api/images/<key>)
//   jev/g-<code>-<slug>.jpg   from .cache/graph/jev/<code>-<slug>.jpg    (the JPEGs Jev sees; server-side only)
// Resumable: a key already stored with the same size is skipped. Run: node bench/graph/r2_local.mjs
// Never touches Cloudflare: remote bindings are off. The remote upload is the owner's job at deploy time.
import { readFile, stat } from "node:fs/promises";
import { getPlatformProxy } from "wrangler";

const root = new URL("../../", import.meta.url);
const BATCH = 16;
const { products } = JSON.parse(await readFile(new URL("seed/graph_catalog.json", root), "utf8"));

const jobs = [];
for (const p of products) {
	for (const { image } of p.colours) {
		const name = image.slice(2); // "g-123-black.webp" -> "123-black.webp"
		jobs.push({ key: image, file: new URL(`.cache/graph/img/${name}`, root), type: "image/webp" });
		jobs.push({ key: `jev/${image.replace(/\.webp$/, ".jpg")}`, file: new URL(`.cache/graph/jev/${name.replace(/\.webp$/, ".jpg")}`, root), type: "image/jpeg" });
	}
}

const t0 = Date.now();
const { env, dispose } = await getPlatformProxy({ remoteBindings: false });
let put = 0, skipped = 0;
const failed = [];
try {
	for (let i = 0; i < jobs.length; i += BATCH) {
		await Promise.all(jobs.slice(i, i + BATCH).map(async ({ key, file, type }) => {
			try {
				const size = (await stat(file)).size;
				if ((await env.IMAGES.head(key))?.size === size) return void skipped++;
				await env.IMAGES.put(key, await readFile(file), { httpMetadata: { contentType: type } });
				put++;
			} catch (e) {
				failed.push(`${key}: ${e.message}`);
			}
		}));
		if ((i / BATCH) % 100 === 0) console.log(`${Math.min(i + BATCH, jobs.length)}/${jobs.length}`);
	}
} finally {
	await dispose();
}
console.log(`${jobs.length} objects: ${put} uploaded, ${skipped} already there, ${failed.length} failed, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
if (failed.length) {
	console.error(failed.slice(0, 10).join("\n"));
	process.exit(1);
}
