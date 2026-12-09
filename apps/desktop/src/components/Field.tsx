import { CircleExclamationPoint } from "lucide-react";
import { type ReactNode, useId } from "react";
import { cn } from "@/lib/utils";
import { FieldContext } from "./ui/field-context";

export type FieldProps = {
	/** The visible label. */
	label: ReactNode;
	/** A short help line under the control. */
	hint?: ReactNode;
	/** An error message; marks the control invalid and replaces nothing else. */
	error?: ReactNode;
	/** Shown at the right of the label, e.g. a character count or an "Optional" word. */
	aside?: ReactNode;
	/** Use a known id for the control instead of a generated one. */
	id?: string;
	required?: boolean;
	className?: string;
	/** One control: Input, Textarea, NativeSelect, Combobox or FileDrop. It picks up id, hint and error itself. */
	children: ReactNode;
};

/** A label, a control, and an optional hint or error, wired together for screen readers. */
export function Field({
	label,
	hint,
	error,
	aside,
	id,
	required,
	className,
	children,
}: FieldProps) {
	const generated = useId();
	const controlId = id ?? `field-${generated}`;
	const hintId = hint ? `${controlId}-hint` : undefined;
	const errorId = error ? `${controlId}-error` : undefined;
	const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
	return (
		<div
			data-slot="field"
			className={cn("grid min-w-0 content-start gap-1.5", className)}
		>
			<div className="flex min-h-4 items-baseline justify-between gap-3">
				<label htmlFor={controlId} className="text-xs font-medium text-quiet">
					{label}
					{required && (
						<span aria-hidden className="ml-0.5 text-quiet/70">
							*
						</span>
					)}
				</label>
				{aside && <span className="text-2xs text-quiet">{aside}</span>}
			</div>
			<FieldContext.Provider
				value={{ id: controlId, describedBy, invalid: !!error, required }}
			>
				{children}
			</FieldContext.Provider>
			{hint && (
				<p id={hintId} className="text-xs text-quiet">
					{hint}
				</p>
			)}
			{error && (
				<p
					id={errorId}
					role="alert"
					className="flex items-start gap-1.5 text-xs text-chalk"
				>
					<CircleExclamationPoint
						className="mt-px size-3.5 shrink-0 text-danger"
						aria-hidden
					/>
					<span>{error}</span>
				</p>
			)}
		</div>
	);
}
