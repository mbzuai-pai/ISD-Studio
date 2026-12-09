import * as TabsPrimitive from "@radix-ui/react-tabs";
import type * as React from "react";
import { cn } from "@/lib/utils";

/** Tabs for switching between views of the same object. Active tab: chalk text over a ramp underline. */
export function Tabs({
	className,
	...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
	return (
		<TabsPrimitive.Root
			data-slot="tabs"
			className={cn("flex flex-col", className)}
			{...props}
		/>
	);
}

export function TabsList({
	className,
	...props
}: React.ComponentProps<typeof TabsPrimitive.List>) {
	return (
		<TabsPrimitive.List
			data-slot="tabs-list"
			className={cn(
				"flex h-9 items-stretch gap-5 border-b border-line",
				className,
			)}
			{...props}
		/>
	);
}

export function TabsTrigger({
	className,
	...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
	return (
		<TabsPrimitive.Trigger
			data-slot="tabs-trigger"
			className={cn(
				"relative -mb-px inline-flex items-center gap-1.5 px-0.5 text-sm font-medium text-quiet outline-none transition-colors duration-150",
				"hover:text-chalk focus-visible:text-chalk focus-visible:ring-2 focus-visible:ring-ring/60 rounded-xs",
				"after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-transparent after:transition-colors",
				"data-[state=active]:text-chalk data-[state=active]:after:bg-primary",
				"disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-4",
				className,
			)}
			{...props}
		/>
	);
}

export function TabsContent({
	className,
	...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
	return (
		<TabsPrimitive.Content
			data-slot="tabs-content"
			className={cn("pt-4 outline-none", className)}
			{...props}
		/>
	);
}
