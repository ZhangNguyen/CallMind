import type { ComponentProps } from "react";
import { cx } from "../cx";

export type BadgeProps = ComponentProps<"span"> & {
	tone?: "neutral" | "accent" | "success" | "warning" | "danger";
};

const tones = {
	neutral: "bg-neutral-soft text-ink",
	accent: "bg-accent-soft text-accent", // AI stylist marks only
	success: "bg-success-soft text-success-ink",
	warning: "bg-warning-soft text-warning-ink",
	danger: "bg-danger-soft text-danger-ink",
};

export function Badge({ tone = "neutral", className, ...rest }: BadgeProps) {
	return (
		<span
			data-tone={tone}
			className={cx("inline-flex items-center rounded-sm px-2 py-0.5 text-xs font-medium whitespace-nowrap", tones[tone], className)}
			{...rest}
		/>
	);
}
