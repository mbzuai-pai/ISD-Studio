import type * as React from "react";
import { cn } from "@/lib/utils";

/** A placeholder block while content loads. Size it like the content it stands for. */
export function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			data-slot="skeleton"
			aria-hidden
			className={cn("animate-pulse rounded-md bg-ink-3", className)}
			{...props}
		/>
	);
}
