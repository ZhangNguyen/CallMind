import { useId, type ReactNode } from "react";
import { cx } from "../cx";

export type FieldProps = { label: string; hint?: string; error?: string };

const controlClass =
	"focus-ring min-h-11 w-full rounded-md border bg-paper px-3 text-base text-ink transition-colors " +
	"duration-(--duration-fast) ease-(--ease-out) disabled:cursor-not-allowed disabled:opacity-50";

type ControlProps = { id: string; "aria-describedby"?: string; "aria-invalid"?: true; className: string };

/** Shared label + hint + error wiring for Input and Select. */
export function Field({
	label,
	hint,
	error,
	id,
	describedBy,
	children,
}: FieldProps & { id?: string; describedBy?: string; children: (p: ControlProps) => ReactNode }) {
	const auto = useId();
	const controlId = id ?? auto;
	const hintId = `${controlId}-hint`;
	const errorId = `${controlId}-error`;
	const ids = [describedBy, hint && hintId, error && errorId].filter(Boolean).join(" ");
	return (
		<div className="flex flex-col gap-1.5">
			<label htmlFor={controlId} className="text-sm font-medium text-ink">
				{label}
			</label>
			{children({
				id: controlId,
				"aria-describedby": ids || undefined,
				...(error ? { "aria-invalid": true as const } : {}), // omit when no error so a caller's own aria-invalid survives
				className: cx(controlClass, error ? "border-danger" : "border-line-strong"),
			})}
			{hint && (
				<p id={hintId} className="text-sm text-muted">
					{hint}
				</p>
			)}
			{error && (
				<p id={errorId} className="text-sm font-medium text-danger">
					{error}
				</p>
			)}
		</div>
	);
}
