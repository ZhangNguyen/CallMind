import { useVoice } from "./store";

/** US cents (what the shop stores) to dollars (what the voice reads and says): 2499 -> 24.99. */
export const dollars = (cents: number) => cents / 100;
/** Dollars as the customer said them ("under fifty" -> 50) to US cents, the one conversion at the tool boundary. */
export const cents = (usd: number) => Math.round(usd * 100);

let tapping = false;
/** True while tap.ts runs a tool for a touch: the arguments then come from the customer's own tap. */
export const isTapping = () => tapping;
export const setTapping = (v: boolean) => {
	tapping = v;
};

/** A sentence the AI can say out loud. Tools throw it; `logged` turns it into a result. */
export class ToolError extends Error {}

/** Wraps a tool's `execute`: times it, logs it to the voice store, never throws. */
export function logged<A, R>(name: string, fn: (args: A) => Promise<R>) {
	return async (args: A): Promise<R | { error: string }> => {
		const before = useVoice.getState().status;
		useVoice.setState({ status: "thinking" });
		const at = Date.now();
		let ok = true;
		let result: R | { error: string };
		try {
			result = await fn(args);
		} catch (e) {
			ok = false;
			result = { error: e instanceof ToolError ? e.message : "Something went wrong, please try again." };
		}
		useVoice.setState((s) => ({
			toolLog: [...s.toolLog, { name, args, result, ok, ms: Date.now() - at, at }],
			// The live session sets speaking/listening itself; only undo our own "thinking".
			status: s.status === "thinking" ? before : s.status,
		}));
		return result;
	};
}
