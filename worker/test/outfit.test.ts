import { env } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import seedSql from "../../seed/seed.sql?raw";
import { Outfit } from "../../shared/contracts";
import app from "../index";
import { resetDb } from "./helpers/db";

// The graph pipeline on the English seed (all of it, loaded once). Every Jev / OpenAI call is a mocked fetch; the golden test proves the numbers.
const BRAIN = (env as unknown as { BRAIN_MODEL: string }).BRAIN_MODEL; // a wrangler.jsonc var
const OR = "sk-or-test-key";
const AI = "sk-openai-test-key";
const open = { limit: async () => ({ success: true }) } as RateLimit; // the real binding would trip: the suite makes far more than 20 misses
const shut = { limit: async () => ({ success: false }) } as RateLimit;
const E = { ...env, OPENROUTER_API_KEY: OR, OPENAI_API_KEY: AI, JEV_IMAGES: "0", OUTFIT_LIMITER: open };
const get = (id: number | string, qs = "", e: object = E) => app.request(`/api/products/${id}/outfit${qs}`, {}, e as typeof env);

type Body = Record<string, any>;
type Handler = (body: Body, init: RequestInit) => Response | Promise<Response>;
const optionIds = (b: Body) => Object.keys(b.questions.pick.criteria);
// Every chain ranks the options in the order given: the first is best, so the duplicate rule decides who gets what.
const jevOk: Handler = (b) => {
	const ids = optionIds(b);
	const total = (ids.length * (ids.length + 1)) / 2;
	return new Response(JSON.stringify({ answers: { pick: { probabilities: Object.fromEntries(ids.map((id, i) => [id, (ids.length - i) / total])) } }, usage: { cost: 0.0001 } }));
};
const stylesText = (b: Body) => {
	const [first, second, third]: string[] = b.text.format.schema.properties.first.enum;
	return JSON.stringify({ first, second, third });
};
const openaiOk: Handler = (b) => new Response(JSON.stringify({ output: [{ type: "message", content: [{ type: "output_text", text: stylesText(b) }] }], usage: { input_tokens: 1 } }));
const sseOf = (...events: object[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""));

const stub = (h: { jev?: Handler; openai?: Handler; codex?: Handler } = {}) => {
	const f = vi.fn(async (url: string, init: RequestInit) => {
		const body = JSON.parse(init.body as string) as Body;
		const u = String(url);
		if (u.startsWith("https://openrouter.ai/")) return (h.jev ?? jevOk)(body, init);
		if (u === "https://api.openai.com/v1/responses") return (h.openai ?? openaiOk)(body, init);
		if (u === "http://localhost/api/brain/codex") return (h.codex ?? ((b) => sseOf({ type: "response.output_text.delta", delta: stylesText(b) }, { type: "response.completed", response: { usage: {} } })))(body, init);
		throw new Error(`unexpected fetch ${u}`);
	});
	vi.stubGlobal("fetch", f);
	return f;
};
const sent = (f: ReturnType<typeof stub>, host: string) => f.mock.calls.filter((c) => String(c[0]).includes(host)).map((c) => JSON.parse(c[1].body as string) as Body);
const cached = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM outfit_cache").first<{ n: number }>())!.n;

let W_TOP = 0, W_DRESS = 0, M_TOP = 0;
const one = async (sql: string) => (await env.DB.prepare(sql).first<{ id: number }>())!.id;
const colours = async (id: number) => (await env.DB.prepare("SELECT color, url FROM product_images WHERE product_id = ? ORDER BY sort").bind(id).all<{ color: string; url: string }>()).results;
const jpg = (url: string) => "jev/" + url.split("/").pop()!.replace(/\.\w+$/, ".jpg");
const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

beforeAll(async () => {
	await resetDb(env, seedSql);
	const has = (role: string, gender: string) => `SELECT id FROM products p WHERE role = '${role}' AND gender = '${gender}' AND (SELECT COUNT(*) FROM product_images WHERE product_id = p.id) >= 2 ORDER BY id LIMIT 1`;
	[W_TOP, W_DRESS, M_TOP] = [await one(has("top", "women")), await one(has("dress", "women")), await one(has("top", "men"))];
	for (const id of [W_TOP, W_DRESS, M_TOP]) for (const c of await colours(id)) await env.IMAGES.put(jpg(c.url), new TextEncoder().encode(jpg(c.url))); // the "JPEG" is its own key
}, 120_000);
beforeEach(() => env.DB.prepare("DELETE FROM outfit_cache").run());
afterEach(() => vi.unstubAllGlobals());

