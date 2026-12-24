// The rail (docs/design/design-system.md, section 4): 48 px, on the ground. It switches the sidebar's view, and holds
// Settings at its foot. Below 720 px it folds into a menu button in the top bar, which offers all that is on it.
import type { LucideIcon } from "lucide-react";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";
import { platformKeys } from "@/design-system/components/Menu";
import { formatShortcut } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import { isSecondClick } from "./doubleClick";
import { VIEW_KEYS } from "./keys";
import { keepFocus } from "./ToggleButton";
import type { View } from "./views";

/** A button at the rail's foot, and an item of the menu that the rail folds into. */
export type RailAction = {
	id: string;
	label: string;
	icon: LucideIcon;
	/** In the document's notation (`Mod+,`). */
	shortcut?: string;
	onSelect: () => void;
};

const button =
	"relative inline-flex size-8 items-center justify-center rounded-md";
const off = "text-quiet hover:bg-ink-3 hover:text-chalk";

/** Its name, with the key where there is one. It opens over the sidebar's wide rows. */
function Named({
	name,
	shortcut,
	children,
}: {
	name: string;
	shortcut?: string;
	children: React.ReactElement;
}) {
	return (
		<Tooltip
			content={name}
			shortcut={shortcut && <Kbd>{formatShortcut(shortcut)}</Kbd>}
			side="right"
		>
			{children}
		</Tooltip>
	);
}

const keyOf = (shortcut?: string) =>
	shortcut ? platformKeys(shortcut) : undefined;

export function Rail({
	views,
	current,
	open,
	onPick,
	foot,
}: {
	views: readonly View[];
	/** The view the sidebar shows (or would show). */
	current: string | null;
	/** Whether the sidebar, or its sheet, is open on it. */
	open: boolean;
	onPick: (view: View) => void;
	/** Settings, at the foot. */
	foot: readonly RailAction[];
}) {
	// F6 lands on the view the sidebar shows (or would show), else the first.
	const landing = views.find((view) => view.id === current) ?? views[0];
	return (
		<nav
			aria-label="Sidebar views"
			data-region="rail"
			className="focus-inside frame-text flex w-12 shrink-0 flex-col items-center gap-1 border-r border-line bg-ink py-2"
		>
			{views.map((view) => {
				const Icon = view.icon;
				const pressed = open && view.id === current;
				return (
					<Named key={view.id} name={view.title} shortcut={VIEW_KEYS[view.id]}>
						<button
							type="button"
							aria-label={view.title}
							aria-pressed={pressed}
							aria-keyshortcuts={keyOf(VIEW_KEYS[view.id])}
							data-rail-view={view.id}
							data-initial-focus={view.id === landing?.id || undefined}
							onMouseDown={keepFocus}
							onClick={(event) => {
								if (!isSecondClick(event)) onPick(view);
							}}
							className={cn(
								button,
								// On, as every toggle: the well, and a bar on the button's own edge, here the one that faces the window's.
								pressed
									? "bg-ink-3 text-chalk hover:bg-ink-4 before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:bg-select forced-colors:before:bg-[Highlight]"
									: off,
							)}
						>
							{Icon && <Icon aria-hidden className="size-4" />}
						</button>
					</Named>
				);
			})}
			<div className="mt-auto flex flex-col items-center gap-1">
				{foot.map((action) => (
					<Named key={action.id} name={action.label} shortcut={action.shortcut}>
						<button
							type="button"
							aria-label={action.label}
							aria-keyshortcuts={keyOf(action.shortcut)}
							data-rail-action={action.id}
							onClick={(event) => {
								if (!isSecondClick(event)) action.onSelect();
							}}
							className={cn(button, off)}
						>
							<action.icon aria-hidden className="size-4" />
						</button>
					</Named>
				))}
			</div>
		</nav>
	);
}
