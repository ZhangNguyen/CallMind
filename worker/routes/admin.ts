import { Hono, type Context } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import type { ZodType } from "zod";
import { AdminProductCreate, AdminProductUpdate, AdminVariants, type ApiError } from "../../shared/contracts";
import { createProduct, deactivateProduct, getAdminProduct, getStats, listAdminProducts, replaceVariants, updateProduct, type Fail } from "../db/admin";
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

const STATUS = { NOT_FOUND: 404, CATEGORY: 400, CONFLICT: 409 } as const;
const fail = (c: Context, f: Fail) => c.json<ApiError>({ error: f.error === "CATEGORY" ? "VALIDATION" : f.error, ...(f.error === "CATEGORY" && { details: [{ path: ["category"], message: "unknown category" }] }) }, STATUS[f.error]);

// Parses the JSON body with a zod schema; a bad body is a 400 with the issues.
async function body<T>(c: Context, schema: ZodType<T>): Promise<{ data: T } | { res: Response }> {
	const r = schema.safeParse(await c.req.json().catch(() => null));
	return r.success ? { data: r.data } : { res: c.json<ApiError>({ error: "VALIDATION", details: r.error.issues }, 400) };
}
const idOf = (c: Context) => (/^\d+$/.test(c.req.param("id") ?? "") ? Number(c.req.param("id")) : null);

admin.get("/products", async (c) => c.json(await listAdminProducts(c.env)));

admin.post("/products", async (c) => {
	const b = await body(c, AdminProductCreate);
	if ("res" in b) return b.res;
	const r = await createProduct(c.env, b.data);
	return "error" in r ? fail(c, r) : c.json(await getAdminProduct(c.env, r.id), 201);
});

admin.get("/products/:id", async (c) => {
	const id = idOf(c);
	const p = id === null ? null : await getAdminProduct(c.env, id);
	return p ? c.json(p) : fail(c, { error: "NOT_FOUND" });
});

admin.put("/products/:id", async (c) => {
	const id = idOf(c);
	if (id === null) return fail(c, { error: "NOT_FOUND" });
	const b = await body(c, AdminProductUpdate);
	if ("res" in b) return b.res;
	const { isActive, ...input } = b.data;
	const r = await updateProduct(c.env, id, input, isActive);
	return r ? fail(c, r) : c.json(await getAdminProduct(c.env, id));
});

admin.delete("/products/:id", async (c) => {
	const id = idOf(c);
	return id !== null && (await deactivateProduct(c.env, id)) ? c.body(null, 204) : fail(c, { error: "NOT_FOUND" });
});

admin.put("/products/:id/variants", async (c) => {
	const id = idOf(c);
	if (id === null) return fail(c, { error: "NOT_FOUND" });
	const b = await body(c, AdminVariants);
	if ("res" in b) return b.res;
	const r = await replaceVariants(c.env, id, b.data);
	return "error" in r ? fail(c, r) : c.json(r);
});

// Image upload: the type comes from the file's magic bytes, never from the client's Content-Type.
const MAX_IMAGE = 5 * 1024 * 1024;
const startsWith = (b: Uint8Array, sig: (number | null)[], at = 0) => sig.every((x, i) => x === null || b[at + i] === x);
function sniff(b: Uint8Array): { ext: string; type: string } | null {
	if (startsWith(b, [0xff, 0xd8, 0xff])) return { ext: "jpg", type: "image/jpeg" };
	if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { ext: "png", type: "image/png" };
	if (startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8)) return { ext: "webp", type: "image/webp" };
	return null;
}

admin.post("/images", async (c) => {
	// Cheap early reject before buffering; the exact size is checked on the file below. 64 KB slack covers multipart framing.
	if (Number(c.req.header("content-length")) > MAX_IMAGE + 65_536) return c.json<ApiError>({ error: "TOO_LARGE" }, 413);
	const form = await c.req.parseBody().catch(() => null);
	const file = form?.file;
	if (!(file instanceof File)) return c.json<ApiError>({ error: "VALIDATION", details: [{ path: ["file"], message: "file required" }] }, 400);
	if (file.size > MAX_IMAGE) return c.json<ApiError>({ error: "TOO_LARGE" }, 413);
	const bytes = new Uint8Array(await file.arrayBuffer());
	const kind = sniff(bytes);
	if (!kind) return c.json<ApiError>({ error: "UNSUPPORTED_TYPE" }, 415);
	const key = `${crypto.randomUUID()}.${kind.ext}`;
	await c.env.IMAGES.put(key, bytes, { httpMetadata: { contentType: kind.type } });
	return c.json({ url: `/api/images/${key}` }, 201);
});
