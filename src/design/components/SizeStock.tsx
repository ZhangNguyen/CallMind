import { useId, type ComponentProps } from "react";
import { cx } from "../cx";

export type SizeStockProps = Omit<ComponentProps<"div">, "onChange"> & {
	sizes: { size: string; stock: number }[];
	value?: string;
	/** The size the stylist pointed at: gets the accent ring and copy.asked as its description. */
	asked?: string;
	onPick: (size: string) => void;
	/** UI words (i18n arrives in Task 11b): sold out, only one left, n left, the stylist's pick. */
	copy: {
		out: string;
		low: string;
		left: (n: number) => string;
		asked: string;
	};
};

// Rings: line-strong boundary (3:1 on mist), ink when picked, accent when the stylist asked, ink inside accent when both.
const ringFor = (picked: boolean, asked: boolean) =>
	asked
		? cx("ring-4 ring-accent", picked && "ring-offset-3 ring-offset-ink")
		: picked
			? "ring-3 ring-ink"
			: "ring-1 ring-line-strong";

// Give the group a name with aria-label or aria-labelledby.
export function SizeStock({
	sizes,
	value,
	asked,
	onPick,
	copy,
	className,
	...rest
}: SizeStockProps) {
	const askedId = useId();
	return (
		<div
			{...rest}
			role="group"
			className={cx("flex flex-wrap gap-2", className)}
		>
			{sizes.map(({ size, stock }) => {
				const note =
					stock === 0 ? copy.out : stock === 1 ? copy.low : copy.left(stock);
				return (
					<button
						key={size}
						type="button"
						disabled={stock === 0}
						aria-label={`${size}, ${note}`} // explicit, so the size and its stock never run together
						aria-pressed={size === value}
						aria-describedby={size === asked ? askedId : undefined}
						onClick={() => onPick(size)}
						className={cx(
							"focus-ring inline-flex min-h-14.5 min-w-15 cursor-pointer flex-col items-center justify-center rounded-xl bg-paper px-2 py-1 text-ink md:min-w-16.5",
							"transition-shadow duration-(--duration-fast) ease-(--ease-out) disabled:cursor-not-allowed",
							ringFor(size === value, size === asked),
						)}
					>
						{/* sold out: struck and muted, never faded, so "out" keeps AA contrast */}
						<b
							className={cx(
								"font-display text-[1.375rem] leading-none font-extrabold [font-stretch:75%]",
								stock === 0 && "text-muted line-through",
							)}
						>
							{size}
						</b>
						<small
							className={cx(
								"text-xs",
								stock === 1 ? "text-warning" : "text-muted",
							)}
						>
							{note}
						</small>
					</button>
				);
			})}
			{asked && (
				<span id={askedId} hidden>
					{copy.asked}
				</span>
			)}
		</div>
	);
}
