import type { Outfit } from "../../shared/contracts";
import { colorFamily, colorHarmony, type Harmony } from "../../shared/outfit";
import { normalizeVi } from "../../shared/rules";
import { loc, summarize, type ImageRow, type Row, type VariantRow } from "./catalog";
import { V2_PARAMS } from "./outfit_v2_params";

export const OCCASIONS = ["di-lam", "di-choi", "du-tiec", "the-thao", "o-nha"];
const WEIGHTS = { rule: 0.4, color: 0.3, cobuy: 0.3 };
// p5 / p95 of ln(lift) over the 304 pairs in seed/cobuy.json.
const LN_LIFT_MIN = -0.33;
const LN_LIFT_MAX = 5.35;
const PER_SLOT = 6;
const MAX_COMBOS = 9;
export const COMBOS_PER_PAGE = 3;

/** v1 = production rule score (rule + colour + cobuy). v2 = learned ranker blended with it (see blendV2). */
export const ALGOS = ["v1", "v2"] as const;
export type Algo = (typeof ALGOS)[number];
export const isAlgo = (x: unknown): x is Algo => (ALGOS as readonly unknown[]).includes(x);
export type V2Params = { alpha: number };

type Hex = { name: string; hex: string };
export type Scored = { id: number; role: string; pattern: string; rule: number; lift: number | null; score: number; color: Hex; harmony: Harmony };

export const cobuyNorm = (lift: number) => (Math.min(Math.max(Math.log(lift), LN_LIFT_MIN), LN_LIFT_MAX) - LN_LIFT_MIN) / (LN_LIFT_MAX - LN_LIFT_MIN);

/** NULL lift: the cobuy weight is re-spread over rule and color. */
export const blend = (rule: number, color: number, lift: number | null) =>
	lift === null ? (WEIGHTS.rule * rule + WEIGHTS.color * color) / (WEIGHTS.rule + WEIGHTS.color) : WEIGHTS.rule * rule + WEIGHTS.color * color + WEIGHTS.cobuy * cobuyNorm(lift);

/** Best-harmony colour against the base colour; ties keep the first. */
export function bestColor(base: Hex, colors: Hex[]) {
	let best: { color: Hex; harmony: Harmony } | null = null;
	for (const color of colors) {
		const harmony = colorHarmony(base.hex, color.hex, base.name, color.name);
		if (!best || harmony.score > best.harmony.score) best = { color, harmony };
	}
	return best;
}

/** Population z-score of xs (0 for every entry when the spread is ~0). Same definition as bench/reco/blend.py zmask(). */
export function zscores(xs: number[]): number[] {
	if (!xs.length) return [];
	const mu = mean(xs);
	const sd = Math.sqrt(mean(xs.map((x) => (x - mu) ** 2)));
	return sd > 1e-9 ? xs.map((x) => (x - mu) / sd) : xs.map(() => 0);
}

/**
 * v2 score of every partner of one request: alpha * z(ranker) + (1 - alpha) * z(v1 score), z over the request's candidate partners.
 * NULL ranker: that partner's ranker term is its own z(v1 score), i.e. it falls back to the v1 ordering (z over the partners that do have a ranker score).
 * The result is squashed with a logistic into (0, 1), the scale of the v1 score, so the combo term
 * (mean score + 0.3 x colour harmony) keeps its balance; the squash is monotone, so the partner order is the blend's.
 */
export function blendV2(cands: { score: number; ranker: number | null }[], p: V2Params): number[] {
	const zp = zscores(cands.map((c) => c.score));
	const withR = cands.flatMap((c, i) => (c.ranker === null ? [] : [i]));
	const zrAll = zscores(withR.map((i) => cands[i].ranker as number));
	const zr = new Map(withR.map((i, k) => [i, zrAll[k]]));
	return cands.map((_, i) => {
		const z = p.alpha * (zr.get(i) ?? zp[i]) + (1 - p.alpha) * zp[i];
		return 1 / (1 + Math.exp(-z));
	});
}

// Higher lift first; NULL sorts last.
const byLift = (a: Scored, b: Scored) => (a.lift === b.lift ? 0 : b.lift === null ? -1 : a.lift === null ? 1 : b.lift - a.lift);

const byScore = (a: Scored, b: Scored) => b.score - a.score || byLift(a, b) || a.id - b.id;

