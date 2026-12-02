import type { Outfit } from "../../shared/contracts";
import { colorFamily, colorHarmony, type Harmony } from "../../shared/outfit";
import { normalizeVi } from "../../shared/rules";
import { loc, summarize, type ImageRow, type Row, type VariantRow } from "./catalog";

export const OCCASIONS = ["di-lam", "di-choi", "du-tiec", "the-thao", "o-nha"];
const WEIGHTS = { rule: 0.4, color: 0.3, cobuy: 0.3 };
// p5 / p95 of ln(lift) over the 304 pairs in seed/cobuy.json.
const LN_LIFT_MIN = -0.33;
const LN_LIFT_MAX = 5.35;
const MAX_ITEMS = 3;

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

// Higher lift first; NULL sorts last.
const byLift = (a: Scored, b: Scored) => (a.lift === b.lift ? 0 : b.lift === null ? -1 : a.lift === null ? 1 : b.lift - a.lift);

/** Greedy MMR: best score first, skip a repeated role+colour family, never a second patterned item. */
export function pick<T extends Scored>(cands: T[], basePattern: string): T[] {
	const sorted = [...cands].sort((a, b) => b.score - a.score || byLift(a, b) || a.id - b.id);
	const seen = new Set<string>();
	let patterned = basePattern === "pattern";
	const out: T[] = [];
	for (const c of sorted) {
		const key = `${c.role}/${colorFamily(c.color.hex, c.color.name)}`;
		if (seen.has(key) || (patterned && c.pattern === "pattern")) continue;
		seen.add(key);
		patterned ||= c.pattern === "pattern";
		out.push(c);
		if (out.length === MAX_ITEMS) break;
	}
	return out;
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
type PartnerRow = Row & { occasions: string; pattern: string; role: string; rule_score: number; cobuy_lift: number | null };

/** 1 D1 round trip. null: unknown or inactive id. `invalid`: the requested base colour does not exist. */
export async function suggestOutfit(db: D1Database, id: number, o: { color?: string; occasion?: string; lang?: "vi" | "en" }): Promise<Outfit | null | { invalid: string[] }> {
	const en = o.lang === "en";
	const cols = `p.id, p.slug, p.occasions, ${loc(en, "p.name")} AS name, ${loc(en, "c.name")} AS category, p.gender, p.price, p.pattern`;
	const join = "JOIN categories c ON c.id = p.category_id";
	const mine = "(product_id = ? OR product_id IN (SELECT partner_id FROM outfit_pairs WHERE product_id = ?))";
	const [base, partners, vs, imgs] = await db.batch([
		db.prepare(`SELECT ${cols} FROM products p ${join} WHERE p.is_active = 1 AND p.id = ?`).bind(id),
		db
			.prepare(
				`SELECT ${cols}, p.role, o.rule_score, o.cobuy_lift FROM outfit_pairs o JOIN products p ON p.id = o.partner_id ${join} WHERE o.product_id = ? AND p.is_active = 1${o.occasion ? " AND EXISTS (SELECT 1 FROM json_each(p.occasions) WHERE value = ?)" : ""}`,
			)
			.bind(id, ...(o.occasion ? [o.occasion] : [])),
		db.prepare(`SELECT product_id, color AS vi, color_en AS en, ${loc(en, "color")} AS color, color_hex, size, stock FROM variants WHERE ${mine} ORDER BY id`).bind(id, id),
		db.prepare(`SELECT product_id, color, url FROM product_images WHERE ${mine} ORDER BY sort, id`).bind(id, id),
	]);
	const b = base.results[0] as (Row & { pattern: string; occasions: string }) | undefined;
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

	const { pattern: basePattern, occasions: baseOcc, ...baseRow } = b;
	const [bv, bi] = forProduct(id);
	const bc = colorsOf(bv);
	const want = (o.color && normalizeVi(o.color)) || undefined; // empty = absent
	const baseColor = want === undefined ? (bc.find((c) => c.inStock) ?? bc[0]) : bc.find((c) => normalizeVi(c.vi) === want || normalizeVi(c.en) === want);
	if (want !== undefined && !baseColor) return { invalid: bc.map((c) => c.color) };
	const baseSummary = summarize(baseRow, bv, bi);
	if (!baseColor) return { base: baseSummary, items: [] };
	const baseOut = { name: b.name, color: baseColor.color };

	const scored: (Scored & { row: PartnerRow })[] = [];
	for (const row of partners.results as PartnerRow[]) {
		const best = bestColor({ name: baseColor.color, hex: baseColor.color_hex }, colorsOf(forProduct(row.id)[0]).filter((c) => c.inStock).map((c) => ({ name: c.color, hex: c.color_hex })));
		if (best) scored.push({ id: row.id, role: row.role, pattern: row.pattern, rule: row.rule_score, lift: row.cobuy_lift, score: blend(row.rule_score, best.harmony.score, row.cobuy_lift), ...best, row });
	}
	return {
		base: baseSummary,
		items: pick(scored, basePattern).map((s) => {
			const { rule_score, cobuy_lift, role, pattern, occasions, ...row } = s.row;
			const shared = o.occasion ?? (JSON.parse(baseOcc) as string[]).find((x) => (JSON.parse(occasions) as string[]).includes(x));
			const product = summarize(row, ...forProduct(s.id));
			const image = product.colors.find((c) => c.name === s.color.name)?.image ?? product.image; // photo of the chosen colour
			return { product: { ...product, image }, color: s.color.name, reason: reason(en, s, baseOut, shared) };
		}),
	};
}
