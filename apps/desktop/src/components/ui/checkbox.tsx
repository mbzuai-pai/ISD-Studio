import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import { Check, Minus } from "lucide-react";
import type * as React from "react";
import { useId } from "react";
import { cn } from "@/lib/utils";

export type CheckboxProps = React.ComponentProps<
	typeof CheckboxPrimitive.Root
> & {
	/** Optional inline label, rendered to the right of the box. */
	label?: React.ReactNode;
};

/** A checkbox (Radix). Checked uses the ramp, as a selection state. */
export function Checkbox({ className, label, id, ...props }: CheckboxProps) {
	const generated = useId();
	const boxId = id ?? (label ? `checkbox-${generated}` : undefined);
	const box = (
		<CheckboxPrimitive.Root
			data-slot="checkbox"
			id={boxId}
			className={cn(
				"peer inline-grid size-4 shrink-0 place-items-center rounded-xs border border-line-2 bg-ink text-primary-foreground outline-none",
				"transition-[background-color,border-color,box-shadow] duration-150 hover:bg-ink-3",
				"focus-visible:ring-2 focus-visible:ring-ring/60",
				"data-[state=checked]:border-primary data-[state=checked]:bg-primary",
				"data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary",
				"disabled:cursor-not-allowed disabled:opacity-50",
				className,
			)}
			{...props}
		>
			<CheckboxPrimitive.Indicator className="grid place-items-center">
				{props.checked === "indeterminate" ? (
					<Minus className="size-3" strokeWidth={3} />
				) : (
					<Check className="size-3" strokeWidth={3} />
				)}
			</CheckboxPrimitive.Indicator>
		</CheckboxPrimitive.Root>
	);
	if (!label) return box;
	return (
		<span className="inline-flex items-center gap-2 has-disabled:opacity-60">
			{box}
			<label
				htmlFor={boxId}
				className="cursor-pointer select-none text-sm text-chalk peer-disabled:cursor-not-allowed"
			>
				{label}
			</label>
		</span>
	);
}
