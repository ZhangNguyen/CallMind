import { m } from "motion/react";
import { useEffect, useRef } from "react";
import type { ProductSummary } from "../../../shared/contracts";
import { ProductCard } from "../../design";
import { translate, useT } from "../../i18n";
import { api } from "../../lib/api";
import { tap } from "../../voice/tap";
import { cx } from "../../design/cx";
import { Materialise } from "../../stage/Stage";
import { announce } from "../layout/Announcer";
import { actions } from "../stage/actions";
import { PAGE, shownCards, useStage, type StageState } from "../stage/store";

/** Every stage thread is ink (owner ruling 2026-12-02); the number tags carry the colour. */
export const THREAD = "var(--color-ink)";

/** The cards on stage now: positions 1-3 or 4-6 of the last search, or all of them in the grid. */
export const onStage = (r: StageState["results"]) => shownCards({ view: "results", results: r, outfit: null }).map((c) => c.product);

/** Brings the card the stylist points at into view: up to 12 grid or 10 outfit cards do not fit one screen. */
export function useScrollToHighlight<T extends HTMLElement>(highlighted: number | null) {
	const root = useRef<T>(null);
	useEffect(() => {
		if (highlighted !== null) root.current?.querySelector(`[data-pos="${highlighted}"]`)?.scrollIntoView?.({ block: "nearest" });
	}, [highlighted]);
	return root;
}

/** Tap = say "number n": highlight, load the detail, focus it in the colour the card shows. */
let pickSeq = 0;
async function pick(n: number, p: ProductSummary, image: string) {
	const mine = ++pickSeq;
	const { results } = useStage.getState();
	// only the latest tap counts, and only while the same cards are still on stage
	const current = () => mine === pickSeq && useStage.getState().results === results;
	actions.highlight(n);
	const color = p.colors.find((c) => c.image === image)?.name;
	await tap("open_item", { position: n, color: null }, `number ${n}, ${p.name}`, async () => {
		try {
			const detail = await api.getProductById(p.id);
			if (current()) actions.focusProduct(detail, color);
		} catch {
			if (!current()) return;
			useStage.setState({ highlighted: null });
			announce(translate("focus.error"));
		}
	});
	// during a call the tool focuses the product; keep the colour the card showed
	if (color && current() && useStage.getState().focus?.product.id === p.id) actions.setColor(color);
}

type Props = { results: NonNullable<StageState["results"]>; highlighted: number | null; focusId?: number };

/** The cards of the current page; with a product in focus they shrink to a numbered contact strip (layout FLIP). */
export function Results({ results, highlighted, focusId }: Props) {
	const t = useT();
	const strip = focusId !== undefined;
	const cards = onStage(results);
	const grid = results.grid && !strip;
	const root = useScrollToHighlight<HTMLDivElement>(strip ? null : highlighted);
	const more = results.grid ? 0 : Math.max(0, results.items.length - (results.page + 1) * PAGE);
	const copy = { label: (n: number, name: string, price: string) => t("card.label", { n, name, price }) };
	return (
		<>
			<div
				ref={root}
				className={cx(
					"mx-auto w-full",
					strip ? "flex justify-center gap-3.5" : grid ? "grid max-w-5xl grid-cols-2 gap-x-5 gap-y-7 sm:grid-cols-3 md:grid-cols-4 md:gap-x-7 xl:grid-cols-6" : "flex max-w-3xl justify-center gap-3.5 md:gap-9",
					strip && results.grid && "flex-wrap",
				)}
			>
				{cards.map((p, i) => {
					const n = (results.grid ? 0 : results.page * PAGE) + i + 1;
					const image = results.images[p.id] ?? p.image;
					return (
						<Materialise key={p.id} i={i} thread={THREAD} className={strip ? "w-13.5" : grid ? "min-w-0" : "min-w-0 flex-1 md:max-w-55"}>
							<div data-card={p.id} data-pos={n}>
								<ProductCard
									product={p}
									position={n}
									image={image}
									compact={strip}
									highlighted={strip ? focusId === p.id : highlighted === n}
									onPick={() => pick(n, p, image)}
									copy={copy}
								/>
							</div>
						</Materialise>
					);
				})}
			</div>
			{!strip && more > 0 && (
				<m.p initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { delay: 0.7 } }} className="text-center text-[15px] text-muted">
					{t("results.more", { n: more })}
				</m.p>
			)}
		</>
	);
}
