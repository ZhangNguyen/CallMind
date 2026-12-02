import type { ComponentProps } from "react";
import { cx } from "../cx";

export type ColorChipsProps = Omit<ComponentProps<"div">, "onChange"> & {
	colors: { name: string; hex: string }[];
	value: string;
	onPick: (name: string) => void;
};

// Give the group a name with aria-label or aria-labelledby.
export function ColorChips({
	colors,
	value,
	onPick,
	className,
	...rest
}: ColorChipsProps) {
	return (
		<div
			{...rest}
			role="group"
			className={cx("flex flex-wrap gap-2", className)}
		>
			{colors.map((c) => (
				<button
					key={c.name}
					type="button"
					aria-pressed={c.name === value}
					onClick={() => onPick(c.name)}
					className={cx(
						"focus-ring inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full bg-paper py-1 pr-3.5 pl-2 text-sm text-ink",
						// line-strong boundary is 3:1 on mist; the picked colour gets a thicker ink ring
						"ring-1 ring-line-strong transition-shadow duration-(--duration-fast) ease-(--ease-out) aria-pressed:ring-3 aria-pressed:ring-ink",
					)}
				>
					{/* the swatch is the variant's own colour from the catalog */}
					<span
						aria-hidden="true"
						className="size-6.5 shrink-0 rounded-full ring-1 ring-ink/25 ring-inset"
						style={{ backgroundColor: c.hex }}
					/>
					{c.name}
				</button>
			))}
		</div>
	);
}
