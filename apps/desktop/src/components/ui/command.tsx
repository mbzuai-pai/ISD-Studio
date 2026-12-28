import { Command as CommandPrimitive } from "cmdk";
import { Search } from "lucide-react";
import type * as React from "react";
import { cn } from "@/lib/utils";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "./dialog";

/** A searchable list (cmdk). Used by Combobox, the project switcher and the command palette. */
export function Command({
	className,
	...props
}: React.ComponentProps<typeof CommandPrimitive>) {
	return (
		<CommandPrimitive
			data-slot="command"
			className={cn(
				"flex h-full w-full flex-col overflow-hidden text-chalk",
				className,
			)}
			{...props}
		/>
	);
}

export function CommandDialog({
	title,
	description,
	children,
	className,
	commandProps,
	onCloseAutoFocus,
	...props
}: React.ComponentProps<typeof Dialog> & {
	title: string;
	description?: string;
	className?: string;
	commandProps?: React.ComponentProps<typeof CommandPrimitive>;
	/** Where focus goes when it closes, for whoever opens it without a trigger. */
	onCloseAutoFocus?: (event: Event) => void;
}) {
	return (
		<Dialog {...props}>
			<DialogContent
				showClose={false}
				onCloseAutoFocus={onCloseAutoFocus}
				className={cn(
					"top-[14vh] w-[min(600px,calc(100vw-32px))] gap-0 overflow-hidden p-0",
					className,
				)}
				{...(description ? {} : { "aria-describedby": undefined })}
			>
				<DialogTitle className="sr-only">{title}</DialogTitle>
				{description && (
					<DialogDescription className="sr-only">
						{description}
					</DialogDescription>
				)}
				<Command {...commandProps}>{children}</Command>
			</DialogContent>
		</Dialog>
	);
}

export function CommandInput({
	className,
	wrapperClassName,
	...props
}: React.ComponentProps<typeof CommandPrimitive.Input> & {
	wrapperClassName?: string;
}) {
	return (
		<div
			data-slot="command-input-wrapper"
			className={cn(
				"flex h-11 items-center gap-2.5 border-b border-line px-3.5",
				wrapperClassName,
			)}
		>
			<Search className="size-4 shrink-0 text-quiet" aria-hidden />
			<CommandPrimitive.Input
				data-slot="command-input"
				className={cn(
					"h-full w-full bg-transparent text-base text-chalk outline-none placeholder:text-quiet disabled:cursor-not-allowed disabled:opacity-50",
					className,
				)}
				{...props}
			/>
		</div>
	);
}

export function CommandList({
	className,
	...props
}: React.ComponentProps<typeof CommandPrimitive.List>) {
	return (
		<CommandPrimitive.List
			data-slot="command-list"
			className={cn(
				"max-h-80 scroll-py-1 overflow-y-auto overflow-x-hidden p-1",
				className,
			)}
			{...props}
		/>
	);
}

export function CommandEmpty({
	className,
	...props
}: React.ComponentProps<typeof CommandPrimitive.Empty>) {
	return (
		<CommandPrimitive.Empty
			data-slot="command-empty"
			className={cn("px-3 py-6 text-center text-sm text-quiet", className)}
			{...props}
		/>
	);
}

export function CommandGroup({
	className,
	...props
}: React.ComponentProps<typeof CommandPrimitive.Group>) {
	return (
		<CommandPrimitive.Group
			data-slot="command-group"
			className={cn(
				"overflow-hidden p-1 text-chalk",
				"[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-1.5",
				"[&_[cmdk-group-heading]]:text-sm [&_[cmdk-group-heading]]:text-quiet",
				className,
			)}
			{...props}
		/>
	);
}

export function CommandSeparator({
	className,
	...props
}: React.ComponentProps<typeof CommandPrimitive.Separator>) {
	return (
		<CommandPrimitive.Separator
			data-slot="command-separator"
			className={cn("-mx-1 my-1 h-px bg-line", className)}
			{...props}
		/>
	);
}

export function CommandItem({
	className,
	...props
}: React.ComponentProps<typeof CommandPrimitive.Item>) {
	return (
		<CommandPrimitive.Item
			data-slot="command-item"
			className={cn(
				"relative flex min-h-8 cursor-pointer select-none items-center gap-2.5 rounded-md px-2 py-1 text-base text-chalk",
				"data-[selected=true]:bg-select-wash forced-colors:data-[selected=true]:outline data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50",
				"[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-quiet forced-colors:[&_svg:not([class*='text-'])]:text-inherit",
				className,
			)}
			{...props}
		/>
	);
}

export function CommandShortcut({
	className,
	...props
}: React.ComponentProps<"span">) {
	return (
		<span
			data-slot="command-shortcut"
			className={cn(
				"ml-auto flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-quiet",
				className,
			)}
			{...props}
		/>
	);
}
