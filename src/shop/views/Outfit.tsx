import { useEffect, useId, useRef } from "react";
import type { Outfit as OutfitData, ProductSummary } from "../../../shared/contracts";
import { formatUsd } from "../../../shared/rules";
import { useCart } from "../../cart/store";
import { Button, ProductCard } from "../../design";
import { cx } from "../../design/cx";
import { translate, useT } from "../../i18n";
import { api, ApiRequestError } from "../../lib/api";
import { tap, tellStylist } from "../../voice/tap";
import { Materialise } from "../../stage/Stage";
import { announce } from "../layout/Announcer";
import { actions } from "../stage/actions";
import { useStage, type StageState } from "../stage/store";
import { THREAD, useScrollToHighlight } from "./Results";

/** Opens the outfit view for `base` in the colour selected on screen and builds its 3 outfits. Retry calls it again: a failed build is not cached, so it is a fresh request. */
let loadSeq = 0;
export async function loadOutfit(base: ProductSummary, color: string) {
	const mine = ++loadSeq;
	actions.outfitLoading(base, color);
	announce(translate("outfit.loading", { name: base.name, color }));
	// only the latest request counts, and only while its wait is still on screen (voice or a tap may have moved on)
	const live = () => {
		const s = useStage.getState();
		return mine === loadSeq && s.view === "outfit" && s.outfitLoad?.base === base;
	};
	try {
		const o = await api.getOutfit(base.id, { color });
		if (!live()) return;
		if (o.combos.length) actions.showOutfit(o);
		else actions.outfitFailed("EMPTY");
		// a tap does not go through a tool: during a call the stylist hears of it once the outfits (or the failure) are on screen
		tellStylist(o.combos.length ? `Style it on ${base.name}, ${color}: the 3 outfits are on screen` : `Style it on ${base.name}, ${color}: nothing pairs well with it`);
	} catch (e) {
		if (!live()) return;
		actions.outfitFailed(e instanceof ApiRequestError ? e.error : "NETWORK");
		tellStylist(`Style it on ${base.name}, ${color}: the outfits could not be put together`);
	}
}

/** Tap = say "number n": highlight, load the detail, focus it in the colour shown. Only the latest tap counts. */
let pickSeq = 0;
async function pick(n: number, product: ProductSummary, color: string | undefined, outfit: OutfitData) {
	const mine = ++pickSeq;
	const current = () => mine === pickSeq && useStage.getState().outfit === outfit;
	actions.highlight(n);
	await tap("open_item", { position: n, color: null }, `number ${n}, ${product.name}`, async () => {
		try {
			const detail = await api.getProductById(product.id);
			if (current()) actions.focusProduct(detail, color);
		} catch {
			if (!current()) return;
			useStage.setState({ highlighted: null });
			announce(translate("focus.error"));
		}
	});
	// during a call the tool focuses the product; keep the colour the card showed
	if (color && current() && useStage.getState().focus?.product.id === product.id) actions.setColor(color);
}

const COMBOS = [1, 2, 3];
const sheet = "flex flex-col gap-4 rounded-lg p-4 md:p-5";
const comboTitle = "font-display text-2xl leading-none font-extrabold [font-stretch:75%]";

/**
 * The outfit view: the base (number 1, the item in the bag) on top, then up to 3 outfits side by side
 * (one column on phones), each with its number, style chip, partner cards numbered 2.. in order (as shownCards) and total.
 * While the outfits are built it shows a calm wait in the same layout; on failure a short message with Retry and no outfits.
 */
