import { env } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import seedSql from "../../seed/seed.sql?raw";
import { Outfit } from "../../shared/contracts";
import { blend, cobuyNorm } from "../db/outfit";
import app from "../index";
import { resetDb } from "./helpers/db";

const get = (id: number | string, qs = "") => app.request(`/api/products/${id}/outfit${qs}`, {}, env);
const outfit = async (id: number, qs = "") => Outfit.parse(await (await get(id, qs)).json());
const flat = (o: Outfit) => o.combos.flatMap((c) => c.items);
const itemIds = async (id: number, qs = "") => flat(await outfit(id, qs)).map((i) => i.product.id);

type Col = { vi: string; en: string; hex: string; stock?: number };
const RED: Col = { vi: "đỏ", en: "red", hex: "#c0392b" };
const GREEN: Col = { vi: "xanh lá", en: "green", hex: "#27ae60" };
const BLACK: Col = { vi: "đen", en: "black", hex: "#111111" };
const Z = 9000; // fixture ids Z..Z+999: below every seed id (H&M article ids)
const mk = (id: number, o: { role?: string; pattern?: string; occasions?: string[]; active?: number; colors?: Col[]; price?: number } = {}) => [
	env.DB.prepare(
		"INSERT INTO products (id, slug, name, name_en, category_id, gender, price, occasions, search_text, is_active, role, pattern, seasons) VALUES (?, ?, ?, ?, (SELECT MIN(id) FROM categories), 'unisex', ?, ?, 'x', ?, ?, ?, '[\"quanh-nam\"]')",
	).bind(id, `t-${id}`, `Áo thử ${id}`, `Test item ${id}`, o.price ?? 100000, JSON.stringify(o.occasions ?? ["di-lam"]), o.active ?? 1, o.role ?? "bottom", o.pattern ?? "plain"),
	...(o.colors ?? [BLACK]).map((c, i) =>
		env.DB.prepare("INSERT INTO variants (product_id, color, color_en, color_hex, size, sku, stock) VALUES (?, ?, ?, ?, 'M', ?, ?)").bind(id, c.vi, c.en, c.hex, `T${id}-${i}`, c.stock ?? 5),
	),
];
const link = (base: number, partner: number, rule: number, lift: number | null = null) =>
	env.DB.prepare("INSERT INTO outfit_pairs (product_id, partner_id, rule_score, cobuy_lift) VALUES (?, ?, ?, ?)").bind(base, partner, rule, lift);
const put = (...s: D1PreparedStatement[][]) => env.DB.batch(s.flat());

