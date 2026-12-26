import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type * as React from "react";
import { hasGoneOn } from "@/design-system/focus";
import { cn } from "@/lib/utils";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;
export const DialogPortal = DialogPrimitive.Portal;

export function DialogOverlay({
	className,
	...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
	return (
		<DialogPrimitive.Overlay
			data-slot="dialog-overlay"
			className={cn(
				"fixed inset-0 z-50 bg-scrim",
				"data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0",
				className,
			)}
			{...props}
		/>
	);
}

export type DialogContentProps = React.ComponentProps<
	typeof DialogPrimitive.Content
> & {
	/** Show the close button in the top right corner (default true). */
	showClose?: boolean;
};

/** A modal surface: a floating card, 16px radius, placed in the upper third of the window. */
export function DialogContent({
	className,
	children,
	showClose = true,
	onCloseAutoFocus,
	...props
}: DialogContentProps) {
	return (
		<DialogPortal>
			<DialogOverlay />
			<DialogPrimitive.Content
				data-slot="dialog-content"
				aria-modal
				onCloseAutoFocus={(event) => {
					onCloseAutoFocus?.(event);
					if (hasGoneOn()) event.preventDefault();
				}}
				className={cn(
					"fixed left-1/2 top-[16vh] z-50 grid w-[min(440px,calc(100vw-32px))] -translate-x-1/2 gap-4",
					"floating rounded-2xl p-5 shadow-pop outline-none",
					// It fades in and goes at once, and only the scrim fades away: while it faded it would still have focus, and Enter would
					// do what was just dismissed.
					"data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-98 data-[state=open]:slide-in-from-top-1",
					"duration-150",
					className,
				)}
				{...props}
			>
				{children}
				{showClose && (
					<DialogPrimitive.Close
						className="absolute right-3 top-3 grid size-7 place-items-center rounded-md text-quiet transition-colors hover:bg-fill hover:text-chalk"
						aria-label="Close"
					>
						<X className="size-4" />
					</DialogPrimitive.Close>
				)}
			</DialogPrimitive.Content>
		</DialogPortal>
	);
}

export function DialogHeader({
	className,
	...props
}: React.ComponentProps<"div">) {
	return (
		<div
			data-slot="dialog-header"
			className={cn("grid gap-1 pr-8", className)}
			{...props}
		/>
	);
}

export function DialogFooter({
	className,
	...props
}: React.ComponentProps<"div">) {
	return (
		<div
			data-slot="dialog-footer"
			className={cn(
				"flex flex-wrap items-center justify-end gap-2 pt-1",
				className,
			)}
			{...props}
		/>
	);
}

export function DialogTitle({
	className,
	...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
	return (
		<DialogPrimitive.Title
			data-slot="dialog-title"
			className={cn(
				"text-lg font-semibold tracking-[-0.01em] text-chalk",
				className,
			)}
			{...props}
		/>
	);
}

export function DialogDescription({
	className,
	...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
	return (
		<DialogPrimitive.Description
			data-slot="dialog-description"
			className={cn("text-sm text-quiet", className)}
			{...props}
		/>
	);
}
