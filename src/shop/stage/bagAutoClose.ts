import { useCart } from "../../cart/store";
import { useStage } from "./store";

/** The bag sheet closes when the screen behind it changes (view only: colour, highlight and quantity changes keep it open). Returns the unsubscribe. */
export function startBagAutoClose(): () => void {
	return useStage.subscribe((s, prev) => {
		if (s.view !== prev.view && useCart.getState().open) useCart.getState().setOpen(false);
	});
}
