import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "@/lib/utils";

export const badgeVariants = cva(
	"inline-flex h-5 max-w-full shrink-0 items-center gap-1 whitespace-nowrap rounded-sm px-1.5 text-xs font-medium [&_svg]:size-3 [&_svg]:shrink-0",
	{
		variants: {
			variant: {
				/** Metadata: a split, a kind, a count. */
				neutral: "border border-line bg-ink-3 text-quiet",
				/** Metadata that should read as a value. */
				outline: "border border-line-2 text-chalk",
				/** Selection and active state ("Active", "Current"). Neutral, as every selection is. */
				brand: "border border-line-2 bg-select-wash text-chalk",
				success: "border border-success/25 bg-success/10 text-success",
				warning: "border border-warning/25 bg-warning/10 text-warning",
				danger: "border border-danger/25 bg-danger-wash text-danger",
			},
			mono: { true: "font-mono font-normal tracking-normal", false: "" },
		},
		defaultVariants: { variant: "neutral", mono: false },
	},
);

export type BadgeProps = React.ComponentProps<"span"> &
	VariantProps<typeof badgeVariants>;

/** A small label for metadata. Status colours always come with an icon or a word. */
export function Badge({ className, variant, mono, ...props }: BadgeProps) {
	return (
		<span
			data-slot="badge"
			className={cn(badgeVariants({ variant, mono }), className)}
			{...props}
		/>
	);
}
