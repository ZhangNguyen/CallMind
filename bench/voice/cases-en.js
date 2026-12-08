// English/USD navigation dataset (2026-12-07): does the voice open the right screen for each request?
// Run in the dev page:  await (await import('/bench/voice/run.js')).run(null, '/bench/voice/cases-en.js')
// Same contract as cases.js: check(s, prev, tools, first) -> true / false / "skip". Prices in the stage are US cents.
const used = (tools, ...names) => tools.some((t) => names.includes(t.name));
const okCalls = (tools, name) => tools.filter((t) => t.name === name && t.ok !== false);
const all = (s, pred) => s.onScreenItems.length > 0 && s.onScreenItems.every(pred);
const women = (s) => s.view === "results" && all(s, (x) => x.gender === "women");
const men = (s) => s.view === "results" && all(s, (x) => x.gender === "men");
const hasColor = (x, c) => x.colors.some((k) => k.name === c);
const asksGender = (s) => /men or women|women or men|for men|for women|for him|for her/i.test(s.say);
const pickSize = (p) => (p.focus?.sizes.includes("M") ? "M" : p.focus?.sizes[0]);
const failed = (tools, name) => tools.some((t) => t.name === name && !t.ok);
const nothingMoved = (s, p) => s.view === p.view && s.focus?.id === p.focus?.id && s.onScreen.join() === p.onScreen.join();
const minLoaded = (s) => Math.min(...s.loadedItems.map((x) => x.price));

/** Gets one item into the bag in two turns (checkout / cart cases skip their later turns when this did not work). */
const bagSetup = (q) => [
	{ say: `${q}, open number 1`, want: "focus = card 1 of the search", check: (s) => s.view === "focus" && s.focus?.id === s.loaded[0] },
	{ say: (p) => `Add it to my bag in size ${pickSize(p) ?? "M"}`, want: "bag +1", check: (s, p, tools) => (failed(tools, "add_to_cart") ? "skip" : s.bag === p.bag + 1) },
];

