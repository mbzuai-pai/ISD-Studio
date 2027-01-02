import { Slot } from "@radix-ui/react-slot";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import * as React from "react";
import {
	actedSince,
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
	sideOffset = 4,
	collisionPadding = 8,
	style,
	...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
	return (
		<TooltipPrimitive.Portal>
			<TooltipPrimitive.Content
				data-slot="tooltip-content"
				sideOffset={sideOffset}
				// Not against the window's edge, also where that moves it off its trigger.
				collisionPadding={collisionPadding}
				sticky="always"
				className={cn(
					// It goes at once: while it faded it would still take the Escape that is meant for a sheet.
					"z-50 flex max-w-72 items-center gap-2 floating rounded-md px-2 py-1 text-xs shadow-pop",
					"duration-100 data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0",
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
	/** How far its right end keeps from the window's right edge, in px, where a small control stands at that edge under it. */
	clearRight?: number;
	/** Opens only when this says so of its trigger, as it comes to it: a name that is whole needs no tooltip (`isCut`). */
	when?: (trigger: HTMLElement) => boolean;
	/** The element that shows the tooltip on hover and focus. Must accept a ref. */
	children: React.ReactElement;
	disabled?: boolean;
	// What a menu gives its button passes through, so that the button can have a tooltip and a menu.
} & Omit<
	React.ComponentProps<typeof TooltipPrimitive.Trigger>,
	"content" | "children"
>;

/** Whether the name in a control is cut short. The part that is cut has `data-name`, or is the control itself. */
export const isCut = (trigger: HTMLElement) =>
	[
		trigger,
		...trigger.querySelectorAll<HTMLElement>("[data-name], [data-name] *"),
	]
		.filter((el) => el !== trigger || el.matches("[data-name]"))
		.some((el) => el.scrollWidth > el.clientWidth && el.clientWidth > 0);

/** Shows or hides the tooltip that is open. */
let current: ((open: boolean) => void) | null = null;

/** The pointer has come to rest on a trigger, and does not only cross it: ms. */
const REST = 100;

/**
 * A short label on hover and on focus that a key brought, for icon buttons and truncated values. Never the only label. Focus that
 * a closing menu, dialog or sheet hands back opens none: it would stay, over whatever is there, until focus moved on.
 */
export function Tooltip({
	content,
	shortcut,
	side = "top",
	align = "center",
	clearRight = 8,
	when,
	children,
	disabled,
	onFocus,
	onPointerEnter,
	onPointerDown,
	onPointerMove,
	onPointerLeave,
	...trigger
}: TooltipProps) {
	const [open, show] = React.useState(false);
	/** What has the tooltip: known once the pointer or focus has come to it, and nothing opens it before that. */
	const at = React.useRef<HTMLElement | null>(null);
	const setOpen = React.useCallback(
		(next: boolean) =>
			show(next && (!when || (at.current !== null && when(at.current)))),
		[when],
	);
	const resting = React.useRef<number>(undefined);
	/** Its name has been there since the pointer came, or the pointer has pressed it: it opens once each time the pointer comes. */
	const had = React.useRef(false);
	React.useEffect(() => () => window.clearTimeout(resting.current), []);
	// Any press closes it. Radix does that for a press outside, but not for one that opens a menu: the menu is modal by the
	// time Radix hears of the press, and the tooltip would stay on top of it.
	React.useEffect(() => {
		if (!open) return;
		had.current = true;
		const close = () => setOpen(false);
		current = setOpen;
		window.addEventListener("pointerdown", close, true);
		return () => {
			if (current === setOpen) current = null;
			window.removeEventListener("pointerdown", close, true);
		};
	}, [open, setOpen]);
	React.useEffect(watchNavigationKeys, []);
	if (disabled)
		return (
			<Slot
				onFocus={onFocus}
				onPointerEnter={onPointerEnter}
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerLeave={onPointerLeave}
				{...trigger}
			>
				{children}
			</Slot>
		);
	return (
		<TooltipRoot open={open} onOpenChange={setOpen}>
			<TooltipTrigger
				{...trigger}
				asChild
				onFocus={(event) => {
					onFocus?.(event);
					at.current = event.currentTarget;
					// Radix opens it on any focus, unless the event is marked as dealt with.
					if (!movedByKey()) event.preventDefault();
				}}
				onPointerEnter={(event) => {
					onPointerEnter?.(event);
					at.current = event.currentTarget;
					had.current = open;
					// The way from a trigger to its tooltip can lead over the next trigger, and Radix leaves the tooltip open there
					// for as long as the pointer stays. Where it rests, what is said has to be about what is under it.
					if (event.pointerType === "touch") return;
					const [before, came] = [current, performance.now()];
					resting.current = window.setTimeout(() => {
						if (current === setOpen) return;
						// Nothing was open, and Radix opens this one after its delay. But where one was open as the pointer came, and
						// the pointer's own last step closed it, Radix took that step for the way to the old tooltip: it opens nothing
						// until the pointer moves again. A press or a key that closed it means that none is wanted.
						if (!current && (!before || actedSince(came))) return;
						current?.(false);
						setOpen(true);
					}, REST);
				}}
				onPointerDown={(event) => {
					onPointerDown?.(event);
					had.current = true;
				}}
				onPointerMove={(event) => {
					onPointerMove?.(event);
					// Radix opens it at the first move that it does not take for the way to another tooltip. That may come after the
					// name was there and the person has sent it away: it stays closed until the pointer comes again. What the person
					// types meanwhile sends nothing away, and a name that has not been there yet can still be had.
					if (had.current) event.preventDefault();
				}}
				onPointerLeave={(event) => {
					onPointerLeave?.(event);
					had.current = false;
					window.clearTimeout(resting.current);
				}}
			>
				{children}
			</TooltipTrigger>
			<TooltipContent
				side={side}
				align={align}
				collisionPadding={{ top: 8, right: clearRight, bottom: 8, left: 8 }}
			>
				{/* A name without a blank is as long as it likes. */}
				<span className="min-w-0 [overflow-wrap:anywhere]">{content}</span>
				{shortcut}
			</TooltipContent>
		</TooltipRoot>
	);
}
