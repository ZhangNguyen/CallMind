import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../env";
import { rerank, type Candidate } from "../lib/rerank";

const E = { ...env, OPENROUTER_API_KEY: "sk-or-test", JEV_MODEL: "typesafe/jev-1.14", JEV_MIN_SCORE: "0.5", JEV_IMAGES: "1", JEV_TIMEOUT_MS: "6000" } as unknown as Env;
const cand = (id: number, image?: string): Candidate => ({ id, text: `product ${id}`, image });
const answers = (p: Record<number, number>) =>
	new Response(JSON.stringify({ answers: Object.fromEntries(Object.entries(p).map(([id, v]) => [`p${id}`, { type: "noul", noul: v }])), usage: { cost: 0.0001 } }));
const body = (fetchMock: ReturnType<typeof vi.fn>) => JSON.parse(fetchMock.mock.calls.find((c) => String(c[0]).includes("openrouter"))![1].body as string);
const stub = (impl: (url: string, init: RequestInit) => Promise<Response>) => {
	const f = vi.fn(impl);
	vi.stubGlobal("fetch", f);
	return f;
};

afterEach(() => vi.unstubAllGlobals());

describe("rerank", () => {
	it("keeps only candidates above the threshold, best first", async () => {
		const f = stub(async () => answers({ 1: 0.9, 2: 0.3, 3: 0.7, 4: 0.5 }));
		const r = await rerank(E, "áo trắng", [1, 2, 3, 4].map((i) => cand(i)), "https://shop.example");
		expect(r.path).toBe("jev");
		expect(r.items.map((c) => c.id)).toEqual([1, 3, 4]);
		expect(f.mock.calls[0][0]).toBe("https://openrouter.ai/api/alpha/decisions");
		expect((f.mock.calls[0][1].headers as Record<string, string>).Authorization).toBe("Bearer sk-or-test");
		expect(body(f).model).toBe("typesafe/jev-1.14");
		expect(Object.keys(body(f).questions)).toEqual(["p1", "p2", "p3", "p4"]); // one request, one question each
	});

	describe("falls back to bm25 order (first 12) on", () => {
		const many = Array.from({ length: 15 }, (_, i) => cand(i + 1));
		const expectBm25 = async (e: Env) => {
			const r = await rerank(e, "q", many, "https://shop.example");
			expect(r.path).toBe("bm25");
			expect(r.items.map((c) => c.id)).toEqual(many.slice(0, 12).map((c) => c.id));
		};
		it("no key (and makes no request)", async () => {
			const f = stub(async () => answers({}));
			await expectBm25({ ...E, OPENROUTER_API_KEY: "" });
			expect(f).not.toHaveBeenCalled();
		});
		it("a non-2xx answer", async () => {
			stub(async () => new Response("nope", { status: 500 }));
			await expectBm25(E);
		});
		it("bad JSON", async () => {
			stub(async () => new Response("<html>"));
			await expectBm25(E);
		});
		it("a timeout", async () => {
			stub((_u, init) => new Promise((_res, rej) => init.signal!.addEventListener("abort", () => rej(init.signal!.reason))));
			await expectBm25({ ...E, JEV_TIMEOUT_MS: "20" });
		});
	});

	it("sends one JPEG photo per candidate (matched colour) as a data URL, and none when JEV_IMAGES=0", async () => {
		const cs = [cand(1, "/products/1-black.webp"), cand(2, "/products/2-white.webp")];
		const photoFetch = (url: string) => (url.includes("openrouter") ? answers({ 1: 1, 2: 1 }) : new Response(new Uint8Array([1, 2, 3])));
		const f = stub(async (url) => photoFetch(url));
		await rerank(E, "q", cs, "https://shop.example");
		expect(f.mock.calls.map((c) => String(c[0])).filter((u) => !u.includes("openrouter")).sort()).toEqual([
			"https://shop.example/products/jev/1-black.jpg",
			"https://shop.example/products/jev/2-white.jpg",
		]);
		expect(JSON.stringify(body(f)).split("data:image/jpeg;base64,AQID")).toHaveLength(3);

		const f0 = stub(async (url) => photoFetch(url));
		await rerank({ ...E, JEV_IMAGES: "0" }, "q", cs, "https://shop.example");
		expect(JSON.stringify(body(f0))).not.toContain("image_url");
		expect(f0).toHaveBeenCalledTimes(1);
	});

	it("falls back to bm25 order when JEV_MIN_SCORE or JEV_TIMEOUT_MS is not a number", async () => {
		const cs = [1, 2, 3].map((i) => cand(i));
		for (const bad of [{ JEV_MIN_SCORE: "abc" }, { JEV_TIMEOUT_MS: "" }]) {
			stub(async () => answers({ 1: 0.9, 2: 0.9, 3: 0.9 }));
			const r = await rerank({ ...E, ...bad }, "q", cs, "https://shop.example");
			expect(r.path, JSON.stringify(bad)).toBe("bm25");
			expect(r.items).toHaveLength(3);
		}
	});
});
