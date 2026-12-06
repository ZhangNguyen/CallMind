// Money is integer US cents everywhere (prices, totals, fees); only formatUsd turns it into dollars for display.
export const SHIPPING_FEE = 499;
export const FREE_SHIPPING_THRESHOLD = 5000;

export const shippingFee = (subtotal: number) => (subtotal >= FREE_SHIPPING_THRESHOLD ? 0 : SHIPPING_FEE);

// Any national or international number: optional +, 7-15 digits. normPhone strips spaces, dashes, dots and parentheses first and keeps the +.
export const PHONE_RE = /^\+?\d{7,15}$/;
export const normPhone = (p: string) => p.replace(/[\s().-]/g, "");
// "CM-" + 6 chars; the alphabet leaves out 0/1/I/O to avoid misreading over voice.
export const ORDER_CODE_RE = /^CM-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/;

// Manual separator: Intl output depends on the runtime's locale data. 1299 -> "$12.99".
export const formatUsd = (cents: number) => `$${String(Math.floor(cents / 100)).replace(/\B(?=(\d{3})+$)/g, ",")}.${String(cents % 100).padStart(2, "0")}`;

// Lowercase, accent-free, single-spaced: the one text normaliser of search and colour matching (the name is historical; the catalogue is English now).
export const normalizeVi = (s: string) =>
	s
		.toLowerCase()
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.replace(/đ/g, "d")
		.replace(/\s+/g, " ")
		.trim();

// Neutral colors (spec §7.8): any whole word of the normalized name (split on spaces and hyphens) matches,
// so "Dark Grey", "Off White" and "Greyish Beige" count while "Dark Red" does not.
export const NEUTRAL_COLORS = ["white", "black", "beige", "greige", "cream", "grey", "gray", "navy", "brown", "camel", "taupe", "oatmeal", "caramel"];
const NEUTRAL_NORMALIZED = new Set(NEUTRAL_COLORS.map(normalizeVi));
export const isNeutral = (name: string) => normalizeVi(name).split(/[\s-]+/).some((w) => NEUTRAL_NORMALIZED.has(w));
