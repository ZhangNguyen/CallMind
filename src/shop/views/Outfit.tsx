import { useId } from "react";
import type { Outfit as OutfitData } from "../../../shared/contracts";
import { useCart } from "../../cart/store";
import { ProductCard } from "../../design";
import { translate, useT } from "../../i18n";
import { api } from "../../lib/api";
import { tap } from "../../voice/tap";
import { Materialise } from "../../stage/Stage";
import { announce } from "../layout/Announcer";
import { actions } from "../stage/actions";
import { useStage } from "../stage/store";
import { THREAD } from "./Results";

/** Tap = say "number n": highlight, load the detail, focus it in the colour the stylist chose. Only the latest tap counts. */
let pickSeq = 0;
async function pick(n: number, outfit: OutfitData) {
	const mine = ++pickSeq;
	const { product, color } = outfit.items[n - 1];
	const current = () => mine === pickSeq && useStage.getState().outfit === outfit;
	actions.highlight(n);
	await tap("get_product", { product_id: product.id }, `số ${n}, ${product.name}`, async () => {
		try {
			const detail = await api.getProductById(product.id);
			if (current()) actions.focusProduct(detail, color);
		} catch {
			if (!current()) return;
			useStage.setState({ highlighted: null });
			announce(translate("focus.error"));
		}
	});
	// during a call the tool focuses the product; keep the colour the stylist chose
	if (color && current() && useStage.getState().focus?.product.id === product.id) actions.setColor(color);
}

/** What went into the bag, and up to three partners the stylist picked for it. */
export function Outfit({ outfit, highlighted }: { outfit: OutfitData; highlighted: number | null }) {
	const t = useT();
	const head = useId();
	const { base } = outfit;
	const added = useCart((s) => (s.lastAdded?.productId === base.id ? s.lastAdded : null));
	const copy = { label: (n: number, name: string, price: string) => t("card.label", { n, name, price }) };
	return (
		<section aria-labelledby={head} className="mx-auto flex w-full max-w-3xl flex-col gap-5.5">
			<div data-outfit-base className="mx-auto flex items-center gap-3 rounded-lg bg-paper p-2.5 pr-4 shadow-pop">
				<span className="print-frame aspect-[2/3] w-12 flex-none [&>img]:inset-0.5 [&>img]:size-[calc(100%-4px)]">
					<img src={added?.image ?? base.image} alt={base.name} width={48} height={72} />
				</span>
				<div id={head} className="text-sm">
					<p className="font-medium text-success-ink">{t("outfit.added")}</p>
					<p>{base.name}</p>
					{added && <p className="text-muted">{`${added.color}, ${added.size}`}</p>}
				</div>
			</div>
			<div className="flex justify-center gap-3.5 md:gap-9">
				{outfit.items.slice(0, 3).map((it, i) => (
					<Materialise key={it.product.id} i={i} thread={THREAD} className="min-w-0 flex-1 md:max-w-55">
						<ProductCard
							product={it.product}
							position={i + 1}
							image={it.product.colors.find((c) => c.name === it.color)?.image ?? it.product.image}
							highlighted={highlighted === i + 1}
							reason={it.reason}
							badge={i === 0 ? t("badge.stylistPick") : undefined}
							onPick={() => pick(i + 1, outfit)}
							copy={copy}
						/>
					</Materialise>
				))}
			</div>
		</section>
	);
}
