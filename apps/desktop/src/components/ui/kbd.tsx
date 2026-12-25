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
				"inline-flex h-5 select-none items-center gap-0.5 font-sans text-xs text-quiet",
				className,
			)}
			{...props}
		>
			{mod && <span>{modKey === "⌘" ? "⌘" : "Ctrl+"}</span>}
			{children}
		</kbd>
	);
}
