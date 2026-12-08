import { env } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import seedSql from "../../seed/seed.sql?raw";
import { Outfit } from "../../shared/contracts";
import { P10, P25 } from "../db/outfit";
import { canonical, sha256 } from "../lib/jev";
import app from "../index";
import { resetDb } from "./helpers/db";
import { isDetailPhoto } from "../db/catalog";
import golden from "./helpers/golden.json";

// bench/graph/golden.py: 50 requests through the Python reference with mock answers (answers keyed by the sha256 of the canonical request body).
// The Worker gets the same answers, so identical outfits also prove identical prompts, descriptions, candidate lists and colours.
const BRAIN = (env as unknown as { BRAIN_MODEL: string }).BRAIN_MODEL; // a wrangler.jsonc var
type Case = (typeof golden.cases)[number];
const answers = golden as unknown as { jev: Record<string, Record<string, number>>; style: Record<string, string[]> };
const unknownBodies: string[] = [];

const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
	const hash = await sha256(canonical(JSON.parse(init.body as string)));
	if (String(url).startsWith("https://openrouter.ai/")) {
		const probabilities = answers.jev[hash];
		if (probabilities) return new Response(JSON.stringify({ answers: { pick: { probabilities } }, usage: { cost: 0.001 } }));
	} else if (String(url) === "https://api.openai.com/v1/responses") {
		const [first, second, third] = answers.style[hash] ?? [];
		if (first) return new Response(JSON.stringify({ output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ first, second, third }) }] }], usage: {} }));
	}
	unknownBodies.push(`${url} ${hash}`);
	return new Response("no golden answer for this request body", { status: 500 });
});

const query = (c: Case) => {
	const p = new URLSearchParams();
	const { season, occasion, request, request_role, keywords, budget } = c.ctx;
	if (c.colour) p.set("color", c.colour);
	if (season) p.set("season", season);
	if (occasion) p.set("occasion", occasion);
	if (request) p.set("request", request);
	if (request_role) p.set("request_role", request_role);
	if (keywords.length) p.set("keywords", keywords.join(","));
	if (budget) p.set("max_total", String(budget));
	if (c.styles) p.set("styles", c.styles.join(","));
	return p.toString();
};

describe("graph outfits equal the Python reference (golden)", () => {
	beforeAll(async () => {
		await resetDb(env, seedSql);
		await Promise.all(golden.photos.map((k) => env.IMAGES.put(k, new TextEncoder().encode(k)))); // the "JPEG" of a photo is its own key
		vi.stubGlobal("fetch", fetchMock);
	}, 120_000);
	afterAll(() => vi.unstubAllGlobals());

	it("uses the thresholds and params of the Python data", () => {
		expect(P10).toBe(golden.meta.p10);
		expect(P25).toBe(golden.meta.p25);
		expect(golden.meta.brainModel).toBe(BRAIN);
		expect(golden.cases).toHaveLength(50);
		expect(golden.cases.filter((c) => c.styles).length).toBe(25);
		expect(golden.cases.filter((c) => c.shift).length).toBeGreaterThanOrEqual(10);
	});

	it("50 of 50 cases: same styles, outfits, item colours, reasons and cache key", async () => {
		const bad: string[] = [];
		for (const c of golden.cases) {
			await env.DB.prepare("DELETE FROM outfit_cache").run();
			const e = { ...env, OPENROUTER_API_KEY: "sk-or-test", OPENAI_API_KEY: "sk-test", JEV_IMAGES: c.images ? "1" : "0", OUTFIT_LIMITER: { limit: async () => ({ success: true }) } as RateLimit };
			const res = await app.request(`/api/products/${c.base}/outfit?${query(c)}`, {}, e);
			const label = `${c.base} ${query(c)}`;
			if (res.status !== 200) {
				bad.push(`${label}: HTTP ${res.status} ${await res.text()}`);
				continue;
			}
			const o = Outfit.parse(await res.json());
			const got = {
				styles: o.styles,
				outfits: o.combos.map((x) => ({ style: x.style, reason: x.reason, items: [{ code: o.base.id, role: undefined as string | undefined, colour: o.color }, ...x.items.map((i) => ({ code: i.product.id, role: i.role, colour: i.color }))] })),
			};
			// The Worker also drops outfits whose total breaks the budget (the reference only caps each partner), so the reference is filtered the same way.
			const price = async (code: number) => (await env.DB.prepare("SELECT price FROM products WHERE id = ?").bind(code).first<{ price: number }>())!.price;
			const totals = await Promise.all(c.expect.outfits.map(async (x) => (await Promise.all(x.items.map((i) => price(i.code)))).reduce((a, b) => a + b, 0)));
			// ... and drops outfits whose partner photo (in its colour) is a detail shot.
			const detail = async (code: number, colour: string) => isDetailPhoto((await env.DB.prepare("SELECT url FROM product_images WHERE product_id = ? AND color = ?").bind(code, colour).first<{ url: string }>())!.url);
			const hasDetail = await Promise.all(c.expect.outfits.map(async (x) => (await Promise.all(x.items.slice(1).map((i) => detail(i.code, i.colour)))).some(Boolean)));
			const kept = c.expect.outfits.filter((_, i) => (!c.ctx.budget || totals[i] <= c.ctx.budget) && !hasDetail[i]);
			const want = { styles: c.expect.styles, outfits: kept.map((x) => ({ ...x, items: x.items.map((i, k) => ({ ...i, role: k ? i.role : undefined })) })) };
			const key = (await env.DB.prepare("SELECT key FROM outfit_cache").first<{ key: string }>())?.key;
			if (canonical(got) !== canonical(want) || key !== c.expect.key) bad.push(`${label}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}\n  key ${key} / ${c.expect.key}`);
		}
		expect(unknownBodies).toEqual([]);
		expect(bad, `${golden.cases.length - bad.length}/${golden.cases.length} identical`).toEqual([]);
	}, 300_000);
});
