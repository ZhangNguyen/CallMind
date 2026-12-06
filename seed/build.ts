// Joins catalog.json (H&M data) with products.vi.json (Vietnamese copy) into seed.sql.
// Run with plain Node: `npm run seed:build`. Deterministic: same input, same bytes out.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { pairRule, type OutfitItem } from "../shared/outfit.ts";
import { normalizeVi } from "../shared/rules.ts";
import { ftsTitle, searchText as searchTextOf } from "../shared/search.ts";

type Colour = { nameEn: string; image: string };
type CatalogItem = { productCode: number; descEn: string; category: string; gender: string; colors: Colour[] };
type Copy = {
	name: string; description: string; material: string; fit: string; occasions: string[];
	nameEn: string; descriptionEn: string; materialEn: string; fitEn: string;
	seasons: string[]; role: OutfitItem["role"]; formality: number; pattern: OutfitItem["pattern"]; tags: { vi: string[]; en: string[] };
};

// Spec §7.9, in table order (id and sort follow it). Price bands and sizes are the table's.
const S = ["S", "M", "L", "XL"];
const CATEGORIES: Record<string, { name: string; nameEn: string; price: [number, number]; sizes: string[] }> = {
	"ao-thun": { name: "Áo thun", nameEn: "T-shirts & tops", price: [149_000, 349_000], sizes: S },
	"ao-so-mi": { name: "Áo sơ mi", nameEn: "Shirts & blouses", price: [299_000, 599_000], sizes: S },
	quan: { name: "Quần", nameEn: "Trousers & shorts", price: [249_000, 699_000], sizes: ["29", "30", "31", "32", "34"] },
	"vay-dam": { name: "Váy & đầm", nameEn: "Dresses & skirts", price: [299_000, 899_000], sizes: S },
	"ao-khoac": { name: "Áo khoác", nameEn: "Jackets & coats", price: [499_000, 1_500_000], sizes: S },
	"ao-len": { name: "Áo len & hoodie", nameEn: "Knitwear & hoodies", price: [299_000, 699_000], sizes: S },
	jumpsuit: { name: "Jumpsuit & yếm", nameEn: "Jumpsuits & dungarees", price: [399_000, 799_000], sizes: S },
	legging: { name: "Legging", nameEn: "Leggings", price: [149_000, 349_000], sizes: S },
	"do-boi": { name: "Đồ bơi", nameEn: "Swimwear", price: [199_000, 499_000], sizes: S },
	"do-ngu": { name: "Đồ ngủ", nameEn: "Sleepwear", price: [249_000, 549_000], sizes: S },
};
// Task 4d mis-sorted these (checked against H&M description and photo); the real category wins.
const CATEGORY_FIX: Record<number, string> = {
	606022: "quan", 596472: "quan", 892896: "legging", 595124: "vay-dam",
	828912: "vay-dam", 880018: "vay-dam", 830874: "vay-dam", 903063: "vay-dam", 828982: "ao-thun", 717065: "do-ngu",
	331093: "jumpsuit", 617831: "jumpsuit", 824360: "ao-so-mi",
};
// A "breathable" claim needs an airy fabric in the H&M description (spec 7.8: nothing invented).
const AIRY = /airy|linen|mesh|chiffon|ventilat/i;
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
	"Dark Turquoise": ["xanh cổ vịt", "teal", "#1F7F7A"],
	"498029 Yellowish Brown": ["nâu gạch", "rust brown", "#8E4A3A"],
	"637346 Yellowish Brown": ["nâu caramel", "caramel", "#B8742A"],
	"Light Green": ["xanh bạc hà", "mint green", "#B9DDC6"],
	"Light Turquoise": ["xanh bạc hà", "mint", "#B5D3D1"],
	"600791 Other Pink": ["hồng fuchsia", "bright pink", "#E05AB5"],
	"645994 Turquoise": ["xám xanh", "blue-grey marl", "#A9B0BD"],
	"788170 Dark Turquoise": ["xanh cổ vịt đậm", "dark teal", "#143A4F"],
	"674250 Dark Turquoise": ["xanh ngọc xám", "grey teal", "#6C95A6"],
	"Yellowish Brown": ["nâu đất", "terracotta brown", "#A8613F"],
	"Dark Yellow": ["vàng đất", "ochre", "#C97A12"],
	"Greyish Beige": ["be đá", "oatmeal", "#C8BBA8"],
	"762913 Greyish Beige": ["nâu mận", "mauve brown", "#7E5F5A"],
	"Other Purple": ["tím", "purple", "#A63FB5"],
	"Light Purple": ["tím oải hương", "lilac", "#BFA6BD"],
	"Light Red": ["hồng san hô", "coral", "#F4756B"],
	"685602 Dark Green": ["xanh lục", "emerald green", "#1FC37A"],
	"683147 Dark Red": ["nâu mận", "plum brown", "#3E1F26"],
	"790820 Dark Beige": ["nâu caramel", "caramel brown", "#8A5524"],
	"763711 Dark Beige": ["nâu caramel", "caramel brown", "#8A5524"],
	"794969 Dark Beige": ["nâu caramel", "caramel brown", "#9A6129"],
	"765169 Dark Beige": ["xanh olive", "olive green", "#8A9050"],
	"763617 Dark Orange": ["đỏ gạch", "brick red", "#A63A2E"],
	"764994 Dark Orange": ["đỏ gạch", "brick red", "#B5524A"],
	"785402 Dark Orange": ["đất nung", "terracotta", "#B8573F"],
	"692653 Yellow": ["vàng cát", "sand yellow", "#E3B565"],
	"761968 Greenish Khaki": ["xanh xám", "sage grey-green", "#8E9A92"],
	"715665 Greenish Khaki": ["xanh xô thơm", "sage green", "#8A9A7E"],
	"715665 Dark Pink": ["hồng tro", "dusty rose", "#B9788A"],
	"734663 Dark Pink": ["đỏ cherry", "cherry red", "#C0143C"],
	"785090 Pink": ["xám tím", "mauve taupe", "#C2B2B0"],
	"796794 Pink": ["hồng đất", "dusty rose", "#D9A398"],
	"737924 Light Orange": ["kem", "cream", "#EFE8D6"],
	"710387 Dark Pink": ["đỏ mận", "maroon", "#5A1F30"],
	"710387 Dark Red": ["xanh navy phối đỏ đô", "navy with burgundy", "#2B2A4A"],
	"724626 Dark Green": ["xanh đen", "black-green", "#1F2B24"],
	"766951 Dark Green": ["xanh olive", "olive green", "#6F7A3A"],
	"Other Orange": ["cam đào","salmon","#F9B49A"],
	"Turquoise": ["xanh ngọc","aqua","#8FC1C3"],
	"884174 Dark Turquoise": ["xanh than","ink teal","#213B47"],
	"892663 Light Turquoise": ["xám xanh nhạt","pale blue-grey","#CDD3DC"],
	"913088 Light Turquoise": ["xám xanh nhạt","pale blue-grey","#C3CED8"],
	"809757 Orange": ["cam","orange","#F7931E"],
	"817285 Light Orange": ["be hồng","blush beige","#E3BFAE"],
	"815072 Light Orange": ["xám kem","oatmeal","#DAD6CB"],
	"868060 Light Orange": ["hồng nude","nude pink","#E3BDB3"],
	"865624 Light Orange": ["cam san hô","coral","#FF9E85"],
	"883041 Dark Orange": ["đỏ","red","#E5262F"],
	"808578 Dark Red": ["đỏ đô","burgundy","#8A1C2B"],
	"871517 Dark Red": ["đỏ đô","burgundy","#7A1B26"],
	"892896 Dark Red": ["nâu đậm","dark brown","#3E2A28"],
	"903647 Dark Red": ["nâu mận","plum brown","#47232B"],
	"926277 Dark Red": ["đỏ mận","plum","#5A2230"],
	"826197 Pink": ["hồng","pink","#EE7FB0"],
	"828982 Pink": ["hồng","pink","#F28FA8"],
	"843738 Pink": ["hồng cánh sen","hot pink","#F060B0"],
	"809350 Pink": ["hồng tro","dusty rose","#D6A3A0"],
	"924623 Dark Pink": ["hồng tro","dusty mauve","#B9808A"],
	"816597 Dark Pink": ["hồng đất","dusty rose","#B57A82"],
	"800423 Dark Green": ["xanh lá thông","forest green","#1F3B33"],
	"809757 Dark Green": ["nâu olive","olive brown","#7A5F26"],
	"855471 Dark Green": ["xanh rêu đậm","dark khaki","#4A5240"],
	"871517 Green": ["xanh bạc hà","mint","#A8D3BE"],
	"812658 Light Yellow": ["vàng chanh","lemon yellow","#F3E84A"],
	"823168 Dark Green": ["xanh sage","sage green","#5F8570"],
	"853391 Light Yellow": ["vàng chanh","lime yellow","#CFD62E"],
	"924606 Dark Green": ["xanh xám","grey-green","#7F8E83"],
	"913875 Dark Purple": ["tím xám","grey purple","#7D6A9C"],
	"926015 Dark Purple": ["nâu xám","mauve brown","#8A7468"],
	"865624 Green": ["xanh sage nhạt","pale sage","#A5BCA2"],
	"816597 Dark Green": ["xanh cổ vịt","teal","#136F63"],
	"890845 Green": ["xanh bạc hà","mint","#A9D3CB"],
	"933316 Light Yellow": ["vàng kem","cream yellow","#EAD6A6"],
	"607712 Light Turquoise": ["xanh bạc hà nhạt", "pale mint", "#D4EEDD"],
	"767893 Light Turquoise": ["xanh bạc hà", "sage mint", "#B5C8BD"],
	"717849 Light Turquoise": ["xanh bạc hà", "sage mint", "#B5C8BD"],
	"744259 Yellowish Brown": ["nâu caramel", "caramel brown", "#8A4B1F"],
	"776738 Dark Yellow": ["vàng đậm", "deep ochre", "#B8701E"],
	"718321 Other Purple": ["tím xanh", "periwinkle", "#7F6FE0"],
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

