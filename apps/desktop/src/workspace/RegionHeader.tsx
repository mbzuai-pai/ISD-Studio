// The first row of a region: its title, or what its view puts there (the session's name), or, for the lower panel, its tabs; its
// one menu; and a close button where the region has one: a sheet, the inspector and the lower panel. The menu holds what the
// hosted view adds to it, then Hide where the row has no close button, and then a "Resize" group of three commands, Minimum,
// Default and Maximum, each with its size, for people who do not drag (docs/design/design-system.md, section 4). They are
// commands and not a choice that stays marked: the one that is the size now is unavailable and says so.
import { Ellipsis, X } from "lucide-react";
import type { ReactNode } from "react";
import { Tooltip } from "@/components/ui/tooltip";
import { DropdownMenu, type MenuEntry } from "@/design-system/components";
import { cn } from "@/lib/utils";
import { movesWindow } from "./context";
import { TOGGLE_KEYS } from "./keys";
import { type Sizable, sizeOf } from "./layout";
import { keepFocus } from "./ToggleButton";
import type { View } from "./views";

/** A button with a glyph and no words, 28 px: its glyph stands 18 px from the region's edge, as those of the title row do. */
export const ICON_BUTTON =
	"inline-flex size-7 shrink-0 items-center justify-center rounded-md text-quiet hover:bg-fill hover:text-chalk aria-expanded:bg-fill aria-expanded:text-chalk";

export type RegionHeaderProps = {
	/** The region, as the person reads it: "Sidebar", "Inspector", "Lower panel", "Agent panel". */
	name: string;
	region: Sizable;
	/** What stands at the row's start: a title, or something in its place. The lower panel shows its views as tabs instead. */
	head?: ReactNode;
	/** The views that are the lower panel's tabs. */
	views?: readonly View[];
	current?: string | null;
	onView?: (id: string) => void;
	/** The size shown and the column's height, for the entries that say what each choice gives. */
	shown: number;
	column: number;
	limitsMax: number;
	/** Whether the region can be resized now: it is docked, not a sheet. */
	resizable: boolean;
	onResize: (size: number) => void;
	/** What the current view adds to the region's menu. They come first; the Resize group is the last. There is never a second menu. */
	viewEntries?: readonly MenuEntry[];
	/** Hide the region: an entry of the menu, for a region whose row has no close button. */
	onHide?: () => void;
	/** A close button, for a sheet, the inspector and the lower panel. */
	onClose?: () => void;
	/** The menu's button waits until the pointer is on the region, or focus in it. */
	quietMenu?: boolean;
	/** The row is at the window's top edge, where the window has no title bar of its own. */
	movesWindow?: boolean;
	className?: string;
};

export function RegionHeader({
	name,
	region,
	head,
	views = [],
	current = null,
	onView,
	shown,
	column,
	limitsMax,
	resizable,
	onResize,
	viewEntries = [],
	onHide,
	onClose,
	quietMenu = false,
	movesWindow: moves = false,
	className,
}: RegionHeaderProps) {
	// The minimum and the default are the region's own; the maximum is what this window lets it reach.
	const size = (which: "min" | "default" | "max") =>
		which === "max" ? limitsMax : sizeOf(region, which, column);
	const groups: MenuEntry[][] = [
		[...viewEntries],
		onHide
			? [
					{
						id: "hide",
						label: `Hide ${name.toLowerCase()}`,
						shortcut: TOGGLE_KEYS[region],
						onSelect: onHide,
					},
				]
			: [],
		resizable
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
			: [],
	];
	const entries = groups
		.filter((group) => group.length > 0)
		.flatMap((group, i): MenuEntry[] =>
			i === 0 ? group : [{ type: "separator", id: `sep-${i}` }, ...group],
		);
	return (
		<div
			data-slot="region-header"
			{...movesWindow(moves)}
			className={cn(
				// The first row of every region is as high as the title row, and no row has a rule under it. Its last button ends 12 px from
				// the edge, so that it is clear of a divider there.
				"frame-text flex min-h-(--title-row-height) shrink-0 items-center gap-1 pr-3 pl-(--row-inset)",
				className,
			)}
		>
			{views.length > 1 ? (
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
								"min-h-(--tab-min-height) rounded-md px-2 text-base",
								view.id === current
									? "selected"
									: "text-word-2 hover:bg-fill hover:text-chalk",
							)}
						>
							{view.title}
						</button>
					))}
				</div>
			) : (
				<div className="flex min-w-0 flex-1 items-center">
					{typeof head === "string" ? (
						<h2 className="min-w-0 truncate pl-[calc(var(--region-inset)-var(--row-inset))] text-base font-semibold">
							{head}
						</h2>
					) : (
						<>
							{/* The control that stands here names what the view shows, and not the region. The sidebar has none: its sections are its headings. */}
							{head !== undefined && <h2 className="sr-only">{name}</h2>}
							{head}
						</>
					)}
				</div>
			)}
			{entries.length > 0 && (
				<DropdownMenu entries={entries} label={`${name} menu`} align="end">
					<Tooltip content={`${name} menu`} side="bottom">
						<button
							type="button"
							aria-label={`${name} menu`}
							className={cn(
								ICON_BUTTON,
								quietMenu &&
									"not-pointer-coarse:opacity-0 group-focus-within/region:opacity-100 group-hover/region:opacity-100 aria-expanded:opacity-100",
							)}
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
						className={ICON_BUTTON}
					>
						<X aria-hidden className="size-4" />
					</button>
				</Tooltip>
			)}
		</div>
	);
}
