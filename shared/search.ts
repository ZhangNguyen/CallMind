// Pure TS: the one place that builds the accent-stripped search text and the FTS5 title (spec §7.11). Used by the seed build and the admin API.
import { normalizeVi } from "./rules.ts";

export type SearchInput = {
	name: string; nameEn: string; description?: string | null; descriptionEn?: string | null; material?: string | null; materialEn?: string | null;
	fit?: string | null; fitEn?: string | null;
	category: string; categoryEn: string; colors: { name: string; nameEn: string }[]; tags: { vi: string[]; en: string[] };
};

// products.search_text and products_fts.body: names, copy, category, colours, tags and fit, both languages. Fit stays LAST: migration 0004 appends it to bodies built without it.
export const searchText = (p: SearchInput) =>
	normalizeVi([p.name, p.nameEn, p.description, p.descriptionEn, p.material, p.materialEn, p.category, p.categoryEn, ...p.colors.flatMap((c) => [c.name, c.nameEn]), ...p.tags.vi, ...p.tags.en, p.fit, p.fitEn].join(" "));

// products_fts.title: names + category (weighs 10x in bm25).
export const ftsTitle = (p: Pick<SearchInput, "name" | "nameEn" | "category" | "categoryEn">) => normalizeVi([p.name, p.nameEn, p.category, p.categoryEn].join(" "));
