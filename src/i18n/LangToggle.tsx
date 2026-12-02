import { cx } from "../design/cx";
import { type Lang, useLang, useT } from "./index";

/** VI/EN segmented pill: two aria-pressed buttons in a labelled group. */
export function LangToggle({ className }: { className?: string }) {
	const { lang, setLang } = useLang();
	const t = useT();
	return (
		<div role="group" aria-label={t("lang.label")} className={cx("inline-flex rounded-full bg-paper/80 p-0.5", className)}>
			{(["vi", "en"] as Lang[]).map((l) => (
				<button
					key={l}
					type="button"
					lang={l}
					aria-pressed={lang === l}
					onClick={() => setLang(l)}
					className={cx(
						"focus-ring min-h-11 min-w-11 cursor-pointer rounded-full px-3 text-sm font-medium",
						"transition-colors duration-(--duration-fast) ease-(--ease-out)",
						lang === l ? "bg-ink text-paper" : "text-ink hover:bg-neutral-soft",
					)}
				>
					{l.toUpperCase()}
				</button>
			))}
		</div>
	);
}
