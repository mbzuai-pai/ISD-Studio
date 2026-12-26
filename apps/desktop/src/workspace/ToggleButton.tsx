// The button that opens and closes a region (docs/design/design-system.md, section 4): a glyph, a tooltip with its key, and
// `aria-pressed`; while its region is shown its glyph is filled, as in every toggle that has no word (section 5.1). The title
// row has the sidebar's, the lower panel's and the agent panel's; the inspector's is in each viewer's bar (`InspectorToggle`).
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

/** Each toggle's glyph, and the same with its pane filled (or the disc behind the "i", with the letter cut out of it). */
const toggleInfo = {
	sidebar: {
		name: "Sidebar",
		icon: PanelLeft,
		filled: "M9 3v18H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z",
	},
	dock: {
		name: "Terminal, Jobs, History",
		icon: PanelBottom,
		filled: "M3 15h18v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
	},
	inspector: {
		name: "Inspector",
		icon: Info,
		filled:
			"M12 1a11 11 0 1 0 0 22a11 11 0 1 0 0-22zM12 6.6a1.4 1.4 0 1 1 0 2.8a1.4 1.4 0 1 1 0-2.8zM12 11a1.1 1.1 0 0 1 1.1 1.1v3.8a1.1 1.1 0 0 1-2.2 0v-3.8a1.1 1.1 0 0 1 1.1-1.1z",
	},
	agent: {
		name: "Agent panel",
		icon: PanelRight,
		filled: "M15 3v18h4a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2z",
	},
} as const;

function ToggleGlyph({ region, on }: { region: ToggleRegion; on: boolean }) {
	const { icon: Icon, filled } = toggleInfo[region];
	const fill = (
		<path
			data-slot="filled"
			d={filled}
			fill="currentColor"
			fillRule="evenodd"
			stroke="none"
		/>
	);
	if (on && region === "inspector")
		return (
			<svg aria-hidden="true" viewBox="0 0 24 24" className="size-4">
				{fill}
			</svg>
		);
	return (
		<Icon aria-hidden className="size-4">
			{on && fill}
		</Icon>
	);
}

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
	const { name } = toggleInfo[region];
	return (
		<Tooltip
			content={name}
			shortcut={<Kbd>{formatShortcut(TOGGLE_KEYS[region])}</Kbd>}
			side={side}
			// The sidebar's ends with its button: below 868 px the first tab's close button is not far to the right of it, and
			// "Ctrl+B" is wider than "⌘B".
			align={region === "sidebar" ? "end" : undefined}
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
					state.pressed ? "glyph-on" : "toggle-off",
					className,
				)}
			>
				<ToggleGlyph region={region} on={state.pressed} />
			</button>
		</Tooltip>
	);
}
