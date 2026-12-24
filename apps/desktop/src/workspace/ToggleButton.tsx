// The button that opens and closes a region (docs/design/design-system.md, section 4): a glyph, a tooltip with its key, and
// `aria-pressed`; while it is on it has the well and a bar on its lower edge. The top bar has the sidebar's, the dock's and the agent panel's; the
// inspector's is in each viewer's toolbar (`InspectorToggle`).
import {
	MessageSquare,
	PanelBottom,
	PanelLeft,
	PanelRight,
} from "lucide-react";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";
import { platformKeys } from "@/design-system/components/Menu";
import { formatShortcut } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import type { ToggleRegion } from "./context";
import { isSecondClick } from "./doubleClick";
import { TOGGLE_KEYS } from "./keys";

const toggleInfo = {
	sidebar: { name: "Sidebar", icon: PanelLeft },
	dock: { name: "Dock", icon: PanelBottom },
	inspector: { name: "Inspector", icon: PanelRight },
	agent: { name: "Agent panel", icon: MessageSquare },
} as const;

export type ToggleState = { offered: boolean; pressed: boolean };

export function ToggleButton({
	region,
	state,
	onToggle,
}: {
	region: ToggleRegion;
	state: ToggleState;
	onToggle: (region: ToggleRegion, opener: HTMLElement) => void;
}) {
	const { name, icon: Icon } = toggleInfo[region];
	return (
		<Tooltip
			content={name}
			shortcut={<Kbd>{formatShortcut(TOGGLE_KEYS[region])}</Kbd>}
			side="bottom"
		>
			<button
				type="button"
				aria-label={name}
				aria-pressed={state.pressed}
				aria-keyshortcuts={platformKeys(TOGGLE_KEYS[region])}
				data-toggle={region}
				onClick={(event) => {
					if (!isSecondClick(event)) onToggle(region, event.currentTarget);
				}}
				className={cn(
					"relative inline-flex size-7 shrink-0 items-center justify-center rounded-md",
					// On: the well, a bar on the button's own edge, and `aria-pressed` (section 5, "States every control has").
					state.pressed
						? "bg-ink-3 text-chalk hover:bg-ink-4 after:absolute after:inset-x-1.5 after:bottom-0 after:h-0.5 after:bg-select forced-colors:after:bg-[Highlight]"
						: "text-quiet hover:bg-ink-3 hover:text-chalk",
				)}
			>
				<Icon aria-hidden className="size-4" />
			</button>
		</Tooltip>
	);
}
