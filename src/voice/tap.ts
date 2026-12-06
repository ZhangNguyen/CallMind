import { setTapping } from "./toolLog";
import { buildTools } from "./tools";

export { isTapping } from "./toolLog";

export interface TapSession {
	active(): boolean;
	sendText(text: string): void;
}

let session: TapSession | null = null;
/** Task 27 sets this when a call starts and clears it (null) when it ends. */
export const setTapSession = (s: TapSession | null) => {
	session = s;
};

/** During a call, tells the stylist about a tap that did not go through a tool (the SCREEN NOW item already shows the result). A no-op without a call. */
export function tellStylist(sentence: string): void {
	if (session?.active()) session.sendText(`(customer tapped: ${sentence})`);
}

/**
 * Tap = say. During a call the tapped voice tool (resolved from buildTools()) runs through the logged wrapper and the model gets a note of what was tapped.
 * Without a call `direct` (the view's own action/api path) runs unchanged and nothing is logged.
 * Resolves to `direct`'s result, or to the tool's result (an `{ error }` object when the tool refused).
 */
export async function tap(name: string, args: Record<string, unknown>, sentence: string, direct: () => unknown): Promise<unknown> {
	const s = session;
	const t = s?.active() ? buildTools().find((x) => x.name === name) : undefined;
	if (!s || !t || t.type !== "function") return direct();
	setTapping(true);
	let out: unknown;
	try {
		out = await t.invoke(undefined as never, JSON.stringify(args));
	} finally {
		setTapping(false);
	}
	s.sendText(`(customer tapped: ${sentence})`);
	if (typeof out !== "string") return out;
	try {
		return JSON.parse(out);
	} catch {
		return out;
	}
}