describe("GET /api/products/:id/outfit", () => {
	it("a UI tap: step 0 picks 3 styles, then 3 core and 3 layer calls build 3 combos named after their style", async () => {
		const f = stub();
		const res = await get(W_TOP);
		expect(res.status).toBe(200);
		const o = Outfit.parse(await res.json());
		expect(sent(f, "api.openai.com")).toHaveLength(1);
		expect(sent(f, "openrouter.ai")).toHaveLength(6);
		expect(o.base.id).toBe(W_TOP);
		expect(o.styles).toHaveLength(3);
		expect(o.combos.map((c) => c.style)).toEqual(o.styles);
		for (const c of o.combos) {
			expect(c.items.map((i) => i.role)).toEqual(["bottom", "outer"]);
			expect(c.reason).toBe(c.style);
			expect(c.total).toBe(o.base.price + c.items.reduce((s, i) => s + i.product.price, 0));
		}
		// duplicate rule: all chains want the same option; each later chain takes the next-highest one of the same call, no extra call
		const core = sent(f, "openrouter.ai")[0];
		expect(o.combos.map((c) => `o${c.items[0].product.id}`)).toEqual(optionIds(core).slice(0, 3));
		expect(new Set(o.combos.map((c) => c.items[1].product.id)).size).toBe(3);
		expect(await cached()).toBe(1);
	});

	it("step 0 sends the base item text and its Jev JPEG from R2 to api.openai.com with the key and BRAIN_MODEL", async () => {
		const f = stub();
		await get(W_TOP);
		const call = f.mock.calls.find((c) => String(c[0]) === "https://api.openai.com/v1/responses")!;
		expect((call[1].headers as Record<string, string>).Authorization).toBe(`Bearer ${AI}`);
		const b = JSON.parse(call[1].body as string);
		expect(b.model).toBe(BRAIN);
		const [text, image] = b.input[0].content;
		expect(text.text).toContain("| colour: " + (await colours(W_TOP))[0].color + " |");
		expect(image.image_url).toBe("data:image/jpeg;base64," + b64(jpg((await colours(W_TOP))[0].url)));
	});

	it("a second request is served from the cache: no call at all", async () => {
		const f = stub();
		const first = await (await get(W_TOP)).json();
		const calls = f.mock.calls.length;
		expect(await (await get(W_TOP)).json()).toEqual(first);
		expect(f.mock.calls.length).toBe(calls);
		expect(await cached()).toBe(1);
	});

	it("a miss over the rate limit is 429 RATE_LIMITED: no upstream call, nothing cached; a cache hit never asks the limiter", async () => {
		const f = stub();
		const res = await get(W_TOP, "", { ...E, OUTFIT_LIMITER: shut });
		expect(res.status).toBe(429);
		expect(await res.json()).toEqual({ error: "RATE_LIMITED" });
		expect(f).not.toHaveBeenCalled();
		expect(await cached()).toBe(0);
		await get(W_TOP); // fill the cache
		const limit = vi.fn(async () => ({ success: false }));
		const hit = await get(W_TOP, "", { ...E, OUTFIT_LIMITER: { limit } });
		expect(hit.status).toBe(200);
		expect(limit).not.toHaveBeenCalled();
	});

	it("given styles skip step 0, keep their order and have their own cache entry", async () => {
		const f = stub();
		const tap = Outfit.parse(await (await get(W_TOP)).json());
		const given = ["Sporty", "Office", "Boho"];
		const o = Outfit.parse(await (await get(W_TOP, `?styles=${given.join(",")}`)).json());
		expect(sent(f, "api.openai.com")).toHaveLength(1); // only the tap's
		expect(o.styles).toEqual(given);
		expect(o.combos.map((c) => c.style)).toEqual(given);
		expect(JSON.stringify(sent(f, "openrouter.ai").at(-1))).toContain("finishes a Boho outfit");
		expect(tap.styles).not.toEqual(given);
		expect(await cached()).toBe(2);
	});

	it("another base colour: its own JPEG goes to step 0 and its own cache entry is made", async () => {
		const f = stub();
		const [c1, c2] = await colours(W_TOP);
		await get(W_TOP);
		const o = Outfit.parse(await (await get(W_TOP, `?color=${encodeURIComponent(" " + c2.color.toUpperCase() + " ")}`)).json());
		expect(o.color).toBe(c2.color);
		expect(o.base.image).toBe(c2.url);
		const step0 = sent(f, "api.openai.com");
		expect(step0[0].input[0].content[1].image_url).toContain(b64(jpg(c1.url)));
		expect(step0[1].input[0].content[1].image_url).toContain(b64(jpg(c2.url)));
		expect(step0[1].input[0].content[0].text).toContain(`| colour: ${c2.color} |`);
		expect(await cached()).toBe(2);
	});

	it("a candidate wears the colour with the best shrunk co-purchase lift against the base colour, else its most-sold colour", async () => {
		const f = stub();
		const base = (await env.DB.prepare("SELECT role, gender FROM products WHERE id = ?").bind(W_TOP).first<{ role: string; gender: string }>())!;
		const bc = (await colours(W_TOP))[0].color;
		await get(W_TOP, "?styles=Office,Minimal,Classic");
		const options = Object.entries(sent(f, "openrouter.ai")[0].state.options as Record<string, { details: string }>);
		let lift = 0;
		for (const [id, { details }] of options) {
			const code = Number(id.slice(1));
			const shown = details.split(" + ")[1].match(/colour: ([^|]+) \|/)![1].trim();
			const cand = (await env.DB.prepare("SELECT role FROM products WHERE id = ?").bind(code).first<{ role: string }>())!;
			const rows = (await env.DB.prepare("SELECT s.color, s.n, p.n_ab, p.lift FROM color_sales s LEFT JOIN color_pairs p ON p.cand_color = s.color AND p.gender = ? AND p.base_role = ? AND p.cand_role = ? AND p.base_color = ? WHERE s.product_id = ?").bind(base.gender, base.role, cand.role, bc, code).all<{ color: string; n: number; n_ab: number | null; lift: number | null }>()).results;
			const score = (r: (typeof rows)[number]) => (r.n_ab! + 50) / (r.n_ab! / r.lift! + 50);
			const good = rows.filter((r) => r.n_ab !== null && score(r) >= 1).sort((a, b) => score(b) - score(a) || b.n - a.n);
			const want = good.length ? good[0].color : rows.sort((a, b) => b.n - a.n)[0].color;
			expect(shown, id).toBe(want);
			if (good.length) lift++;
		}
		expect(lift).toBeGreaterThan(0);
		expect(options.length).toBe(20); // 20 candidates, shared by the 3 styles
	});

	it("a dress base asks for its outer (or none) in one round", async () => {
		const f = stub();
		const o = Outfit.parse(await (await get(W_DRESS, "?styles=Smart casual,Office,Minimal")).json());
		expect(sent(f, "openrouter.ai")).toHaveLength(3);
		expect(optionIds(sent(f, "openrouter.ai")[0]).at(-1)).toBe("none");
		expect(o.combos.map((c) => c.items.map((i) => i.role))).toEqual([["outer"], ["outer"], ["outer"]]);
	});

	it("a kept bottom on a top base is in every combo with the given colour, bypasses Jev for that slot, and has its own cache entry", async () => {
		const f = stub();
		const pin = (await env.DB.prepare("SELECT id FROM products WHERE role = 'bottom' AND gender = 'women' ORDER BY id LIMIT 1").first<{ id: number }>())!.id;
		const col = (await colours(pin)).at(-1)!.color;
		const o = Outfit.parse(await (await get(W_TOP, `?styles=Office,Minimal,Classic&keep=${pin}:${encodeURIComponent(col.toUpperCase())}`)).json());
		expect(sent(f, "openrouter.ai")).toHaveLength(3); // only the layer round
		expect(o.combos).toHaveLength(3);
		for (const c of o.combos) expect(c.items.slice(0, 1).map((i) => [i.product.id, i.color, i.role])).toEqual([[pin, col, "bottom"]]);
		expect(new Set(o.combos.map((c) => c.items[1].product.id)).size).toBe(3);
		expect(await cached()).toBe(1);
		expect((await (await get(W_TOP, "?styles=Office,Minimal,Classic")).json()) as object).not.toEqual(o);
	});

	it("a kept piece of the base's own role is a 400 on keep, before any limiter or upstream call", async () => {
		const f = stub();
		const other = (await env.DB.prepare("SELECT id FROM products WHERE role = 'top' AND gender = 'women' AND id != ? ORDER BY id LIMIT 1").bind(W_TOP).first<{ id: number }>())!.id;
		const res = await get(W_TOP, `?styles=Office,Minimal,Classic&keep=${other}:${encodeURIComponent((await colours(other))[0].color)}`, { ...E, OUTFIT_LIMITER: shut });
		expect(res.status).toBe(400);
		const { details } = (await res.json()) as { details: { path: string[]; message: string }[] };
		expect(details[0].path).toEqual(["keep"]);
		expect(details[0].message).toContain("cannot go with");
		expect(f).not.toHaveBeenCalled();
	});

	it("a request word and role pull BM25 hits into the slot of that role", async () => {
		const f = stub();
		await get(W_TOP, "?styles=Office,Minimal,Classic&request=black%20blazer&request_role=outer");
		const layer = sent(f, "openrouter.ai").at(-1)!;
		expect(Object.values(layer.state.options as Record<string, { details: string }>).some((x) => x.details.split(" + ").at(-1)!.includes("| Blazer |"))).toBe(true);
	});

	it("a budget below every partner gives no combos (and still answers 200)", async () => {
		const f = stub();
		const price = (await env.DB.prepare("SELECT price FROM products WHERE id = ?").bind(W_TOP).first<{ price: number }>())!.price;
		const o = Outfit.parse(await (await get(W_TOP, `?styles=Office,Minimal,Classic&max_total=${price}`)).json());
		expect(o.combos).toEqual([]);
		expect(f).not.toHaveBeenCalled();
	});

	it("no combo total exceeds max_total", async () => {
		stub();
		const price = (await env.DB.prepare("SELECT price FROM products WHERE id = ?").bind(W_TOP).first<{ price: number }>())!.price;
		for (const mult of [1.5, 2, 2.5]) {
			const max = Math.round(price * mult);
			const o = Outfit.parse(await (await get(W_TOP, `?styles=Office,Minimal,Classic&max_total=${max}`)).json());
			for (const c of o.combos) expect(c.total).toBeLessThanOrEqual(max);
		}
	});

	describe("400 and 404", () => {
		it.each([
			["2 styles", "styles=Office,Minimal", "styles"],
			["4 styles", "styles=Office,Minimal,Classic,Sporty", "styles"],
			["a repeated style", "styles=Office,Office,Minimal", "styles"],
			["a style outside the union", "styles=Office,Minimal,Gothic", "styles"],
			["a season outside the 4", "season=monsoon", "season"],
			["a request role outside the 4", "request_role=shoes", "request_role"],
			["13 keywords", "keywords=a,b,c,d,e,f,g,h,i,j,k,l,m", "keywords"],
			["an occasion over 40 characters", `occasion=${"x".repeat(41)}`, "occasion"],
			["a request over 80 characters", `request=${"x".repeat(81)}`, "request"],
			["a budget that is not a positive integer", "max_total=0", "max_total"],
			["an unknown colour", "color=plaid", "color"],
			["3 kept pieces", "keep=1:Black,2:Black,3:Black", "keep"],
			["a kept piece without a colour", "keep=12", "keep"],
			["a kept id that is not a number", "keep=x:Black", "keep"],
			["a kept colour over 30 characters", `keep=12:${"x".repeat(31)}`, "keep"],
		])("%s", async (_n, qs, path) => {
			const f = stub();
			const res = await get(W_TOP, `?${qs}`);
			expect(res.status).toBe(400);
			const body = (await res.json()) as { error: string; details: { path: string[]; message: string }[] };
			expect(body.error).toBe("VALIDATION");
			expect(body.details[0].path).toEqual([path]);
			expect(f).not.toHaveBeenCalled();
		});

		it("a style the base's gender does not have (Boho on a men's item) names the men's list", async () => {
			stub();
			const res = await get(M_TOP, "?styles=Office,Minimal,Boho");
			expect(res.status).toBe(400);
			const { details } = (await res.json()) as { details: { message: string }[] };
			expect(details[0].message).toBe("exactly 3 of Smart casual, Office, Minimal, Classic, Relaxed weekend, Sporty, Streetwear, Outdoor");
		});

		it("an unknown id or a non-numeric one is a 404", async () => {
			stub();
			expect((await get(1)).status).toBe(404);
			expect((await get("abc")).status).toBe(404);
		});
	});

	describe("a failure is an explicit 502: no outfits, nothing cached, a log line without key text", () => {
		let warn: ReturnType<typeof vi.spyOn>;
		beforeEach(() => void (warn = vi.spyOn(console, "warn").mockImplementation(() => {})));
		afterEach(() => warn.mockRestore());
		const expectFailed = async (res: Response, code: string, status: string) => {
			expect(res.status).toBe(502);
			const body = (await res.json()) as { error: string; details: string };
			expect(body.error).toBe(code);
			expect(body).not.toHaveProperty("combos");
			expect(body.details).toContain(status);
			expect(JSON.stringify(body)).not.toContain(OR);
			expect(JSON.stringify(body)).not.toContain(AI);
			const logged = warn.mock.calls.flat().join("\n");
			expect(logged).toContain(code);
			expect(logged).toContain(status);
			expect(logged).not.toContain(OR);
			expect(logged).not.toContain(AI);
			expect(await cached()).toBe(0);
		};
		const TAP = "?styles=Office,Minimal,Classic";

		it("Jev answers non-2xx (the body may echo the key)", async () => {
			const f = stub({ jev: () => new Response(`bad key ${OR} / sk-proj-****abcd`, { status: 401 }) });
			const res = await get(W_TOP, TAP);
			expect(((await res.clone().json()) as { details: string }).details).toBe("upstream 401"); // never upstream text: a masked key would leak
			await expectFailed(res, "JEV_FAILED", "401");
			expect(f).toHaveBeenCalledTimes(3); // one attempt each, no retry
		});
		it("Jev times out", async () => {
			stub({ jev: () => Promise.reject(new DOMException("The operation timed out", "TimeoutError")) });
			await expectFailed(await get(W_TOP, TAP), "JEV_FAILED", "timeout");
		});
		it("Jev answer is malformed (an option has no probability)", async () => {
			stub({ jev: () => new Response(JSON.stringify({ answers: { pick: { probabilities: { o1: 1 } } } })) });
			await expectFailed(await get(W_TOP, TAP), "JEV_FAILED", "malformed");
		});
		it("Jev answer is not JSON", async () => {
			stub({ jev: () => new Response("<html>") });
			await expectFailed(await get(W_TOP, TAP), "JEV_FAILED", "malformed");
		});
		it("only the layer round fails", async () => {
			stub({ jev: (b, i) => (JSON.stringify(b).includes("finishes") ? new Response("down", { status: 503 }) : jevOk(b, i)) });
			await expectFailed(await get(W_TOP, TAP), "JEV_FAILED", "503");
		});
		it("no OPENROUTER_API_KEY: no request is made", async () => {
			const f = stub();
			await expectFailed(await get(W_TOP, TAP, { ...E, OPENROUTER_API_KEY: "" }), "JEV_FAILED", "no_key");
			expect(f).not.toHaveBeenCalled();
		});
		it("step 0 answers non-2xx: Jev is never called", async () => {
			const f = stub({ openai: () => new Response(`Incorrect API key provided: sk-proj-****abcd`, { status: 429 }) });
			const res = await get(W_TOP);
			expect(JSON.stringify(await res.clone().json())).not.toContain("****");
			await expectFailed(res, "STYLE_FAILED", "429");
			expect(sent(f, "openrouter.ai")).toHaveLength(0);
		});
		it("step 0 times out", async () => {
			stub({ openai: () => Promise.reject(new DOMException("The operation timed out", "TimeoutError")) });
			await expectFailed(await get(W_TOP), "STYLE_FAILED", "timeout");
		});
		it.each([
			["a duplicate style", { first: "Office", second: "Office", third: "Minimal" }],
			["a style outside the base's list", { first: "Office", second: "Minimal", third: "Outdoor" }],
			["a missing style", { first: "Office", second: "Minimal" }],
		])("step 0 answers %s", async (_n, answer) => {
			const f = stub({ openai: () => new Response(JSON.stringify({ output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(answer) }] }] })) });
			await expectFailed(await get(W_TOP), "STYLE_FAILED", "malformed");
			expect(sent(f, "openrouter.ai")).toHaveLength(0);
		});
	});

	describe("step 0 without an OpenAI key (local dev): the vite proxy of the request's own origin", () => {
		const dev = { ...E, OPENAI_API_KEY: "sk-replace-me" };
		it("streams the Responses body to /api/brain/codex and reads the SSE deltas", async () => {
			const f = stub();
			const o = Outfit.parse(await (await get(W_TOP, "", dev)).json());
			expect(o.styles).toHaveLength(3);
			expect(f.mock.calls.some((c) => String(c[0]).includes("api.openai.com"))).toBe(false);
			const call = f.mock.calls.find((c) => String(c[0]) === "http://localhost/api/brain/codex")!;
			expect(JSON.parse(call[1].body as string)).toMatchObject({ stream: true, instructions: expect.any(String), model: BRAIN });
			expect(JSON.stringify(call[1].headers)).not.toContain("Authorization");
		});
		it("a response.failed or error event is STYLE_FAILED", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			for (const ev of [{ type: "response.failed", response: { error: { message: "nope" } } }, { type: "error", message: "nope" }]) {
				stub({ codex: () => sseOf({ type: "response.output_text.delta", delta: "{" }, ev) });
				const res = await get(W_TOP, "", dev);
				expect(res.status).toBe(502);
				expect(((await res.json()) as { error: string }).error).toBe("STYLE_FAILED");
			}
			expect(await cached()).toBe(0);
			vi.restoreAllMocks();
		});
	});
});
