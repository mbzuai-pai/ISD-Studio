// The status bar's narrowing (docs/design/design-system.md, section 4, "The status bar when narrow"). Pure: given how wide
// the bar is and how wide each item is, which items stay and which go into "More".
//
// Items leave in a fixed order as the bar narrows: network, permissions, runtime, jobs. They move into a "More" item at the
// bar's right end. The requests waiting and the service's state always stay. The bar never scrolls.

/** The order in which items leave. An item that is not in the list never leaves. */
export const LEAVING_ORDER = [
	"network",
	"permissions",
	"runtime",
	"jobs",
] as const;

export type StatusFit = {
	/** What the bar shows, in its own order. */
	visible: string[];
	/** What went into "More", in its own order; empty when everything fits. */
	more: string[];
};

export type StatusMeasure = {
	id: string;
	/** Where the item sits, from the left. */
	order: number;
	/** How wide it is drawn, in the bar's current mode (words, or an icon with its count). */
	width: number;
};

/**
 * Which items fit in `barWidth` px. `gap` is the space between items and `moreWidth` the width of the "More" item, which
 * is drawn only when something went into it. Items leave in `LEAVING_ORDER` until the rest fit; an item that cannot leave
 * stays even when the bar is too narrow for it (the bar clips it and never scrolls).
 */
export function fitStatusItems(
	barWidth: number,
	items: StatusMeasure[],
	gap: number,
	moreWidth: number,
): StatusFit {
	const ordered = [...items].sort((a, b) => a.order - b.order);
	const kept = new Set(ordered.map((item) => item.id));
	const total = () => {
		const shown = ordered.filter((item) => kept.has(item.id));
		const widths = shown.reduce((sum, item) => sum + item.width, 0);
		const parts = shown.length + (shown.length < ordered.length ? 1 : 0);
		return (
			widths +
			moreWidth * (shown.length < ordered.length ? 1 : 0) +
			gap * Math.max(0, parts - 1)
		);
	};
	for (const id of LEAVING_ORDER) {
		if (total() <= barWidth) break;
		kept.delete(id);
	}
	return {
		visible: ordered.filter((item) => kept.has(item.id)).map((item) => item.id),
		more: ordered.filter((item) => !kept.has(item.id)).map((item) => item.id),
	};
}
