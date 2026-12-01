import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import app from "../index";

describe("api basics", () => {
	it("GET /api/health returns ok", async () => {
		const res = await app.request("/api/health", {}, env);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });
	});

	it("unknown /api route returns JSON 404", async () => {
		const res = await app.request("/api/x", {}, env);
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ error: "NOT_FOUND" });
	});
});
