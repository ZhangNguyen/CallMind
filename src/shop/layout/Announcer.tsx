import { create } from "zustand";

let nextId = 0;
const useAnnouncer = create<{ msgs: { id: number; text: string }[] }>(() => ({ msgs: [] }));

/** Reads `text` to screen readers (polite). Keeps the last 6 so the region stays small. */
export const announce = (text: string) => useAnnouncer.setState((s) => ({ msgs: [...s.msgs, { id: ++nextId, text }].slice(-6) }));

/** Polite live region for what appears on stage and each full sentence (subtitles are aria-hidden). */
export function Announcer() {
	const msgs = useAnnouncer((s) => s.msgs);
	return (
		<div aria-live="polite" className="sr-only">
			{msgs.map((m) => (
				<p key={m.id}>{m.text}</p>
			))}
		</div>
	);
}
