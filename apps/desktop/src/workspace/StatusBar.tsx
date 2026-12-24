// The status bar (docs/design/design-system.md, section 4): 24 px, on the ground. Items are registered with their order; as the
// bar narrows they leave in a fixed order into a "More" item at its right end, the requests waiting and the service's state
// always stay, and below 480 px every item is an icon with its count. The bar never scrolls.
import type { LucideIcon } from "lucide-react";
import { Ellipsis } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { DropdownMenu, type MenuEntry } from "@/design-system/components";
import { cn } from "@/lib/utils";
import { fitStatusItems } from "./status";

export type StatusItem = {
	/** `network`, `permissions`, `runtime` and `jobs` leave first, in that order; any other id stays. */
	id: string;
	/** Where it sits, from the left. */
	order: number;
	icon: LucideIcon;
	/** Its words. Below 480 px they are dropped and the name keeps them. */
	label: string;
	/** A count, shown with the words and with the icon. */
	count?: number | string;
	/** Each item opens its place. */
	onActivate?: () => void;
};

const GAP = 8;

function name(item: StatusItem) {
	return item.count === undefined ? item.label : `${item.label}, ${item.count}`;
}

function Body({ item, iconsOnly }: { item: StatusItem; iconsOnly: boolean }) {
	const Icon = item.icon;
	return (
		<>
			<Icon aria-hidden className="size-3.5 shrink-0" />
			{!iconsOnly && <span>{item.label}</span>}
			{item.count !== undefined && (
				<span className="tabular-nums">{item.count}</span>
			)}
		</>
	);
}

// An item fills the bar, which clips, so its focus ring runs inside its own edge and not round it.
const itemClass =
	"inline-flex h-full shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm px-1 text-xs text-quiet focus-inside hover:bg-ink-3 hover:text-chalk";

export function StatusBar({
	items,
	iconsOnly,
}: {
	items: StatusItem[];
	iconsOnly: boolean;
}) {
	const bar = useRef<HTMLDivElement>(null);
	const row = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(0);
	const [widths, setWidths] = useState<Record<string, number>>({});
	const [more, setMore] = useState(0);

	// The bar's width and the width each item is drawn at, in the bar's current mode, read from a copy that is not shown.
	// biome-ignore lint/correctness/useExhaustiveDependencies: items and mode change what is measured
	useLayoutEffect(() => {
		const measure = () => {
			if (bar.current) setWidth(bar.current.clientWidth);
			if (!row.current) return;
			const next: Record<string, number> = {};
			for (const el of row.current.querySelectorAll<HTMLElement>(
				"[data-measure]",
			))
				next[el.dataset.measure as string] = el.getBoundingClientRect().width;
			setWidths((before) => {
				const same =
					Object.keys(next).length === Object.keys(before).length &&
					Object.keys(next).every((id) => before[id] === next[id]);
				return same ? before : next;
			});
			setMore(next["~more"] ?? 0);
		};
		measure();
		const observer = new ResizeObserver(measure);
		if (bar.current) observer.observe(bar.current);
		if (row.current) observer.observe(row.current);
		return () => observer.disconnect();
	}, [items, iconsOnly]);

	const measured = items.every((item) => widths[item.id] !== undefined);
	const fit = measured
		? fitStatusItems(
				width,
				items.map((item) => ({
					id: item.id,
					order: item.order,
					width: widths[item.id],
				})),
				GAP,
				more,
			)
		: { visible: items.map((item) => item.id), more: [] as string[] };
	const sorted = [...items].sort((a, b) => a.order - b.order);
	const hidden = sorted.filter((item) => fit.more.includes(item.id));
	const entries: MenuEntry[] = hidden.map((item) => ({
		id: item.id,
		label: item.label,
		icon: item.icon,
		trailing:
			item.count !== undefined ? (
				<span className="tabular-nums">{item.count}</span>
			) : undefined,
		name: name(item),
		onSelect: item.onActivate,
	}));

	return (
		<section
			data-region="status"
			data-icons-only={iconsOnly || undefined}
			aria-label="Status bar"
			// Its items are as high as the bar, 24 px, which is the least a target may be. So the bar's rule is drawn over its top
			// edge and takes no height from them; it is a border, which forced colours keep.
			className="focus-inside frame-text relative flex min-w-0 items-stretch overflow-hidden bg-ink px-(--region-inset) before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:border-t before:border-line"
			style={{ height: 24 }}
		>
			<div
				ref={bar}
				className="flex min-w-0 flex-1 items-stretch overflow-hidden"
				style={{ gap: GAP }}
			>
				{sorted
					.filter((item) => fit.visible.includes(item.id))
					.map((item) => (
						<button
							key={item.id}
							type="button"
							aria-label={name(item)}
							data-status-item={item.id}
							onClick={item.onActivate}
							className={itemClass}
						>
							<Body item={item} iconsOnly={iconsOnly} />
						</button>
					))}
				{hidden.length > 0 && (
					<DropdownMenu entries={entries} label="More" align="end" side="top">
						<button
							type="button"
							aria-label="More"
							data-status-item="more"
							className={cn(itemClass, "ml-auto")}
						>
							<Ellipsis aria-hidden className="size-3.5" />
							<span>More</span>
						</button>
					</DropdownMenu>
				)}
			</div>
			{/* The same items, not shown: what is measured to decide which of them fit. */}
			<div
				ref={row}
				aria-hidden
				inert
				className="pointer-events-none invisible fixed left-0 top-0 flex h-6 whitespace-nowrap"
				style={{ gap: GAP }}
			>
				{sorted.map((item) => (
					<span key={item.id} data-measure={item.id} className={itemClass}>
						<Body item={item} iconsOnly={iconsOnly} />
					</span>
				))}
				<span data-measure="~more" className={itemClass}>
					<Ellipsis className="size-3.5" />
					<span>More</span>
				</span>
			</div>
		</section>
	);
}
