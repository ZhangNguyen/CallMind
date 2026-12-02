import type { Ref } from "react";
import { formatVnd } from "../../../shared/rules";
import { useCart } from "../../cart/store";
import { useT } from "../../i18n";
import { LangToggle } from "../../i18n/LangToggle";
import { pill } from "./TypeLine";

/** Wordmark, VI/EN and the bag pill (count tag + subtotal) that opens the bag sheet. */
export function TopBar({ bagRef }: { bagRef: Ref<HTMLButtonElement> }) {
	const t = useT();
	const n = useCart((s) => s.lines.reduce((sum, l) => sum + l.qty, 0));
	const total = formatVnd(useCart((s) => s.subtotal()));
	const open = useCart((s) => s.open);
	return (
		<header className="flex min-h-15 items-center justify-between gap-3 px-4 md:min-h-16 md:px-10">
			<p className="flex items-center gap-2 font-display text-[28px] leading-none font-extrabold [font-stretch:75%]">
				<svg viewBox="0 0 26 26" className="size-6.5" aria-hidden="true">
					<circle cx="13" cy="13" r="11" fill="var(--color-ink)" />
					<path d="M4 10c6 4 12 4 18-1M5 17c5-5 11-6 17-2M8 5c5 3 9 9 9 18" fill="none" stroke="var(--color-paper)" strokeWidth="1.6" opacity="0.7" />
				</svg>
				{t("shop.brand")}
			</p>
			<div className="flex items-center gap-2">
				<LangToggle />
				<button ref={bagRef} type="button" aria-label={t("bag.pill", { n, total })} aria-haspopup="dialog" aria-expanded={open} onClick={() => useCart.getState().setOpen(true)} className={`${pill} pr-2`}>
					<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="size-5" aria-hidden="true">
						<path d="M5 8h14l-1 12H6L5 8Z" />
						<path d="M9 8a3 3 0 0 1 6 0" />
					</svg>
					{n > 0 && <span className="tabular-nums max-sm:sr-only">{total}</span>}
					<span className="inline-grid h-7 min-w-7 place-items-center rounded-full bg-tag-1 px-1.5 font-display text-base leading-none font-extrabold text-on-tag-1 [font-stretch:75%]">{n}</span>
				</button>
			</div>
		</header>
	);
}