// Roles each base role needs: alternative cores (all roles required) plus whether one optional outer is added.
const SLOTS: Record<string, { cores: string[][]; outer: boolean }> = {
	bottom: { cores: [["top"]], outer: true },
	top: { cores: [["bottom"]], outer: true },
	dress: { cores: [["outer"]], outer: false },
	outer: { cores: [["top", "bottom"], ["dress"]], outer: false },
	other: { cores: [["*"]], outer: false }, // any one partner
};

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Mean partner score + 0.3 x mean colour harmony over the partners' chosen colours (no pair term for one partner). */
export function comboScore(ps: Scored[]) {
	const pairs = ps.flatMap((a, i) => ps.slice(i + 1).map((b) => colorHarmony(a.color.hex, b.color.hex, a.color.name, b.color.name).score));
	return mean(ps.map((p) => p.score)) + (pairs.length ? 0.3 * mean(pairs) : 0);
}

const clash = (basePattern: string, ps: Scored[]) => (basePattern === "pattern" ? 1 : 0) + ps.filter((p) => p.pattern === "pattern").length > 1;

export type ComboOpts<T> = {
	/** Most the partners may cost together (max_total minus the base price). Needs `price`. */
	budget?: number;
	/** No outer layer anywhere: the optional outer is skipped and outer partners are ignored. */
	noOuter?: boolean;
	price?: (c: T) => number;
};

/** Complete combos for a base role: best ~6 per slot, scored as a whole, greedy so no core product repeats; an outer repeats only when no unused one fits.
 *  With a budget a combo is kept only when its partners fit it; the optional outer is dropped when it does not fit. */
export function buildCombos<T extends Scored>(allCands: T[], baseRole: string, basePattern: string, opts: ComboOpts<T> = {}): T[][] {
	const slot = SLOTS[baseRole] ?? SLOTS.other;
	const cands = opts.noOuter ? allCands.filter((c) => c.role !== "outer") : allCands;
	const cost = (ps: T[]) => ps.reduce((sum, p) => sum + (opts.price?.(p) ?? 0), 0);
	const fits = (ps: T[]) => opts.budget === undefined || cost(ps) <= opts.budget;
	// a partner that alone busts the budget can never be in a qualifying combo, so it must not take a top-6 place
	const best = (role: string) => cands.filter((c) => (role === "*" || c.role === role) && fits([c])).sort(byScore).slice(0, PER_SLOT);
	const patterned = (ps: T[]) => clash(basePattern, ps);
	const outers = slot.outer ? best("outer") : [];
	const withOuter = (core: T[], used: Set<number>) => {
		const withIt = outers.map((o) => [...core, o]).filter((c) => !patterned(c) && fits(c)).sort((a, b) => comboScore(b) - comboScore(a));
		return withIt.find((c) => !used.has(c[c.length - 1].id)) ?? withIt[0] ?? core;
	};
	const cores = slot.cores
		.flatMap((roles) => roles.map(best).reduce<T[][]>((acc, list) => acc.flatMap((p) => list.map((c) => [...p, c])), [[]]))
		.filter((c) => !patterned(c) && fits(c))
		.map((core) => ({ core, score: comboScore(withOuter(core, new Set())) }))
		.sort((a, b) => b.score - a.score || a.core[0].id - b.core[0].id);
	const usedCore = new Set<number>(), usedOuter = new Set<number>();
	const out: T[][] = [];
	for (const { core } of cores) {
		if (out.length === MAX_COMBOS) break;
		if (core.some((c) => usedCore.has(c.id))) continue;
		const combo = withOuter(core, usedOuter);
		core.forEach((c) => usedCore.add(c.id));
		if (combo.length > core.length) usedOuter.add(combo[combo.length - 1].id);
		out.push(combo);
	}
	return out;
}

/** Partner cost of the cheapest core combo (no optional outer) over ALL candidates, not just the top 6; null when no combo can be built. */
export function cheapestCore<T extends Scored>(allCands: T[], baseRole: string, basePattern: string, price: (c: T) => number, noOuter = false): number | null {
	const cands = noOuter ? allCands.filter((c) => c.role !== "outer") : allCands;
	const slot = SLOTS[baseRole] ?? SLOTS.other;
	let min: number | null = null;
	for (const roles of slot.cores) {
		const lists = roles.map((r) => cands.filter((c) => r === "*" || c.role === r));
		for (const combo of lists.reduce<T[][]>((acc, list) => acc.flatMap((p) => list.map((c) => [...p, c])), [[]])) {
			if (!combo.length || clash(basePattern, combo)) continue;
			const sum = combo.reduce((s, c) => s + price(c), 0);
			if (min === null || sum < min) min = sum;
		}
	}
	return min;
}

