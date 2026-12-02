import type { ComponentProps } from "react";
import { formatVnd } from "../../../shared/rules";
import { cx } from "../cx";

export type PriceProps = ComponentProps<"span"> & {
	value: number;
	size?: "md" | "lg";
};

const sizes = {
	md: "text-xl md:text-[1.625rem]", // 19 / 26 px, as on the prototype's cards
	lg: "text-2xl md:text-[2.125rem]", // 24 / 34 px, the product in focus
};

export function Price({ value, size = "md", className, ...rest }: PriceProps) {
	return (
		<span
			className={cx(
				"font-display leading-[1.15] font-extrabold tabular-nums [font-stretch:75%]",
				sizes[size],
				className,
			)}
			{...rest}
		>
			{formatVnd(value)}
		</span>
	);
}
