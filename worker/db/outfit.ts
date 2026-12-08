// The graph outfit recommender on D1: a port of bench/graph/{candidates,assemble}.py (worker/test/outfit.golden.test.ts proves they agree).
import type { Outfit } from "../../shared/contracts";
import { normalizeVi } from "../../shared/rules";
import { STYLES } from "../../shared/styles";
import type { Env } from "../env";
import { contextKey, coreBody, jevKeyOf, layerBody, PARAMS, type Cand, type Ctx, type Item, type Photo } from "../lib/jev";
import { decide, photo, pickStyles, UpstreamError } from "../lib/rerank";
import { ftsMatch, isDetailPhoto, summarize, type ImageRow, type VariantRow } from "./catalog";

export const SEASONS = ["spring", "summer", "autumn", "winter"];
export const ROLES = ["top", "bottom", "dress", "outer"];
// Out-of-sample cosine thresholds of the embedding (seed/graph_catalog.json meta; the golden test checks them against the Python data).
export const P10 = 0.3305037319660187;
export const P25 = 0.4449702203273773;

type Full = Item & { slug: string; category: string; vec: string };
type Slot = { code: number; cos: number }[];
type Chain = { style: string; code: number | null; layer: number | null; layerColour?: string; drop?: boolean };
export type Failed = { failed: "JEV_FAILED" | "STYLE_FAILED"; status: number | string; reason: string };

const marks = (n: number) => Array(n).fill("?").join(",");
const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);

// roles of the first slot, of the second slot (null: none) -- candidates.slots_for
const slotsFor = (b: Item): [string[], string[] | null] =>
	({ top: [["bottom"], ["outer"]], bottom: [["top"], ["outer"]], dress: [["outer"], null], outer: [b.gender === "women" ? ["top", "dress"] : ["top"], ["bottom"]] } as Record<string, [string[], string[] | null]>)[b.role];

async function loadItems(db: D1Database, codes: number[]): Promise<Map<number, Full>> {
	const m = marks(codes.length);
	const [ps, cs] = await db.batch([
		db.prepare(`SELECT p.id, p.slug, p.name, c.name AS category, p.ptype, p.role, p.gender, p.section, p.description, p.price, p.vec FROM products p JOIN categories c ON c.id = p.category_id WHERE p.is_active = 1 AND p.id IN (${m})`).bind(...codes),
		// catalog colours in sale order (product_images.sort), with their baskets
		db.prepare(`SELECT i.product_id, i.color, i.url, s.n FROM product_images i JOIN color_sales s ON s.product_id = i.product_id AND s.color = i.color WHERE i.product_id IN (${m}) ORDER BY i.product_id, i.sort`).bind(...codes),
	]);
	const out = new Map<number, Full>();
	for (const p of ps.results as unknown as (Omit<Full, "code" | "desc" | "colours"> & { id: number; description: string })[]) {
		const { id, description, ...rest } = p;
		out.set(id, { ...rest, code: id, desc: description, colours: [] });
	}
	for (const c of cs.results as unknown as { product_id: number; color: string; url: string; n: number }[]) out.get(c.product_id)?.colours.push({ name: c.color, n: c.n, image: c.url });
	return out;
}

