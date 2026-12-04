import { useLang, type Lang } from "../i18n";

// Unaccented Vietnamese words that are not English words (people often type without diacritics).
const VI_PLAIN = new Set(["cho", "minh", "ban", "khong", "nhe", "voi", "cai", "xem", "mau", "ao", "quan", "vay", "dep", "gia", "nhieu", "duoc", "cam", "on", "oi", "nua", "thoi", "roi", "thi", "nay", "kia", "nao", "tim", "lay", "mua", "hon", "mo", "so", "re", "toi", "gio", "di", "them"]);
const EN_WORDS = new Set([
	"the", "is", "are", "i", "you", "me", "my", "we", "it", "this", "that", "these", "those", "show", "want", "would", "like", "please", "thanks", "thank", "great", "yes", "can", "could", "do", "does", "what", "which", "how", "much", "for", "to", "of", "in", "on", "with", "and", "or", "have", "has", "next", "more", "another", "other", "ones", "looking", "need", "give", "let", "see", "any", "something", "cheaper", "under", "over", "just", "not", "all", "got", "your", "there", "here", "okay", "well", "but", "if", "then", "now", "who", "where", "when", "be", "will", "from", "at", "about", "one", "some", "something",
	// shop and command words (short plain-ASCII English commands such as "open number 1")
	"open", "look", "number", "previous", "close", "back", "bag", "cart", "add", "remove", "buy", "order", "cheap", "cheapest", "price", "colour", "color", "black", "white", "red", "blue", "pink", "green", "grey", "gray", "find", "search", "women", "men", "dress", "shirt", "jeans", "jacket",
]);

const tokens = (text: string) => text.toLowerCase().split(/[^\p{L}\p{M}0-9']+/u).filter(Boolean);
/** Vietnamese letters with diacritics (đ, ă, â, ê, ô, ơ, ư and tone marks). */
const accented = (w: string) => /[̀-ͯ]|đ/.test(w.normalize("NFD"));

/** The language of a customer line, from its words: "vi", "en", or null when unsure ("ok", "M", numbers, a lone product noun). */
export function detectLang(text: string): Lang | null {
	let vi = 0;
	let en = 0;
	let words = 0;
	let diacritics = false;
	let plainVi = false;
	for (const w of tokens(text)) {
		if (/^\p{L}/u.test(w)) words++;
		if (accented(w)) {
			vi++;
			diacritics = true;
		} else if (VI_PLAIN.has(w)) {
			vi++;
			plainVi = true;
		} else if (EN_WORDS.has(w.replace(/'s?$/, ""))) en++;
	}
	// Product names are Vietnamese: English with a Vietnamese noun inside stays English.
	if (en >= 2 && en >= vi) return "en";
	if (vi > 0 && vi > en) return "vi";
	// A short plain-ASCII command with at least one English word and nothing Vietnamese ("open number 1"). A single word ("next") stays null.
	if (!diacritics && !plainVi && words >= 2 && en >= 1) return "en";
	return null;
}

/** The shop language follows the customer: sets useLang when the line is clearly in the other language. Returns the language it detected. */
export function followCustomer(text: string): Lang | null {
	const lang = detectLang(text);
	if (lang && lang !== useLang.getState().lang) useLang.getState().setLang(lang);
	return lang;
}