export function Outfit({ outfit, load, highlighted }: { outfit: OutfitData | null; load: StageState["outfitLoad"]; highlighted: number | null }) {
	const t = useT();
	const head = useId();
	const root = useScrollToHighlight<HTMLElement>(highlighted);
	const base = outfit?.base ?? load!.base;
	const color = outfit?.color ?? load!.color;
	const active = useStage((s) => s.combo);
	useEffect(() => {
		if (active === null) return;
		const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
		root.current?.querySelector(`[data-combo="${active}"]`)?.scrollIntoView?.({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
	}, [active, root]);
	const added = useCart((s) => (s.lastAdded?.productId === base.id ? s.lastAdded : null));
	const copy = { label: (n: number, name: string, price: string) => t("card.label", { n, name, price }) };
	const baseImage = added?.image ?? base.colors.find((c) => c.name === color)?.image ?? base.image;
	const error = outfit ? null : (load?.error ?? null);
	// the tapped button (Style it, Retry) unmounts: move focus to what replaced it
	const actionRef = useRef<HTMLButtonElement>(null); // Retry, or Back when nothing pairs
	const headRef = useRef<HTMLHeadingElement>(null);
	const waited = useRef(!outfit);
	useEffect(() => {
		if (error) actionRef.current?.focus();
	}, [error]);
	useEffect(() => {
		if (!outfit) waited.current = true;
		else if (waited.current) {
			waited.current = false;
			headRef.current?.focus();
		}
	}, [outfit]);
	let n = 1; // printed number of the last card placed

	return (
		<section ref={root} aria-labelledby={head} aria-busy={!outfit && !error} className="mx-auto flex w-full max-w-6xl flex-col gap-6 md:gap-9">
			<header data-outfit-base data-pos={1} className="flex items-end gap-4 md:gap-6">
				<Materialise i={0} thread={THREAD} className="w-24 flex-none md:w-32">
					<ProductCard
						product={base}
						position={1}
						image={baseImage}
						highlighted={highlighted === 1}
						onPick={outfit ? () => pick(1, base, added?.color ?? color, outfit) : undefined}
						copy={copy}
					/>
				</Materialise>
				<div className="mb-12 min-w-0 md:mb-16">
					{added && (
						<p className="mb-2 inline-flex flex-wrap gap-x-1.5 rounded-full bg-success-soft px-3 py-1 text-sm">
							<span className="font-medium text-success-ink">{t("outfit.added")}</span>
							<span className="text-success-ink">{`${added.color}, ${added.size}`}</span>
						</p>
					)}
					<h2 ref={headRef} id={head} tabIndex={-1} className="focus-ring font-display text-[1.75rem] leading-[1.04] font-extrabold text-balance [font-stretch:62%] md:text-[2.75rem]">
						{outfit || error ? t("outfit.title") : t("outfit.loadingTitle")}
					</h2>
					<p className="mt-1.5 max-w-prose text-sm text-muted md:text-[0.9375rem]">{t("outfit.for", { name: base.name, color })}</p>
				</div>
			</header>

			{error ? (
				<div role="alert" data-outfit-error={error} className={cx(sheet, "max-w-xl bg-paper shadow-sheet md:p-6")}>
					<div>
						<p className="text-lg font-medium text-danger-ink">{t(error === "EMPTY" ? "outfit.empty" : "outfit.error")}</p>
						<p className="mt-1 text-[0.9375rem] text-muted">{t(error === "EMPTY" ? "outfit.emptyHint" : "outfit.errorHint")}</p>
					</div>
					<div className="flex flex-wrap gap-3">
						{error !== "EMPTY" && (
							<Button ref={actionRef} size="lg" className="rounded-full" onClick={() => void loadOutfit(base, color)}>
								{t("outfit.retry")}
							</Button>
						)}
						<Button ref={error === "EMPTY" ? actionRef : undefined} size="lg" variant="secondary" className="rounded-full" onClick={() => actions.back()}>
							{t("outfit.back")}
						</Button>
					</div>
				</div>
			) : !outfit ? (
				<>
					{/* read out by announce() in loadOutfit, so not a live region too */}
					<p data-outfit-wait className="-mt-2 max-w-prose text-[1.03125rem] font-medium text-accent md:-mt-4 md:text-lg">
						{t("outfit.loading", { name: base.name, color })}
					</p>
					<ol aria-hidden="true" className="grid grid-cols-1 gap-4 md:grid-cols-3 md:gap-6">
						{COMBOS.map((c) => (
							<li key={c} className={cx(sheet, "bg-paper/45")}>
								<div className="flex items-center justify-between gap-3">
									<span className={cx(comboTitle, "text-muted")}>{t("outfit.combo", { n: c })}</span>
									<span className="h-6 w-24 rounded-sm bg-mist-word" />
								</div>
								<div className="grid grid-cols-2 gap-4">
									{[0, 1].map((k) => (
										<span
											key={k}
											className="aspect-[2/3] animate-pulse rounded-[2px] border-[6px] border-paper bg-mist-word"
											style={{ animationDelay: `${(c - 1) * 300 + k * 150}ms`, animationDuration: "2.4s" }}
										/>
									))}
								</div>
							</li>
						))}
					</ol>
				</>
			) : (
				<ol className="grid grid-cols-1 gap-4 md:grid-cols-3 md:gap-6">
					{outfit.combos.map((combo, c) => (
						<li
							key={c}
							data-combo={c + 1}
							aria-labelledby={`${head}-c${c + 1}`}
							className={cx(
								sheet,
								"transition-[background-color,box-shadow] duration-(--duration-slow)",
								active === c + 1 ? "bg-paper shadow-pop" : "bg-paper/45",
							)}
						>
							<div className="flex items-center justify-between gap-3">
								<h3 id={`${head}-c${c + 1}`} className={comboTitle}>
									{t("outfit.combo", { n: c + 1 })}
								</h3>
								<span data-reason className="rounded-sm bg-accent-soft px-2.5 py-1 text-sm font-medium text-accent">
									{combo.reason}
								</span>
							</div>
							{combo.items.length ? (
								<div className="grid grid-cols-2 gap-6 pt-1 md:gap-x-9">
									{combo.items.map((it) => {
										const pos = ++n;
										return (
											<Materialise key={it.product.id} i={pos - 1} thread={THREAD} className="min-w-0">
												<div data-pos={pos}>
													<ProductCard
														product={it.product}
														position={pos}
														image={it.product.colors.find((x) => x.name === it.color)?.image ?? it.product.image}
														highlighted={highlighted === pos}
														badge={pos === 2 ? t("badge.stylistPick") : undefined}
														onPick={() => pick(pos, it.product, it.color, outfit)}
														copy={copy}
													/>
												</div>
											</Materialise>
										);
									})}
								</div>
							) : (
								<div data-alone className="grid grid-cols-2 items-center gap-6 pt-1">
									<span className="print-frame block aspect-[2/3]">
										<img src={baseImage} alt="" width={800} height={1201} loading="lazy" decoding="async" />
									</span>
									<p className="text-[0.9375rem] leading-snug text-muted">{t("outfit.alone")}</p>
								</div>
							)}
							<p className="mt-auto border-t border-line pt-3 text-sm text-muted">
								{t("outfit.total")}{" "}
								<span className="font-display text-xl font-extrabold text-ink tabular-nums [font-stretch:75%]">{formatUsd(combo.total)}</span>
							</p>
						</li>
					))}
				</ol>
			)}
		</section>
	);
}