/** The candidate codes of one slot, best first (candidates.slot_candidates). The stored no-context pool answers when neither a budget nor a request touches the slot. */
async function slotCodes(db: D1Database, base: Full, roles: string[], ctx: Ctx, stored: Record<string, [number, number, string][]> | undefined): Promise<Slot> {
	const room = ctx.budget === null ? null : ctx.budget - base.price;
	const explicit = (ctx.request_role !== null && roles.includes(ctx.request_role)) || ctx.keywords.length > 0;
	const pooled = stored?.[roles.join("+")];
	if (room === null && !explicit && pooled?.length) return pooled.map(([code, cos]) => ({ code, cos }));

	const rows = (await db.prepare(`SELECT id, vec FROM products WHERE is_active = 1 AND gender = ? AND role IN (${marks(roles.length)}) AND id != ?${room === null ? "" : " AND price <= ?"}`).bind(base.gender, ...roles, base.code, ...(room === null ? [] : [room])).all<{ id: number; vec: string }>()).results;
	const bv = JSON.parse(base.vec) as number[];
	const cos = new Map(rows.map((r) => [r.id, dot(bv, JSON.parse(r.vec))]));
	let hits: number[] = [];
	if (explicit) {
		const text = [ctx.request_role !== null && roles.includes(ctx.request_role) ? ctx.request ?? "" : "", ...ctx.keywords].join(" ");
		const words = normalizeVi(text).split(" ").filter((w) => /[a-z0-9]/.test(w)).slice(0, 8);
		if (words.length) {
			const q = ftsMatch(words);
			const found = await db.prepare(`SELECT products_fts.rowid AS id FROM products_fts JOIN products p ON p.id = products_fts.rowid WHERE products_fts MATCH ? AND p.role IN (${marks(roles.length)}) AND p.gender = ? ORDER BY bm25(products_fts, 10, 1) LIMIT ?`).bind(q, ...roles, base.gender, PARAMS.bm25Hits).all<{ id: number }>();
			hits = found.results.map((r) => r.id).filter((c) => cos.has(c));
		}
	}
	const nbrs = (await db.prepare("SELECT b FROM graph_edges WHERE a = ? ORDER BY w DESC").bind(base.code).all<{ b: number }>()).results
		.map((r) => r.b).filter((c) => cos.has(c) && (!explicit || hits.includes(c))).slice(0, PARAMS.neighbours);
	const near = [...cos.keys()].filter((c) => cos.get(c)! >= P10).sort((a, b) => Number(cos.get(a)! < P25) - Number(cos.get(b)! < P25) || cos.get(b)! - cos.get(a)!);
	const ranking = [...hits].sort((a, b) => cos.get(b)! - cos.get(a)!);
	if (!explicit || ranking.length < PARAMS.perSlot) ranking.push(...near);
	let out = [...new Set([...nbrs, ...ranking])].slice(0, PARAMS.perSlot);
	if (!out.length) out = [...cos.keys()].sort((a, b) => cos.get(b)! - cos.get(a)!).slice(0, PARAMS.perSlot); // never an empty slot while the pool has items
	return out.map((code) => ({ code, cos: cos.get(code)! }));
}

// Chains in style-rank order; each takes its highest-probability option not taken before (ties: higher cos); null when none is free (assemble.resolve).
function resolve(probs: Record<string, number>[], cos: Map<string, number>, repeatNone: boolean): (string | null)[] {
	const taken = new Set<string>();
	return probs.map((p) => {
		const pick = Object.keys(p).sort((a, b) => p[b] - p[a] || (cos.get(b) ?? 0) - (cos.get(a) ?? 0)).find((o) => !taken.has(o) || (o === "none" && repeatNone));
		if (pick === undefined) return null;
		taken.add(pick);
		return pick;
	});
}

/**
 * Graph outfits around one product (3 style chains: core, then layer). null: unknown or inactive id. Not Outfit: `invalid` (colour) and `invalidStyles` (the
 * given labels) are 400s, `failed` a Jev or step-0 failure (no outfits, nothing cached).
 * `styles` = the 3 the voice brain chose; without them step 0 picks (UI tap). `origin` = the request's origin, for the local dev proxy of step 0.
 * `keep` = up to 2 pieces (id + colour) every outfit must contain, each in the slot of its role; one that cannot is `invalidKeep` (a sentence the voice can say, a 400).
 */
