// Pure TS (no Node/Worker APIs): imported by the seed build, the worker and the browser. Spec §7.8 parts 1-2.
import { isNeutral } from "./rules.ts";

export type OutfitItem = {
	gender: "men" | "women" | "unisex";
	role: "top" | "bottom" | "dress" | "outer" | "other";
	occasions: string[];
	seasons: string[];
	formality: number;
	pattern: "plain" | "pattern";
};

const PARTNER_ROLES: Record<OutfitItem["role"], OutfitItem["role"][]> = {
	top: ["bottom", "outer"],
	bottom: ["top", "outer"],
	dress: ["outer"],
	outer: ["top", "bottom", "dress"],
	other: [], // swimwear, sleepwear: never part of an outfit
};

/** Static outfit rule: null when a hard filter drops the pair, else rule_score in 0..1 (stock is checked per request). */
export function pairRule(a: OutfitItem, b: OutfitItem): number | null {
	if (!PARTNER_ROLES[a.role].includes(b.role)) return null;
	if (a.gender !== b.gender && a.gender !== "unisex" && b.gender !== "unisex") return null;
	if (a.pattern === "pattern" && b.pattern === "pattern") return null;
	const shared = a.occasions.filter((o) => b.occasions.includes(o)).length;
	const occasion = shared / Math.max(1, Math.min(a.occasions.length, b.occasions.length));
	const season = a.seasons.some((s) => s === "quanh-nam" || b.seasons.includes(s)) || b.seasons.includes("quanh-nam") ? 1 : 0;
	const formality = [1, 0.5][Math.abs(a.formality - b.formality)] ?? 0;
	return Math.round(((occasion + season + formality) / 3) * 1000) / 1000;
}

function hsl(hex: string) {
	const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
	const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
	const l = (max + min) / 2;
	const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
	const h = d === 0 ? 0 : 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
	return { h, s, l };
}

const isNeutralColor = (c: ReturnType<typeof hsl>, name: string) => c.s < 0.15 || c.l < 0.12 || c.l > 0.95 || (name !== "" && isNeutral(name));

/** Colour family for diversity: "neutral" (same rule as colorHarmony) or a 30-degree hue bucket. */
export function colorFamily(hex: string, name = ""): string {
	const c = hsl(hex);
	return isNeutralColor(c, name) ? "neutral" : String(Math.floor(c.h / 30));
}

export type Harmony = { score: number; kind: "neutral" | "tone" | "same" | "analogous" | "complementary" | "clash" };

/** Color harmony from hex (HSL hue). Callers must pass the color names: off-white, cream and navy are neutral only by name. */
export function colorHarmony(hexA: string, hexB: string, nameA = "", nameB = ""): Harmony {
	const a = hsl(hexA), b = hsl(hexB);
	// Neutral is no longer 1.0: otherwise all-neutral (black/white/beige) outfits dominate the picks.
	const nA = isNeutralColor(a, nameA), nB = isNeutralColor(b, nameB);
	if (nA && nB) return { score: 0.75, kind: "neutral" };
	if (nA || nB) return { score: 0.85, kind: "neutral" };
	const dh = Math.abs(a.h - b.h), delta = Math.min(dh, 360 - dh), dl = Math.abs(a.l - b.l);
	if (delta <= 15) return dl >= 0.15 ? { score: 0.9, kind: "tone" } : { score: 0.5, kind: "same" };
	if (delta <= 30) return { score: 0.8, kind: "analogous" };
	if (delta >= 160) return { score: 0.6, kind: "complementary" };
	return { score: 0.3, kind: "clash" };
}
