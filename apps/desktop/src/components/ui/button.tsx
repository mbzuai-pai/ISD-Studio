import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { LoaderCircle } from "lucide-react";
import type * as React from "react";
import { cn } from "@/lib/utils";

export const buttonVariants = cva(
	[
		"inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium",
		"transition-[background-color,color,box-shadow] duration-150 ease-out",
		// Unavailable: quieter words and no answer to the pointer. A button with a reason stays focusable (`aria-disabled`).
		"disabled:cursor-not-allowed disabled:text-quiet aria-disabled:cursor-not-allowed aria-disabled:text-quiet aria-busy:cursor-progress",
		"forced-colors:border forced-colors:border-[ButtonBorder] forced-colors:disabled:border-[GrayText] forced-colors:disabled:text-[GrayText] forced-colors:aria-disabled:border-[GrayText] forced-colors:aria-disabled:text-[GrayText]",
		"[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
	],
	{
		variants: {
			variant: {
				/** The single primary action of a view: the words' colour as a fill, never the ramp. One per view. */
				primary: [
					"bg-primary text-primary-foreground hover:bg-primary-hover active:bg-primary-press",
					"disabled:bg-fill aria-disabled:bg-fill",
				],
				/** Any other action: a light fill and no border. */
				secondary:
					"bg-fill text-chalk hover:bg-fill-hover active:bg-fill-hover disabled:bg-fill aria-disabled:bg-fill",
				/** Low-emphasis action, toolbars and icon buttons: no fill until it is hovered. */
				ghost:
					"text-quiet hover:bg-fill hover:text-chalk active:bg-fill-hover disabled:bg-transparent disabled:opacity-50 aria-disabled:bg-transparent aria-disabled:opacity-50",
				/** What cannot be undone: a ring and words in the danger tone, on the surface. Never on a pressed well (4.4:1). */
				danger:
					"text-danger shadow-[inset_0_0_0_1px_var(--danger)] hover:bg-select-wash active:bg-select-wash disabled:bg-transparent disabled:shadow-[inset_0_0_0_1px_var(--line-2)] aria-disabled:bg-transparent aria-disabled:shadow-[inset_0_0_0_1px_var(--line-2)]",
				/** Inline text action. Chalk, never the ramp. */
				link: "h-auto rounded-xs px-0 font-normal text-chalk underline decoration-outline underline-offset-[3px] hover:decoration-chalk forced-colors:border-0",
			},
			size: {
				sm: "h-7 px-2.5 text-sm [&_svg:not([class*='size-'])]:size-3.5",
				md: "h-8 px-3 text-base",
				lg: "h-9 px-4 text-base",
				icon: "size-8",
				"icon-sm": "size-7 [&_svg:not([class*='size-'])]:size-3.5",
			},
		},
		compoundVariants: [{ variant: "link", className: "h-auto px-0" }],
		defaultVariants: { variant: "secondary", size: "md" },
	},
);

/** The look of a button whose height is a minimum, so that a person's own text spacing can make it taller. */
export const growingButton = (
	props: VariantProps<typeof buttonVariants> = {},
) =>
	cn(
		buttonVariants(props),
		props?.size === "sm"
			? "h-auto min-h-(--control-min-height-sm)"
			: "h-auto min-h-(--control-min-height)",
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
