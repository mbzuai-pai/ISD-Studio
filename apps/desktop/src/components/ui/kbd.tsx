import type * as React from "react";
import { cn, modKey } from "@/lib/utils";

/** A key or shortcut, e.g. <Kbd>⌘K</Kbd>. Use <Kbd mod>K</Kbd> for ⌘ on macOS and Ctrl elsewhere. */
export function Kbd({
	className,
	mod = false,
	children,
	...props
}: React.ComponentProps<"kbd"> & { mod?: boolean }) {
	return (
		<kbd
			data-slot="kbd"
			className={cn(
				"inline-flex h-5 min-w-5 select-none items-center justify-center gap-0.5 rounded-xs border border-line bg-ink-3 px-1 font-sans text-2xs font-medium text-quiet",
				className,
			)}
			{...props}
		>
			{mod && <span>{modKey === "⌘" ? "⌘" : "Ctrl+"}</span>}
			{children}
		</kbd>
	);
}
