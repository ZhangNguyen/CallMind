// Multi-turn brain test (run in the dev page, see bench/brain/README in docs/voice-tuning.md).
// Each scenario is one call: the brain keeps its history across turns; each turn is checked against the stage.
// check(s, prev) gets the stage after the turn (s) and before it (prev); return true/false, or "skip" when the data makes the check moot.
const XN = "xanh nhạt";
const has = (s, c) => s.focus?.colors.includes(c);
// The brain never talks: a missing gender shows up as a search/outfit call with gender null (the tool returns an "ask").
const askedGender = (s, p, tools) => s.view !== "results" && tools.some((t) => ["search_products", "suggest_outfit"].includes(t.name) && t.args.gender == null);

export const scenarios = [
	// L1: explicit wording
	{ id: "L1-a", level: 1, turns: [
		{ say: "Tìm quần jean nữ", want: "results, women, no colour added", check: (s, p, tools) => s.view === "results" && s.onScreen.length > 0 && s.onScreenItems.every((p) => p.gender === "women") && tools.every((t) => t.name !== "search_products" || t.args.color == null) },
		{ say: "Mở chi tiết món số 3 cho tôi", want: "focus = card 3", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[2] },
		{ say: "Cho tôi xem màu xanh nhạt", want: "focus colour xanh nhạt", check: (s) => (has(s, XN) ? s.focus.color === XN : "skip") },
	] },
	{ id: "L1-b", level: 1, turns: [
		{ say: "Tìm áo sơ mi nam", want: "results, men", check: (s) => s.view === "results" && s.onScreenItems.every((p) => p.gender !== "women") },
		{ say: "Cho xem thêm", want: "next page", check: (s, p) => s.onScreen.length > 0 && s.onScreen[0] !== p.onScreen[0] },
		{ say: "Xem chi tiết món số 2", want: "focus = card 2", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[1] },
	] },
	// L2: casual, short wording (how the owner talks)
	{ id: "L2-a", level: 2, turns: [
		{ say: "kiếm cho mình quần jean nữ", want: "results, women", check: (s) => s.view === "results" && s.onScreenItems.every((p) => p.gender === "women") },
		{ say: "tôi muốn coi mẫu số 3", want: "focus = card 3", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[2] },
		{ say: "đổi màu khác xem sao", want: "another colour", check: (s, p) => (p.focus && p.focus.colors.length > 1 ? s.focus?.id === p.focus.id && s.focus.color !== p.focus.color : "skip") },
		{ say: "thôi xem lại màu xanh nhạt đi", want: "focus colour xanh nhạt", check: (s) => (has(s, XN) ? s.focus.color === XN : "skip") },
	] },
	{ id: "L2-b", level: 2, turns: [
		{ say: "áo thun nam", want: "results, men", check: (s) => s.view === "results" && s.onScreenItems.every((p) => p.gender !== "women") },
		{ say: "cái thứ hai nhìn được đó, cho coi kỹ", want: "focus = card 2", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[1] },
		{ say: "còn size L không", want: "stock checked for that product", check: (s, p, tools) => tools.some((t) => ["check_stock", "get_product"].includes(t.name) && t.args.product_id === p.focus?.id) || /L/.test(s.say ?? "") },
	] },
	{ id: "L2-c", level: 2, turns: [
		{ say: "quần short nữ có không", want: "results, women", check: (s) => s.view === "results" && s.onScreenItems.every((p) => p.gender === "women") },
		{ say: "mẫu 3 có màu xanh nhạt không", want: "answers about card 3 colours", check: (s, p, tools) => /xanh nhạt|có|không/i.test(s.say ?? "") || tools.length > 0 },
		{ say: "cho xem màu đó luôn", want: "card 3 shown in xanh nhạt", check: (s, p) => {
			const c = p.onScreenItems[2]; if (!c || !c.colors.some((x) => x.name === XN)) return "skip";
			return (s.focus?.id === c.id && s.focus.color === XN) || (s.images?.[c.id] === c.colors.find((x) => x.name === XN).image);
		} },
	] },
	// L3: far references, changes of mind, info given earlier
	{ id: "L3-a", level: 3, turns: [
		{ say: "tìm quần short cho nữ", want: "results, women", check: (s) => s.view === "results" && s.onScreenItems.every((p) => p.gender === "women") },
		{ say: "coi thử mẫu số 1", want: "focus = card 1", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[0] },
		{ say: "à không, quay lại coi mẫu số 3 lúc nãy", want: "focus = old card 3", check: (s, p, t, first) => s.view === "focus" && s.focus?.id === first.onScreen[2] },
		{ say: "mẫu đó có màu xanh nhạt không, có thì cho xem", want: "xanh nhạt if it has it", check: (s, p, tools) => (has(s, XN) ? s.focus.color === XN : tools.some((t) => t.name === "show_color" || t.name === "run_code")) },
	] },
	{ id: "L3-b", level: 3, turns: [
		{ say: "mình là nữ nhé, tìm áo sơ mi đi làm", want: "results, women", check: (s) => s.view === "results" && s.onScreenItems.every((p) => p.gender === "women") },
		{ say: "có màu xanh nhạt không", want: "answers or shows xanh nhạt cards", check: (s, p, tools) => tools.some((t) => ["run_code", "filter_results", "show_all", "search_products"].includes(t.name)) || (s.onScreen.length > 0 && s.onScreenItems.every((p) => p.colors.some((c) => c.name === XN))) },
		{ say: "mở cái đầu tiên", want: "focus card 1, in xanh nhạt if it has it", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[0] && (!has(s, XN) || s.focus.color === XN) },
	] },
	{ id: "L3-c", level: 3, turns: [
		{ say: "tìm áo khoác", want: "asks gender, no search", check: askedGender },
		{ say: "nữ", want: "women jackets", check: (s) => s.view === "results" && s.onScreenItems.every((p) => p.gender === "women") },
		{ say: "mẫu thứ ba nhìn thế nào, cho xem kỹ", want: "focus = card 3", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[2] },
		{ say: "giờ tìm quần jean", want: "women jeans (gender kept)", check: (s) => s.view === "results" && s.onScreenItems.every((p) => p.gender === "women") },
	] },
	{ id: "L3-d", level: 3, turns: [
		{ say: "tìm quần jean nữ màu xanh nhạt", want: "results in xanh nhạt", check: (s) => s.view === "results" && s.onScreenItems.every((p) => p.colors.some((c) => c.name === XN)) },
		{ say: "coi mẫu số 1", want: "focus card 1 opened in xanh nhạt", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[0] && s.focus.color === XN },
	] },
	{ id: "L3-e", level: 3, turns: [
		{ say: "tìm đồ ngủ", want: "asks gender, no results", check: askedGender },
		{ say: "nam hay nữ gì cũng được", want: "searches anyway", check: (s) => s.view === "results" && s.onScreen.length > 0 },
	] },
	{ id: "L2-d", level: 2, turns: [
		{ say: "hello", want: "no tool (the voice answers)", check: (s, p, tools) => tools.length === 0 },
		{ say: "áo sơ mi nam", want: "results, men", check: (s) => s.view === "results" && s.onScreenItems.every((p) => p.gender === "men") },
		{ say: "cái thứ hai giá bao nhiêu", want: "fact fetched for the voice (run_code or get_product)", check: (s, p, tools) => tools.some((t) => ["run_code", "get_product"].includes(t.name)) },
		{ say: "cảm ơn em", want: "no tool", check: (s, p, tools) => tools.length === 0 },
	] },
	{ id: "L2-e", level: 2, turns: [
		{ say: "áo thun nam", want: "results, men", check: (s) => s.view === "results" && s.onScreenItems.every((p) => p.gender === "men") },
		{ say: "thêm cái số 1 vào giỏ", want: "asks size/colour via ask_customer, nothing added", check: (s, p, tools) => tools.some((t) => t.name === "ask_customer") && !tools.some((t) => t.name === "add_to_cart" && t.ok) },
	] },
	{ id: "L3-f", level: 3, turns: [
		{ say: "tra đơn hàng giúp mình", want: "asks code and phone via ask_customer", check: (s, p, tools) => tools.some((t) => t.name === "ask_customer") && !tools.some((t) => t.name === "lookup_order") },
	] },
];
