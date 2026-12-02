import type { ComponentProps } from "react";
import { cx } from "../cx";

export type ButtonProps = ComponentProps<"button"> & {
	variant?: "primary" | "secondary" | "ghost";
	size?: "sm" | "md" | "lg";
	loading?: boolean;
};

const variants = {
	primary: "bg-ink text-paper enabled:hover:bg-ink-hover",
	secondary: "border border-line-strong text-ink enabled:hover:bg-neutral-soft",
	ghost: "text-ink underline decoration-line-strong underline-offset-4 enabled:hover:bg-neutral-soft",
};

// Accent is reserved for the AI stylist, so no variant uses it. sm is 36px: use it only in dense rows. md and lg meet the 44px touch target.
const sizes = {
	sm: "min-h-9 px-3 text-sm",
	md: "min-h-11 px-4 text-base",
	lg: "min-h-12 px-6 text-lg",
};

export function Button({ variant = "primary", size = "md", loading = false, disabled, className, type = "button", children, ...rest }: ButtonProps) {
	return (
		<button
			type={type}
			disabled={disabled || loading}
			aria-busy={loading || undefined}
			className={cx(
				"focus-ring inline-flex cursor-pointer items-center justify-center gap-2 rounded-md font-medium",
				"transition-colors duration-(--duration-fast) ease-(--ease-out)",
				"disabled:cursor-not-allowed disabled:opacity-50",
				variants[variant],
				sizes[size],
				className,
			)}
			{...rest}
		>
			{loading && (
				<svg className="size-4 motion-safe:animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
					<circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" opacity="0.25" />
					<path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
				</svg>
			)}
			{children}
		</button>
	);
}
