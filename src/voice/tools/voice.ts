import { tool } from "@openai/agents/realtime";
import { z } from "zod";
import { colorsEnOf, itemAt, onScreenNow } from "../screen";
import { actions } from "../../shop/stage/actions";
import { useStage } from "../../shop/stage/store";
import { logged, ToolError } from "../toolLog";
import { addToCart, checkStock, lookupOrder, opt, openProduct, say, searchProducts, suggestOutfit } from "./data";
import { endCallTool, highlightProduct, placeOrder, prepareCheckout, refineResults, screenTool, setProductColor, showMore, updateCartItem, viewCart } from "./ui";

export const openItem = tool({
	name: "open_item",
	description: 'Open a card by the number printed on it ("let me see number 5"; any loaded result number works, not only the page shown), optionally in a colour the customer named. Returns its name, price, shown colour, colours and sizes, or an error sentence if there is no such position; say it.',
	parameters: z.object({ position: z.number().int().describe("The number printed on the card."), color: z.string().nullable().describe("Colour to open it in, if the customer named one; else null.") }),
	execute: logged("open_item", async (a) => {
		const p = await openProduct(itemAt(a.position, undefined), opt(a.color), undefined);
		return { name: p.name, price: p.price, shownColor: useStage.getState().focus?.color, colors: p.colors.map((c) => c.name), ...colorsEnOf(p.colors.map((c) => c.name)), sizes: p.sizes };
	}),
});

export const changeColor = tool({
	name: "change_color",
	description: "Show the open item, or the card with a printed number, in another colour. Returns the available colours if it does not come in that colour; say them.",
	parameters: z.object({ color: z.string().describe('Colour name as the customer said it, in Vietnamese or English, e.g. "đen" or "black".'), position: z.number().int().nullable().describe("Number printed on the card; null = the item that is open.") }),
	execute: logged("change_color", async (a) => {
		return setProductColor(itemAt(a.position, undefined), a.color, undefined);
	}),
});

const KINDS = { results: "results", outfit: "outfit", product: "focus" } as const;

export const goBack = tool({
	name: "go_back",
	description: 'Return to an earlier screen the customer describes ("the list from before", "forget this shirt", "show combo 2 again", "go back"). to = the kind of screen (product = the open item), null = the one just before. combo = an outfit combo to show once back on the outfit. Returns the screen now on view with its cards, or an error sentence if there is nothing to go back to; say it.',
	parameters: z.object({ to: z.enum(["results", "outfit", "product"]).nullable(), combo: z.number().int().nullable().describe("Combo number to show after going back; else null.") }),
	execute: logged("go_back", async (a) => {
		if (!actions.back(a.to ? KINDS[a.to] : undefined)) throw new ToolError(say(undefined, "Không còn màn hình nào trước đó để quay lại.", "There is no earlier screen to go back to."));
		const combo = opt(a.combo);
		if (combo !== undefined && useStage.getState().view === "outfit") actions.showCombo(combo);
		return { view: useStage.getState().view, ...onScreenNow() };
	}),
});

export const showCombo = tool({
	name: "show_combo",
	description: "Scroll the outfit on screen to a combo and mark it. Call it before talking about that combo. Returns an error sentence if the outfit is not on screen or there is no such combo; say it.",
	parameters: z.object({ combo: z.number().int().describe("The combo number printed on screen, from 1.") }),
	execute: logged("show_combo", async (a) => {
		if (!actions.showCombo(a.combo)) throw new ToolError(say(undefined, "Không có combo đó trên màn hình.", "That combo is not on screen."));
		return { combo: a.combo };
	}),
});

/** The 18 tools of the voice model. No tool takes or returns a product id: cards are addressed by position, the bag by line. */
export const voiceTools = [searchProducts, suggestOutfit, openItem, changeColor, checkStock, addToCart, updateCartItem, refineResults, screenTool, showMore, showCombo, goBack, highlightProduct, viewCart, prepareCheckout, placeOrder, lookupOrder, endCallTool];
