export const SHIPPING_FEE = 30_000;
export const FREE_SHIPPING_THRESHOLD = 500_000;

export const shippingFee = (subtotal: number) => (subtotal >= FREE_SHIPPING_THRESHOLD ? 0 : SHIPPING_FEE);

export const PHONE_RE = /^(0|\+84)(3|5|7|8|9)\d{8}$/;
// "CM-" + 6 chars; the alphabet leaves out 0/1/I/O to avoid misreading over voice.
export const ORDER_CODE_RE = /^CM-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/;

// Manual separator: Intl output depends on the runtime's locale data.
export const formatVnd = (n: number) => `${String(n).replace(/\B(?=(\d{3})+$)/g, ".")}₫`;

export const normalizeVi = (s: string) =>
	s
		.toLowerCase()
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/đ/g, "d")
		.replace(/\s+/g, " ")
		.trim();

// Neutral colors (spec §7.8): any whole word of the normalized name (split on spaces and hyphens) matches,
// so "be đậm", "dark grey", "off-white" and "xanh navy" count while "đỏ đô" does not.
export const NEUTRAL_COLORS = ["trắng", "đen", "be", "kem", "xám", "navy", "nâu", "white", "black", "beige", "greige", "cream", "grey", "gray", "brown", "camel", "taupe", "oatmeal", "caramel"];
const NEUTRAL_NORMALIZED = new Set(NEUTRAL_COLORS.map(normalizeVi));
export const isNeutral = (name: string) => normalizeVi(name).split(/[\s-]+/).some((w) => NEUTRAL_NORMALIZED.has(w));
