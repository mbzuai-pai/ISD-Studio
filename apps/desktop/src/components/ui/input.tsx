import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "@/lib/utils";
import { fieldProps, useFieldControl } from "./field-context";

/** Shared look of text inputs, textareas, selects and the combobox trigger: no fill, and an edge that is seen (3:1), since the edge is all that bounds them. */
export const controlVariants = cva(
	[
		"w-full min-w-0 rounded-md border border-input bg-transparent text-base text-chalk",
		"transition-[border-color] duration-150 ease-out",
		"placeholder:text-quiet placeholder:opacity-100",
		"aria-invalid:border-danger",
		"disabled:cursor-not-allowed disabled:border-line-2 disabled:text-quiet",
	],
	{
		variants: {
			size: { sm: "h-7 px-2 text-sm", md: "h-8 px-2.5" },
			mono: { true: "font-mono text-xs", false: "" },
		},
		defaultVariants: { size: "md", mono: false },
	},
);

export type InputProps = Omit<React.ComponentProps<"input">, "size"> &
	VariantProps<typeof controlVariants>;

/** A single-line text input. Inside a Field it takes the field's id, hint and error automatically. */
export function Input({ className, size, mono, ...props }: InputProps) {
	const field = useFieldControl();
	return (
		<input
			data-slot="input"
			className={cn(controlVariants({ size, mono }), className)}
			{...props}
			{...fieldProps(field, props)}
		/>
	);
}

export type TextareaProps = React.ComponentProps<"textarea"> & {
	mono?: boolean;
};

/** A multi-line text input; `mono` for sequences and structures. */
export function Textarea({ className, mono, ...props }: TextareaProps) {
	const field = useFieldControl();
	return (
		<textarea
			data-slot="textarea"
			className={cn(
				controlVariants({ mono }),
				"min-h-20 resize-y px-2.5 py-2 leading-relaxed",
				className,
			)}
			{...props}
			{...fieldProps(field, props)}
		/>
	);
}
