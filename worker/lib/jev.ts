// Prompts and request bodies of the graph recommender: a port of bench/graph/jev.py (the golden test proves the bytes match).
import params from "../../bench/graph/g_params.json";

export const PARAMS = params;
export type Ctx = { season: string | null; occasion: string | null; budget: number | null; request: string | null; request_role: string | null; keywords: string[] };
export type Colour = { name: string; n: number; image: string };
export type Item = { code: number; name: string; ptype: string; role: string; gender: string; section: string; desc: string; price: number; colours: Colour[] };
export type Cand = Item & { colour: string };
export type Photo = (it: Item, colour: string) => { type: "image_url"; image_url: { url: string } };

const STYLE_GUIDE = `You are a personal stylist for an H&M-style store with Northern-European customers and seasons.
Judge a combination as clothes worn together by one person on one day.
Season and warmth: the pieces should suit the same weather. Heavy, padded, wool or lined pieces belong to cold months; linen, sleeveless, cropped and thin jersey pieces to warm months. A light layer can bridge spring and autumn.
Formality: casual, smart and dressed-up pieces should sit at the same level, or differ by one step only on purpose (a blazer over a tee works; a gym top under a tailored coat does not).
Colour: a calm palette reads best: neutrals with at most one accent, tonal shades of one colour, or two colours that clearly belong together. Avoid two loud colours or two busy prints.
Occasion: every piece should fit the occasion in the context; with no context, use the occasion the base item is clearly made for.
Proportions: balance volume (wide with fitted, long with short); avoid two pieces that fight for attention at the same place (two ruffled hems, two big collars, a tie belt over a wrap).
A matching set from the same line is a valid outfit.
The style named in the question is the look to aim for; within it, judge each option as a whole outfit and do not prefer a piece because it is common or unusual.`;
const CORE_Q = "Following state.guide, which option in state.options is the best {style} outfit for state.context? Each option is a whole outfit built on state.base.";
const LAYER_Q =
	"Following state.guide, which option in state.options best finishes a {style} outfit for state.context? Each option is a whole outfit: " +
	"state.base and state.core plus one more piece, or as they are when the option says no layer is needed.";
const STYLE_Q =
	"You are a stylist. From the allowed styles, rank the three that best suit an outfit built around this item for the given context " +
	"(first = best). With no context, use the occasion the item is clearly made for.";

/** R2 key of the Jev JPEG of one colour: /api/images/g-<code>-<slug>.webp -> jev/g-<code>-<slug>.jpg */
export const jevKey = (imageUrl: string) => "jev/" + (imageUrl.split("/").pop() ?? "").replace(/\.\w+$/, ".jpg");
export const jevKeyOf = (it: Item, colour: string) => jevKey(it.colours.find((c) => c.name === colour)!.image);

export const itemText = (it: Item, colour: string) =>
	`${it.name} | ${it.ptype} | ${it.role} | ${it.gender} | colour: ${colour} | section: ${it.section} | ${[...it.desc].slice(0, PARAMS.descChars).join("")}`;
const comboText = (pairs: [Item, string][]) => pairs.map(([it, c]) => itemText(it, c)).join(" + ");
export const ctxText = (c: Ctx) =>
	[...(["season", "occasion"] as const).filter((k) => c[k]).map((k) => `${k}: ${c[k]}`), ...(c.request ? [`request: ${c.request}`] : [])].join("; ") ||
	"no context given: assume the season and occasion the base item is made for";

const opt = (details: string, ph: Photo | null, it?: Item, colour?: string) => (ph && it ? { details, photo: ph(it, colour!) } : { details });
const body = (state: object, question: string, ids: string[]) => ({
	model: PARAMS.jev.model,
	state,
	questions: { pick: { type: "choice", instructions: question, criteria: Object.fromEntries(ids.map((i) => [i, `state.options.${i}`])) } },
});

export function coreBody(base: Item, colour: string, ctx: Ctx, style: string, cands: Cand[], ph: Photo | null, allowNone: boolean) {
	const options: Record<string, object> = {};
	for (const c of cands) options[`o${c.code}`] = opt(comboText([[base, colour], [c, c.colour]]), ph, c, c.colour);
	if (allowNone) options.none = { details: itemText(base, colour) + " | worn alone: no layer needed" };
	const state = { guide: STYLE_GUIDE, context: ctxText(ctx), base: opt(itemText(base, colour), ph, base, colour), options };
	return body(state, CORE_Q.replace("{style}", () => style), Object.keys(options));
}

export function layerBody(base: Item, colour: string, core: Cand, ctx: Ctx, style: string, cands: Cand[], allowNone: boolean, ph: Photo | null) {
	const b: [Item, string] = [base, colour], k: [Item, string] = [core, core.colour];
	const options: Record<string, object> = {};
	for (const c of cands) options[`o${c.code}`] = opt(comboText([b, k, [c, c.colour]]), ph, c, c.colour);
	if (allowNone) options.none = { details: comboText([b, k]) + " | worn as is: no layer needed" };
	const state = { guide: STYLE_GUIDE, context: ctxText(ctx), base: opt(itemText(base, colour), ph, base, colour), core: opt(itemText(core, core.colour), ph, core, core.colour), options };
	return body(state, LAYER_Q.replace("{style}", () => style), Object.keys(options));
}

export function styleBody(base: Item, colour: string, ctx: Ctx, labels: string[], model: string, photoUrl: string) {
	const f = { type: "string", enum: labels };
	const text = STYLE_Q + "\nItem: " + itemText(base, colour) + "\nContext: " + ctxText(ctx);
	return {
		model,
		input: [{ role: "user", content: [{ type: "input_text", text }, { type: "input_image", image_url: photoUrl }] }],
		text: { format: { type: "json_schema", name: "style_pick", strict: true, schema: { type: "object", properties: { first: f, second: f, third: f }, required: ["first", "second", "third"], additionalProperties: false } } },
		reasoning: { effort: PARAMS.style.effort },
		store: false,
	};
}

/** Sorted-key compact JSON with non-ASCII escaped: the bytes of Python's json.dumps(sort_keys=True, separators=(",", ":")). */
export function canonical(o: unknown): string {
	const s = (v: unknown): string =>
		Array.isArray(v) ? `[${v.map(s).join(",")}]`
		: v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${s((v as Record<string, unknown>)[k])}`).join(",")}}`
		: JSON.stringify(v);
	return s(o).replace(/[\u007f-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}
export async function sha256(s: string): Promise<string> {
	const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
	return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Same as candidates.context_key. */
export const contextKey = (base: number, colour: string, ctx: Ctx, styles: string[] | null, images: boolean, keep: { id: number; colour: string }[] = []) =>
	sha256(canonical({ base, colour, ctx: { ...ctx, keywords: [...ctx.keywords].sort() }, styles, img: images, ...(keep.length ? { keep } : {}), v: PARAMS.version }));
