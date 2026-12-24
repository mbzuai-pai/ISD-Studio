// The top bar (docs/design/design-system.md, section 4): 40 px, on the ground. The project switcher and the search and
// command field are the host's (piece C builds the field); the shell draws the toggles, the Canvas | Agent switch below
// 868 px, and the one menu button the bar is left with when the window is narrow.
import { Menu as MenuIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Tooltip } from "@/components/ui/tooltip";
import { DropdownMenu, type MenuEntry } from "@/design-system/components";
import { cn } from "@/lib/utils";
import type { ToggleRegion } from "./context";
import { EDGE_COLUMN, type Main, type ShownLayout } from "./layout";
import { keepFocus, ToggleButton, type ToggleState } from "./ToggleButton";

export type TopBarProps = {
	shown: ShownLayout;
	/** The project switcher; it is told when the bar has room only for an icon. */
	project: (iconOnly: boolean) => ReactNode;
	/** The search and command field; below 868 px it is a button. */
	search?: (asButton: boolean) => ReactNode;
	toggles: Record<ToggleRegion, ToggleState>;
	onToggle: (region: ToggleRegion) => void;
	main: Main;
	onMain: (main: Main) => void;
	/** What each half of the switch says is waiting there, in words, or nothing: a dot is drawn and the name says it. */
	attention?: { canvas?: string; agent?: string };
	/** The rail folded into a menu button: all that is on the rail, and what else the menu holds. */
	menuEntries: MenuEntry[];
	showMenu: boolean;
};

function SwitchPart({
	label,
	pressed,
	attention,
	onPress,
}: {
	label: string;
	pressed: boolean;
	attention?: string;
	onPress: () => void;
}) {
	return (
		<button
			type="button"
			aria-pressed={pressed}
			// The dot is a picture; the name says what it stands for.
			aria-label={attention ? `${label}, ${attention}` : undefined}
			onMouseDown={keepFocus}
			onClick={onPress}
			className={cn(
				"relative inline-flex h-6 items-center gap-1.5 rounded-sm px-2.5 text-sm",
				pressed
					? "bg-ink-4 font-medium text-chalk after:absolute after:inset-x-2.5 after:bottom-0 after:h-0.5 after:bg-select forced-colors:after:bg-[Highlight]"
					: "text-quiet hover:text-chalk",
			)}
		>
			{label}
			{attention && (
				<span
					aria-hidden
					data-slot="attention-dot"
					className="size-1.5 rounded-full bg-chalk forced-colors:bg-[CanvasText]"
				/>
			)}
		</button>
	);
}

export function TopBar({
	shown,
	project,
	search,
	toggles,
	onToggle,
	main,
	onMain,
	attention,
	menuEntries,
	showMenu,
}: TopBarProps) {
	const { topbar } = shown;
	const compact = topbar.tier === "compact";
	// In the narrow layouts the agent panel is the switch's second half, not a toggle.
	// The inspector's toggle is not here: it is in each viewer's toolbar.
	const ordered: ToggleRegion[] = ["sidebar", "dock", "agent"];
	return (
		<section
			data-region="topbar"
			data-tauri-drag-region
			aria-label="Top bar"
			className="focus-inside frame-text flex min-w-0 items-center gap-2 border-b border-line bg-ink px-(--region-inset)"
			style={{ height: topbar.height }}
		>
			<div className="flex min-w-0 shrink-0 items-center">
				{project(topbar.projectAsIcon)}
			</div>
			{topbar.switch ? (
				<fieldset
					data-slot="main-switch"
					className="mx-auto flex min-w-0 shrink-0 items-center gap-0.5 rounded-md border-0 bg-ink-3 p-0.5"
				>
					<legend className="sr-only">Canvas or agent</legend>
					<SwitchPart
						label="Canvas"
						pressed={main === "canvas"}
						attention={attention?.canvas}
						onPress={() => onMain("canvas")}
					/>
					<SwitchPart
						label="Agent"
						pressed={main === "agent"}
						attention={attention?.agent}
						onPress={() => onMain("agent")}
					/>
				</fieldset>
			) : (
				<div className="mx-auto flex min-w-0 max-w-xl flex-1 justify-center">
					{search?.(false)}
				</div>
			)}
			<div className="ml-auto flex shrink-0 items-center gap-1">
				{topbar.switch && !compact && search?.(true)}
				{!compact &&
					ordered
						.filter(
							(region) =>
								toggles[region].offered &&
								!(region === "agent" && topbar.switch),
						)
						.map((region) => (
							<ToggleButton
								key={region}
								region={region}
								state={toggles[region]}
								onToggle={onToggle}
							/>
						))}
				{showMenu && (
					<DropdownMenu entries={menuEntries} label="Menu" align="end">
						<Tooltip content="Menu" side="bottom" clearRight={EDGE_COLUMN}>
							<button
								type="button"
								aria-label="Menu"
								data-slot="top-menu"
								className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-quiet hover:bg-ink-3 hover:text-chalk"
							>
								<MenuIcon aria-hidden className="size-4" />
							</button>
						</Tooltip>
					</DropdownMenu>
				)}
			</div>
		</section>
	);
}
