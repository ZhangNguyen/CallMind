import { useT } from "../../i18n";

/** The next likely line; tapping it says it. Hidden when there is nothing to suggest. */
export function SuggestionChip({ text, onPick }: { text: string; onPick: () => void }) {
	const t = useT();
	if (!text) return null;
	return (
		<button
			type="button"
			onClick={onPick}
			className="focus-ring absolute bottom-[calc(100%+6px)] left-[-80px] z-5 inline-flex min-h-11 w-[calc(100vw-32px)] cursor-pointer items-center gap-2.5 rounded-full bg-paper py-2 pr-4.5 pl-2.5 text-left text-[13.5px] shadow-pop md:left-0 md:w-auto md:max-w-[calc(100vw-80px)] md:text-[14.5px]"
		>
			<span aria-hidden="true" className="grid size-7.5 flex-none place-items-center rounded-full bg-ink text-paper">
				<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="size-4">
					<rect x="9" y="3" width="6" height="12" rx="3" />
					<path d="M5 11a7 7 0 0 0 14 0" />
				</svg>
			</span>
			<span>
				{t("suggest.say")} <q>{text}</q>
			</span>
		</button>
	);
}
