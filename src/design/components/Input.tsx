import type { ComponentProps } from "react";
import { cx } from "../cx";
import { Field, type FieldProps } from "./Field";

export type InputProps = Omit<ComponentProps<"input">, "children"> & FieldProps;

export function Input({ label, hint, error, id, className, "aria-describedby": describedBy, ...rest }: InputProps) {
	return (
		<Field label={label} hint={hint} error={error} id={id} describedBy={describedBy}>
			{(p) => <input {...rest} {...p} className={cx(p.className, className)} />}
		</Field>
	);
}