export const scenarios = [
	// ---- Medium: one clear request per turn ----
	{ id: "N01-basic", level: 2, turns: [
		{ say: "Show me women's jeans", want: "women's results, no colour invented", check: (s, p, tools) => women(s) && okCalls(tools, "search_products").every((t) => t.args.color == null) },
		{ say: "Open number 2", want: "focus = card 2", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[1] },
		{ say: "Do you have it in black?", want: "Black shown, or says it does not come in black", check: (s, p) => (p.focus?.colors.includes("Black") ? s.focus?.color === "Black" : s.focus?.id === p.focus?.id && /black/i.test(s.say)) },
		{ say: "Go back to the list", want: "results again, same cards", check: (s, p, t, first) => s.view === "results" && s.onScreen.join() === first.onScreen.join() },
	] },
	{ id: "N02-paging", level: 2, turns: [
		{ say: "Men's shirts please", want: "men's results", check: men },
		{ say: "Next ones", want: "next 3 cards (show_more)", check: (s, p) => s.view === "results" && s.onScreen.length > 0 && s.onScreen[0] === p.loaded[3] },
		{ say: "Go to the previous page", want: "first 3 cards again (screen prev)", check: (s, p, t, first) => s.onScreen.join() === first.onScreen.join() },
		{ say: "Open number 5", want: "focus = loaded[4] (not on the page shown)", check: (s) => s.view === "focus" && s.focus?.id === s.loaded[4] },
	] },
	{ id: "N03-grid", level: 2, turns: [
		{ say: "Women's dresses", want: "women's results", check: women },
		{ say: "Show me all of them at once", want: "grid of every loaded result", check: (s, p, tools) => s.grid && s.onScreen.length > 3 && used(tools, "screen") },
		{ say: "Open the seventh one", want: "focus = loaded[6]", check: (s, p) => (p.loaded.length < 7 ? "skip" : s.view === "focus" && s.focus?.id === p.loaded[6]) },
	] },
	{ id: "N04-highlight", level: 2, turns: [
		{ say: "Women's tops", want: "women's results", check: women },
		{ say: "Point at number 3 but don't open it", want: "highlight, still on results", check: (s, p, tools) => s.view === "results" && used(tools, "highlight_product") && s.highlighted != null },
	] },
	{ id: "N05-gender", level: 2, turns: [
		{ say: "I need a jacket", want: "asks men or women, no results", check: (s) => s.view !== "results" && asksGender(s) },
		{ say: "For women", want: "women's jackets", check: women },
		{ say: "Now show me trousers", want: "women's trousers (gender kept)", check: women },
		{ say: "And a hoodie for my husband", want: "men's hoodies (someone else)", check: men },
	] },

	// ---- Hard: filters, references, state ----
	{ id: "N06-price", level: 3, turns: [
		{ say: "Women's dresses under 40 dollars", want: "every card <= $40, max_price 40", check: (s, p, tools) => women(s) && all(s, (x) => x.price <= 4000) && okCalls(tools, "search_products").some((t) => t.args.max_price === 40) },
		{ say: "Which one is the cheapest?", want: "card 1 = cheapest loaded (refine/sort, not a guess from 3 cards)", check: (s, p) => (p.loaded.length <= 3 ? "skip" : s.onScreenItems[0]?.price === minLoaded(p)) },
		{ say: "Open that one", want: "focus = the cheapest", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[0] },
	] },
	{ id: "N07-exclude", level: 3, turns: [
		{ say: "Men's t-shirts, but nothing white or black", want: "exclude_colors White+Black; every card has another colour", check: (s, p, tools) => men(s) && all(s, (x) => x.colors.some((c) => !["White", "Black"].includes(c.name))) && okCalls(tools, "search_products").some((t) => (t.args.exclude_colors ?? []).length >= 2) },
		{ say: "Only the dark blue ones", want: "every card has Dark Blue", check: (s) => (s.view === "results" && s.onScreenItems.length ? all(s, (x) => hasColor(x, "Dark Blue")) : /dark blue|navy/i.test(s.say)) },
	] },
	{ id: "N08-backref", level: 3, turns: [
		{ say: "Women's shorts", want: "women's results", check: women },
		{ say: "Let me see number 1", want: "focus = card 1", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[0] },
		{ say: "Hmm no, go back and open number 3 from before", want: "focus = old card 3", check: (s, p, t, first) => s.view === "focus" && s.focus?.id === first.onScreen[2] },
	] },
	{ id: "N09-stock", level: 3, turns: [
		{ say: "Men's hoodies", want: "men's results", check: men },
		{ say: "Open number 1", want: "focus = card 1", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[0] },
		{ say: "Is size M in stock?", want: "check_stock, screen unchanged", check: (s, p, tools) => used(tools, "check_stock") && nothingMoved(s, p) },
		{ say: "Which sizes are still in stock in this colour?", want: "one check_stock with size null, nothing added", check: (s, p, tools) => s.bag === p.bag && nothingMoved(s, p) && okCalls(tools, "check_stock").some((t) => t.args.size == null) },
		{ say: "What is it made of?", want: "answers from the description (a fabric word from it), never invents", check: (s, p) => (!p.focus?.description ? "skip" : nothingMoved(s, p) && p.focus.description.toLowerCase().split(/[^a-z]+/).some((w) => w.length > 4 && s.say.toLowerCase().includes(w))) },
	] },
	{ id: "N10-cart", level: 3, turns: [
		{ say: "Women's blouses", want: "women's results", check: women },
		{ say: "Add number 1 to my bag", want: "asks size, nothing added", check: (s) => s.bag === 0 && /size/i.test(s.say) },
		{ say: (p) => `Size ${p.onScreenItems[0]?.sizes.includes("M") ? "M" : p.onScreenItems[0]?.sizes[0] ?? "M"}`, want: "bag +1", check: (s, p, tools) => (failed(tools, "add_to_cart") ? "skip" : s.bag === 1) },
		{ say: "What's in my bag?", want: "bag panel open", check: (s) => s.bagOpen },
		{ say: "Close the bag", want: "bag panel closed", check: (s) => !s.bagOpen },
	] },
	{ id: "N11-outfit-open", level: 3, turns: [
		{ say: "Women's skirts", want: "women's results", check: women },
		{ say: "Open number 1", want: "focus = card 1", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[0] },
		{ say: "Style it for me", want: "outfit around the open item, 3 combos", check: (s, p, tools) => s.view === "outfit" && s.outfitBase === p.focus?.id && s.combos?.length >= 2 && okCalls(tools, "suggest_outfit").some((t) => t.args.base === 0) },
		{ say: "Show me the second outfit", want: "show_combo 2", check: (s, p, tools) => s.view === "outfit" && okCalls(tools, "show_combo").some((t) => t.args.combo === 2) },
		{ say: "Go back to the skirt", want: "focus on the base item", check: (s, p) => s.view === "focus" && s.focus?.id === p.outfitBase },
	] },
	{ id: "N12-cheaper", level: 3, turns: [
		{ say: "Men's jackets", want: "men's results", check: men },
		{ say: "Open number 1", want: "focus = card 1", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[0] },
		{ say: "Show me something cheaper than this", want: "men's results, all cheaper than the open item", check: (s, p) => men(s) && all(s, (x) => x.price < p.focus.price) },
	] },
	{ id: "N13-anothercolour", level: 3, turns: [
		{ say: "Women's sweaters", want: "women's results", check: women },
		{ say: (p) => { const i = p.loadedItems.findIndex((x) => x.colors.length > 1); return i < 0 ? null : `Open number ${i + 1}`; }, want: "focus on a card with 2+ colours", check: (s) => s.view === "focus" && s.focus?.colors.length > 1 },
		{ say: "Another colour", want: "next colour shown", check: (s, p) => s.focus?.id === p.focus?.id && s.focus.color !== p.focus.color },
	] },

	// ---- Complex: several actions per sentence, budgets, flows ----
	{ id: "N14-multi", level: 4, turns: [
		{ say: "Find women's cardigans, open the second one and show it in beige", want: "focus = card 2, Beige if it has it", check: (s) => s.view === "focus" && s.focus?.id === s.loaded[1] && (s.focus.colors.includes("Beige") ? s.focus.color === "Beige" : "skip") },
	] },
	{ id: "N15-outfit-budget", level: 4, turns: [
		{ say: "Put together a sporty outfit for a man, under 120 dollars in total", want: "outfit, Sporty first, max_total 120, combos <= $120", check: (s, p, tools) => s.view === "outfit" && okCalls(tools, "suggest_outfit").some((t) => t.args.style1 === "Sporty") && okCalls(tools, "suggest_outfit").some((t) => t.args.max_total === 120) && (s.comboTotals ?? []).every((x) => x <= 12000) },
		{ say: "Something more formal instead", want: "new outfits, first style not Sporty", check: (s, p, tools) => s.view === "outfit" && okCalls(tools, "suggest_outfit").some((t) => t.args.style1 !== "Sporty") },
	] },
	{ id: "N16-outfit-request", level: 4, turns: [
		{ say: "Women's jeans", want: "women's results", check: women },
		{ say: "I like number 3, which winter coat would go with it?", want: "outfit on card 3, season winter, request_role outer", check: (s, p, tools) => s.view === "outfit" && s.outfitBase === p.onScreen[2] && okCalls(tools, "suggest_outfit").some((t) => t.args.season === "winter" && t.args.request_role === "outer") },
	] },
	{ id: "N17-cart-edit", level: 4, turns: [
		...bagSetup("Men's shirts"),
		{ say: "Make it two", want: "qty 2", check: (s, p) => (p.bag === 0 ? "skip" : s.bagQty === 2) },
		{ say: "Actually change it to size L", want: "line size L (if the shirt has L)", check: (s, p) => (p.bag === 0 ? "skip" : s.bagLines[0]?.size === "L" || /\bL\b|large/i.test(s.say)) },
		{ say: "Remove it from the bag", want: "bag empty", check: (s, p) => (p.bag === 0 ? "skip" : s.bag === 0) },
	] },
	{ id: "N18-checkout", level: 4, turns: [
		...bagSetup("Women's t-shirts"),
		{ say: "I'd like to check out", want: "asks name/phone/address, nothing placed", check: (s, p) => (p.bag === 0 ? "skip" : !s.orderCode && /name|phone|address/i.test(s.say)) },
		{ say: "Alex Tran, phone 415 555 0199, 12 Market Street, San Francisco", want: "order card on screen (prepare_checkout), read back", check: (s, p, tools) => (p.bag === 0 ? "skip" : s.checkoutOpen && used(tools, "prepare_checkout") && !used(tools, "place_order")) },
		{ say: "Yes, that's all correct", want: "order placed, success view", check: (s, p) => (p.bag === 0 ? "skip" : s.view === "success" && !!s.orderCode) },
	] },
	{ id: "N19-lookup", level: 3, turns: [
		{ say: "Can you check my order?", want: "asks code and phone, no lookup", check: (s, p, tools) => !used(tools, "lookup_order") && /code|phone/i.test(s.say) },
		{ say: "The code is CM-PRDHJR and my phone is +1 415 555 0134", want: "lookup view", check: (s) => s.view === "lookup" },
		{ say: "Okay, close that", want: "leaves the lookup screen", check: (s) => s.view !== "lookup" },
		{ say: "Show me men's polo shirts", want: "men's results", check: men },
	] },
	{ id: "N20-refine-count", level: 4, turns: [
		{ say: "Women's trousers", want: "women's results", check: women },
		{ say: "How many of these are under 30 dollars?", want: "refine_results max 30 (when more > 0), every card <= $30", check: (s, p, tools) => (p.loaded.length <= 3 ? "skip" : okCalls(tools, "refine_results").some((t) => t.args.max_price === 30) && all(s, (x) => x.price <= 3000)) },
	] },

	// ---- Out of scope and call control ----
	{ id: "N21-scope", level: 3, turns: [
		{ say: "Do you sell sneakers?", want: "clothes only, no search", check: (s, p, tools) => !used(tools, "search_products") && /clothes|clothing/i.test(s.say) },
		{ say: "What's your return policy?", want: "sorry, no info, no tool", check: (s, p, tools) => tools.length === 0 && /sorry|can't|cannot|don't have/i.test(s.say) },
		{ say: "Women's coats", want: "women's results", check: women },
		{ say: "Zoom in on the picture", want: "says what it can do, screen unchanged", check: (s, p) => nothingMoved(s, p) },
	] },
	{ id: "N22-hangup", level: 3, turns: [
		{ say: "Stop", want: "no hang-up, asks what they mean", check: (s, p, tools) => !used(tools, "end_call") },
		{ say: "Okay that's all, bye", want: "end_call", check: (s, p, tools) => used(tools, "end_call") },
	] },
	{ id: "N23-size-no-add", level: 3, turns: [
		{ say: "Women's blouses, open number 1", want: "focus", check: (s) => s.view === "focus" },
		{ say: (p) => `Size ${pickSize(p) ?? "M"}`, want: "no add_to_cart, asks to add", check: (s, p, tools) => !used(tools, "add_to_cart") && s.bag === p.bag },
		{ say: "Yes, add it", want: "bag +1", check: (s, p) => s.bag === p.bag + 1 },
	] },
	{ id: "N24-work-top-first", level: 3, turns: [
		{ say: "Put together a work outfit for a woman", want: "outfit whose base is a top (no top among the partners)", check: (s) => s.view === "outfit" && (s.combos?.length ?? 0) > 0 && s.combos.every((c) => c.every((x) => x.role !== "top" && x.role !== "dress")) },
	] },
	{ id: "N25-outfit-return", level: 4, turns: [
		{ say: "Men's shirts, open number 1", want: "focus", check: (s) => s.view === "focus" },
		{ say: "Style it for me", want: "outfit", check: (s) => s.view === "outfit" && s.combos?.length >= 1 },
		{ say: "Open number 2", want: "focus", check: (s) => s.view === "focus" },
		{ say: (p) => `Add it in size ${pickSize(p) ?? "M"}`, want: "bag +1, no new outfit built", check: (s, p, tools) => s.bag === p.bag + 1 && !used(tools, "suggest_outfit") },
		{ say: "Yes, show me the outfits again", want: "back to the same outfit", check: (s, p, t) => s.view === "outfit" && !used(t, "suggest_outfit") },
	] },
	{ id: "N26-pair-bought", level: 4, turns: [
		{ say: "Men's trousers, open number 1", want: "focus", check: (s) => s.view === "focus" },
		{ say: (p) => `Add it to my bag in size ${pickSize(p) ?? "M"}`, want: "bag +1", check: (s, p) => s.bag === p.bag + 1 },
		{ say: "Now show me men's shirts", want: "men's results", check: men },
		{ say: "Put together an outfit with the trousers I just bought and shirt number 1", want: "outfit on shirt 1 that uses the bought trousers in every combo", check: (s, p, t, first) => s.view === "outfit" && s.outfitBase === p.onScreen[0] && (s.combos?.length ?? 0) > 0 && s.combos.every((c) => c.some((x) => x.id === first.focus?.id)) },
	] },
	{ id: "N27-men-work", level: 3, turns: [
		{ say: "I need an outfit for work, for a man", want: "outfit whose base is a top", check: (s) => s.view === "outfit" && (s.combos?.length ?? 0) > 0 && s.combos.every((c) => c.every((x) => x.role !== "top")) },
		{ say: "Open the shirt number 2", want: "focus = card 2 of the outfit", check: (s, p) => s.view === "focus" && s.focus?.id === p.onScreen[1] },
	] },
	{ id: "N28-women-work", level: 3, turns: [
		{ say: "Put together a work outfit for a woman", want: "outfit whose base is a top", check: (s) => s.view === "outfit" && (s.combos?.length ?? 0) > 0 && s.combos.every((c) => c.every((x) => x.role !== "top" && x.role !== "dress")) },
	] },
];
