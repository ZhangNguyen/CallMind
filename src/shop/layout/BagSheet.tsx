import { useEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { formatUsd } from "../../../shared/rules";
import { bagSignature, useCart } from "../../cart/store";
import { Button } from "../../design";
import { useT } from "../../i18n";
import { actions } from "../stage/actions";

const STEP = "focus-ring grid size-11 cursor-pointer place-items-center rounded-full text-lg hover:bg-neutral-soft";
const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** Modal bag sheet: focus moves in, Tab is trapped, Esc or the close button closes it and focus returns to the bag pill. */
export function BagSheet({ returnTo }: { returnTo: RefObject<HTMLButtonElement | null> }) {
	const t = useT();
	const lines = useCart((s) => s.lines);
	const subtotal = useCart((s) => s.subtotal());
	const close = () => useCart.getState().setOpen(false);
	const sheet = useRef<HTMLDivElement>(null);

	// however the sheet closes (here, or the stylist later), focus goes back to the pill
	useEffect(() => {
		sheet.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
		return () => returnTo.current?.focus();
	}, [returnTo]);

	const onKeyDown = (e: KeyboardEvent) => {
		if (e.key === "Escape") return close();
		if (e.key !== "Tab") return;
		const els = sheet.current!.querySelectorAll<HTMLElement>(FOCUSABLE);
		const first = els[0];
		const last = els[els.length - 1];
		if (e.shiftKey ? document.activeElement === first : document.activeElement === last) {
			e.preventDefault();
			(e.shiftKey ? last : first).focus();
		}
	};

	return (
		<>
			<div aria-hidden="true" onClick={close} className="fixed inset-0 z-40 animate-fade-in bg-ink/20" />
			<div
				ref={sheet}
				role="dialog"
				aria-modal="true"
				aria-labelledby="bag-title"
				onKeyDown={onKeyDown}
				className="fixed inset-x-0 bottom-0 z-50 max-h-[80dvh] animate-fade-in overflow-auto rounded-t-lg bg-paper p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-pop md:inset-x-auto md:top-17 md:right-10 md:bottom-auto md:w-90 md:rounded-lg"
			>
				<div className="flex items-center justify-between gap-2">
					<h2 id="bag-title" className="font-display text-2xl leading-tight font-extrabold [font-stretch:75%]">
						{t("bag.title")}
					</h2>
					<button type="button" aria-label={t("bag.close")} onClick={close} className="focus-ring grid size-11 cursor-pointer place-items-center rounded-full hover:bg-neutral-soft">
						<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="size-5" aria-hidden="true">
							<path d="M6 6l12 12M18 6 6 18" />
						</svg>
					</button>
				</div>
				{lines.length === 0 ? (
					<p className="mt-2 text-sm text-muted">{t("bag.empty")}</p>
				) : (
					<>
						<ul className="mt-2">
							{lines.map((l) => (
								<li key={l.variantId} className="flex items-center gap-3 border-b border-line py-2 text-sm">
									<span className="print-frame aspect-[2/3] w-10 flex-none [&>img]:inset-0.5 [&>img]:size-[calc(100%-4px)]">
										<img src={l.image} alt="" width={40} height={60} loading="lazy" />
									</span>
									<span className="min-w-0 flex-1">
										{l.name}
										<span className="block text-muted">{t("bag.line", { color: l.color, size: l.size, qty: l.qty })}</span>
									</span>
									<span className="flex flex-none items-center">
										<button type="button" aria-label={t("bag.dec", { name: l.name })} onClick={() => useCart.getState().setQty(l.variantId, l.qty - 1)} className={STEP}>
											−
										</button>
										<button type="button" aria-label={t("bag.inc", { name: l.name })} onClick={() => useCart.getState().setQty(l.variantId, l.qty + 1)} className={STEP}>
											+
										</button>
									</span>
									<span className="tabular-nums">{formatUsd(l.unitPrice * l.qty)}</span>
								</li>
							))}
						</ul>
						<p className="mt-3 flex justify-between font-medium">
							{t("bag.subtotal")} <span className="tabular-nums">{formatUsd(subtotal)}</span>
						</p>
						<Button
							size="lg"
							className="mt-3 w-full rounded-full"
							onClick={() => {
								close();
								// the customer pressing this is the read-back: a later tap on "Yes, place my order" during a call must pass place_order's bag check
								actions.openCheckout({ bagSig: bagSignature() });
							}}
						>
							{t("bag.checkout")}
						</Button>
					</>
				)}
			</div>
		</>
	);
}
