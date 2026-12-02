import { createMiddleware } from "hono/factory";
import { getCookie } from "hono/cookie";
import type { ApiError } from "../../shared/contracts";
import type { Env } from "../env";

export const COOKIE = "cm_admin";
export const MAX_AGE = 7 * 24 * 3600; // seconds, matches the cookie's Max-Age

const enc = new TextEncoder();
const hmac = async (secret: string, data: string) => {
	const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
};
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
// Callers pass 32-byte digests, so the loop never depends on secret data.
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.reduce((d, x, i) => d | (x ^ b[i]!), 0) === 0;

/** Cookie value `exp.hmac`; `exp` is unix seconds. */
export async function signSession(secret: string, exp: number): Promise<string> {
	return `${exp}.${hex(await hmac(secret, String(exp)))}`;
}

export async function verifySession(secret: string, token: string, now: number): Promise<boolean> {
	const [exp, sig, ...rest] = token.split(".");
	if (!secret || !exp || !sig || rest.length || !/^\d+$/.test(exp) || Number(exp) <= now) return false;
	const expected = await signSession(secret, Number(exp));
	// Digest both strings first, so the compare is constant-time over equal-length values.
	return same(await hmac(secret, expected), await hmac(secret, token));
}

/** Password check: HMAC both values with the session secret and compare the digests. */
export async function passwordMatches(env: Env, given: string): Promise<boolean> {
	if (!env.ADMIN_PASSWORD || !env.ADMIN_SESSION_SECRET) return false; // fail closed
	return same(await hmac(env.ADMIN_SESSION_SECRET, given), await hmac(env.ADMIN_SESSION_SECRET, env.ADMIN_PASSWORD));
}

export const requireAdmin = createMiddleware<{ Bindings: Env }>(async (c, next) => {
	const token = getCookie(c, COOKIE);
	if (!token || !(await verifySession(c.env.ADMIN_SESSION_SECRET, token, Math.floor(Date.now() / 1000)))) return c.json<ApiError>({ error: "UNAUTHORIZED" }, 401);
	await next();
});
