// What the sidebar holds (docs/design/design-system.md, section 4): the project's name with its menu, New session and Search at
// its head; the sections, which are what has been registered for it, in the one part that scrolls; Settings and the theme at its
// foot.
import {
	ChevronDown,
	Moon,
	Search,
	Settings,
	SquarePen,
	Sun,
} from "lucide-react";
import { useState } from "react";
import { Tooltip } from "@/components/ui/tooltip";
import { DropdownMenu, type MenuEntry } from "@/design-system/components";
import {
	readThemePreference,
	setThemePreference,
	type ThemePreference,
	useTheme,
} from "@/design-system/theme";
import { isSecondClick } from "./doubleClick";
import { ICON_BUTTON } from "./RegionHeader";
import { SidebarCommand, SidebarSection } from "./SidebarList";
import type { View } from "./views";

export type SidebarProject = { name: string; menu: readonly MenuEntry[] };

export type SidebarProps = {
	project: SidebarProject;
	onNewSession?: () => void;
	onSearch: () => void;
	onSettings?: () => void;
	sections: readonly View[];
	/** What the person has folded or unfolded; a section that is not here is as it starts. */
	folded: Readonly<Record<string, boolean>>;
	onFold: (id: string, folded: boolean) => void;
};

const THEMES: { id: ThemePreference; label: string }[] = [
	{ id: "system", label: "System" },
	{ id: "light", label: "Light" },
	{ id: "dark", label: "Dark" },
];

function ThemeButton() {
	const theme = useTheme();
	const [preference, setPreference] = useState(readThemePreference);
	const Icon = theme === "dark" ? Moon : Sun;
	return (
		<DropdownMenu
			label="Theme"
			side="top"
			align="end"
			onOpenChange={(open) => {
				if (open) setPreference(readThemePreference());
			}}
			entries={THEMES.map(({ id, label }) => ({
				type: "radio",
				id,
				label,
				checked: preference === id,
				onSelect: () => {
					setThemePreference(id);
					setPreference(id);
				},
			}))}
		>
			<Tooltip content="Theme" side="top">
				<button type="button" aria-label="Theme" className={ICON_BUTTON}>
					<Icon aria-hidden className="size-4" />
				</button>
			</Tooltip>
		</DropdownMenu>
	);
}

export function SidebarContent({
	project,
	onNewSession,
	onSearch,
	onSettings,
	sections,
	folded,
	onFold,
}: SidebarProps) {
	return (
		<>
			<div className="frame-text shrink-0 px-(--row-inset) py-0.5">
				<DropdownMenu entries={[...project.menu]} label="Project menu">
					<button
						type="button"
						aria-label={`Project ${project.name}`}
						className="focus-inside mb-1 flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-[15px] font-semibold hover:bg-fill aria-expanded:bg-fill"
					>
						<span className="min-w-0 truncate">{project.name}</span>
						<ChevronDown
							aria-hidden
							className="size-3.5 shrink-0 text-quiet forced-colors:text-[color:CanvasText]"
						/>
					</button>
				</DropdownMenu>
				{onNewSession && (
					<SidebarCommand
						icon={SquarePen}
						label="New session"
						shortcut="Mod+N"
						onClick={onNewSession}
					/>
				)}
				<SidebarCommand
					icon={Search}
					label="Search"
					shortcut="Mod+K"
					aria-haspopup="dialog"
					onClick={(event) => {
						if (!isSecondClick(event)) onSearch();
					}}
				/>
			</div>
			<div
				data-region-body
				// It fades where it goes on, and what is brought into view stands clear of that.
				className="focus-room min-h-0 flex-1 scroll-pt-3 scroll-pb-6 overflow-y-auto px-(--row-inset) pt-1 pb-3 [mask-image:linear-gradient(transparent,black_10px,black_calc(100%-20px),transparent)]"
			>
				{sections.map((section) => (
					<SidebarSection
						key={section.id}
						title={section.title}
						menu={section.menu}
						folded={folded[section.id] ?? section.startsFolded ?? false}
						onFold={(value) => onFold(section.id, value)}
					>
						{section.render()}
					</SidebarSection>
				))}
			</div>
			<div className="frame-text flex shrink-0 items-center gap-0.5 pt-1 pr-3 pb-2 pl-(--row-inset)">
				{onSettings ? (
					<SidebarCommand
						icon={Settings}
						label="Settings"
						shortcut="Mod+,"
						className="w-auto min-w-0 flex-1"
						onClick={onSettings}
					/>
				) : (
					<span className="flex-1" />
				)}
				<ThemeButton />
			</div>
		</>
	);
}
