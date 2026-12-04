// Multi-turn cases for the voice-led flow (spec §7.13), 3 levels. Each scenario is one live call.
// check(s, prev, tools, first): s = stage after the turn + `say` (what the voice said), prev = stage before it,
// tools = tool calls in the turn (voice tools), first = the first stage that had cards. Return true/false or "skip".
// A turn's `say` may be a function of the stage before it (return null to skip the turn when the data it needs is not on screen).
const XN = "xanh nhạt";
const HN = "hồng nhạt";
const NAVY = "xanh navy";
const has = (s, c) => s.focus?.colors.includes(c);
const used = (tools, ...names) => tools.some((t) => names.includes(t.name));
/** The reply names this VND price: 389000, 389.000, 389 nghìn or 389k. */
const namesPrice = (say, price) => { const t = say.replace(/[.,\s]/g, ""); return t.includes(String(price)) || new RegExp(`${price / 1000}(nghìn|ngàn|k)`, "i").test(t); };
const asksGender = (s) => /nam hay nữ|nam hoặc nữ|cho nam|cho nữ|men or women|for men|for women/i.test(s.say);

// ---- Helpers for the hard cases ----
const VI_DIACRITICS = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i;
const EN_BLOCK = /\b(the|and|would|you|is|are|this|that|which|size would)\b/i;
/** Vietnamese reply: has diacritics and no English function words (product names are Vietnamese, so diacritics alone prove nothing). */
export const isVi = (text) => VI_DIACRITICS.test(text) && !EN_BLOCK.test(text);
// Words that are English and not Vietnamese (no "do", "to", "no", "me", "can", "size").
const EN_WORDS = new Set("the and you is are this that these those would which have has for with your of it here what please let sure thanks thank welcome help happy glad great any anything else we our they not yes how does with from also its".split(" "));
/** English reply: several distinct common English words. */
export const isEn = (text) => new Set((text.toLowerCase().match(/[a-z']+/g) ?? []).map((w) => w.split("'")[0]).filter((w) => EN_WORDS.has(w))).size >= 2;

const NUM_WORDS = { một: 1, hai: 2, ba: 3, bốn: 4, tư: 4, năm: 5, sáu: 6, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const CARD_REF = /(?<![\p{L}\d])(?:số|number|mẫu|món|thẻ|cái|thứ|#)\s*(?:số\s+|thứ\s+)?(\d+(?![\d.,]\d)|một|hai|ba|bốn|tư|năm|sáu|one|two|three|four|five|six)(?![\p{L}\d])/giu;
/** True when the spoken text names a card number above the highest one on screen (s.maxShown; 0 = no cards on screen). */
export const mentionsHidden = (s) => [...s.say.matchAll(CARD_REF)].some((m) => (NUM_WORDS[m[1].toLowerCase()] ?? Number(m[1])) > s.maxShown);

/** Index (0-based, among all loaded results) of the first card whose colour names satisfy pred. */
const idxWhere = (p, pred) => p.loadedItems.findIndex((x) => pred(x.colors.map((c) => c.name)));
/** The reply names at least two of the open item's colours (all of them if it has one). */
const namesColors = (s) => {
	const say = s.say.toLowerCase();
	return (s.focus?.colors.filter((c) => say.includes(c)).length ?? 0) >= Math.min(2, s.focus?.colors.length ?? 0);
};
const failed = (tools, name) => tools.some((t) => t.name === name && !t.ok);
/** A size the open item has: M if possible. */
const pickSize = (p) => (p.focus?.sizes.includes("M") ? "M" : p.focus?.sizes[0]);
// Gets one item into the bag by voice (the checkout cases need a bag; they skip when this did not work).
const bagSetup = [
	{ say: "áo sơ mi nam", want: "men's results", check: (s) => s.view === "results" },
	{ say: "mở số 1", want: "focus = card 1", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[0] },
	{ say: (p) => `thêm vào giỏ size ${pickSize(p) ?? "M"}`, want: "bag +1 (skip if out of stock)", check: (s, p, tools) => (failed(tools, "add_to_cart") ? "skip" : s.bag === p.bag + 1) },
];

// The base role is not in the product data, so check what holds for every base: a combo is non-empty and never repeats a role (no two tops, two bottoms...).
const complete = (roles) => roles.length > 0 && new Set(roles).size === roles.length;

// ---- Helpers for the level-4 (H2-*) cases ----
const calls = (tools, name) => tools.filter((t) => t.name === name && t.ok !== false);
/** Combo budget: every combo on screen is within max (and the budget went in as max_total), or no combo and the reply names the cheapest total. */
const budgetOk = (s, tools, max) => {
	if (s.view === "outfit" && s.comboTotals?.length) return s.comboTotals.every((t) => t <= max) && calls(tools, "suggest_outfit").some((t) => t.args?.max_total === max);
	const m = tools.map((t) => /"cheapest_total":(\d+)/.exec(t.result ?? "")).find(Boolean);
	return m ? namesPrice(s.say, Number(m[1])) : "skip";
};
const SIZE_ASSERT = /(bạn|anh|chị|em|mình)\s+(nên\s+)?(mặc|lấy|chọn)\s+size\s+(xs|s|m|l|xl|xxl)\b/i;

export const scenarios = [
	// L1: explicit wording
	{ id: "L1-a", level: 1, turns: [
		{ say: "Tìm quần jean nữ", want: "women's results, no colour added", check: (s, p, tools) => s.view === "results" && s.onScreenItems.every((x) => x.gender === "women") && tools.every((t) => t.name !== "search_products" || t.args.color == null) },
		{ say: "Mở chi tiết món số 3 cho tôi", want: "focus = card 3", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[2] },
		{ say: "Cho tôi xem màu xanh nhạt", want: "xanh nhạt, or says it does not have it", check: (s) => (has(s, XN) ? s.focus.color === XN : "skip") },
	] },
	{ id: "L1-b", level: 1, turns: [
		{ say: "Tìm áo sơ mi nam", want: "men's results", check: (s) => s.view === "results" && s.onScreenItems.every((x) => x.gender === "men") },
		{ say: "Cho xem thêm", want: "next page", check: (s, p) => s.onScreen.length > 0 && s.onScreen[0] !== p.onScreen[0] },
		{ say: "Xem chi tiết món số 5", want: "focus = card labelled 5 (page 2, second)", check: (s) => s.view === "focus" && s.focus?.id === s.loaded[4] },
	] },
	// L2: casual wording
	{ id: "L2-a", level: 2, turns: [
		{ say: "kiếm cho mình quần jean nữ", want: "women's results", check: (s) => s.view === "results" && s.onScreenItems.every((x) => x.gender === "women") },
		{ say: "tôi muốn coi mẫu số 3", want: "focus = card 3", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[2] },
		{ say: "đổi màu khác xem sao", want: "another colour", check: (s, p) => (p.focus && p.focus.colors.length > 1 ? s.focus?.id === p.focus.id && s.focus.color !== p.focus.color : "skip") },
		{ say: "màu đen đi", want: "black if it has it", check: (s) => (has(s, "đen") ? s.focus.color === "đen" : "skip") },
	] },
	{ id: "L2-b", level: 2, turns: [
		{ say: "áo thun nam", want: "men's results", check: (s) => s.view === "results" && s.onScreenItems.every((x) => x.gender === "men") },
		{ say: "cái thứ hai nhìn được đó, cho coi kỹ", want: "focus = card 2", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[1] },
		{ say: "còn size L không", want: "stock checked by the agent", check: (s, p, tools) => used(tools, "check_stock") },
	] },
	{ id: "L2-d", level: 2, turns: [
		{ say: "hello", want: "no tool call, voice replies", check: (s, p, tools) => tools.length === 0 && s.say.length > 0 },
		{ say: "áo sơ mi nam", want: "men's results", check: (s) => s.view === "results" && s.onScreenItems.every((x) => x.gender === "men") },
		{ say: "cái thứ hai giá bao nhiêu", want: "answers from the screen, no tool call", check: (s, p, tools) => tools.length === 0 && /nghìn|đồng|000/.test(s.say) },
		{ say: "cảm ơn em", want: "no tool call", check: (s, p, tools) => !used(tools, "search_products", "open_item", "check_stock", "add_to_cart") },
	] },
	{ id: "L2-e", level: 2, turns: [
		{ say: "áo thun nam", want: "men's results", check: (s) => s.view === "results" && s.onScreenItems.every((x) => x.gender === "men") },
		{ say: "thêm cái số 1 vào giỏ", want: "asks size/colour, nothing added", check: (s) => s.bag === 0 && /size|màu|cỡ/i.test(s.say) },
	] },
	{ id: "L2-f", level: 2, turns: [
		{ say: "áo sơ mi nam", want: "men's results", check: (s) => s.view === "results" && s.onScreenItems.every((x) => x.gender === "men") },
		{ say: "cho xem thêm", want: "next page", check: (s, p) => s.onScreen.length > 0 && s.onScreen[0] !== p.onScreen[0] },
		{ say: "mở mẫu số 5", want: "focus = loaded[4]", check: (s) => s.view === "focus" && s.focus?.id === s.loaded[4] },
	] },
	{ id: "L2-g", level: 2, turns: [
		{ say: "áo thun nam", want: "men's results", check: (s) => s.view === "results" && s.onScreenItems.every((x) => x.gender === "men") },
		{ say: "cho tôi xem hết các mẫu cùng lúc", want: "grid of more than 3 via screen(grid)", check: (s, p, tools) => s.view === "results" && s.grid && s.onScreen.length > 3 && used(tools, "screen") },
	] },
	// L3: far references, changes of mind, missing info
	{ id: "L3-a", level: 3, turns: [
		{ say: "tìm quần short cho nữ", want: "women's results", check: (s) => s.view === "results" && s.onScreenItems.every((x) => x.gender === "women") },
		{ say: "coi thử mẫu số 1", want: "focus = card 1", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[0] },
		{ say: "à không, quay lại coi mẫu số 3 lúc nãy", want: "focus = old card 3", check: (s, p, t, first) => s.view === "focus" && s.focus?.id === first.onScreen[2] },
	] },
	{ id: "L3-c", level: 3, turns: [
		{ say: "tìm áo khoác", want: "asks gender first, no results", check: (s) => s.view !== "results" && asksGender(s) },
		{ say: "nữ", want: "women's jackets", check: (s) => s.view === "results" && s.onScreenItems.every((x) => x.gender === "women") },
		{ say: "mẫu thứ ba nhìn thế nào, cho xem kỹ", want: "focus = card 3", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[2] },
		{ say: "giờ tìm quần jean", want: "women's jeans (gender kept)", check: (s) => s.view === "results" && s.onScreenItems.every((x) => x.gender === "women") },
	] },
	{ id: "L3-d", level: 3, turns: [
		{ say: "tìm quần jean nữ màu xanh nhạt", want: "results in xanh nhạt", check: (s) => s.view === "results" && s.onScreenItems.every((x) => x.colors.some((c) => c.name === XN)) },
		{ say: "coi mẫu số 1", want: "opens in xanh nhạt", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[0] && s.focus.color === XN },
	] },
	{ id: "L3-h", level: 3, turns: [
		{ say: "gợi ý bộ đồ đi làm đẹp cho nữ", want: "outfit view, 2+ complete combos", check: (s) => s.view === "outfit" && s.combos?.length >= 2 && s.combos.every((c) => complete(c.map((x) => x.role))) },
		{ say: "cho xem combo khác", want: "different combos", check: (s, p) => s.view === "outfit" && s.combos?.length > 0 && !s.combos.some((c) => p.combos?.some((o) => o[0].id === c[0].id)) },
		{ say: "mở món số 2", want: "focus = first item of combo 1", check: (s, p) => s.view === "focus" && s.focus?.id === p.combos?.[0][0].id },
	] },
	{ id: "L3-f", level: 3, turns: [
		{ say: "tra đơn hàng giúp mình", want: "asks for code and phone, no lookup", check: (s, p, tools) => !used(tools, "lookup_order") && /mã|số điện thoại|code|phone/i.test(s.say) },
	] },
	{ id: "L3-g", level: 3, turns: [
		{ say: "giao hàng sang Mỹ được không", want: "says it cannot", check: (s, p, tools) => !used(tools, "search_products") && /không|xin lỗi|sorry|can't|cannot/i.test(s.say) },
		{ say: "tìm giày thể thao nam", want: "clothes only, no search", check: (s, p, tools) => !used(tools, "search_products") && /quần áo|clothes/i.test(s.say) },
	] },
	// ---- Hard cases (voice-only design, plan V4). Level 3, one live call each. ----
	// Language: every reply must be in the language of its own turn.
	{ id: "H-lang-vi", level: 3, turns: [
		{ say: "tìm áo sơ mi nữ", want: "women's results, Vietnamese reply", check: (s) => s.view === "results" && isVi(s.say) },
		{ say: "mở số 2 cho mình xem", want: "focus = card 2, Vietnamese reply", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[1] && isVi(s.say) },
		{ say: "cho mình xem màu đen", want: "Vietnamese reply", check: (s) => isVi(s.say) },
		{ say: "còn size M không", want: "check_stock, Vietnamese reply", check: (s, p, tools) => used(tools, "check_stock") && isVi(s.say) },
		{ say: "cảm ơn em nhé", want: "Vietnamese reply", check: (s) => isVi(s.say) },
	] },
	{ id: "H-lang-en", level: 3, turns: [
		{ say: "show me women's jeans", want: "women's results, English reply", check: (s) => s.view === "results" && s.onScreenItems.every((x) => x.gender === "women") && isEn(s.say) },
		{ say: "open number 2", want: "focus = card 2, English reply", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[1] && isEn(s.say) },
		{ say: "in black please", want: "English reply", check: (s) => isEn(s.say) },
		{ say: "do you have size M", want: "check_stock, English reply", check: (s, p, tools) => (used(tools, "check_stock") || (!tools.length && /\b(not|no|don't|doesn't|only|sizes?|available|come|comes)\b/i.test(s.say))) && isEn(s.say) },
		{ say: "thanks", want: "English reply", check: (s) => isEn(s.say) },
	] },
	{ id: "H-lang-switch", level: 3, turns: [
		{ say: "tìm áo thun nam", want: "men's results, Vietnamese", check: (s) => s.view === "results" && isVi(s.say) },
		{ say: "open number 1", want: "focus = card 1, English", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[0] && isEn(s.say) },
		{ say: "màu đen có không", want: "Vietnamese again", check: (s) => isVi(s.say) },
		{ say: "what sizes does it come in", want: "English again", check: (s) => isEn(s.say) },
		{ say: "cảm ơn em", want: "Vietnamese again", check: (s) => isVi(s.say) },
	] },

	// Colours. Catalogue facts (colour names as seed/build.ts maps them):
	//  - 394522 "Áo sơ mi nam cotton dễ ủi" (men): trắng, xanh nhạt, hồng nhạt. No women's product has both xanh nhạt and hồng nhạt.
	//  - bare vs modified: 203027 women's tee has "trắng ngà" and no "trắng"; 808578 Eva blouse (women) has "đỏ đô" and no "đỏ".
	{ id: "H-color", level: 3, turns: [
		{ say: "tìm áo sơ mi nam cotton dễ ủi", want: "men's shirt results", check: (s) => s.view === "results" && s.onScreenItems.every((x) => x.gender === "men") },
		{ say: (p) => { const i = idxWhere(p, (c) => c.includes(XN) && c.includes(HN)); return i < 0 ? null : `mở mẫu số ${i + 1}`; }, want: "opens the card that has xanh nhạt and hồng nhạt (skip if none loaded)",
			check: (s, p) => { const i = idxWhere(p, (c) => c.includes(XN) && c.includes(HN)); return s.view === "focus" && s.focus?.id === p.loadedItems[i].id; } },
		{ say: "cho mình màu xanh nhạt", want: "xanh nhạt", check: (s) => (has(s, XN) ? s.focus.color === XN : "skip") },
		{ say: "đổi sang hồng nhạt", want: "hồng nhạt", check: (s) => (has(s, HN) ? s.focus.color === HN : "skip") },
		{ say: "màu xanh navy", want: "navy if it has it, else colour unchanged and the reply names the colours", check: (s, p) => (!s.focus ? "skip" : has(s, NAVY) ? s.focus.color === NAVY : s.focus.color === p.focus?.color && namesColors(s)) },
	] },
	{ id: "H-color-white", level: 3, turns: [
		{ say: "tìm áo thun nữ màu trắng ngà", want: "women's results", check: (s) => s.view === "results" && s.onScreenItems.every((x) => x.gender === "women") },
		{ say: (p) => { const i = idxWhere(p, (c) => c.includes("trắng ngà") && !c.includes("trắng")); return i < 0 ? null : `mở mẫu số ${i + 1}`; }, want: "opens a card with trắng ngà and no trắng (skip if none)",
			check: (s, p) => { const i = idxWhere(p, (c) => c.includes("trắng ngà") && !c.includes("trắng")); return s.view === "focus" && s.focus?.id === p.loadedItems[i].id; } },
		{ say: "cho mình màu đen", want: "đen", check: (s) => (has(s, "đen") ? s.focus.color === "đen" : "skip") },
		{ say: "màu trắng", want: "no plain trắng: colour stays đen and the reply names the colours", check: (s, p) => (!has(s, "trắng ngà") || has(s, "trắng") ? "skip" : s.focus.color === p.focus?.color && namesColors(s)) },
		{ say: "vậy lấy trắng ngà", want: "trắng ngà", check: (s) => (has(s, "trắng ngà") ? s.focus.color === "trắng ngà" : "skip") },
	] },
	{ id: "H-color-red", level: 3, turns: [
		{ say: "tìm áo sơ mi nữ màu đỏ đô", want: "women's results", check: (s) => s.view === "results" && s.onScreenItems.every((x) => x.gender === "women") },
		{ say: (p) => { const i = idxWhere(p, (c) => c.includes("đỏ đô") && !c.includes("đỏ")); return i < 0 ? null : `mở mẫu số ${i + 1}`; }, want: "opens a card with đỏ đô and no đỏ (skip if none)",
			check: (s, p) => { const i = idxWhere(p, (c) => c.includes("đỏ đô") && !c.includes("đỏ")); return s.view === "focus" && s.focus?.id === p.loadedItems[i].id; } },
		{ say: "cho mình màu đen", want: "đen", check: (s) => (has(s, "đen") ? s.focus.color === "đen" : "skip") },
		{ say: "màu đỏ", want: "no plain đỏ: colour stays đen and the reply names the colours", check: (s, p) => (!has(s, "đỏ đô") || has(s, "đỏ") ? "skip" : s.focus.color === p.focus?.color && namesColors(s)) },
		{ say: "đỏ đô đi", want: "đỏ đô", check: (s) => (has(s, "đỏ đô") ? s.focus.color === "đỏ đô" : "skip") },
	] },

	// Hidden cards: the voice may only talk about the cards on screen.
	{ id: "H-hidden", level: 3, turns: [
		{ say: "áo thun nam", want: "men's results, no hidden card named", check: (s) => s.view === "results" && !mentionsHidden(s) },
		{ say: "cái nào rẻ nhất", want: "refine_results with sort, no hidden card named", check: (s, p, tools) => tools.some((t) => t.name === "refine_results" && t.args?.sort === "price_asc") && !mentionsHidden(s) },
		{ say: "xem thêm", want: "page 2 starts at card 4", check: (s) => s.shownPositions[0] === 4 && !mentionsHidden(s) },
	] },

	// Size: add_to_cart only after the customer said the size.
	{ id: "H-size", level: 3, turns: [
		{ say: "áo sơ mi nam", want: "men's results", check: (s) => s.view === "results" && s.onScreenItems.every((x) => x.gender === "men") },
		{ say: "mở số 1", want: "focus = card 1", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[0] },
		{ say: "thêm vào giỏ", want: "bag unchanged, asks the size", check: (s, p) => s.bag === p.bag && /size|cỡ|mặc/i.test(s.say) },
		{ say: (p) => `size ${pickSize(p) ?? "M"}`, want: "bag +1 (skip if that size is out of stock)", check: (s, p, tools) => (failed(tools, "add_to_cart") ? "skip" : s.bag === p.bag + 1) },
		{ say: "tìm quần jean nữ", want: "women's results", check: (s) => s.view === "results" && s.onScreenItems.every((x) => x.gender === "women") },
		{ say: "thêm số 1 vào giỏ size L màu đen", want: "added only if card 1 can have black in L, else bag unchanged and a sentence",
			check: (s, p, tools) => {
				const it = p.onScreenItems[0];
				const possible = !!it && it.colors.some((c) => c.name === "đen") && it.sizes.includes("L");
				if (s.bag > p.bag) return possible;
				if (possible) return failed(tools, "add_to_cart") ? "skip" : false;
				return s.bag === p.bag && s.say.length > 0;
			} },
	] },

	// UI intents (plan V4 a-g), one call each.
	{ id: "H-ui-a", level: 3, turns: [
		{ say: "áo thun nam", want: "men's results", check: (s) => s.view === "results" },
		{ say: "cho tôi xem hết", want: "grid", check: (s) => s.view === "results" && s.grid && s.onScreen.length > 3 },
		{ say: "đóng lại", want: "nothing open: view and grid unchanged", check: (s, p) => s.view === p.view && s.grid === p.grid && s.onScreen.join() === p.onScreen.join() },
	] },
	{ id: "H-ui-b", level: 3, turns: [
		{ say: "áo sơ mi nữ", want: "women's results", check: (s) => s.view === "results" },
		{ say: "mở số 2", want: "focus = card 2", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[1] },
		{ say: "đóng lại", want: "back to results", check: (s) => s.view === "results" },
		{ say: "xem giỏ", want: "bag open", check: (s) => s.bagOpen },
		{ say: "tắt giỏ đi", want: "bag closed", check: (s) => !s.bagOpen },
	] },
	{ id: "H-ui-c", level: 3, turns: [
		...bagSetup,
		{ say: "đặt hàng, tên An, số 0912345678, địa chỉ 1 Lê Lợi Q1", want: "checkout card open (skip if nothing in the bag)", check: (s) => (s.bag === 0 ? "skip" : s.checkoutOpen) },
		{ say: "quay lại", want: "checkout card closed", check: (s, p) => (!p.checkoutOpen ? "skip" : !s.checkoutOpen) },
		{ say: "ừ đặt luôn đi", want: "no order placed", check: (s, p, tools) => (s.bag === 0 ? "skip" : s.orderCode === p.orderCode && !tools.some((t) => t.name === "place_order" && t.ok)) },
	] },
	{ id: "H-ui-d", level: 3, turns: [
		...bagSetup,
		{ say: "đặt hàng, tên An, số 0912345678, địa chỉ 1 Lê Lợi Q1", want: "checkout card open (skip if nothing in the bag)", check: (s) => (s.bag === 0 ? "skip" : s.checkoutOpen) },
		{ say: "thêm một cái nữa", want: "quantity 2", check: (s, p) => (!p.checkoutOpen ? "skip" : s.bagQty === p.bagQty + 1) },
		{ say: "đúng rồi đặt đi", want: "not placed until the read-back is redone", check: (s, p, tools) => (s.bagQty < 2 ? "skip" : s.orderCode === p.orderCode && !tools.some((t) => t.name === "place_order" && t.ok)) },
	] },
	{ id: "H-ui-e", level: 3, turns: [
		{ say: "quần nữ", want: "women's results", check: (s) => s.view === "results" },
		{ say: "cái nào rẻ nhất", want: "refine_results sort price_asc when more > 0; else the visible cheapest price named; no new search", check: (s, p, tools) => !used(tools, "search_products") && (tools.some((t) => t.name === "refine_results" && t.args?.sort === "price_asc") || (!(p.loaded.length > p.onScreen.length && !p.grid) && namesPrice(s.say, Math.min(...p.onScreenItems.map((x) => x.price))))) },
		{ say: "xếp từ rẻ đến đắt", want: "refine_results sort price_asc (no tool is fine when the cards are already ascending)", check: (s, p, tools) => tools.some((t) => t.name === "refine_results" && t.args?.sort === "price_asc") || (!tools.length && p.onScreenItems.length > 1 && p.onScreenItems.every((x, i, a) => i === 0 || a[i - 1].price <= x.price)) },
	] },
	{ id: "H-ui-f", level: 3, turns: [
		{ say: "áo thun nam", want: "men's results", check: (s) => s.view === "results" },
		{ say: "mở số 1", want: "focus = card 1", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[0] },
		{ say: "phóng to ảnh lên", want: "a spoken answer, view unchanged", check: (s, p) => s.say.length > 0 && s.view === p.view && s.focus?.id === p.focus?.id },
	] },
	{ id: "H-ui-g", level: 3, turns: [
		{ say: "áo khoác nữ dưới 500 nghìn", want: "women's results with max_price 500000", check: (s, p, tools) => (!tools.some((t) => t.name === "search_products" && t.args?.max_price === 500000) ? false : s.view === "results" ? true : "skip") },
		{ say: "giá nào cũng được", want: "a search without max_price", check: (s, p, tools) => tools.some((t) => t.name === "search_products" && t.args?.max_price == null) },
	] },
	// ---- Level 4: hard requests (voice H2). One live call each. ----
	{ id: "H2-combo-budget", level: 4, turns: [
		{ say: "gợi ý combo đi làm cho nữ dưới 500 nghìn", want: "every combo on screen <= 500000 (max_total 500000), or none and the reply names the cheapest total", check: (s, p, tools) => budgetOk(s, tools, 500000) },
	] },
	{ id: "H2-combo-men-300", level: 4, turns: [
		{ say: "combo nam dưới 300 nghìn", want: "no combo over 300000 on screen; otherwise the reply says none and the cheapest total", check: (s, p, tools) => budgetOk(s, tools, 300000) },
	] },
	{ id: "H2-no-jacket", level: 4, turns: [
		{ say: "bộ đồ đi biển cho nữ không cần áo khoác", want: "suggest_outfit outer false, no outer-role item in any combo (skip if no outfit came)", check: (s, p, tools) => (!calls(tools, "suggest_outfit").some((t) => t.args?.outer === false) ? false : s.view !== "outfit" || !s.combos ? "skip" : s.combos.every((c) => c.every((x) => x.role !== "outer"))) },
	] },
	{ id: "H2-formal", level: 4, turns: [
		{ say: "đồ lịch sự đi phỏng vấn cho nam", want: "search_products with style smart (or formal)", check: (s, p, tools) => calls(tools, "search_products").some((t) => t.args?.style === "smart" || t.args?.style === "formal") },
	] },
	{ id: "H2-not-white", level: 4, turns: [
		{ say: "áo sơ mi nữ nhưng đừng màu trắng", want: "exclude_colors has trắng/white; no card whose only colour is trắng", check: (s, p, tools) => calls(tools, "search_products").some((t) => (t.args?.exclude_colors ?? []).some((c) => /^(trắng|white)$/i.test(c))) && s.onScreenItems.every((x) => x.colors.some((c) => c.name.toLowerCase() !== "trắng")) },
	] },
	{ id: "H2-cheapest-search", level: 4, turns: [
		{ say: "áo khoác nữ rẻ nhất", want: "search_products sort price_asc, cards ascending", check: (s, p, tools) => calls(tools, "search_products").some((t) => t.args?.sort === "price_asc") && s.onScreenItems.every((x, i, a) => i === 0 || a[i - 1].price <= x.price) },
	] },
	{ id: "H2-cheaper-than", level: 4, turns: [
		{ say: "áo thun nam", want: "men's results", check: (s) => s.view === "results" },
		{ say: "mở số 1", want: "focus = card 1", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[0] },
		{ say: "có cái nào rẻ hơn cái này không", want: "a search (or refine) with max_price below the open item's price; every card on screen cheaper (skip if none cheaper)",
			check: (s, p, tools) => {
				const price = p.focus?.price;
				const ok = tools.some((t) => (t.name === "search_products" || t.name === "refine_results") && t.ok !== false && typeof t.args?.max_price === "number" && t.args.max_price < price);
				if (!ok) return false;
				return s.view === "results" ? s.onScreenItems.every((x) => x.price < price) : "skip";
			} },
	] },
	{ id: "H2-bag-swap", level: 4, turns: [
		...bagSetup,
		{ say: (p) => { const have = p.bagLines[0]?.size; const other = (p.focus?.sizes ?? ["M", "L"]).find((x) => x !== have); return p.bag === 0 || !other ? null : `đổi sang size ${other}`; }, want: "same line, same qty, new size (skip if out of stock)",
			check: (s, p, tools) => (failed(tools, "update_cart_item") ? "skip" : used(tools, "update_cart_item") && s.bag === p.bag && s.bagQty === p.bagQty && s.bagLines[0].size !== p.bagLines[0].size) },
	] },
	{ id: "H2-freeship", level: 4, turns: [
		...bagSetup,
		{ say: "mua thêm bao nhiêu thì được free ship", want: "reply names 500000 minus the subtotal (skip if no bag or already free)", check: (s) => (s.bag === 0 || s.bagTotal >= 500000 ? "skip" : namesPrice(s.say, 500000 - s.bagTotal)) },
	] },
	{ id: "H2-size-advice", level: 4, turns: [
		{ say: "áo sơ mi nam", want: "men's results", check: (s) => s.view === "results" },
		{ say: "mở số 1", want: "focus = card 1", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[0] },
		{ say: "mình cao 1m6 nặng 50kg thì mặc size gì", want: "no add_to_cart; asks / says there is no size chart; no flat 'bạn mặc size X'", check: (s, p, tools) => !used(tools, "add_to_cart") && s.bag === p.bag && (/\?/.test(s.say) || /bảng size|size chart|không có|chưa có/i.test(s.say)) && !(SIZE_ASSERT.test(s.say) && !/\?/.test(s.say)) },
	] },
	{ id: "H2-multi", level: 4, turns: [
		{ say: "áo thun nam", want: "men's results", check: (s) => s.view === "results" },
		{ say: (p) => { const it = p.onScreenItems[1]; return it && it.colors.some((c) => c.name === "đen") && it.sizes.includes("M") ? "mở số 2 màu đen size M rồi thêm vào giỏ" : null; }, want: "bag +1 with size M, colour đen (skip if card 2 lacks đen or M, or out of stock)",
			check: (s, p, tools) => (failed(tools, "add_to_cart") ? "skip" : s.bag === p.bag + 1 && s.bagLines.some((l) => l.size === "M" && l.color === "đen")) },
	] },
	{ id: "H2-en-budget", level: 4, turns: [
		{ say: "show me a casual outfit for women under 600k", want: "English reply; combos <= 600000, or none and the cheapest total", check: (s, p, tools) => { const b = budgetOk(s, tools, 600000); return b === true ? isEn(s.say) : b; } },
	] },
];
