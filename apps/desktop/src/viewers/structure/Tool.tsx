// A button that is only a glyph: its name is in its tip.
import type { ReactNode } from "react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";

/**
 * On it is filled and its words are bright. What it switches is seen beside it: a line round it would be louder than that. Under the
 * pointer one that is off is not filled, or it would look like one that is on.
 */
export const SWITCH =
	"text-quiet aria-pressed:bg-fill-hover aria-pressed:text-chalk not-aria-pressed:hover:bg-transparent not-aria-pressed:hover:text-chalk forced-colors:aria-pressed:outline-1";

const never = () => false;

export function Tool({
	label,
	shortcut,
	isTold = false,
	children,
	...props
}: {
	label: string;
	shortcut?: string;
	/** What stands in it says enough: it has no tip. */
	isTold?: boolean;
	children: ReactNode;
} & ButtonProps) {
	return (
		<Tooltip
			content={label}
			shortcut={shortcut && <Kbd>{shortcut}</Kbd>}
			// A button that is its name says it already.
			disabled={children === label && !shortcut}
			// It stays the same button when that changes, or whoever is on it would be nowhere.
			when={isTold ? never : undefined}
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
