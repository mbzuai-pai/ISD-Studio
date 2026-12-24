import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import * as React from "react";
import {
	movedByKey,
	watchNavigationKeys,
} from "@/design-system/navigation-key";
import { cn } from "@/lib/utils";

export const TooltipProvider = TooltipPrimitive.Provider;
export const TooltipRoot = TooltipPrimitive.Root;
export const TooltipTrigger = TooltipPrimitive.Trigger;

/**
 * A tooltip never takes a press (docs/design/design-system.md, section 8). It may lie on a control, and the pointer reaches
 * that control only through it, so the pointer goes through: a press, a drag or a scroll is the business of what is under it.
 * It still stays while the pointer is over it (WCAG 1.4.13): what keeps it open is the area between its trigger and itself,
 * which Radix watches by position. The rule for the element Radix wraps it in is in styles/index.css. So a tooltip holds words
 * and never a control; what holds a control is a peek.
 */
export function TooltipContent({
	className,
	sideOffset = 6,
	style,
	...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
	return (
		<TooltipPrimitive.Portal>
			<TooltipPrimitive.Content
				data-slot="tooltip-content"
				sideOffset={sideOffset}
				// Not against the window's edge.
				collisionPadding={8}
				className={cn(
					"z-50 flex max-w-72 items-center gap-2 rounded-md border border-line-2 bg-ink-3 px-2 py-1 text-xs text-chalk shadow-popover",
					"duration-100 data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0",
					className,
				)}
				// As a style and not as a class: in a modal dialog Radix writes "auto" here for whatever opens from it.
				style={{ pointerEvents: "none", ...style }}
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

/**
 * A short label on hover and on focus that a key brought, for icon buttons and truncated values. Never the only label. Focus that
 * a closing menu, dialog or sheet hands back opens none: it would stay, over whatever is there, until focus moved on.
 */
export function Tooltip({
	content,
	shortcut,
	side = "top",
	align = "center",
	children,
	disabled,
}: TooltipProps) {
	const [open, setOpen] = React.useState(false);
	// Any press closes it. Radix does that for a press outside, but not for one that opens a menu: the menu is modal by the
	// time Radix hears of the press, and the tooltip would stay on top of it.
	React.useEffect(() => {
		if (!open) return;
		const close = () => setOpen(false);
		window.addEventListener("pointerdown", close, true);
		return () => window.removeEventListener("pointerdown", close, true);
	}, [open]);
	React.useEffect(watchNavigationKeys, []);
	if (disabled) return children;
	return (
		<TooltipRoot open={open} onOpenChange={setOpen}>
			<TooltipTrigger
				asChild
				onFocus={(event) => {
					// Radix opens it on any focus, unless the event is marked as dealt with.
					if (!movedByKey()) event.preventDefault();
				}}
			>
				{children}
			</TooltipTrigger>
			<TooltipContent side={side} align={align}>
				<span>{content}</span>
				{shortcut}
			</TooltipContent>
		</TooltipRoot>
	);
}