// Reason choice: cobuy sentence if cobuy_norm >= cobuy, else colour sentence if harmony >= color, else rule sentence.
const REASON_MIN = { cobuy: 0.5, color: 0.85 };

const OCCASION_TEXT = {
	vi: { "di-lam": "đi làm", "di-choi": "đi chơi", "du-tiec": "dự tiệc", "the-thao": "thể thao", "o-nha": "ở nhà" },
	en: { "di-lam": "work", "di-choi": "going out", "du-tiec": "parties", "the-thao": "sports", "o-nha": "lounging at home" },
};
const TEXT = {
	vi: {
		cobuy: "Khách hay mua cùng nhau",
		tone: "Cùng tông {color}, đậm nhạt khác nhau",
		neutral: "{color} trung tính, dễ phối với {base}",
		neutralBase: "{color} dễ phối với {baseColor} trung tính",
		occasion: "Hợp {occasion} cùng {base}",
		rule: "Hợp dịp và phong cách với {base}",
	},
	en: {
		cobuy: "Customers often buy these together",
		tone: "Same {color} tone, different shades",
		neutral: "{color} is a neutral, easy to pair",
		neutralBase: "{color} pairs easily with neutral {baseColor}",
		occasion: "Great for {occasion} with {base}",
		rule: "Fits the occasion and style of {base}",
	},
};

/** One short sentence: cobuy, then colour harmony, then rule (naming the shared occasion when there is one). */
export function reason(en: boolean, s: Scored, base: { name: string; color: string }, occasion?: string) {
	const k = s.lift !== null && cobuyNorm(s.lift) >= REASON_MIN.cobuy ? "cobuy"
		: s.harmony.score >= REASON_MIN.color ? (s.harmony.kind === "tone" ? "tone" : colorFamily(s.color.hex, s.color.name) === "neutral" ? "neutral" : "neutralBase")
		: occasion ? "occasion" : "rule";
	const lang = en ? "en" : "vi";
	const occ = occasion ? (OCCASION_TEXT[lang][occasion as keyof (typeof OCCASION_TEXT)["vi"]] ?? occasion) : "";
	const v: Record<string, string> = { base: base.name, color: s.color.name, baseColor: base.color, occasion: occ };
	const text = TEXT[lang][k].replace(/\{(\w+)\}/g, (_, key) => v[key]); // single pass: names containing "{...}" or "$&" stay literal
	return text[0].toUpperCase() + text.slice(1);
}

type VRow = VariantRow & { en: string };
type PartnerRow = Row & { occasions: string; pattern: string; role: string; rule_score: number; cobuy_lift: number | null; ranker: number | null };

