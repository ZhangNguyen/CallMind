import { normalizeVi } from "./rules";

// The catalogue's colour names are H&M English names ("Dark Blue", "Off White"); the customer's words are matched to them exactly.
const norm = (s: string) =>
	normalizeVi(s)
		.replace(/\bgray\b/g, "grey")
		.replace(/\bcolou?rs?\b/g, " ")
		.replace(/\s+/g, " ")
		.trim();

/** What the customer said, lowercased, without the words "colour"/"color": the name to echo back in a sentence. */
export const cleanColor = (said: string): string =>
	said
		.toLowerCase()
		.split(/\s+/)
		.filter((w) => w && !/^colou?rs?$/.test(w))
		.join(" ");

/**
 * The colour of `available` that `said` means, or null. Exact match only, after lowercasing and removing the words "colour"/"color" ("gray" counts as "grey"):
 * no partial or fuzzy matching, so "blue" is never "Dark Blue" and "grey" is never "Greyish Beige".
 */
export function resolveColor(said: string, available: string[]): string | null {
	const want = norm(said);
	return want ? (available.find((a) => norm(a) === want) ?? null) : null;
}
