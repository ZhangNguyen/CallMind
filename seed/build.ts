// Joins catalog.json (H&M data) with products.vi.json (Vietnamese copy) into seed.sql.
// Run with plain Node: `npm run seed:build`. Deterministic: same input, same bytes out.
import { readFileSync, writeFileSync } from "node:fs";
import { pairRule, type OutfitItem } from "../shared/outfit.ts";
import { normalizeVi } from "../shared/rules.ts";

type Colour = { nameEn: string; image: string };
type CatalogItem = { productCode: number; category: string; gender: string; colors: Colour[] };
type Copy = {
	name: string; description: string; material: string; fit: string; occasions: string[];
	nameEn: string; descriptionEn: string; materialEn: string; fitEn: string;
	seasons: string[]; role: OutfitItem["role"]; formality: number; pattern: OutfitItem["pattern"]; tags: { vi: string[]; en: string[] };
};

const CATEGORIES: Record<string, { name: string; nameEn: string; price: [number, number]; sizes: string[] }> = {
	"ao-so-mi": { name: "Áo sơ mi", nameEn: "Shirts", price: [299_000, 549_000], sizes: ["S", "M", "L", "XL"] },
	"ao-thun": { name: "Áo thun", nameEn: "T-shirts", price: [149_000, 299_000], sizes: ["S", "M", "L", "XL"] },
	quan: { name: "Quần", nameEn: "Trousers & shorts", price: [299_000, 699_000], sizes: ["29", "30", "31", "32", "34"] },
	"vay-dam": { name: "Váy & đầm", nameEn: "Dresses & skirts", price: [349_000, 899_000], sizes: ["S", "M", "L", "XL"] },
	"ao-khoac": { name: "Áo khoác", nameEn: "Jackets & coats", price: [599_000, 1_200_000], sizes: ["S", "M", "L", "XL"] },
};
const OCCASIONS = ["di-lam", "di-choi", "du-tiec", "the-thao", "o-nha"];
const SEASONS = ["mua-he", "mua-dong", "quanh-nam"];

// H&M colour labels are coarse. A key is either a label ("Dark Red") or a per-product override
// ("300908 Dark Grey") chosen by looking at the photo; the override wins. Unmapped colours fail the build.
const COLOURS: Record<string, [string, string, string]> = {
	White: ["trắng", "white", "#FFFFFF"],
	"Off White": ["trắng ngà", "off-white", "#F3EFE6"],
	Black: ["đen", "black", "#111111"],
	Grey: ["xám", "grey", "#8C8C8C"],
	"Light Grey": ["xám nhạt", "light grey", "#C9C9CB"],
	"Dark Grey": ["xám đậm", "dark grey", "#4A4B4E"],
	"Dark Blue": ["xanh navy", "navy", "#1F2A44"],
	"Light Blue": ["xanh nhạt", "light blue", "#A9C7E8"],
	Blue: ["xanh jeans", "denim blue", "#7DA3CC"],
	Beige: ["be", "beige", "#D9C8A9"],
	"Light Beige": ["kem", "cream", "#EFE8D6"],
	"Dark Beige": ["nâu lạc đà", "camel", "#B98B5E"],
	"Greenish Khaki": ["xanh rêu", "moss green", "#6B6B47"],
	Green: ["xanh olive", "olive green", "#7B8350"],
	"Dark Green": ["xanh lá đậm", "dark green", "#6F7D4F"],
	"Dark Red": ["đỏ đô", "burgundy", "#5E1F2E"],
	Red: ["đỏ", "red", "#E0262B"],
	"Dark Orange": ["đỏ cam", "red-orange", "#E8412A"],
	Orange: ["cam", "orange", "#F2704F"],
	"Light Orange": ["hồng đào", "peach", "#F4C2B0"],
	Yellow: ["vàng nghệ", "mustard yellow", "#F5A623"],
	"Light Yellow": ["vàng nhạt", "light yellow", "#F7E27A"],
	Pink: ["hồng", "pink", "#F4B8C8"],
	"Light Pink": ["hồng nhạt", "light pink", "#F6D5DC"],
	"Dark Pink": ["hồng sen", "raspberry pink", "#C23B62"],
	"Dark Purple": ["tím đậm", "dark purple", "#3B2338"],
	"300908 Dark Grey": ["xám melange", "marl grey", "#8A8A8A"], // black-and-white marl coat
	"427558 Light Grey": ["xám xanh", "blue-grey", "#9AA3B8"], // blue-grey marl blazer
	"507909 Light Pink": ["hồng tro", "dusty mauve", "#CFB3B3"], // dusty mauve
	"307656 Pink": ["hồng đất", "dusty coral", "#D4858A"], // dusty coral
	"449263 Red": ["đỏ gạch", "brick red", "#C65A4A"],
	"497787 Blue": ["xanh nhạt", "light blue", "#CFE0F2"], // pale oxford blue
	"497787 Dark Blue": ["xanh denim", "chambray blue", "#5F7F96"], // grey-blue chambray
	"299733 Dark Blue": ["xanh jeans nhạt", "washed denim blue", "#8AA7C9"], // pale washed denim
	"386859 Dark Blue": ["xanh petrol", "petrol blue", "#2F5675"],
	"408104 Dark Blue": ["xanh tím than", "indigo", "#3C4A8C"],
	"212766 Dark Beige": ["be đậm", "dark beige", "#C4AE8A"],
	"219075 Dark Beige": ["be đậm", "dark beige", "#C4AE8A"],
	"275362 Beige": ["be xám", "greige", "#D6D1C4"],
	"316657 Beige": ["nâu be", "taupe", "#A58F7B"], // taupe suede
	"327310 Beige": ["hồng nude", "nude pink", "#F0C3A8"],
	"393447 Greenish Khaki": ["kaki", "khaki", "#8F8466"], // sand khaki parka
};

