import { animate, m, useReducedMotionConfig } from "motion/react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { formatVnd } from "../../../shared/rules";
import { useCart } from "../../cart/store";
import { useT } from "../../i18n";
import { LangToggle } from "../../i18n/LangToggle";
import { orbAnchor } from "../../stage/anchor";
import { pill } from "./TypeLine";

type Flight = { at: number; src: string; from: DOMRect; dx: number; dy: number };

/**
 * Every cart add (tap, voice, replay) flies the photo from the focus photo, or from the orb when none is on
 * stage, into the bag, which then bumps. Reduced motion: no flight, the count just updates.
 */
function useFlight(bag: RefObject<HTMLButtonElement | null>) {
	const at = useCart((s) => s.lastAddedAt);
	const seen = useRef(at);
	const reduce = useReducedMotionConfig() ?? false;
	const [flight, setFlight] = useState<Flight>();
	useEffect(() => {
		const line = useCart.getState().lastAdded;
		if (at === seen.current) return;
		seen.current = at;
		if (!line || !bag.current || reduce) return;
		const { x, y } = orbAnchor();
		const from = document.querySelector("[data-focus-photo]")?.getBoundingClientRect() ?? new DOMRect(x - 40, y - 60, 80, 120);
		const to = bag.current.getBoundingClientRect();
		setFlight({ at, src: line.image, from, dx: to.left + to.width / 2 - (from.left + from.width / 2), dy: to.top + to.height / 2 - (from.top + from.height / 2) });
	}, [at, bag, reduce]);
	if (!flight) return null;
	const { from, dx, dy } = flight;
	// arc up, then down into the pill (prototype values: 720 ms, shrink to ~32 px tall)
	return createPortal(
		<m.img
			key={flight.at}
			data-flight
			src={flight.src}
			alt=""
			className="pointer-events-none fixed z-35 bg-paper object-contain p-1 shadow-print"
			style={{ left: from.left, top: from.top, width: from.width, height: from.height }}
			initial={{ x: 0, y: 0, scale: 1, rotate: 0, opacity: 1 }}
			animate={{ x: [0, dx * 0.4, dx], y: [0, dy * 0.4 - 60, dy], scale: [1, 0.6, 32 / (from.height || 120)], rotate: [0, -10, -20], opacity: [1, 1, 0.4] }}
			transition={{ duration: 0.72, ease: [0.5, 0, 0.2, 1], times: [0, 0.45, 1] }}
			onAnimationComplete={() => {
				setFlight(undefined);
				if (bag.current) animate(bag.current, { scale: [1, 1.14, 1], rotate: [0, -4, 0] }, { duration: 0.42 });
			}}
		/>,
		document.body,
	);
}

/** Wordmark, VI/EN and the bag pill (count tag + subtotal) that opens the bag sheet. */
export function TopBar({ bagRef }: { bagRef: RefObject<HTMLButtonElement | null> }) {
	const t = useT();
	const flight = useFlight(bagRef);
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
			{flight}
		</header>
	);
}
