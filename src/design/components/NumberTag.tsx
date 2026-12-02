import type { ComponentProps } from "react";
import { cx } from "../cx";

// Card positions 1, 2, 3 then repeat: coral + ink, cobalt + white, saffron + ink (all AA, see design-system.md).
// Full class names so Tailwind finds them; `fill` colours the highlighted card's outer ring.
export const TAG_COLORS = [
	{ tag: "bg-tag-1 text-on-tag-1", fill: "var(--color-tag-1)" },
	{ tag: "bg-tag-2 text-on-tag-2", fill: "var(--color-tag-2)" },
	{ tag: "bg-tag-3 text-on-tag-3", fill: "var(--color-tag-3)" },
] as const;

export const tagColor = (n: number) => TAG_COLORS[(((n - 1) % 3) + 3) % 3];

export type NumberTagProps = ComponentProps<"span"> & {
	n: number;
	size?: "md" | "sm";
};

const sizes = {
	md: "h-8 min-w-8 px-2 rounded-lg text-xl md:h-10.5 md:min-w-10.5 md:px-2.5 md:text-[1.625rem]",
	sm: "h-6 min-w-6 px-1.5 rounded-md text-[0.9375rem]",
};

export function NumberTag({
	n,
	size = "md",
	className,
	...rest
}: NumberTagProps) {
	return (
		<span
			{...rest}
			data-tag={n}
			className={cx(
				tagColor(n).tag,
				"inline-grid place-items-center font-display leading-none font-extrabold shadow-sheet [font-stretch:75%]",
				sizes[size],
				className,
			)}
		>
			{n}
		</span>
	);
}
