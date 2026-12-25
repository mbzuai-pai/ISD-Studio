// The button that opens and closes a region (docs/design/design-system.md, section 4): a glyph, a tooltip with its key, and
// `aria-pressed`; while its region is shown it looks on, as every toggle does. The title row has the sidebar's, the lower panel's
// and the agent panel's; the inspector's is in each viewer's bar (`InspectorToggle`).
import { Info, PanelBottom, PanelLeft, PanelRight } from "lucide-react";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";
import { platformKeys } from "@/design-system/components/Menu";
import { formatShortcut } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import type { ToggleRegion } from "./context";
import { isSecondClick } from "./doubleClick";
import { TOGGLE_KEYS } from "./keys";
import { EDGE_COLUMN } from "./layout";

const toggleInfo = {
	sidebar: { name: "Sidebar", icon: PanelLeft },
	dock: { name: "Terminal, Jobs, History", icon: PanelBottom },
	inspector: { name: "Inspector", icon: Info },
	agent: { name: "Agent panel", icon: PanelRight },
} as const;

/** A press takes no focus: whoever is typing goes on typing, and the space bar does not press the button again. */
export const keepFocus = (event: { preventDefault: () => void }) =>
	event.preventDefault();

export type ToggleState = { offered: boolean; pressed: boolean };

export function ToggleButton({
	region,
	state,
	onToggle,
	side = "bottom",
	size = "size-8",
	className,
}: {
	region: ToggleRegion;
	state: ToggleState;
	onToggle: (region: ToggleRegion) => void;
	/** Where its tooltip opens: a tooltip does not lie on another small control. */
	side?: "top" | "left" | "bottom";
	/** 32 px in the title row, 28 in a viewer's bar. */
	size?: "size-8" | "size-7";
	className?: string;
}) {
	const { name, icon: Icon } = toggleInfo[region];
	return (
		<Tooltip
			content={name}
			shortcut={<Kbd>{formatShortcut(TOGGLE_KEYS[region])}</Kbd>}
			side={side}
			// Under the title row stands the last button of a region's first row, at the window's edge: it ends left of that.
			clearRight={
				side === "bottom" && region !== "sidebar" ? EDGE_COLUMN : undefined
			}
		>
			<button
				type="button"
				aria-label={name}
				aria-pressed={state.pressed}
				aria-keyshortcuts={platformKeys(TOGGLE_KEYS[region])}
				data-toggle={region}
				onMouseDown={keepFocus}
				onClick={(event) => {
					if (!isSecondClick(event)) onToggle(region);
				}}
				className={cn(
					"inline-flex shrink-0 items-center justify-center rounded-md",
					size,
					state.pressed ? "toggle-on" : "toggle-off",
					className,
				)}
			>
				<Icon aria-hidden className="size-4" />
			</button>
		</Tooltip>
	);
}
