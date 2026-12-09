import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import type * as React from "react";
import { cn } from "@/lib/utils";

export const TooltipProvider = TooltipPrimitive.Provider;
export const TooltipRoot = TooltipPrimitive.Root;
export const TooltipTrigger = TooltipPrimitive.Trigger;

export function TooltipContent({
	className,
	sideOffset = 6,
	...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
	return (
		<TooltipPrimitive.Portal>
			<TooltipPrimitive.Content
				data-slot="tooltip-content"
				sideOffset={sideOffset}
				className={cn(
					"z-50 flex max-w-72 items-center gap-2 rounded-md border border-line-2 bg-ink-3 px-2 py-1 text-xs text-chalk shadow-popover",
					"duration-100 data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0",
					className,
				)}
				{...props}
			/>
		</TooltipPrimitive.Portal>
	);
}

export type TooltipProps = {
	/** What the tooltip says. */
	content: React.ReactNode;
	/** An optional keyboard shortcut shown at the right, e.g. <Kbd>⌘K</Kbd>. */
	shortcut?: React.ReactNode;
	side?: "top" | "right" | "bottom" | "left";
	align?: "start" | "center" | "end";
	/** The element that shows the tooltip on hover and focus. Must accept a ref. */
	children: React.ReactElement;
	disabled?: boolean;
};

/** A short label on hover and focus, for icon buttons and truncated values. Never the only label. */
export function Tooltip({
	content,
	shortcut,
	side = "top",
	align = "center",
	children,
	disabled,
}: TooltipProps) {
	if (disabled) return children;
	return (
		<TooltipRoot>
			<TooltipTrigger asChild>{children}</TooltipTrigger>
			<TooltipContent side={side} align={align}>
				<span>{content}</span>
				{shortcut}
			</TooltipContent>
		</TooltipRoot>
	);
}