export async function suggestOutfitGraph(env: Env, id: number, colour: string | undefined, ctx: Ctx, styles?: string[], origin = "", keep: { id: number; colour: string }[] = []): Promise<Outfit | null | { invalid: string[] } | { invalidStyles: string[] } | { invalidKeep: string } | { limited: true } | Failed> {
	const db = env.DB;
	const t0 = Date.now();
	const [loaded, poolRow] = await Promise.all([loadItems(db, [id, ...keep.map((k) => k.id)]), db.prepare("SELECT pool FROM graph_pool WHERE base_id = ?").bind(id).first<{ pool: string }>()]);
	const base = loaded.get(id);
	if (!base?.colours.length) return null;
	const names = base.colours.map((c) => c.name);
	const want = colour?.trim().toLowerCase();
	const bc = want ? names.find((n) => n.toLowerCase() === want) : names[0];
	if (!bc) return { invalid: names };
	const labels = STYLES[base.gender as "women" | "men"];
	if (styles && (styles.length !== 3 || new Set(styles).size !== 3 || styles.some((s) => !labels.includes(s)))) return { invalidStyles: labels };

	// kept pieces: each fills the slot of its role (core or next); checked before the cache and the limiter
	const [coreRoles, nextRoles] = slotsFor(base);
	const pins: { item: Full; colour: string; slot: "core" | "next" }[] = [];
	for (const k of keep) {
		const p = loaded.get(k.id);
		const col = p?.colours.find((c) => c.name.toLowerCase() === k.colour.trim().toLowerCase())?.name;
		const slot = p && (coreRoles.includes(p.role) ? "core" : nextRoles?.includes(p.role) ? "next" : null);
		const why = !p ? "One of those pieces is not in the shop."
			: p.code === id ? "The base piece cannot also be a kept piece."
			: p.gender !== base.gender ? `${p.name} is ${p.gender === "men" ? "menswear" : "womenswear"} and cannot go with this ${base.gender === "men" ? "menswear" : "womenswear"} piece.`
			: !col ? `${p.name} does not come in ${k.colour}. Available colours: ${p.colours.map((c) => c.name).join(", ")}.`
			: !slot ? `That ${p.role} cannot go with ${base.role === "dress" ? "a dress: a dress outfit only adds an outer layer" : `this ${base.role}: it only adds ${[...coreRoles, ...(nextRoles ?? [])].join(" or ")}`}.`
			: pins.some((x) => x.slot === slot) ? "Only one kept piece can fill each place of the outfit."
			: "";
		if (why) return { invalidKeep: why };
		pins.push({ item: p!, colour: col!, slot: slot! });
	}
	const pinCore = pins.find((x) => x.slot === "core"), pinNext = pins.find((x) => x.slot === "next");
	const keepResolved = pins.map((x) => ({ id: x.item.code, colour: x.colour }));

	const images = env.JEV_IMAGES === "1";
	const key = await contextKey(id, bc, ctx, styles ?? null, images, keepResolved);
	const hit = await db.prepare("SELECT outfits FROM outfit_cache WHERE key = ?").bind(key).first<{ outfits: string }>();
	if (hit) {
		const o = JSON.parse(hit.outfits) as Outfit;
		// rows cached before the detail-photo rule: drop those combos here too (a combo item's image is its chosen colour's photo)
		return { ...o, combos: o.combos.filter((c) => !c.items.some((x) => !keep.some((k) => k.id === x.product.id) && isDetailPhoto(x.product.image))) };
	}
	// A miss pays for step 0 and up to 6 Jev calls, and any changed parameter is a miss: cap it before the first upstream call (global key, like brain).
	if (!(await env.OUTFIT_LIMITER.limit({ key: "outfit" })).success) return { limited: true };

	let call: Failed["failed"] = "STYLE_FAILED";
	let cost = 0;
	try {
		// step 0
		const chosen = styles ?? (await pickStyles(env, base, bc, ctx, labels, AbortSignal.timeout(PARAMS.style.timeoutS * 1000), origin)).styles;
		call = "JEV_FAILED";

		const dress = base.role === "dress";
		const stored = poolRow ? (JSON.parse(poolRow.pool) as Record<string, [number, number, string][]>) : undefined;
		const [rawCore, rawNext] = await Promise.all([pinCore ? [] : slotCodes(db, base, coreRoles, ctx, stored), nextRoles && !pinNext ? slotCodes(db, base, nextRoles, ctx, stored) : []]);
		const items = await loadItems(db, [...new Set([...rawCore, ...rawNext].map((c) => c.code))]);
		for (const x of pins) items.set(x.item.code, x.item);
		const it = (code: number) => items.get(code)!;

		// candidate colours: highest shrunk co-purchase lift against the base colour (and the core's colour in round 2), else the most-sold colour
		const tables = new Map<string, Promise<Map<string, [number, number]>>>();
		const table = (g: string, br: string, cr: string, col: string) => {
			const k = [g, br, cr, col].join("|");
			if (!tables.has(k)) tables.set(k, db.prepare("SELECT cand_color, n_ab, lift FROM color_pairs WHERE gender = ? AND base_role = ? AND cand_role = ? AND base_color = ?").bind(g, br, cr, col).all<{ cand_color: string; n_ab: number; lift: number }>().then((r) => new Map(r.results.map((x) => [x.cand_color, [x.n_ab, x.lift] as [number, number]]))));
			return tables.get(k)!;
		};
		const pickColour = async (cand: Item, core?: Cand): Promise<string> => {
			const ts = [await table(base.gender, base.role, cand.role, bc)];
			if (core) ts.push(await table(base.gender, core.role, cand.role, core.colour));
			let best: [number, number, string] | null = null;
			for (const c of cand.colours) {
				const s = ts.flatMap((t) => {
					const e = t.get(c.name); // shrunk lift: rare colours need evidence
					return e ? [(e[0] + PARAMS.colour.prior) / (e[0] / e[1] + PARAMS.colour.prior)] : [];
				});
				if (!s.length) continue;
				const sc = s.reduce((a, b) => a + b, 0) / s.length;
				if (sc >= PARAMS.colour.minLift && (!best || sc > best[0] || (sc === best[0] && c.n > best[1]))) best = [sc, c.n, c.name];
			}
			return best ? best[2] : cand.colours.reduce((m, c) => (c.n > m.n ? c : m)).name;
		};
		const cands = async (slot: Slot, core?: Cand): Promise<Cand[]> => Promise.all(slot.map(async (s) => ({ ...it(s.code), colour: await pickColour(it(s.code), core) })));

		const shots = new Map<string, ReturnType<Photo>>();
		const ph: Photo | null = images ? (x, c) => shots.get(jevKeyOf(x, c))! : null;
		const warm = async (pairs: [Item, string][]) => {
			if (!images) return;
			await Promise.all(pairs.map(async ([x, c]) => {
				const k = jevKeyOf(x, c);
				if (shots.has(k)) return;
				const p = await photo(env, k);
				if (!p) throw new UpstreamError("missing_photo", k);
				shots.set(k, p);
			}));
		};
		const ask = async (b: Parameters<typeof decide>[1]) => {
			const r = await decide(env, b, AbortSignal.timeout(PARAMS.jev.timeoutS * 1000));
			cost += r.cost ?? 0;
			return r.probs;
		};

		// round 1: the core slot (a dress base: its outer, with "none" allowed), one chain per style
		const core = pinCore ? [{ ...pinCore.item, colour: pinCore.colour }] : await cands(rawCore);
		const chains: Chain[] = [];
		if (pinCore) { // a kept piece bypasses Jev: every style gets it (resolve would hand each chain a different pick)
			for (const style of chosen) chains.push(dress ? { style, code: null, layer: pinCore.item.code, layerColour: pinCore.colour } : { style, code: pinCore.item.code, layer: null });
		} else if (core.length) {
			await warm([[base, bc], ...core.map((c): [Item, string] => [c, c.colour])]);
			const probs = await Promise.all(chosen.map((s) => ask(coreBody(base, bc, ctx, s, core, ph, dress))));
			resolve(probs, new Map(core.map((c) => [`o${c.code}`, rawCore.find((r) => r.code === c.code)!.cos])), !dress).forEach((pick, i) => {
				if (pick === null) return;
				const code = pick === "none" ? null : Number(pick.slice(1));
				chains.push({ style: chosen[i], code: dress ? null : code, layer: dress ? code : null }); // a dress base has no core: its pick is the layer slot
			});
		}

		// round 2: the next slot, shared candidates, colours per chain against the base and that chain's core
		const need = dress ? [] : chains.filter((c) => it(c.code!).role !== "dress");
		if (need.length && nextRoles) {
			if (pinNext) for (const ch of need) { ch.layer = pinNext.item.code; ch.layerColour = pinNext.colour; }
			else if (rawNext.length) {
				const per = await Promise.all(need.map(async (ch) => {
					const k: Cand = { ...it(ch.code!), colour: core.find((c) => c.code === ch.code)!.colour };
					const lc = await cands(rawNext, k);
					await warm([[base, bc], [k, k.colour], ...lc.map((c): [Item, string] => [c, c.colour])]);
					return { lc, probs: await ask(layerBody(base, bc, k, ctx, ch.style, lc, base.role !== "outer", ph)) }; // an outer base needs its bottom
				}));
				resolve(per.map((p) => p.probs), new Map(rawNext.map((r) => [`o${r.code}`, r.cos])), true).forEach((pick, i) => {
					const ch = need[i];
					if (pick === null) ch.drop = true;
					else if (pick !== "none") {
						ch.layer = Number(pick.slice(1));
						ch.layerColour = per[i].lc.find((c) => c.code === ch.layer)!.colour;
					}
				});
			} else for (const ch of need) ch.drop = base.role === "outer"; // no candidate at all: an optional slot means "no layer"; a required bottom drops the chain
		}

		// each partner fits the budget room alone, so only the sum can still break the budget
		const built = chains.filter((c) => !c.drop).map((ch) => {
			const colourOf = (code: number) => core.find((c) => c.code === code)!.colour;
			const picks: [number, string][] = [[id, bc]];
			if (ch.code !== null) picks.push([ch.code, colourOf(ch.code)]);
			if (ch.layer !== null) picks.push([ch.layer, ch.layerColour ?? colourOf(ch.layer)]);
			return { style: ch.style, picks };
		}).filter((o) => ctx.budget === null || o.picks.reduce((s, [c]) => s + (c === id ? base : it(c)).price, 0) <= ctx.budget)
			.filter((o, i, all) => all.findIndex((x) => JSON.stringify(x.picks) === JSON.stringify(o.picks)) === i) // both slots kept: one combo
			.filter((o) => !o.picks.some(([c, col]) => c !== id && !pins.some((x) => x.item.code === c) && isDetailPhoto(it(c).colours.find((x) => x.name === col)!.image))); // the customer sees the photo; filtering after Jev leaves every Jev request unchanged
		const codes = [...new Set(built.flatMap((o) => o.picks.map(([c]) => c)))];
		const m = marks(codes.length);
		const [vs, imgs, sets] = await db.batch([
			db.prepare(`SELECT product_id, color AS vi, color, color_hex, size, stock FROM variants WHERE product_id IN (${m}) ORDER BY id`).bind(...codes),
			db.prepare(`SELECT product_id, color, url FROM product_images WHERE product_id IN (${m}) ORDER BY sort, id`).bind(...codes),
			db.prepare(`SELECT a, b FROM graph_edges WHERE is_set = 1 AND a IN (${m}) AND b IN (${m})`).bind(...codes, ...codes),
		]);
		const setPairs = new Set((sets.results as { a: number; b: number }[]).map((r) => `${r.a}-${r.b}`));
		const get = (code: number): Full => (code === id ? base : it(code));
		const summary = (code: number, col: string) => {
			const p = get(code);
			const row = { id: code, slug: p.slug, name: p.name, category: p.category, gender: p.gender as "men" | "women", price: p.price };
			const s = summarize(row, (vs.results as VariantRow[]).filter((v) => v.product_id === code), (imgs.results as ImageRow[]).filter((i) => i.product_id === code));
			return { ...s, image: s.colors.find((c) => c.name === col)?.image ?? s.image }; // photo of the chosen colour
		};
		const out: Outfit = {
			base: summary(id, bc),
			color: bc,
			styles: chosen,
			combos: built.map(({ style, picks }) => {
				const cs = picks.map(([c]) => c);
				const isSet = cs.some((x, i) => cs.slice(i + 1).some((y) => setPairs.has(`${x}-${y}`)));
				return {
					items: picks.slice(1).map(([c, col]) => ({ product: summary(c, col), color: col, role: get(c).role as Outfit["combos"][number]["items"][number]["role"] })),
					total: picks.reduce((sum, [c]) => sum + get(c).price, 0),
					style,
					reason: isSet ? "Matching set" : style,
				};
			}),
		};
		await db.prepare("INSERT OR REPLACE INTO outfit_cache (key, base_id, context, outfits, created_at) VALUES (?, ?, ?, ?, ?)").bind(key, id, JSON.stringify({ colour: bc, ctx, styles: styles ?? null, images, ...(keepResolved.length ? { keep: keepResolved } : {}) }), JSON.stringify(out), new Date().toISOString()).run();
		console.log(`outfit base=${id} ms=${Date.now() - t0} cost=${cost || "-"}`);
		return out;
	} catch (e) {
		if (!(e instanceof UpstreamError)) throw e;
		console.warn(`outfit ${call} base=${id} status=${e.status} ms=${Date.now() - t0}`);
		return { failed: call, status: e.status, reason: e.reason };
	}
}
