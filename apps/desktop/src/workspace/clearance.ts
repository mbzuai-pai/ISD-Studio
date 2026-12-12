// The clearance a region keeps from a divider (docs/design/design-system.md, section 4): no other control sits within 12 px of
// a divider's centre, and rules and backgrounds still run to the region's edge. So the clearance is not padding on the
// region's box. A region sets two or four custom properties for the sides where a divider adjoins it, and a row inside it
// (a toolbar, a selection bar, a list row) puts them on its own contents with `clearX`, on the element that carries its rule
// or its background, so that the rule is as wide as the region and the contents are 12 px in.
import type { CSSProperties } from "react";

/** How far a control keeps from a divider's centre, in CSS px. */
export const CLEARANCE = 12;

export type Clearance = {
	/** A divider adjoins the region's left edge (its start side). */
	start?: boolean;
	/** ...its right edge. */
	end?: boolean;
	/** ...its top edge: the dock's. */
	top?: boolean;
	/** ...its bottom edge: the canvas's, above the dock. */
	bottom?: boolean;
};

/**
 * The custom properties a region sets. A side that is left out is not set, so it is inherited: a region inside another that
 * does not touch the divider the other does (the inspector in the canvas) says only what is its own.
 */
export function clearanceOf(sides: Clearance): CSSProperties {
	const px = (on: boolean) => `${on ? CLEARANCE : 0}px`;
	const style: Record<string, string> = {};
	if (sides.start !== undefined) style["--clear-start"] = px(sides.start);
	if (sides.end !== undefined) style["--clear-end"] = px(sides.end);
	if (sides.top !== undefined) style["--clear-top"] = px(sides.top);
	if (sides.bottom !== undefined) style["--clear-bottom"] = px(sides.bottom);
	return style as CSSProperties;
}

/**
 * Padding for a row: `own` px on each side, and the region's clearance beyond that on a side that has a divider. Put it on the
 * element that draws the row's rule or background; that element's box then runs to the region's edge.
 */
export function clearX(own: number): CSSProperties {
	return {
		paddingLeft: `calc(${own}px + var(--clear-start, 0px))`,
		paddingRight: `calc(${own}px + var(--clear-end, 0px))`,
	};
}

/** The same for the top of a row that touches a divider above it: the dock's header. */
export function clearTop(own: number): CSSProperties {
	return { paddingTop: `calc(${own}px + var(--clear-top, 0px))` };
}

/** And for the bottom of a row that touches a divider below it: the canvas's last row, above the dock. */
export function clearBottom(own: number): CSSProperties {
	return { paddingBottom: `calc(${own}px + var(--clear-bottom, 0px))` };
}