const sql = (v: string | number | null) => (v === null ? "NULL" : typeof v === "number" ? String(v) : `'${v.replaceAll("'", "''")}'`);
// One statement per line: resetDb splits on ";\n", so no literal may contain a newline.
const insert = (table: string, cols: string, rows: (string | number | null)[][]) => {
	for (const v of rows.flat()) if (typeof v === "string" && v.includes("\n")) throw new Error(`newline in ${table} value: ${v}`);
	return `INSERT INTO ${table} (${cols}) VALUES ${rows.map((r) => `(${r.map(sql).join(", ")})`).join(", ")};\n`;
};

const dir = import.meta.dirname;
const catalog: CatalogItem[] = JSON.parse(readFileSync(`${dir}/catalog.json`, "utf8"));
// Copy lives in products.vi.json plus seed/content/part-*.json; a code in two files, in none, or not in the catalog fails.
const copy: Record<string, Copy> = {};
const known = new Set(catalog.map((p) => String(p.productCode)));
for (const code of Object.keys(CATEGORY_FIX)) if (!known.has(code)) throw new Error(`CATEGORY_FIX: ${code} is not in catalog.json`);
for (const f of ["products.vi.json", ...readdirSync(`${dir}/content`).filter((n) => /^part-\d+\.json$/.test(n)).sort().map((n) => `content/${n}`)]) {
	for (const [code, c] of Object.entries<Copy>(JSON.parse(readFileSync(`${dir}/${f}`, "utf8")))) {
		if (code in copy) throw new Error(`${code}: in two content files (second: ${f})`);
		if (!known.has(code)) throw new Error(`${code}: ${f} entry is not in catalog.json`);
		copy[code] = c;
	}
}

