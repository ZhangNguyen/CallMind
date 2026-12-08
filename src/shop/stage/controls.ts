import { useCart } from "../../cart/store";
import { actions } from "./actions";
import { PAGE, useStage } from "./store";

/** The screen controls the voice can use (one table: the `screen` tool and the Screen-now `can` list read it). */
export const VERBS = ["close", "close_bag", "prev", "grid"] as const;
export type Verb = (typeof VERBS)[number];

function can(v: Verb): boolean {
	const { view, results, history } = useStage.getState();
	const bagOpen = useCart.getState().open;
	switch (v) {
		case "close":
			return bagOpen || view === "checkout" || view === "success" || view === "lookup" || (view === "focus" && history.length > 0);
		case "close_bag":
			return bagOpen;
		case "prev":
			return view === "results" && !!results && !results.grid && results.page > 0;
		case "grid":
			return view === "results" && !!results && !results.grid && results.items.length > PAGE;
	}
}

export function availableVerbs(): Verb[] {
	return VERBS.filter(can);
}

/** Runs a control; false (and no state change) when it does not apply right now. */
export function runControl(v: Verb): boolean {
	if (!can(v)) return false;
	switch (v) {
		case "close_bag":
			useCart.getState().setOpen(false);
			return true;
		case "close":
			if (useCart.getState().open) {
				useCart.getState().setOpen(false);
				return true;
			}
			return ["checkout", "success", "lookup"].includes(useStage.getState().view) ? actions.closeCheckout() : actions.back();
		case "prev":
			return actions.prevPage();
		case "grid":
			return actions.showGrid();
	}
}
