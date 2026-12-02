import {
	useEffect,
	useId,
	useState,
	type ComponentProps,
	type CSSProperties,
} from "react";
import type { ProductSummary } from "../../../shared/contracts";
import { formatVnd } from "../../../shared/rules";
import { cx } from "../cx";
import { NumberTag, tagColor } from "./NumberTag";
import { Price } from "./Price";

export type ProductCardProps = Omit<ComponentProps<"button">, "children"> & {
	product: ProductSummary;
	/** 1-based place on the stage: number tag, its colour and the tilt. */
	position: number;
	/** Photo to show (e.g. the picked colour); defaults to product.image. */
	image?: string;
	highlighted?: boolean;
	/** The stylist's why, shown as an accent bubble. */
	reason?: string;
	/** Stylist mark (the "suggested by the stylist" badge). */
	badge?: string;
	/** Thumbnail for the contact strip: photo and tag only. */
	compact?: boolean;
	onPick?: () => void;
	/** UI words (i18n arrives in Task 11b): the card's accessible name. */
	copy: { label: (n: number, name: string, price: string) => string };
};

/** Drops the old photo if the fade never ends (photo fails to load, card hidden by display:none). */
export const CROSSFADE_FALLBACK_MS = 2000;

// Cards land slightly askew and straighten on hover, focus or when highlighted.
const TILTS = ["-rotate-[2.5deg]", "rotate-[1.5deg]", "-rotate-1"];
const straighten =
	"group-hover:rotate-0 group-hover:-translate-y-1 group-focus-visible:rotate-0 group-aria-[current=true]:rotate-0 group-aria-[current=true]:-translate-y-1";
// Highlight: an ink ring (3:1 on any backdrop) with the tag colour outside it; keeps the print shadow.
const ring = {
	md: "group-aria-[current=true]:shadow-[0_0_0_2px_var(--color-ink),0_0_0_6px_var(--tag),var(--shadow-print)]",
	sm: "group-aria-[current=true]:shadow-[0_0_0_2px_var(--color-ink),0_0_0_5px_var(--tag),var(--shadow-print)]",
};

export function ProductCard({
	product,
	position,
	image,
	highlighted,
	reason,
	badge,
	compact,
	onPick,
	copy,
	className,
	onClick,
	...rest
}: ProductCardProps) {
	const src = image ?? product.image;
	// Old photo stays underneath until the new one has loaded and faded in, then is dropped.
	const [layers, setLayers] = useState([src]);
	const [loaded, setLoaded] = useState<string>();
	if (layers[layers.length - 1] !== src) {
		setLayers([layers[layers.length - 1], src]);
		setLoaded(undefined);
	}
	const fading = layers.length > 1;
	useEffect(() => {
		if (!fading) return;
		const t = setTimeout(() => setLayers([src]), CROSSFADE_FALLBACK_MS);
		return () => clearTimeout(t);
	}, [fading, src]);

	const id = useId();
	const notes = compact
		? []
		: [badge && `${id}-badge`, reason && `${id}-reason`].filter(Boolean);
	const color = tagColor(position);

	return (
		<button
			{...rest}
			type="button"
			aria-label={copy.label(position, product.name, formatVnd(product.price))}
			aria-describedby={notes.join(" ") || undefined}
			aria-current={highlighted || undefined}
			onClick={(e) => {
				onClick?.(e);
				onPick?.();
			}}
			className={cx(
				"focus-ring group relative block w-full cursor-pointer text-left text-ink",
				className,
			)}
			style={{ ...rest.style, "--tag": color.fill } as CSSProperties}
		>
			<NumberTag
				n={position}
				size={compact ? "sm" : "md"}
				aria-hidden="true"
				className={cx(
					"absolute z-2",
					compact
						? "-top-2 -left-2"
						: "-top-2 -left-1.5 md:-top-3 md:-left-2.5",
				)}
			/>
			{badge && !compact && (
				<span
					id={`${id}-badge`}
					className="absolute -top-3 -right-1 z-2 rounded-full bg-accent px-2 py-0.5 text-xs font-medium text-on-accent md:-right-2 md:px-2.5 md:py-1"
				>
					{badge}
				</span>
			)}
			<span
				className={cx(
					"print-frame block aspect-[2/3] transition-[rotate,translate] duration-(--duration-slow) ease-(--ease-out)",
					TILTS[(((position - 1) % 3) + 3) % 3],
					straighten,
					ring[compact ? "sm" : "md"],
					// dim the photo only, so the tag keeps its AA contrast
					compact && !highlighted && "[&>img]:opacity-70",
					compact &&
						"[&>img]:inset-[3px]! [&>img]:h-[calc(100%-6px)]! [&>img]:w-[calc(100%-6px)]!",
				)}
			>
				{layers.map((s, i) => {
					const top = i === layers.length - 1;
					return (
						<img
							key={s}
							src={s}
							alt={top ? product.name : ""}
							aria-hidden={top ? undefined : true}
							width={800}
							height={1201}
							loading="lazy"
							decoding="async"
							className={cx(
								top &&
									fading &&
									(loaded === s ? "animate-fade-in" : "opacity-0!"),
							)}
							onLoad={top ? () => setLoaded(s) : undefined}
							onAnimationEnd={top ? () => setLayers([s]) : undefined}
						/>
					);
				})}
			</span>
			{!compact && (
				<>
					<span className="mt-2.5 line-clamp-2 text-[0.78125rem] leading-[1.35] md:mt-3.5 md:text-[0.90625rem]">
						{product.name}
					</span>
					<Price value={product.price} className="mt-0.5 block" />
					{reason && (
						<span
							id={`${id}-reason`}
							className="mt-2 line-clamp-3 block rounded-[10px] bg-paper/72 px-2 py-1 text-[0.78125rem] leading-[1.4] text-accent md:line-clamp-none md:px-2.5 md:py-1.5 md:text-[0.84375rem]"
						>
							{reason}
						</span>
					)}
				</>
			)}
		</button>
	);
}
