import { Hono } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import type { ApiError } from "../../shared/contracts";
import { getStats } from "../db/admin";
import type { Env } from "../env";
import { COOKIE, MAX_AGE, passwordMatches, requireAdmin, signSession } from "../lib/auth";

export const admin = new Hono<{ Bindings: Env }>();

admin.post("/login", async (c) => {
	// Rate limit before any password work (shortcut: shares VOICE_LIMITER's 5/60s).
	if (!(await c.env.VOICE_LIMITER.limit({ key: "admin-login" })).success) return c.json<ApiError>({ error: "RATE_LIMITED" }, 429);
	const body = await c.req.json<{ password?: unknown }>().catch(() => null);
	if (typeof body?.password !== "string" || !(await passwordMatches(c.env, body.password))) return c.json<ApiError>({ error: "UNAUTHORIZED" }, 401);
	const token = await signSession(c.env.ADMIN_SESSION_SECRET, Math.floor(Date.now() / 1000) + MAX_AGE);
	setCookie(c, COOKIE, token, { httpOnly: true, secure: true, sameSite: "Strict", path: "/", maxAge: MAX_AGE });
	return c.body(null, 204);
});

admin.use("*", async (c, next) => (c.req.path.endsWith("/login") ? next() : requireAdmin(c, next)));

admin.post("/logout", (c) => {
	deleteCookie(c, COOKIE, { path: "/", secure: true });
	return c.body(null, 204);
});

admin.get("/stats", async (c) => c.json(await getStats(c.env)));