const used = new Set<string>();
const items = new Map<number, OutfitItem>();
let out = insert("categories", "id, slug, name, name_en, sort", Object.entries(CATEGORIES).map(([slug, c], i) => [i + 1, slug, c.name, c.nameEn, i + 1]));
for (const p of catalog) {
	const category = CATEGORY_FIX[p.productCode] ?? p.category;
	const cat = CATEGORIES[category];
	const vi = copy[p.productCode];
	if (!cat) throw new Error(`${p.productCode}: unknown category ${category}`);
	if (!vi) throw new Error(`${p.productCode}: missing in the content files`);
	if (!vi.occasions.length || vi.occasions.some((o) => !OCCASIONS.includes(o))) throw new Error(`${p.productCode}: bad occasions`);

	// Same rules as the DB CHECKs (role, formality, pattern) plus what SQLite cannot check: seasons and tag counts.
	const bad =
		!["top", "bottom", "dress", "outer", "other"].includes(vi.role) || ![1, 2, 3].includes(vi.formality) || !["plain", "pattern"].includes(vi.pattern) ||
		!vi.seasons?.length || vi.seasons.some((x) => !SEASONS.includes(x)) ||
		(["vi", "en"] as const).some((l) => !(vi.tags?.[l]?.length >= 3 && vi.tags[l].length <= 6)) ||
		!(vi.nameEn && vi.descriptionEn && vi.materialEn && vi.fitEn);
	if (bad) throw new Error(`${p.productCode}: incomplete English/tag/role fields`);
	if ((vi.tags.vi.includes("thoáng mát") || vi.tags.en.includes("breathable")) && !AIRY.test(p.descEn)) throw new Error(`${p.productCode}: breathable tag without an airy fabric in descEn`);
	items.set(p.productCode, { gender: p.gender as OutfitItem["gender"], role: vi.role, occasions: vi.occasions, seasons: vi.seasons, formality: vi.formality, pattern: vi.pattern });

	const colours = p.colors.map((c) => {
		const key = `${p.productCode} ${c.nameEn}` in COLOURS ? `${p.productCode} ${c.nameEn}` : c.nameEn;
		const m = COLOURS[key];
		used.add(key);
		if (!m) throw new Error(`${p.productCode}: unmapped colour "${c.nameEn}"`);
		return { name: m[0], nameEn: m[1], hex: m[2], image: c.image, slug: normalizeVi(m[0]).replaceAll(" ", "-") };
	});
	if (new Set(colours.map((c) => c.name)).size !== colours.length) throw new Error(`${p.productCode}: two colours map to the same name`);

	const categoryIndex = Object.keys(CATEGORIES).indexOf(category) + 1;
	const slug = `${normalizeVi(vi.name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${p.productCode}`;
	const input = { name: vi.name, nameEn: vi.nameEn, description: vi.description, descriptionEn: vi.descriptionEn, material: vi.material, materialEn: vi.materialEn, fit: vi.fit, fitEn: vi.fitEn, category: cat.name, categoryEn: cat.nameEn, colors: colours, tags: vi.tags };
	const searchText = searchTextOf(input);
	out += insert("products", "id, slug, name, description, category_id, gender, price, material, fit, occasions, search_text, name_en, description_en, material_en, fit_en, seasons, role, formality, pattern, tags", [
		[p.productCode, slug, vi.name, vi.description, categoryIndex, p.gender, price(p.productCode, cat.price), vi.material, vi.fit, JSON.stringify(vi.occasions), searchText,
			vi.nameEn, vi.descriptionEn, vi.materialEn, vi.fitEn, JSON.stringify(vi.seasons), vi.role, vi.formality, vi.pattern, JSON.stringify(vi.tags)],
	]);
	// BM25 index (migration 0003): title = names + category, body = the full search text.
	out += insert("products_fts", "rowid, title, body", [[p.productCode, ftsTitle(input), searchText]]);
	out += insert("variants", "product_id, color, color_en, color_hex, size, sku, stock", colours.flatMap((c) =>
		cat.sizes.map((size) => {
			const sku = `${p.productCode}-${c.slug}-${size}`;
			return [p.productCode, c.name, c.nameEn, c.hex, size, sku, stock(sku)];
		}),
	));
	out += insert("product_images", "product_id, color, url, sort", colours.map((c, i) => [p.productCode, c.name, c.image, i]));
}
// Static outfit pairs (spec §7.8 part 1), one row per direction; cobuy_lift comes from cobuy.json (Task 4c), NULL when a pair has none.
const lift = new Map<string, number>();
for (const p of JSON.parse(readFileSync(`${dir}/cobuy.json`, "utf8")).pairs as { a: number; b: number; lift: number }[]) {
	lift.set(`${p.a}-${p.b}`, p.lift);
	lift.set(`${p.b}-${p.a}`, p.lift);
}
const pairs: (string | number | null)[][] = [];
for (const [a, ia] of items) for (const [b, ib] of items) {
	const score = a === b ? null : pairRule(ia, ib);
	if (score !== null) pairs.push([a, b, score, lift.get(`${a}-${b}`) ?? null]);
}
// Chunked: SQLite caps a multi-row VALUES at 500 rows and D1 caps statement size.
// Outfit v2 data (bench/reco/export_v2.py -> seed/outfit_v2.json), loaded when present so a fresh seed matches migration 0005: ranker per directed pair.
const v2 = existsSync(`${dir}/outfit_v2.json`) ? (JSON.parse(readFileSync(`${dir}/outfit_v2.json`, "utf8")) as { pairs: Record<string, [number, number][]> }) : null;
const ranker = new Map<string, number>();
for (const [a, list] of Object.entries(v2?.pairs ?? {})) for (const [b, r] of list) ranker.set(`${a}-${b}`, r);
if (v2) {
	const have = new Set(pairs.map((p) => `${p[0]}-${p[1]}`));
	const stray = [...ranker.keys()].filter((k) => !have.has(k));
	if (stray.length) throw new Error(`outfit_v2.json has ${stray.length} pairs that are not in outfit_pairs, e.g. ${stray[0]}`);
	for (const p of pairs) p.push(ranker.get(`${p[0]}-${p[1]}`) ?? null);
}
for (let i = 0; i < pairs.length; i += 100) out += insert("outfit_pairs", v2 ? "product_id, partner_id, rule_score, cobuy_lift, ranker" : "product_id, partner_id, rule_score, cobuy_lift", pairs.slice(i, i + 100));
const stale = Object.keys(COLOURS).filter((k) => !used.has(k));
if (stale.length) throw new Error(`unused colour mappings: ${stale.join(", ")}`);
writeFileSync(`${dir}/seed.sql`, out);
console.log(`seed.sql: ${out.split("\n").length - 1} statements, ${catalog.length} products, ${pairs.length} outfit pairs`);
