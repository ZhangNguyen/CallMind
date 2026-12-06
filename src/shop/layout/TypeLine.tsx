import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../../design";
import { useT } from "../../i18n";

export const pill =
	"focus-ring inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-paper/80 px-3.5 text-sm font-medium transition-colors duration-(--duration-fast) hover:bg-paper";

/** Typed line, non-modal: the keyboard button opens an input + "Send". `T` opens it unless focus is in a field. */
export function TypeLine({ onSubmit }: { onSubmit: (text: string) => void }) {
	const t = useT();
	const id = useId();
	const [open, setOpen] = useState(false);
	const [text, setText] = useState("");
	const btn = useRef<HTMLButtonElement>(null);
	const input = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (open) input.current?.focus();
	}, [open]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (open || e.key.toLowerCase() !== "t" || e.ctrlKey || e.metaKey || e.altKey) return;
			// typing, or inside the modal bag sheet
			if ((e.target as Element).closest?.("input, textarea, select, [contenteditable], [aria-modal]")) return;
			e.preventDefault(); // so the "t" is not typed into the input it opens
			setOpen(true);
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [open]);

	const close = () => {
		setOpen(false);
		btn.current?.focus();
	};

	return (
		<>
			<button ref={btn} type="button" aria-label={t("type.open")} aria-expanded={open} aria-controls={id} onClick={() => (open ? close() : setOpen(true))} className={pill}>
				<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="size-5" aria-hidden="true">
					<rect x="3" y="6" width="18" height="12" rx="2" />
					<path d="M7 10h.01M11 10h.01M15 10h.01M8 14h8" />
				</svg>
				<span>{t("type.short")}</span>
			</button>
			{open && (
				<form
					id={id}
					onKeyDown={(e) => e.key === "Escape" && close()}
					onSubmit={(e) => {
						e.preventDefault();
						const q = text.trim();
						if (!q) return;
						onSubmit(q);
						setText("");
					}}
					className="absolute right-0 bottom-[calc(100%+10px)] z-30 flex w-[min(440px,calc(100vw-32px))] animate-fade-in gap-2 rounded-[18px] bg-paper p-3 shadow-pop"
				>
					<label htmlFor={`${id}-in`} className="sr-only">
						{t("type.open")}
					</label>
					<input
						ref={input}
						id={`${id}-in`}
						value={text}
						onChange={(e) => setText(e.target.value)}
						autoComplete="off"
						enterKeyHint="send"
						className="focus-ring min-h-11.5 min-w-0 flex-1 rounded-full border border-line-strong px-3.5"
					/>
					<Button type="submit" className="rounded-full">
						{t("type.send")}
					</Button>
				</form>
			)}
		</>
	);
}