// FNV-1a: cheap, stable integer hash so price/stock look random but never change between builds.
const hash = (s: string) => {
	let h = 0x811c9dc5;
	for (const ch of s) h = Math.imul(h ^ ch.codePointAt(0)!, 0x01000193);
	return h >>> 0;
};
const price = (code: number, [min, max]: [number, number]) => min + (hash(String(code)) % (Math.floor((max - min) / 10_000) + 1)) * 10_000;
// ~6% sold out, ~6% last unit (the voice demo needs both), otherwise 2..20.
const stock = (key: string) => {
	const r = hash(key) % 50;
	return r < 3 ? 0 : r < 6 ? 1 : 2 + ((r - 6) % 19);
};

const sql = (v: string | number) => (typeof v === "number" ? String(v) : `'${v.replaceAll("'", "''")}'`);
// One statement per line: resetDb splits on ";\n", so no literal may contain a newline.
const insert = (table: string, cols: string, rows: (string | number)[][]) => {
	for (const v of rows.flat()) if (typeof v === "string" && v.includes("\n")) throw new Error(`newline in ${table} value: ${v}`);
	return `INSERT INTO ${table} (${cols}) VALUES ${rows.map((r) => `(${r.map(sql).join(", ")})`).join(", ")};\n`;
};

const dir = import.meta.dirname;
const catalog: CatalogItem[] = JSON.parse(readFileSync(`${dir}/catalog.json`, "utf8"));
const copy: Record<string, Copy> = JSON.parse(readFileSync(`${dir}/products.vi.json`, "utf8"));

