import { animate, AnimatePresence, m, useReducedMotionConfig } from "motion/react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useCart } from "../../cart/store";
import { Button, ColorChips, Price, SizeStock } from "../../design";
import { useT } from "../../i18n";
import { tap } from "../../voice/tap";
import { DURATION, layoutTransition } from "../../stage/motion";
import { Materialise } from "../../stage/Stage";
import { announce } from "../layout/Announcer";
import { actions } from "../stage/actions";
import { useStage, type StageState } from "../stage/store";
import { loadOutfit } from "./Outfit";
import { THREAD } from "./Results";

// The focused card's photo rect, read in the store update before React re-renders, so the focus photo grows from it.
let zoomOrigin: DOMRect | undefined;
useStage.subscribe((s, prev) => {
	const id = s.focus?.product.id;
	if (id !== undefined && id !== prev.focus?.product.id)
		zoomOrigin = document.querySelector(`[data-card="${id}"] .print-frame`)?.getBoundingClientRect();
});

/** The product in focus: photo (grown from its card, or out of the orb), name, price, colours, sizes with stock, add to bag. */
export function Focus({ focus, fromCard }: { focus: NonNullable<StageState["focus"]>; fromCard: boolean }) {
	const t = useT();
	const { product, color, askedSize } = focus;
	const [size, setSize] = useState<string>();
	const reduce = useReducedMotionConfig() ?? false;
	const photoRef = useRef<HTMLDivElement>(null);
	const [from] = useState(() => (fromCard ? zoomOrigin : undefined));
	const ids = { head: useId(), color: useId(), size: useId() };

	const src = product.colors.find((c) => c.name === color)?.image ?? product.image;
	const variants = product.variants.filter((v) => v.color === color);
	// a size picked in another colour only counts while this colour has it in stock
	const chosen = variants.find((v) => v.size === size && v.stock > 0);

	useLayoutEffect(() => {
		const el = photoRef.current;
		const to = el?.getBoundingClientRect();
		if (!el || !from?.width || !to?.width || reduce) return;
		animate(el, { x: [from.left - to.left, 0], y: [from.top - to.top, 0], scale: [from.width / to.width, 1] }, layoutTransition.zoom);
	}, []); // once, when the photo first lands

	function add() {
		if (!chosen) return;
		announce(t("focus.added", { name: product.name, color, size: chosen.size }));
		void tap("add_to_cart", { position: null, color, size: chosen.size, qty: 1 }, `added ${product.name}, ${color}, size ${chosen.size} to the bag`, () => {
			useCart.getState().add({
				variantId: chosen.id,
				productId: product.id,
				slug: product.slug,
				name: product.name,
				color,
				colorHex: chosen.colorHex,
				size: chosen.size,
				unitPrice: product.price,
				qty: 1,
				image: src,
			});
			// during a call the stylist suggests the outfit itself
			const s = useStage.getState();
			if (!s.callLive && s.view === "focus" && s.focus?.product.id === product.id) void loadOutfit(product, color);
		});
	}

	const pickColor = (c: string) => void tap("change_color", { position: null, color: c }, `colour ${c}`, () => actions.setColor(c));
	const pickSize = (s: string) => {
		setSize(s);
		void tap("check_stock", { position: null, color, size: s }, `size ${s}`, () => {});
	};

	const photo = (
		<div ref={photoRef} data-focus-photo className="print-frame aspect-[2/3] origin-top-left">
			<AnimatePresence initial={false}>
				<m.img
					key={src}
					src={src}
					alt={product.name}
					width={800}
					height={1201}
					decoding="async"
					initial={{ opacity: 0 }}
					animate={{ opacity: 1 }}
					exit={{ opacity: 0 }}
					transition={{ duration: reduce ? DURATION.reduced : 0.52 }}
				/>
			</AnimatePresence>
		</div>
	);

	return (
		<m.section
			aria-labelledby={ids.head}
			initial={false}
			animate={{ opacity: 1 }}
			exit={{ opacity: 0, transition: { duration: DURATION.vanish } }}
			className="mx-auto grid w-full max-w-[780px] grid-cols-[40%_minmax(0,1fr)] items-start gap-4 md:grid-cols-[minmax(0,300px)_minmax(0,1fr)] md:gap-x-10 md:gap-y-0"
		>
			<div className="md:row-span-2">{fromCard ? photo : <Materialise i={0} thread={THREAD}>{photo}</Materialise>}</div>
			<m.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0, transition: { delay: 0.2, duration: DURATION.flip } }}>
				<h2 id={ids.head} className="font-display text-[27px] leading-[1.04] font-extrabold text-balance [font-stretch:62%] md:text-[44px]">
					{product.name}
				</h2>
				<Price value={product.price} size="lg" className="mt-1.5 block" />
				<p className="mt-1.5 text-[15px] text-muted">{t("focus.meta", { material: product.material, fit: product.fit })}</p>
				<p id={ids.color} className="mt-5 mb-2 text-sm font-medium">
					{t("color.label")}
				</p>
				<ColorChips aria-labelledby={ids.color} colors={product.colors} value={color} onPick={pickColor} />
			</m.div>
			<m.div
				initial={{ opacity: 0, y: 12 }}
				animate={{ opacity: 1, y: 0, transition: { delay: 0.28, duration: DURATION.flip } }}
				className="col-span-2 md:col-span-1 md:col-start-2"
			>
				<p id={ids.size} className="mt-1 mb-2 text-sm font-medium md:mt-5">
					{t("size.label")}
				</p>
				<SizeStock
					aria-labelledby={ids.size}
					sizes={variants.map((v) => ({ size: v.size, stock: v.stock }))}
					value={chosen?.size}
					asked={askedSize}
					onPick={pickSize}
					copy={{ out: t("size.out"), low: t("size.low"), left: (n) => t("size.left", { n }), asked: t("size.asked") }}
				/>
				<div className="mt-5 flex gap-3">
					<Button size="lg" className="flex-1 rounded-full md:flex-none" disabled={!chosen} onClick={add}>
						{t("focus.add")}
					</Button>
					{/* outfits for the colour selected now */}
					<Button size="lg" variant="secondary" className="flex-1 rounded-full md:flex-none" onClick={() => void loadOutfit(product, color)}>
						{t("outfit.open")}
					</Button>
				</div>
			</m.div>
		</m.section>
	);
}
