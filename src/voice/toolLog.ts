import { useLang } from "../i18n";
import { useVoice } from "./store";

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
			result = { error: e instanceof ToolError ? e.message : useLang.getState().lang === "en" ? "Something went wrong, please try again." : "Có lỗi xảy ra, bạn thử lại giúp mình nhé." };
		}
		useVoice.setState((s) => ({
			toolLog: [...s.toolLog, { name, args, result, ok, ms: Date.now() - at, at }],
			// The live session sets speaking/listening itself; only undo our own "thinking".
			status: s.status === "thinking" ? before : s.status,
		}));
		return result;
	};
}