describe("GET /api/products/:id/outfit", () => {
	beforeAll(() => resetDb(env, seedSql));
	afterAll(() =>
		env.DB.batch([
			env.DB.prepare("DELETE FROM outfit_pairs WHERE product_id BETWEEN ? AND ?").bind(Z, Z + 999),
			env.DB.prepare("DELETE FROM product_images WHERE product_id BETWEEN ? AND ?").bind(Z, Z + 999),
			env.DB.prepare("DELETE FROM variants WHERE product_id BETWEEN ? AND ?").bind(Z, Z + 999),
			env.DB.prepare("DELETE FROM products WHERE id BETWEEN ? AND ?").bind(Z, Z + 999),
		]),
	);

	it("top gets a bottom of same gender", async () => {
		const tops = (await env.DB.prepare("SELECT id, gender FROM products WHERE role = 'top' AND gender = 'men' AND is_active = 1 ORDER BY id LIMIT 8").all<{ id: number; gender: string }>()).results;
		let checked = 0;
		for (const t of tops) {
			const o = await outfit(t.id);
			const ids = flat(o).map((i) => i.product.id);
			if (!ids.length) continue;
			checked++;
			const rows = (await env.DB.prepare(`SELECT role, gender FROM products WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<{ role: string; gender: string }>()).results;
			expect(o.combos.every((c) => c.items.some((i) => i.role === "bottom"))).toBe(true);
			for (const r of rows) expect(["men", "unisex"]).toContain(r.gender);
		}
		expect(checked).toBeGreaterThan(0);
	});

	it("out-of-stock partner excluded", async () => {
		await put(mk(Z + 1, { role: "top" }), mk(Z + 2, { colors: [{ ...BLACK, stock: 0 }] }), mk(Z + 3), [link(Z + 1, Z + 2, 1), link(Z + 1, Z + 3, 0.5)]);
		expect(await itemIds(Z + 1)).toEqual([Z + 3]);
	});

	it("red base prefers a neutral partner color", async () => {
		// base: sold-out black first, so the default colour is the first in-stock one (red)
		await put(mk(Z + 10, { role: "top", colors: [{ ...BLACK, stock: 0 }, RED] }), mk(Z + 11, { colors: [GREEN, BLACK] }), [link(Z + 10, Z + 11, 0.8)]);
		const o = await outfit(Z + 10);
		expect(flat(o).map((i) => i.color)).toEqual(["đen"]);
	});

	it("never two patterned items", async () => {
		await put(
			mk(Z + 20, { role: "top" }),
			mk(Z + 21, { role: "bottom", pattern: "pattern" }),
			mk(Z + 22, { role: "outer", pattern: "pattern" }),
			mk(Z + 23, { role: "outer" }),
			[link(Z + 20, Z + 21, 0.9), link(Z + 20, Z + 22, 0.8), link(Z + 20, Z + 23, 0.5)],
		);
		expect(await itemIds(Z + 20)).toEqual([Z + 21, Z + 23]);
	});

	it("higher cobuy_lift ranks first when rule and color tie", async () => {
		await put(mk(Z + 30, { role: "top", colors: [RED] }), mk(Z + 31, { role: "bottom" }), mk(Z + 32, { role: "bottom" }), [link(Z + 30, Z + 31, 0.7, 1.5), link(Z + 30, Z + 32, 0.7, 20)]);
		expect(await itemIds(Z + 30)).toEqual([Z + 32, Z + 31]);
	});

	it("no core product repeats across combos; the only outer repeats", async () => {
		await put(
			mk(Z + 40, { role: "top", colors: [RED] }),
			mk(Z + 41, { role: "bottom" }),
			mk(Z + 42, { role: "bottom" }),
			mk(Z + 43, { role: "outer" }),
			mk(Z + 44, { role: "bottom", colors: [GREEN] }),
			[link(Z + 40, Z + 41, 0.9), link(Z + 40, Z + 42, 0.8), link(Z + 40, Z + 43, 0.7), link(Z + 40, Z + 44, 0.6)],
		);
		const o = await outfit(Z + 40);
		expect(o.combos.map((c) => c.items.map((i) => i.product.id))).toEqual([[Z + 41, Z + 43], [Z + 42, Z + 43], [Z + 44, Z + 43]]);
	});

	it("occasion=du-tiec only returns partners with that occasion", async () => {
		await put(mk(Z + 50, { role: "top" }), mk(Z + 51, { occasions: ["du-tiec", "di-lam"] }), mk(Z + 52, { role: "outer", occasions: ["di-lam"] }), [link(Z + 50, Z + 51, 0.5), link(Z + 50, Z + 52, 0.9)]);
		expect(await itemIds(Z + 50)).toEqual([Z + 51, Z + 52]);
		expect(await itemIds(Z + 50, "?occasion=du-tiec")).toEqual([Z + 51]);
		const bad = await get(Z + 50, "?occasion=nope");
		expect(bad.status).toBe(400);
		expect(await bad.json()).toMatchObject({ error: "VALIDATION" });
	});

	it("lang=en reason is English", async () => {
		await put(mk(Z + 60, { role: "top", colors: [RED] }), mk(Z + 61), [link(Z + 60, Z + 61, 0.9, 10)]);
		const [vi, en] = [await outfit(Z + 60), await outfit(Z + 60, "?lang=en")];
		expect(en.base.name).toBe(`Test item ${Z + 60}`);
		expect(flat(en)[0].color).toBe("black");
		expect(flat(en)[0].reason).toMatch(/^[\x20-\x7e]+$/);
		expect(flat(en)[0].reason).not.toBe(flat(vi)[0].reason);
		expect(flat(vi)[0].reason).toMatch(/[^\x20-\x7e]/);
		expect((await get(Z + 60, "?lang=fr")).status).toBe(400);
	});

	it("reason: cobuy sentence when cobuy_norm >= 0.5", async () => {
		await put(mk(Z + 90, { role: "top", colors: [RED] }), mk(Z + 91, { colors: [GREEN] }), [link(Z + 90, Z + 91, 0.9, 20)]);
		expect(flat(await outfit(Z + 90))[0].reason).toBe("Khách hay mua cùng nhau");
		expect(flat(await outfit(Z + 90, "?lang=en"))[0].reason).toBe("Customers often buy these together");
	});

	it("reason: colour sentence when harmony >= 0.85, by kind", async () => {
		const DARK_RED: Col = { vi: "đỏ sẫm", en: "dark red", hex: "#7b1d14" };
		await put(mk(Z + 100, { role: "top", colors: [RED] }), mk(Z + 101, { colors: [BLACK] }), mk(Z + 102, { role: "outer", colors: [DARK_RED] }), [link(Z + 100, Z + 101, 0.9, 1.2), link(Z + 100, Z + 102, 0.5, 1.2)]);
		const r = Object.fromEntries(flat(await outfit(Z + 100)).map((i) => [i.product.id, i.reason]));
		expect(r[Z + 101]).toBe(`Đen trung tính, dễ phối với Áo thử ${Z + 100}`);
		expect(r[Z + 102]).toBe("Cùng tông đỏ sẫm, đậm nhạt khác nhau");
	});

	it("reason: rule sentence names the shared occasion, generic when none", async () => {
		await put(mk(Z + 110, { role: "top", colors: [RED], occasions: ["di-lam", "du-tiec"] }), mk(Z + 111, { colors: [GREEN], occasions: ["du-tiec"] }), mk(Z + 112, { role: "outer", colors: [GREEN], occasions: ["o-nha"] }), [link(Z + 110, Z + 111, 0.9), link(Z + 110, Z + 112, 0.5)]);
		const r = Object.fromEntries(flat(await outfit(Z + 110)).map((i) => [i.product.id, i.reason]));
		expect(r[Z + 111]).toBe(`Hợp dự tiệc cùng Áo thử ${Z + 110}`);
		expect(r[Z + 112]).toBe(`Hợp dịp và phong cách với Áo thử ${Z + 110}`);
		expect(flat(await outfit(Z + 110, "?lang=en"))[0].reason).toBe(`Great for parties with Test item ${Z + 110}`);
	});

	it("bottom base: every combo has a top, no top repeats, no combo has two patterned items, page 2 differs", async () => {
		const B = Z + 200;
		await put(
			mk(B, { role: "bottom" }),
			...[1, 2, 3, 4, 5, 6, 7].map((i) => mk(B + i, { role: "top", pattern: i === 3 || i === 5 ? "pattern" : "plain" })),
			mk(B + 8, { role: "outer" }),
			mk(B + 9, { role: "outer", pattern: "pattern" }),
			[...[1, 2, 3, 4, 5, 6, 7].map((i) => link(B, B + i, 0.95 - i * 0.05)), link(B, B + 8, 0.5), link(B, B + 9, 0.9)],
		);
		const p1 = await outfit(B);
		const p2 = await outfit(B, "?page=2");
		expect(p1.combos).toHaveLength(3);
		expect(p1.more).toBe(true);
		expect(p2.page).toBe(2);
		expect(p2.more).toBe(false);
		const all = [...p1.combos, ...p2.combos];
		for (const c of all) {
			expect(c.items.some((i) => i.role === "top")).toBe(true);
			expect(c.items.filter((i) => i.product.id === B + 3 || i.product.id === B + 5 || i.product.id === B + 9).length).toBeLessThanOrEqual(1);
		}
		const tops = all.flatMap((c) => c.items.filter((i) => i.role === "top").map((i) => i.product.id));
		expect(new Set(tops).size).toBe(tops.length);
		expect(p2.combos[0].items[0].product.id).not.toBe(p1.combos[0].items[0].product.id);
		expect((await get(B, "?page=4")).status).toBe(400);
		expect((await get(B, "?page=x")).status).toBe(400);
	});

	it("cobuyNorm clamps at the p5/p95 bounds and blend re-spreads a NULL lift", () => {
		expect(cobuyNorm(0.5)).toBe(0); // ln = -0.69, below the lower bound
		expect(cobuyNorm(Math.exp(-0.33))).toBeCloseTo(0, 10);
		expect(cobuyNorm(Math.exp(2.51))).toBeCloseTo(0.5, 10); // midpoint of -0.33..5.35
		expect(cobuyNorm(Math.exp(5.35))).toBeCloseTo(1, 10);
		expect(cobuyNorm(Math.exp(9))).toBe(1);
		expect(blend(0.6, 0.85, null)).toBeCloseTo((0.4 * 0.6 + 0.3 * 0.85) / 0.7, 10);
		expect(blend(0.6, 0.85, 0.5)).toBeCloseTo(0.4 * 0.6 + 0.3 * 0.85, 10);
		expect(blend(1, 1, Math.exp(9))).toBeCloseTo(1, 10);
	});

	it("a NULL lift is re-spread, not penalised; a top lift beats both", async () => {
		// same colour for all, so colour does not differ; one combo per bottom
		await put(
			mk(Z + 120, { role: "top", colors: [RED] }),
			mk(Z + 121, { role: "bottom" }), // lift 0.5 (norm 0), lowest id: would win every tie-break
			mk(Z + 122, { role: "bottom" }), // NULL lift
			mk(Z + 123, { role: "bottom" }), // lift e^9, clamped to norm 1
			[link(Z + 120, Z + 121, 0.6, 0.5), link(Z + 120, Z + 122, 0.6), link(Z + 120, Z + 123, 0.6, Math.exp(9))],
		);
		expect(await itemIds(Z + 120)).toEqual([Z + 123, Z + 122, Z + 121]);
	});

	it("partner colour: the in-stock one wins over a better out-of-stock one; image follows the chosen colour", async () => {
		await put(mk(Z + 130, { role: "top", colors: [RED] }), mk(Z + 131, { colors: [{ ...BLACK, stock: 0 }, GREEN] }), mk(Z + 132, { colors: [GREEN, BLACK] }), [
			link(Z + 130, Z + 131, 0.9),
			link(Z + 130, Z + 132, 0.5),
			env.DB.prepare("INSERT INTO product_images (product_id, color, url, sort) VALUES (?, 'xanh lá', 'g.png', 0), (?, 'đen', 'b.png', 1)").bind(Z + 132, Z + 132),
		]);
		const items = flat(await outfit(Z + 130));
		expect(items.map((i) => [i.product.id, i.color])).toEqual([[Z + 132, "đen"], [Z + 131, "xanh lá"]]); // 132 scores higher: its black is in stock
		expect(items[0].product.image).toBe("b.png"); // not the first colour's g.png
	});

	it("color param matches either language without accents; unknown color → 400", async () => {
		await put(mk(Z + 70, { role: "top", colors: [RED] }), mk(Z + 71), [link(Z + 70, Z + 71, 0.5)]);
		for (const c of ["do", "ĐỎ", "red"]) expect((await get(Z + 70, `?color=${encodeURIComponent(c)}`)).status).toBe(200);
		expect(await (await get(Z + 70, "?color=")).json()).toEqual(await (await get(Z + 70)).json()); // empty = absent
		const res = await get(Z + 70, "?color=xanh");
		expect(res.status).toBe(400);
		expect(await res.json()).toMatchObject({ error: "VALIDATION", details: expect.anything() });
	});

	describe("budget (max_total) and outer=0", () => {
		const T = Z + 300; // top base 100k; bottoms 200k / 400k; outers 150k / 500k
		beforeAll(() =>
			put(
				mk(T, { role: "top", price: 100000 }),
				mk(T + 1, { role: "bottom", price: 200000 }),
				mk(T + 2, { role: "bottom", price: 400000 }),
				mk(T + 3, { role: "outer", price: 150000 }),
				mk(T + 4, { role: "outer", price: 500000 }),
				[link(T, T + 1, 0.9), link(T, T + 2, 0.8), link(T, T + 3, 0.7), link(T, T + 4, 0.6)],
			),
		);
		const priceOf = (c: Outfit["combos"][number]) => c.items.reduce((s, i) => s + i.product.price, 0);

		it("every combo has total = base + its items, with or without a budget", async () => {
			const o = await outfit(T);
			expect(o.combos.length).toBeGreaterThan(0);
			for (const c of o.combos) expect(c.total).toBe(o.base.price + priceOf(c));
			expect(o.cheapest).toBeUndefined();
		});

		it("max_total keeps every combo within budget and drops an outer that does not fit", async () => {
			const o = await outfit(T, "?max_total=400000"); // 100k + 200k bottom = 300k; the 150k outer would make 450k
			expect(o.combos.length).toBeGreaterThan(0);
			for (const c of o.combos) {
				expect(c.total).toBeLessThanOrEqual(400000);
				expect(c.total).toBe(o.base.price + priceOf(c));
				expect(c.items.some((i) => i.role === "outer")).toBe(false);
			}
			expect(flat(o).map((i) => i.product.id)).toEqual([T + 1]);
			expect(o.cheapest).toBeUndefined();
		});

		it("a budget that fits the outer keeps it, never the 500k one", async () => {
			const o = await outfit(T, "?max_total=500000");
			for (const c of o.combos) expect(c.total).toBeLessThanOrEqual(500000);
			const ids = flat(o).map((i) => i.product.id);
			expect(ids).toContain(T + 3);
			expect(ids).not.toContain(T + 4);
		});

		it("outer=0 never adds an outer layer", async () => {
			const o = await outfit(T, "?outer=0");
			expect(o.combos.length).toBeGreaterThan(0);
			expect(flat(o).some((i) => i.role === "outer")).toBe(false);
			expect((await outfit(T, "?outer=1")).combos.some((c) => c.items.some((i) => i.role === "outer"))).toBe(true);
		});

		it("no combo within the budget: combos [] and the cheapest total (outer dropped)", async () => {
			for (const budget of [250000, 50000]) {
				const o = await outfit(T, `?max_total=${budget}`);
				expect(o.combos).toEqual([]);
				expect(o.more).toBe(false);
				expect(o.cheapest).toEqual({ total: 300000 });
			}
		});

		it("max_total and outer are validated like page", async () => {
			for (const qs of ["?max_total=0", "?max_total=-5", "?max_total=abc", "?max_total=1.5", "?outer=2", "?outer=yes"]) {
				const res = await get(T, qs);
				expect(res.status, qs).toBe(400);
				expect(await res.json()).toMatchObject({ error: "VALIDATION" });
			}
		});
	});

	it("unknown id → 404", async () => {
		await put(mk(Z + 80, { active: 0 }));
		for (const id of [999999, "abc", Z + 80]) {
			const res = await get(id);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({ error: "NOT_FOUND" });
		}
	});
});
