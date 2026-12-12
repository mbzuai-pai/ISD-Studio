// The header of a resizable region: its title (or, for the dock, its tabs), the menu that lets a person who does not drag
// resize it, and a close button where the region lies over the main region. "Each resizable region's header has a menu with
// Resize…, which offers the minimum, the default and the maximum" (docs/design/design-system.md, section 4).
import { Ellipsis, X } from "lucide-react";
import { DropdownMenu, type MenuEntry } from "@/design-system/components";
import { cn } from "@/lib/utils";
import { clearTop, clearX } from "./clearance";
import { type Sizable, sizeOf } from "./layout";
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
	/** A close button, for a region that lies over the main region. */
	onClose?: () => void;
	/** Keep this far from the divider's edge: the first control is never within 12 px of its centre. */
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
	onClose,
	className,
}: RegionHeaderProps) {
	// The minimum and the default are the region's own; the maximum is what this window lets it reach.
	const size = (which: "min" | "default" | "max") =>
		which === "max" ? limitsMax : sizeOf(region, which, column);
	const entries: MenuEntry[] = [
		{ type: "heading", id: "resize", label: "Resize…" },
		...(["min", "default", "max"] as const).map((which) => ({
			id: which,
			type: "radio" as const,
			label: { min: "Minimum", default: "Default", max: "Maximum" }[which],
			trailing: <span className="text-quiet">{size(which)} px</span>,
			checked: Math.round(shown) === size(which),
			onSelect: () => onResize(size(which)),
		})),
	];
	const tabs = region === "dock" && views.length > 1;
	return (
		<div
			data-slot="region-header"
			className={cn(
				"flex min-h-8 shrink-0 items-center gap-1 border-b border-line text-sm",
				className,
			)}
			// The rule runs to the region's edge; what is in the header keeps clear of the dividers round it.
			style={{ ...clearX(6), ...clearTop(4), paddingBottom: 4 }}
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
								"relative min-h-6 rounded-sm px-2 text-chalk hover:bg-ink-3",
								view.id === current
									? "font-medium after:absolute after:inset-x-1.5 after:-bottom-1 after:h-0.5 after:bg-select forced-colors:after:bg-[Highlight]"
									: "text-quiet",
							)}
						>
							{view.title}
						</button>
					))}
				</div>
			) : (
				<h2 className="min-w-0 flex-1 truncate px-1.5 text-sm font-medium">
					{views.find((v) => v.id === current)?.title ?? name}
				</h2>
			)}
			{resizable && (
				<DropdownMenu entries={entries} label="Resize" align="end">
					<button
						type="button"
						aria-label={`${name} menu`}
						className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-quiet hover:bg-ink-3 hover:text-chalk"
					>
						<Ellipsis aria-hidden className="size-4" />
					</button>
				</DropdownMenu>
			)}
			{onClose && (
				<button
					type="button"
					aria-label={`Close ${name.toLowerCase()}`}
					onClick={onClose}
					className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-quiet hover:bg-ink-3 hover:text-chalk"
				>
					<X aria-hidden className="size-4" />
				</button>
			)}
		</div>
	);
}
