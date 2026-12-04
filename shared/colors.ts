import { normalizeVi } from "./rules";

// Colour names of the catalogue, copied by hand from COLOURS in seed/build.ts (that script writes files when imported, so tests cannot import it;
// shared/colors.test.ts reads the file and checks every Vietnamese name is here). Keep both in sync.
export interface ColorName {
	vi: string;
	en: string;
}

export const COLOR_NAMES: ColorName[] = [
	{ vi: "trắng", en: "white" },
	{ vi: "trắng ngà", en: "off-white" },
	{ vi: "đen", en: "black" },
	{ vi: "xám", en: "grey" },
	{ vi: "xám nhạt", en: "light grey" },
	{ vi: "xám đậm", en: "dark grey" },
	{ vi: "xanh navy", en: "navy" },
	{ vi: "xanh nhạt", en: "light blue" },
	{ vi: "xanh jeans", en: "denim blue" },
	{ vi: "be", en: "beige" },
	{ vi: "kem", en: "cream" },
	{ vi: "nâu lạc đà", en: "camel" },
	{ vi: "xanh rêu", en: "moss green" },
	{ vi: "xanh olive", en: "olive green" },
	{ vi: "xanh lá đậm", en: "dark green" },
	{ vi: "đỏ đô", en: "burgundy" },
	{ vi: "đỏ", en: "red" },
	{ vi: "đỏ cam", en: "red-orange" },
	{ vi: "cam", en: "orange" },
	{ vi: "hồng đào", en: "peach" },
	{ vi: "vàng nghệ", en: "mustard yellow" },
	{ vi: "vàng nhạt", en: "light yellow" },
	{ vi: "hồng", en: "pink" },
	{ vi: "hồng nhạt", en: "light pink" },
	{ vi: "hồng sen", en: "raspberry pink" },
	{ vi: "tím đậm", en: "dark purple" },
	{ vi: "xám melange", en: "marl grey" },
	{ vi: "xám xanh", en: "blue-grey" },
	{ vi: "hồng tro", en: "dusty mauve" },
	{ vi: "hồng đất", en: "dusty coral" },
	{ vi: "đỏ gạch", en: "brick red" },
	{ vi: "xanh denim", en: "chambray blue" },
	{ vi: "xanh jeans nhạt", en: "washed denim blue" },
	{ vi: "xanh petrol", en: "petrol blue" },
	{ vi: "xanh tím than", en: "indigo" },
	{ vi: "be đậm", en: "dark beige" },
	{ vi: "be xám", en: "greige" },
	{ vi: "nâu be", en: "taupe" },
	{ vi: "hồng nude", en: "nude pink" },
	{ vi: "kaki", en: "khaki" },
	{ vi: "xanh cổ vịt", en: "teal" },
	{ vi: "nâu gạch", en: "rust brown" },
	{ vi: "nâu caramel", en: "caramel" },
	{ vi: "xanh bạc hà", en: "mint green" },
	{ vi: "hồng fuchsia", en: "bright pink" },
	{ vi: "xanh cổ vịt đậm", en: "dark teal" },
	{ vi: "xanh ngọc xám", en: "grey teal" },
	{ vi: "nâu đất", en: "terracotta brown" },
	{ vi: "vàng đất", en: "ochre" },
	{ vi: "be đá", en: "oatmeal" },
	{ vi: "nâu mận", en: "mauve brown" },
	{ vi: "tím", en: "purple" },
	{ vi: "tím oải hương", en: "lilac" },
	{ vi: "hồng san hô", en: "coral" },
	{ vi: "xanh lục", en: "emerald green" },
	{ vi: "đất nung", en: "terracotta" },
	{ vi: "vàng cát", en: "sand yellow" },
	{ vi: "xanh xám", en: "sage grey-green" },
	{ vi: "xanh xô thơm", en: "sage green" },
	{ vi: "đỏ cherry", en: "cherry red" },
	{ vi: "xám tím", en: "mauve taupe" },
	{ vi: "đỏ mận", en: "maroon" },
	{ vi: "xanh navy phối đỏ đô", en: "navy with burgundy" },
	{ vi: "xanh đen", en: "black-green" },
	{ vi: "xanh bạc hà nhạt", en: "pale mint" },
	{ vi: "vàng đậm", en: "deep ochre" },
	{ vi: "tím xanh", en: "periwinkle" },
];

/** Other English names the seed gives to the same Vietnamese name (several H&M colours share one). */
const EN_ALIASES: ColorName[] = [
	{ vi: "xanh bạc hà", en: "mint" },
	{ vi: "xám xanh", en: "blue-grey marl" },
	{ vi: "nâu mận", en: "plum brown" },
	{ vi: "nâu caramel", en: "caramel brown" },
	{ vi: "hồng tro", en: "dusty rose" },
	{ vi: "hồng đất", en: "dusty rose" },
	{ vi: "xanh bạc hà", en: "sage mint" },
];

const norm = (s: string) =>
	normalizeVi(s)
		.replace(/\b(mau|colou?rs?)\b/g, " ")
		.replace(/\s+/g, " ")
		.trim();

/** What the customer said, lowercased, without the words "màu"/"color"/"colour" (diacritics kept): the name to echo back in a sentence. */
export const cleanColor = (said: string): string =>
	said
		.toLowerCase()
		.split(/\s+/)
		.filter((w) => w && !/^(mau|colou?rs?)$/.test(normalizeVi(w)))
		.join(" ");

/** English name of a Vietnamese colour name; the name itself when it is not in the list. */
export const colorEn = (vi: string): string => COLOR_NAMES.find((c) => norm(c.vi) === norm(vi))?.en ?? vi;

/**
 * The colour of `available` (Vietnamese names) that `said` means, or null. Exact match only, after lowercasing, removing diacritics and the words "màu"/"color"/"colour":
 * on the Vietnamese name, else on the English name. No partial or fuzzy matching: "xanh nhạt" is never "hồng nhạt", "trắng" is never "trắng ngà".
 */
export function resolveColor(said: string, available: string[]): string | null {
	const want = norm(said);
	if (!want) return null;
	const byVi = available.find((a) => norm(a) === want);
	if (byVi) return byVi;
	const vis = [...COLOR_NAMES, ...EN_ALIASES].filter((c) => norm(c.en) === want).map((c) => norm(c.vi));
	return available.find((a) => vis.includes(norm(a))) ?? null;
}

/** `resolveColor` against every colour the shop has (for searches, where the product is not known yet). */
export const resolveShopColor = (said: string): string | null => resolveColor(said, COLOR_NAMES.map((c) => c.vi));
