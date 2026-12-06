import { useEffect, useId } from "react";
import type { Outfit as OutfitData, ProductSummary } from "../../../shared/contracts";
import { formatVnd } from "../../../shared/rules";
import { useCart } from "../../cart/store";
import { ProductCard } from "../../design";
import { translate, useT } from "../../i18n";
import { api } from "../../lib/api";
import { tap } from "../../voice/tap";
import { Materialise } from "../../stage/Stage";
import { announce } from "../layout/Announcer";
import { actions } from "../stage/actions";
import { useStage } from "../stage/store";
import { THREAD, useScrollToHighlight } from "./Results";

/** Tap = say "number n": highlight, load the detail, focus it in the colour shown. Only the latest tap counts. */
let pickSeq = 0;
async function pick(n: number, product: ProductSummary, color: string | undefined, outfit: OutfitData) {
	const mine = ++pickSeq;
	const current = () => mine === pickSeq && useStage.getState().outfit === outfit;
	actions.highlight(n);
	await tap("open_item", { position: n, color: null }, `số ${n}, ${product.name}`, async () => {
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

/** The base that went into the bag (number 1) on top, then one row per combo with its items numbered 2.. in order (as shownCards). */
export function Outfit({ outfit, highlighted }: { outfit: OutfitData; highlighted: number | null }) {
	const t = useT();
	const head = useId();
	const root = useScrollToHighlight<HTMLElement>(highlighted);
	const { base } = outfit;
	const active = useStage((s) => s.combo);
	useEffect(() => {
		if (active === null) return;
		const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
		root.current?.querySelector(`[data-combo="${active}"]`)?.scrollIntoView?.({ block: "center", behavior: reduce ? "auto" : "smooth" });
	}, [active, root]);
	const added = useCart((s) => (s.lastAdded?.productId === base.id ? s.lastAdded : null));
	const copy = { label: (n: number, name: string, price: string) => t("card.label", { n, name, price }) };
	let n = 1; // printed number of the last card placed
	return (
		<section ref={root} aria-labelledby={head} className="mx-auto flex w-full max-w-4xl flex-col gap-6 md:gap-8">
			<div data-outfit-base data-pos={1} className="mx-auto flex items-end gap-4">
				<Materialise i={0} thread={THREAD} className="w-24 flex-none md:w-32">
					<ProductCard
						product={base}
						position={1}
						image={added?.image ?? base.image}
						highlighted={highlighted === 1}
						onPick={() => pick(1, base, added?.color, outfit)}
						copy={copy}
					/>
				</Materialise>
				<div id={head} className="mb-12 rounded-lg bg-paper px-3.5 py-2.5 text-sm shadow-pop md:mb-16">
					<p className="font-medium text-success-ink">{t("outfit.added")}</p>
					{added && <p className="text-muted">{`${added.color}, ${added.size}`}</p>}
				</div>
			</div>
			{outfit.combos.map((combo, c) => (
				<div key={c} data-combo={c + 1} className={`flex flex-col gap-3 rounded-lg md:grid md:grid-cols-[7rem_1fr] md:items-start md:gap-6${active === c + 1 ? " -m-2 bg-paper p-2 shadow-pop" : ""}`}>
					<div className="flex items-baseline gap-2 md:flex-col md:items-end md:gap-1.5 md:pt-3">
						<h3 className="font-display text-xl leading-none font-extrabold [font-stretch:75%] md:text-2xl">{t("outfit.combo", { n: c + 1 })}</h3>
						<p className="text-sm text-muted">{t("outfit.total", { total: formatVnd(combo.total) })}</p>
					</div>
					<div className="flex gap-3.5 md:gap-7">
						{combo.items.map((it) => {
							const pos = ++n;
							return (
								<Materialise key={it.product.id} i={pos - 1} thread={THREAD} className="w-[31%] min-w-0 md:w-40" >
									<div data-pos={pos}>
										<ProductCard
											product={it.product}
											position={pos}
											image={it.product.colors.find((x) => x.name === it.color)?.image ?? it.product.image}
											highlighted={highlighted === pos}
											reason={combo.reason}
											badge={pos === 2 ? t("badge.stylistPick") : undefined}
											onPick={() => pick(pos, it.product, it.color, outfit)}
											copy={copy}
										/>
									</div>
								</Materialise>
							);
						})}
					</div>
				</div>
			))}
		</section>
	);
}
