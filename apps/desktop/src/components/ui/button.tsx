import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { LoaderCircle } from "lucide-react";
import type * as React from "react";
import { cn } from "@/lib/utils";

export const buttonVariants = cva(
	[
		"inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium",
		"outline-none transition-[background-color,border-color,color,box-shadow] duration-150 ease-out",
		"focus-visible:ring-2 focus-visible:ring-ring/60",
		"disabled:cursor-not-allowed disabled:opacity-50 aria-busy:cursor-progress",
		"[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
	],
	{
		variants: {
			variant: {
				/** The single primary action of a view. Uses the ramp: one per view. */
				primary: [
					"bg-primary text-primary-foreground hover:bg-primary-hover active:bg-primary-press",
					"disabled:bg-ink-3 disabled:text-quiet disabled:opacity-100 disabled:shadow-[inset_0_0_0_1px_var(--line)]",
				],
				/** Any other action. */
				secondary:
					"border border-line-2 bg-ink-3 text-chalk hover:bg-ink-4 active:bg-ink-4",
				/** Low-emphasis action, toolbars and icon buttons. */
				ghost: "text-quiet hover:bg-ink-3 hover:text-chalk active:bg-ink-4",
				/** Destructive or stopping action. */
				danger:
					"border border-danger/30 bg-danger/10 text-danger hover:border-danger/50 hover:bg-danger/15",
				/** Inline text action. Chalk, never the ramp. */
				link: "h-auto rounded-xs px-0 font-normal text-chalk underline decoration-line-2 underline-offset-[3px] hover:decoration-chalk",
			},
			size: {
				sm: "h-7 px-2.5 text-xs [&_svg:not([class*='size-'])]:size-3.5",
				md: "h-8 px-3 text-sm",
				lg: "h-9 px-4 text-sm",
				icon: "size-8",
				"icon-sm": "size-7 [&_svg:not([class*='size-'])]:size-3.5",
			},
		},
		compoundVariants: [{ variant: "link", className: "h-auto px-0" }],
		defaultVariants: { variant: "secondary", size: "md" },
	},
);

export type ButtonProps = React.ComponentProps<"button"> &
	VariantProps<typeof buttonVariants> & {
		/** Render the child element (for example a link) with button styles. */
		asChild?: boolean;
		/** Show a spinner, disable the button and set aria-busy. */
		loading?: boolean;
	};

export function Button({
	className,
	variant,
	size,
	asChild = false,
	loading = false,
	disabled,
	children,
	type,
	...props
}: ButtonProps) {
	const classes = cn(buttonVariants({ variant, size }), className);
	if (asChild)
		return (
			<Slot data-slot="button" className={classes} {...props}>
				{children}
			</Slot>
		);
	return (
		<button
			data-slot="button"
			data-variant={variant ?? "secondary"}
			type={type ?? "button"}
			className={classes}
			disabled={disabled || loading}
			aria-busy={loading || undefined}
			{...props}
		>
			{loading && <LoaderCircle className="animate-spin" aria-hidden />}
			{children}
		</button>
	);
}
