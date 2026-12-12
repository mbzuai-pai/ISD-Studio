// The top bar (docs/design/design-system.md, section 4): 40 px, on the ground. The project switcher and the search and
// command field are the host's (piece C builds the field); the shell draws the toggles, the Canvas | Agent switch below
// 868 px, and the one menu button the bar is left with when the window is narrow.
import {
	Menu as MenuIcon,
	MessageSquare,
	PanelBottom,
	PanelLeft,
	PanelRight,
} from "lucide-react";
import type { ReactNode } from "react";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";
import { DropdownMenu, type MenuEntry } from "@/design-system/components";
import { formatShortcut } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import type { ToggleRegion } from "./context";
import type { Main, ShownLayout } from "./layout";

export const TOGGLE_KEYS: Record<ToggleRegion, string> = {
	sidebar: "Mod+B",
	dock: "Mod+J",
	inspector: "Mod+I",
	agent: "Mod+Shift+A",
};

const toggleInfo = {
	sidebar: { name: "Sidebar", icon: PanelLeft },
	dock: { name: "Dock", icon: PanelBottom },
	inspector: { name: "Inspector", icon: PanelRight },
	agent: { name: "Agent panel", icon: MessageSquare },
} as const;

export type ToggleState = { offered: boolean; pressed: boolean };

export type TopBarProps = {
	shown: ShownLayout;
	/** The project switcher; it is told when the bar has room only for an icon. */
	project: (iconOnly: boolean) => ReactNode;
	/** The search and command field; below 868 px it is a button. */
	search?: (asButton: boolean) => ReactNode;
	toggles: Record<ToggleRegion, ToggleState>;
	onToggle: (region: ToggleRegion, opener: HTMLElement) => void;
	main: Main;
	onMain: (main: Main) => void;
	/** What each half of the switch says is waiting there, in words, or nothing: a dot is drawn and the name says it. */
	attention?: { canvas?: string; agent?: string };
	/** The rail folded into a menu button: the sidebar's views, and what else the menu holds. */
	menuEntries: MenuEntry[];
	showMenu: boolean;
};

function Toggle({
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
				aria-keyshortcuts={TOGGLE_KEYS[region].replace("Mod", "Control")}
				data-toggle={region}
				onClick={(event) => onToggle(region, event.currentTarget)}
				className={cn(
					"relative inline-flex size-7 shrink-0 items-center justify-center rounded-md text-quiet hover:bg-ink-3 hover:text-chalk",
					// A toggle that is on has a bar and `aria-pressed`.
					state.pressed &&
						"text-chalk after:absolute after:inset-x-1.5 after:-bottom-[3px] after:h-0.5 after:bg-select forced-colors:after:bg-[Highlight]",
				)}
			>
				<Icon aria-hidden className="size-4" />
			</button>
		</Tooltip>
	);
}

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
			onClick={onPress}
			className={cn(
				"relative inline-flex h-6 items-center gap-1.5 rounded-sm px-2.5 text-sm",
				pressed
					? "bg-ink-4 font-medium text-chalk"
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
	const ordered: ToggleRegion[] = ["sidebar", "dock", "inspector", "agent"];
	return (
		<section
			data-region="topbar"
			data-tauri-drag-region
			aria-label="Top bar"
			className="flex min-w-0 items-center gap-2 border-b border-line bg-ink px-2"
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
							<Toggle
								key={region}
								region={region}
								state={toggles[region]}
								onToggle={onToggle}
							/>
						))}
				{showMenu && (
					<DropdownMenu entries={menuEntries} label="Menu" align="end">
						<button
							type="button"
							aria-label="Menu"
							data-slot="top-menu"
							className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-quiet hover:bg-ink-3 hover:text-chalk"
						>
							<MenuIcon aria-hidden className="size-4" />
						</button>
					</DropdownMenu>
				)}
			</div>
		</section>
	);
}