const used = new Set<string>();
const items = new Map<number, OutfitItem>();
let out = insert("categories", "id, slug, name, name_en, sort", Object.entries(CATEGORIES).map(([slug, c], i) => [i + 1, slug, c.name, c.nameEn, i + 1]));
for (const p of catalog) {
	const cat = CATEGORIES[p.category];
	const vi = copy[p.productCode];
	if (!cat) throw new Error(`${p.productCode}: unknown category ${p.category}`);
	if (!vi) throw new Error(`${p.productCode}: missing in products.vi.json`);
	if (!vi.occasions.length || vi.occasions.some((o) => !OCCASIONS.includes(o))) throw new Error(`${p.productCode}: bad occasions`);

	// Same rules as the DB CHECKs (role, formality, pattern) plus what SQLite cannot check: seasons and tag counts.
	const bad =
		!["top", "bottom", "dress", "outer", "other"].includes(vi.role) || ![1, 2, 3].includes(vi.formality) || !["plain", "pattern"].includes(vi.pattern) ||
		!vi.seasons?.length || vi.seasons.some((x) => !SEASONS.includes(x)) ||
		(["vi", "en"] as const).some((l) => !(vi.tags?.[l]?.length >= 3 && vi.tags[l].length <= 6)) ||
		!(vi.nameEn && vi.descriptionEn && vi.materialEn && vi.fitEn);
	if (bad) throw new Error(`${p.productCode}: incomplete English/tag/role fields`);
	items.set(p.productCode, { gender: p.gender as OutfitItem["gender"], role: vi.role, occasions: vi.occasions, seasons: vi.seasons, formality: vi.formality, pattern: vi.pattern });

	const colours = p.colors.map((c) => {
		const key = `${p.productCode} ${c.nameEn}` in COLOURS ? `${p.productCode} ${c.nameEn}` : c.nameEn;
		const m = COLOURS[key];
		used.add(key);
		if (!m) throw new Error(`${p.productCode}: unmapped colour "${c.nameEn}"`);
		return { name: m[0], nameEn: m[1], hex: m[2], image: c.image, slug: normalizeVi(m[0]).replaceAll(" ", "-") };
	});
	if (new Set(colours.map((c) => c.name)).size !== colours.length) throw new Error(`${p.productCode}: two colours map to the same name`);

	const categoryIndex = Object.keys(CATEGORIES).indexOf(p.category) + 1;
	const slug = `${normalizeVi(vi.name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${p.productCode}`;
	const searchText = normalizeVi([
		vi.name, vi.nameEn, vi.description, vi.descriptionEn, vi.material, vi.materialEn, cat.name, cat.nameEn,
		...colours.flatMap((c) => [c.name, c.nameEn]), ...vi.tags.vi, ...vi.tags.en,
	].join(" "));
	out += insert("products", "id, slug, name, description, category_id, gender, price, material, fit, occasions, search_text, name_en, description_en, material_en, fit_en, seasons, role, formality, pattern, tags", [
		[p.productCode, slug, vi.name, vi.description, categoryIndex, p.gender, price(p.productCode, cat.price), vi.material, vi.fit, JSON.stringify(vi.occasions), searchText,
			vi.nameEn, vi.descriptionEn, vi.materialEn, vi.fitEn, JSON.stringify(vi.seasons), vi.role, vi.formality, vi.pattern, JSON.stringify(vi.tags)],
	]);
	out += insert("variants", "product_id, color, color_en, color_hex, size, sku, stock", colours.flatMap((c) =>
		cat.sizes.map((size) => {
			const sku = `${p.productCode}-${c.slug}-${size}`;
			return [p.productCode, c.name, c.nameEn, c.hex, size, sku, stock(sku)];
		}),
	));
	out += insert("product_images", "product_id, color, url, sort", colours.map((c, i) => [p.productCode, c.name, c.image, i]));
}
// Static outfit pairs (spec §7.8 part 1), one row per direction; cobuy_lift stays NULL until the co-purchase task.
const pairs: (string | number)[][] = [];
for (const [a, ia] of items) for (const [b, ib] of items) {
	const score = a === b ? null : pairRule(ia, ib);
	if (score !== null) pairs.push([a, b, score]);
}
// Chunked: SQLite caps a multi-row VALUES at 500 rows and D1 caps statement size.
for (let i = 0; i < pairs.length; i += 100) out += insert("outfit_pairs", "product_id, partner_id, rule_score", pairs.slice(i, i + 100));
const stale = Object.keys(COLOURS).filter((k) => !used.has(k));
if (stale.length) throw new Error(`unused colour mappings: ${stale.join(", ")}`);
writeFileSync(`${dir}/seed.sql`, out);
console.log(`seed.sql: ${out.split("\n").length - 1} statements, ${catalog.length} products, ${pairs.length} outfit pairs`);