/** 1 D1 round trip. null: unknown or inactive id. `invalid`: the requested base colour does not exist. */
export async function suggestOutfit(db: D1Database, id: number, o: { color?: string; occasion?: string; page?: number; lang?: "vi" | "en"; maxTotal?: number; outer?: boolean; algo?: Algo; v2?: V2Params }): Promise<Outfit | null | { invalid: string[] }> {
	const en = o.lang === "en";
	const cols = `p.id, p.slug, p.occasions, ${loc(en, "p.name")} AS name, ${loc(en, "c.name")} AS category, p.gender, p.price, p.pattern`;
	const join = "JOIN categories c ON c.id = p.category_id";
	const mine = "(product_id = ? OR product_id IN (SELECT partner_id FROM outfit_pairs WHERE product_id = ?))";
	const [base, partners, vs, imgs] = await db.batch([
		db.prepare(`SELECT ${cols}, p.role FROM products p ${join} WHERE p.is_active = 1 AND p.id = ?`).bind(id),
		db
			.prepare(
				`SELECT ${cols}, p.role, o.rule_score, o.cobuy_lift, o.ranker FROM outfit_pairs o JOIN products p ON p.id = o.partner_id ${join} WHERE o.product_id = ? AND p.is_active = 1${o.occasion ? " AND EXISTS (SELECT 1 FROM json_each(p.occasions) WHERE value = ?)" : ""}`,
			)
			.bind(id, ...(o.occasion ? [o.occasion] : [])),
		db.prepare(`SELECT product_id, color AS vi, color_en AS en, ${loc(en, "color")} AS color, color_hex, size, stock FROM variants WHERE ${mine} ORDER BY id`).bind(id, id),
		db.prepare(`SELECT product_id, color, url FROM product_images WHERE ${mine} ORDER BY sort, id`).bind(id, id),
	]);
	const b = base.results[0] as (Row & { pattern: string; occasions: string; role: string }) | undefined;
	if (!b) return null;
	const variants = vs.results as VRow[];
	const images = imgs.results as ImageRow[];
	const forProduct = (pid: number) => [variants.filter((v) => v.product_id === pid), images.filter((i) => i.product_id === pid)] as const;
	// distinct colours of one product in variant order, with whether any size is in stock
	const colorsOf = (vv: VRow[]) => {
		const m = new Map<string, VRow & { inStock: boolean }>();
		for (const v of vv) m.set(v.vi, { ...(m.get(v.vi) ?? v), inStock: (m.get(v.vi)?.inStock ?? false) || v.stock > 0 });
		return [...m.values()];
	};

	const { pattern: basePattern, occasions: baseOcc, role: baseRole, ...baseRow } = b;
	const [bv, bi] = forProduct(id);
	const bc = colorsOf(bv);
	const want = (o.color && normalizeVi(o.color)) || undefined; // empty = absent
	const baseColor = want === undefined ? (bc.find((c) => c.inStock) ?? bc[0]) : bc.find((c) => normalizeVi(c.vi) === want || normalizeVi(c.en) === want);
	if (want !== undefined && !baseColor) return { invalid: bc.map((c) => c.color) };
	const baseSummary = summarize(baseRow, bv, bi);
	if (!baseColor) return { base: baseSummary, combos: [], page: 1, more: false };
	const baseOut = { name: b.name, color: baseColor.color };

	const scored: (Scored & { row: PartnerRow })[] = [];
	for (const row of partners.results as PartnerRow[]) {
		const best = bestColor({ name: baseColor.color, hex: baseColor.color_hex }, colorsOf(forProduct(row.id)[0]).filter((c) => c.inStock).map((c) => ({ name: c.color, hex: c.color_hex })));
		if (best) scored.push({ id: row.id, role: row.role, pattern: row.pattern, rule: row.rule_score, lift: row.cobuy_lift, score: blend(row.rule_score, best.harmony.score, row.cobuy_lift), ...best, row });
	}
	if (o.algo === "v2") {
		const v2 = blendV2(scored.map((s) => ({ score: s.score, ranker: s.row.ranker })), o.v2 ?? V2_PARAMS);
		scored.forEach((s, i) => (s.score = v2[i]));
	}
	const page = o.page ?? 1;
	const price = (s: (typeof scored)[number]) => s.row.price;
	const noOuter = o.outer === false;
	const all = buildCombos(scored, baseRole, basePattern, { budget: o.maxTotal === undefined ? undefined : o.maxTotal - b.price, noOuter, price });
	// Nothing within the budget: tell the caller what the cheapest honest combo would cost.
	const cheapest = o.maxTotal !== undefined && !all.length ? cheapestCore(scored, baseRole, basePattern, price, noOuter) : null;
	const toItem = (s: (typeof scored)[number]) => {
		const { rule_score, cobuy_lift, ranker, role, pattern, occasions, ...row } = s.row;
		const shared = o.occasion ?? (JSON.parse(baseOcc) as string[]).find((x) => (JSON.parse(occasions) as string[]).includes(x));
		const product = summarize(row, ...forProduct(s.id));
		const image = product.colors.find((c) => c.name === s.color.name)?.image ?? product.image; // photo of the chosen colour
		return { product: { ...product, image }, color: s.color.name, role: role as Outfit["combos"][number]["items"][number]["role"], reason: reason(en, s, baseOut, shared) };
	};
	return {
		base: baseSummary,
		combos: all.slice((page - 1) * COMBOS_PER_PAGE, page * COMBOS_PER_PAGE).map((c) => ({ items: c.map(toItem), total: b.price + c.reduce((sum, s) => sum + price(s), 0) })),
		page,
		more: all.length > page * COMBOS_PER_PAGE,
		...(cheapest === null ? {} : { cheapest: { total: b.price + cheapest } }),
	};
}
