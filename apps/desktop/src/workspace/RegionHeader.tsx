// The header of a region: its title (or, for the dock, its tabs), its one menu, and a close button where the region has one:
// a sheet and the inspector. The menu holds what the hosted view adds to it, and then a "Resize" group of three commands, Minimum,
// Default and Maximum, each with its size, for people who do not drag (docs/design/design-system.md, section 4). They are
// commands and not a choice that stays marked: the one that is the size now is unavailable and says so.
import { Ellipsis, X } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { DropdownMenu, type MenuEntry } from "@/design-system/components";
import { cn } from "@/lib/utils";
import { type Sizable, sizeOf } from "./layout";
import { keepFocus } from "./ToggleButton";
import type { View } from "./views";

export type RegionHeaderProps = {
	/** The region, as the person reads it: "Sidebar", "Inspector", "Dock", "Agent panel". */
	name: string;
	region: Sizable;
	/** The views of the region: the dock shows them as tabs, the others show the current one's title. */
	views: readonly View[];
	current: string | null;
	onView?: (id: string) => void;
	/** The size now stored and the column's height, for the entries that say what each choice gives. */
	shown: number;
	column: number;
	limitsMax: number;
	/** Whether the region can be resized now: it is docked, not a sheet. */
	resizable: boolean;
	onResize: (size: number) => void;
	/** What the current view adds to the region's menu. They come first; the Resize group follows. There is never a second menu. */
	viewEntries?: readonly MenuEntry[];
	/** A close button, for a sheet and for the inspector. */
	onClose?: () => void;
	className?: string;
};

export function RegionHeader({
	name,
	region,
	views,
	current,
	onView,
	shown,
	column,
	limitsMax,
	resizable,
	onResize,
	viewEntries = [],
	onClose,
	className,
}: RegionHeaderProps) {
	// The minimum and the default are the region's own; the maximum is what this window lets it reach.
	const size = (which: "min" | "default" | "max") =>
		which === "max" ? limitsMax : sizeOf(region, which, column);
	const resize: MenuEntry[] = resizable
		? [
				{ type: "heading", id: "resize", label: "Resize" },
				...(["min", "default", "max"] as const).map((which): MenuEntry => {
					const px = size(which);
					return {
						id: which,
						label: { min: "Minimum", default: "Default", max: "Maximum" }[
							which
						],
						trailing: <span className="text-quiet">{px} px</span>,
						// A size is a number and not a mode: the one the region has now is not offered again, and says why.
						unavailable:
							Math.round(shown) === px ? "Already this size" : undefined,
						onSelect: () => onResize(px),
					};
				}),
			]
		: [];
	const entries: MenuEntry[] = [
		...viewEntries,
		...(viewEntries.length > 0 && resize.length > 0
			? [{ type: "separator", id: "sep-resize" } as MenuEntry]
			: []),
		...resize,
	];
	const tabs = region === "dock" && views.length > 1;
	return (
		<div
			data-slot="region-header"
			className={cn(
				// The first row of every region: as high as a tab strip with its rule, so that neighbours' rules meet as one line. Its
				// icon buttons are as big as the toggles of the top bar, so that icons at one edge stand in one column.
				"frame-text flex min-h-(--tab-min-height) shrink-0 items-center gap-1 border-b border-line px-(--region-inset) text-sm",
				// The dock's header has the dock's divider above it.
				region === "dock" && "py-(--divider-room)",
				className,
			)}
		>
			{tabs ? (
				<div
					role="tablist"
					aria-label={name}
					className="flex min-w-0 flex-1 gap-0.5"
				>
					{views.map((view) => (
						<button
							key={view.id}
							type="button"
							role="tab"
							id={`dock-tab-${view.id}`}
							aria-selected={view.id === current}
							aria-controls={`dock-view-${view.id}`}
							tabIndex={view.id === current ? 0 : -1}
							onClick={() => onView?.(view.id)}
							onKeyDown={(event) => {
								const at = views.findIndex((v) => v.id === current);
								const go = (to: number) => {
									const next = views[(to + views.length) % views.length];
									onView?.(next.id);
									requestAnimationFrame(() =>
										document.getElementById(`dock-tab-${next.id}`)?.focus(),
									);
								};
								if (event.key === "ArrowRight") go(at + 1);
								else if (event.key === "ArrowLeft") go(at - 1);
								else if (event.key === "Home") go(0);
								else if (event.key === "End") go(views.length - 1);
								else return;
								event.preventDefault();
							}}
							className={cn(
								// The first tab's words start on the region's inset, over the words of the rows below; its well is the same
								// round its words as every tab's, and the part of it that lies outside the inset takes no press.
								"relative isolate min-h-(--control-min-height-sm) rounded-sm px-2 first:pl-0",
								"before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:rounded-sm hover:before:bg-ink-3 first:before:-left-2",
								view.id === current
									? "font-medium text-chalk after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:bg-select first:after:left-0 forced-colors:after:bg-[Highlight]"
									: "text-quiet hover:text-chalk",
							)}
						>
							{view.title}
						</button>
					))}
				</div>
			) : (
				<h2 className="min-w-0 flex-1 truncate text-sm font-medium">
					{views.find((v) => v.id === current)?.title ?? name}
				</h2>
			)}
			{entries.length > 0 && (
				<DropdownMenu entries={entries} label={`${name} menu`} align="end">
					<Tooltip content={`${name} menu`} side="bottom">
						<button
							type="button"
							aria-label={`${name} menu`}
							className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-quiet hover:bg-ink-3 hover:text-chalk"
						>
							<Ellipsis aria-hidden className="size-4" />
						</button>
					</Tooltip>
				</DropdownMenu>
			)}
			{onClose && (
				<Tooltip content={`Close ${name.toLowerCase()}`} side="bottom">
					<button
						type="button"
						data-closes-region
						aria-label={`Close ${name.toLowerCase()}`}
						// As the toggle does: it takes no focus from whoever is typing somewhere else.
						onMouseDown={keepFocus}
						onClick={onClose}
						className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-quiet hover:bg-ink-3 hover:text-chalk"
					>
						<X aria-hidden className="size-4" />
					</button>
				</Tooltip>
			)}
		</div>
	);
}
