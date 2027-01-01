// A button that is only a glyph: its name is in its tip.
import type { ReactNode } from "react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";

/** On it is filled and its words are bright. What it switches is seen beside it: a line round it would be louder than that. */
export const SWITCH =
	"text-quiet aria-pressed:bg-fill aria-pressed:text-chalk forced-colors:aria-pressed:outline-1";

export function Tool({
	label,
	shortcut,
	children,
	...props
}: { label: string; shortcut?: string; children: ReactNode } & ButtonProps) {
	return (
		<Tooltip
			content={label}
			shortcut={shortcut && <Kbd>{shortcut}</Kbd>}
			// A button that is its name says it already.
			disabled={children === label && !shortcut}
		>
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label={label}
				aria-keyshortcuts={shortcut}
				// Its tip says no more than its name.
				aria-describedby={undefined}
				{...props}
			>
				{children}
			</Button>
		</Tooltip>
	);
}
