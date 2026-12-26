import * as PopoverPrimitive from "@radix-ui/react-popover";
import type * as React from "react";
import { cn } from "@/lib/utils";

export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverAnchor = PopoverPrimitive.Anchor;
export const PopoverClose = PopoverPrimitive.Close;

/** A floating surface for menus, pickers and confirmations. */
export function PopoverContent({
	className,
	align = "start",
	sideOffset = 6,
	...props
}: React.ComponentProps<typeof PopoverPrimitive.Content>) {
	return (
		<PopoverPrimitive.Portal>
			<PopoverPrimitive.Content
				data-slot="popover-content"
				align={align}
				sideOffset={sideOffset}
				className={cn(
					"z-50 min-w-48 floating rounded-lg p-1 shadow-pop outline-none",
					"origin-(--radix-popover-content-transform-origin) duration-150",
					// It fades in and goes at once: while it faded it would still have focus, and Enter would choose what was just dismissed.
					"data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-97",
					"data-[side=bottom]:slide-in-from-top-1 data-[side=top]:slide-in-from-bottom-1",
					className,
				)}
				{...props}
			/>
		</PopoverPrimitive.Portal>
	);
}
