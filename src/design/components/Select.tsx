import type { ComponentProps } from "react";
import { cx } from "../cx";
import { Field, type FieldProps } from "./Field";

export type SelectProps = Omit<ComponentProps<"select">, "children"> &
	FieldProps & { options: { value: string; label: string }[] };

export function Select({ label, hint, error, id, options, className, "aria-describedby": describedBy, ...rest }: SelectProps) {
	return (
		<Field label={label} hint={hint} error={error} id={id} describedBy={describedBy}>
			{(p) => (
				<div className="relative">
					<select {...rest} {...p} className={cx(p.className, "appearance-none pr-10", className)}>
						{options.map((o) => (
							<option key={o.value} value={o.value}>
								{o.label}
							</option>
						))}
					</select>
					<svg
						className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted"
						viewBox="0 0 16 16"
						fill="none"
						aria-hidden="true"
					>
						<path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
					</svg>
				</div>
			)}
		</Field>
	);
}
