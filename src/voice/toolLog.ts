import { useLang, type Lang } from "../i18n";
import { useVoice } from "./store";

/** vi or en text by the language the customer speaks (null/undefined = the shop language). */
export const say = (lang: Lang | null | undefined, vi: string, en: string) => ((lang ?? useLang.getState().lang) === "en" ? en : vi);

let tapping = false;
/** True while tap.ts runs a tool for a touch: the arguments then come from the customer's own tap. */
export const isTapping = () => tapping;
export const setTapping = (v: boolean) => {
	tapping = v;
};

/** A sentence the AI can say out loud. Tools throw it; `logged` turns it into a result. */
export class ToolError extends Error {}

/** Wraps a tool's `execute`: times it, logs it to the voice store, never throws. Every result object (errors too) carries `speak`, the language of the reply, right next to the data the model answers from. */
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
			result = { error: e instanceof ToolError ? e.message : useLang.getState().lang === "en" ? "Something went wrong, please try again." : "Có lỗi xảy ra, bạn thử lại giúp mình nhé." };
		}
		useVoice.setState((s) => ({
			toolLog: [...s.toolLog, { name, args, result, ok, ms: Date.now() - at, at }],
			// The live session sets speaking/listening itself; only undo our own "thinking".
			status: s.status === "thinking" ? before : s.status,
		}));
		const speak = useLang.getState().lang;
		return (typeof result === "object" && result !== null ? { ...result, speak } : result) as R | { error: string };
	};
}
