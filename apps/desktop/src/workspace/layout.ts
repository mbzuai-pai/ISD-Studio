// The workspace shell's layout model (docs/design/design-system.md, section 4). Pure: it imports nothing from React or the
// DOM, so that every size in the section's tables can be tested by calling a function.
//
// Two things are kept apart. The STORED layout is what the person set: the size they dragged a divider to, which toggles are
// on, which side the agent panel is on. The SHOWN layout is a function of the stored layout, the window and what has a view
// to show: `shownLayout()` returns everything the frame draws. A window that squeezes a region changes nothing that is
// stored, so the size comes back when the window grows. Only the person changes a stored size, by moving that region's divider
// or choosing from its menu; a move starts from the size that is shown (`resized()`), so a line never lags the pointer.

/** Sizes, in CSS px, from the table of section 4. */
export const SIZES = {
	topbarHeight: 40,
	statusHeight: 24,
	railWidth: 48,
	sidebar: { min: 200, default: 248, max: 400 },
	agent: { min: 340, default: 400, max: 640 },
	inspector: { min: 260, default: 300, max: 420 },
	/** The dock's maximum is a share of the canvas column's height, so it has no fixed `max`. */
	dock: { min: 120, default: 240, maxShare: 0.6 },
	/** The canvas keeps this beside the agent panel. */
	canvasMin: 480,
	/** The inspector narrows, down to its minimum, before the viewer's body beside it has less than this. */
	viewerBeside: 280,
	/** A tab group of a split keeps at least this. */
	groupMin: 320,
	/** The tab group that has the inspector in it keeps this: the inspector's minimum and 220 px of the viewer's body. */
	groupWithInspectorMin: 480,
} as const;

/** What the last icon button of a region takes at its right edge: the inset, a small control and a gap. */
export const EDGE_COLUMN = 12 + 28 + 4;

/** The widths at which the layout changes (section 4, "Window widths"). */
export const BREAKPOINTS = {
	/** Sidebar, canvas and agent panel side by side. */
	wide: 1180,
	/** Canvas and agent panel side by side; below this, one main region at a time. */
	medium: 868,
	/** Below this the rail folds into a menu button in the top bar. */
	railFolds: 720,
	/** Below this the top bar keeps the project, the switch and one menu button. */
	topbarCompact: 560,
	/** Below this the project is an icon. */
	projectIcon: 400,
	/** Below this the status bar shows every item as an icon with its count. */
	statusIcons: 480,
} as const;

/** The two heights that change what a region holds (section 4, "Rules"). */
export const HEIGHTS = {
	/** Where the agent panel is shorter than this, its session header, pending request and tray scroll with the turns. */
	agentShort: 480,
	/** Where the canvas is shorter than this, its tab strip, toolbar and selection bar scroll away with the viewer's body. */
	canvasShort: 360,
} as const;

/** How far a key moves a divider (section 4). */
export const KEY_STEP = 16;

export type Band = "wide" | "medium" | "narrow";
export type Side = "left" | "right";
/** The region that shows below 868 px, where one main region shows at a time. */
export type Main = "canvas" | "agent";

/** The regions that a host fills with views; each is offered only when something has registered a view for it. */
export type Hosted = {
	/** The sidebar, and with it the rail that switches its views. */
	sidebar: boolean;
	inspector: boolean;
	dock: boolean;
	agent: boolean;
};

export const NOTHING_HOSTED: Hosted = {
	sidebar: false,
	inspector: false,
	dock: false,
	agent: false,
};

/** What the person set. `version` is the storage format's (`storage.ts`). */
export type StoredLayout = {
	version: 1;
	sidebarWidth: number;
	agentWidth: number;
	inspectorWidth: number;
	dockHeight: number;
	/** The toggles of the wide and medium layouts. Below 868 px a sheet is opened for a moment and is not stored. */
	sidebarOpen: boolean;
	agentOpen: boolean;
	inspectorOpen: boolean;
	dockOpen: boolean;
	agentSide: Side;
	/** Which region shows below 868 px. The one that is not shown keeps its state. */
	main: Main;
	/** The view of the sidebar, by id; a view that is no longer registered is replaced by the first one. */
	sidebarView: string | null;
	/** The dock's open tab, likewise. */
	dockView: string | null;
};

export const DEFAULT_LAYOUT: StoredLayout = {
	version: 1,
	sidebarWidth: SIZES.sidebar.default,
	agentWidth: SIZES.agent.default,
	inspectorWidth: SIZES.inspector.default,
	dockHeight: SIZES.dock.default,
	sidebarOpen: true,
	agentOpen: true,
	inspectorOpen: false,
	dockOpen: false,
	agentSide: "right",
	main: "canvas",
	sidebarView: null,
	dockView: null,
};

export type WindowSize = { width: number; height: number };

/** The resizable regions: the size each can be dragged to, with its divider. */
export type Sizable = "sidebar" | "agent" | "inspector" | "dock";

export const clamp = (value: number, min: number, max: number) =>
	Math.min(Math.max(value, min), Math.max(min, max));

/** A size out of its range is brought into it; what is not a finite number becomes the default. */
function size(
	value: unknown,
	range: { min: number; default: number; max: number },
) {
	return typeof value === "number" && Number.isFinite(value)
		? Math.round(clamp(value, range.min, range.max))
		: range.default;
}

/**
 * A layout that can always be drawn: every field of the right kind and every size in its range. Anything that is not
 * what it should be is replaced by the default for that field, so that a damaged or hand-edited value never breaks the
 * window. The dock's maximum depends on the window, so only its minimum is applied here (it is clamped again when shown).
 */
export function normalized(value: unknown): StoredLayout {
	const d = DEFAULT_LAYOUT;
	const o = (
		typeof value === "object" && value !== null ? value : {}
	) as Record<string, unknown>;
	const flag = (name: keyof StoredLayout, fallback: boolean) =>
		typeof o[name] === "boolean" ? (o[name] as boolean) : fallback;
	return {
		version: 1,
		sidebarWidth: size(o.sidebarWidth, SIZES.sidebar),
		agentWidth: size(o.agentWidth, SIZES.agent),
		inspectorWidth: size(o.inspectorWidth, SIZES.inspector),
		dockHeight:
			typeof o.dockHeight === "number" && Number.isFinite(o.dockHeight)
				? Math.max(SIZES.dock.min, Math.round(o.dockHeight))
				: d.dockHeight,
		sidebarOpen: flag("sidebarOpen", d.sidebarOpen),
		agentOpen: flag("agentOpen", d.agentOpen),
		inspectorOpen: flag("inspectorOpen", d.inspectorOpen),
		dockOpen: flag("dockOpen", d.dockOpen),
		agentSide: o.agentSide === "left" ? "left" : "right",
		main: o.main === "agent" ? "agent" : "canvas",
		sidebarView: typeof o.sidebarView === "string" ? o.sidebarView : null,
		dockView: typeof o.dockView === "string" ? o.dockView : null,
	};
}

export function bandFor(width: number): Band {
	return width >= BREAKPOINTS.wide
		? "wide"
		: width >= BREAKPOINTS.medium
			? "medium"
			: "narrow";
}

/** A region that has a view and how it sits in the current window. */
export type Placement =
	/** Nothing has registered a view for it: no room, no toggle. */
	| "none"
	/** It is offered and the person has it closed. No room. */
	| "closed"
	/** It takes its place in the frame. */
	| "docked"
	/** It is offered, and in this window it opens only as a sheet over the main region. No room until it is opened. */
	| "sheet";

export type Limits = { min: number; max: number };

export type ShownLayout = {
	window: WindowSize;
	band: Band;
	/** The height between the top bar and the status bar: what the regions of the body share. */
	columnHeight: number;
	topbar: {
		height: number;
		/** `full`: project, search and command field, toggles. `switch`: the same with the Canvas | Agent switch in the centre. `compact`: the project, the switch and one menu button. */
		tier: "full" | "switch" | "compact";
		projectAsIcon: boolean;
		/** The Canvas | Agent switch is in the top bar's centre. */
		switch: boolean;
	};
	status: { height: number; iconsOnly: boolean };
	rail: {
		offered: boolean;
		/** Drawn as a 48 px column. */
		shown: boolean;
		/** Folded into a menu button in the top bar. */
		folded: boolean;
		/** What it takes from the width. */
		width: number;
	};
	sidebar: {
		placement: Placement;
		/** Its width when docked; the sheet's width when it is a sheet; 0 when it is not offered. */
		width: number;
		/** What it takes from the width: `width` when docked, else 0. */
		takes: number;
		limits: Limits;
	};
	agent: {
		placement: Placement;
		side: Side;
		/** Its width when docked (below 868 px, the width of the main region); the stored width otherwise. */
		width: number;
		takes: number;
		/** Its height: the column's. */
		height: number;
		/** Shorter than 480 px: its fixed parts scroll with the turns. */
		short: boolean;
		limits: Limits;
	};
	canvas: {
		width: number;
		/** The canvas's own height: the column's, less the dock when it is docked. */
		height: number;
		/** Shorter than 360 px: its tab strip, toolbar and selection bar scroll away with the viewer's body. */
		short: boolean;
		/** Below 868 px, while the agent is the main region. Kept mounted: it keeps its state. */
		hidden: boolean;
	};
	inspector: {
		placement: Placement;
		/** Docked, it always stands beside the viewer's body and takes its width from it. */
		width: number;
		limits: Limits;
	};
	dock: {
		placement: Placement;
		height: number;
		takes: number;
		limits: Limits;
	};
	/** The width of the viewer's body: the canvas, less the inspector beside it. */
	viewerWidth: number;
	/** Whether a second tab group is offered: each of two keeps 320 px, and 480 where the inspector is in it. */
	splitOffered: boolean;
	/** Below 868 px, which of Canvas and Agent shows; in the wider layouts always "canvas" (both show). */
	main: Main;
};

const dockMax = (column: number) =>
	Math.max(SIZES.dock.min, Math.floor(column * SIZES.dock.maxShare));

/**
 * The inspector beside a viewer's body, in a tab group this wide: its width, and what its divider can reach. It is as wide as
 * the person set it while the body keeps 280 px; then it narrows, down to its minimum, and after that the body gets the rest.
 */
export function inspectorIn(
	group: number,
	stored: number,
): { width: number; limits: Limits } {
	const { min, max } = SIZES.inspector;
	const limits = { min, max: clamp(group - SIZES.viewerBeside, min, max) };
	return { width: clamp(stored, limits.min, limits.max), limits };
}

/**
 * Everything the frame draws, from the window, what the person set and what has a view. The give-way order of section 4:
 * when the window is too narrow for the stored sizes the sidebar gives way first and the agent panel second, each down
 * to its minimum, and the canvas keeps 480 px.
 */
export function shownLayout(
	window: WindowSize,
	stored: StoredLayout,
	hosted: Hosted,
): ShownLayout {
	const s = normalized(stored);
	const width = Math.max(0, Math.floor(window.width));
	const height = Math.max(0, Math.floor(window.height));
	const band = bandFor(width);
	const column = Math.max(0, height - SIZES.topbarHeight - SIZES.statusHeight);

	const railOffered = hosted.sidebar;
	const folded = railOffered && width < BREAKPOINTS.railFolds;
	const railShown = railOffered && !folded;
	const railWidth = railShown ? SIZES.railWidth : 0;
	const room = width - railWidth;

	const main: Main =
		band === "narrow" && hosted.agent && s.main === "agent"
			? "agent"
			: "canvas";

	// The widths of the side-by-side layouts, with the give-way order.
	let sidebarWidth = clamp(
		s.sidebarWidth,
		SIZES.sidebar.min,
		SIZES.sidebar.max,
	);
	let agentWidth = clamp(s.agentWidth, SIZES.agent.min, SIZES.agent.max);
	const sidebarDocked = band === "wide" && hosted.sidebar && s.sidebarOpen;
	const agentDocked = band !== "narrow" && hosted.agent && s.agentOpen;
	let sb = sidebarDocked ? sidebarWidth : 0;
	let ag = agentDocked ? agentWidth : 0;
	let deficit = sb + ag + SIZES.canvasMin - room;
	if (deficit > 0 && sidebarDocked) {
		const take = Math.min(deficit, sb - SIZES.sidebar.min);
		sb -= take;
		deficit -= take;
	}
	if (deficit > 0 && agentDocked) {
		const take = Math.min(deficit, ag - SIZES.agent.min);
		ag -= take;
		deficit -= take;
	}
	if (sidebarDocked) sidebarWidth = sb;
	if (agentDocked) agentWidth = ag;

	const narrowMain = Math.max(0, room);
	const canvasWidth = band === "narrow" ? narrowMain : room - sb - ag;

	// What each divider can reach in this window. A region may grow into the canvas's slack above 480 and, for the agent
	// panel, into what the sidebar can still give.
	const slack = Math.max(0, canvasWidth - SIZES.canvasMin);
	const sidebarGive = sidebarDocked ? sb - SIZES.sidebar.min : 0;
	const sidebarLimits: Limits = sidebarDocked
		? {
				min: SIZES.sidebar.min,
				max: clamp(sb + slack, SIZES.sidebar.min, SIZES.sidebar.max),
			}
		: { min: SIZES.sidebar.min, max: SIZES.sidebar.max };
	const agentLimits: Limits = agentDocked
		? {
				min: SIZES.agent.min,
				max: clamp(ag + slack + sidebarGive, SIZES.agent.min, SIZES.agent.max),
			}
		: { min: SIZES.agent.min, max: SIZES.agent.max };

	// The inspector. Side by side it stands beside the viewer's body and never over it.
	const inspectorPlacement: Placement = !hosted.inspector
		? "none"
		: band === "narrow"
			? "sheet"
			: s.inspectorOpen
				? "docked"
				: "closed";
	const beside = inspectorPlacement === "docked";
	const inspector = beside
		? inspectorIn(canvasWidth, s.inspectorWidth)
		: { width: s.inspectorWidth, limits: SIZES.inspector };

	// The dock.
	const dockStored = clamp(s.dockHeight, SIZES.dock.min, dockMax(column));
	const dockPlacement: Placement = !hosted.dock
		? "none"
		: band === "narrow"
			? "sheet"
			: s.dockOpen
				? "docked"
				: "closed";
	const dockTakes = dockPlacement === "docked" ? dockStored : 0;
	const canvasHeight = Math.max(0, column - dockTakes);

	const sidebarPlacement: Placement = !hosted.sidebar
		? "none"
		: sidebarDocked
			? "docked"
			: band === "wide"
				? "closed"
				: "sheet";
	const agentPlacement: Placement = !hosted.agent
		? "none"
		: band === "narrow"
			? main === "agent"
				? "docked"
				: "closed"
			: agentDocked
				? "docked"
				: "closed";
	// A sheet is never wider than the main region.
	const sidebarShownWidth =
		sidebarPlacement === "sheet"
			? Math.min(sidebarWidth, Math.max(0, room))
			: sidebarWidth;
	const agentShownWidth =
		band === "narrow" && agentPlacement === "docked" ? narrowMain : agentWidth;

	return {
		window: { width, height },
		band,
		columnHeight: column,
		topbar: {
			height: SIZES.topbarHeight,
			tier:
				band !== "narrow"
					? "full"
					: width < BREAKPOINTS.topbarCompact
						? "compact"
						: "switch",
			projectAsIcon: width < BREAKPOINTS.projectIcon,
			switch: band === "narrow" && hosted.agent,
		},
		status: {
			height: SIZES.statusHeight,
			iconsOnly: width < BREAKPOINTS.statusIcons,
		},
		rail: { offered: railOffered, shown: railShown, folded, width: railWidth },
		sidebar: {
			placement: sidebarPlacement,
			width: sidebarPlacement === "none" ? 0 : sidebarShownWidth,
			takes: sidebarDocked ? sb : 0,
			limits: sidebarLimits,
		},
		agent: {
			placement: agentPlacement,
			side: s.agentSide,
			width: agentPlacement === "none" ? 0 : agentShownWidth,
			takes: band === "narrow" ? 0 : ag,
			height: column,
			short: column < HEIGHTS.agentShort,
			limits: agentLimits,
		},
		canvas: {
			width: canvasWidth,
			height: canvasHeight,
			short: canvasHeight < HEIGHTS.canvasShort,
			hidden: band === "narrow" && main === "agent",
		},
		inspector: {
			placement: inspectorPlacement,
			width: inspectorPlacement === "none" ? 0 : inspector.width,
			limits: { min: inspector.limits.min, max: inspector.limits.max },
		},
		dock: {
			placement: dockPlacement,
			height: dockPlacement === "none" ? 0 : dockStored,
			takes: dockTakes,
			limits: { min: SIZES.dock.min, max: dockMax(column) },
		},
		viewerWidth: canvasWidth - (beside ? inspector.width : 0),
		splitOffered:
			canvasWidth >=
			SIZES.groupMin +
				1 +
				(beside ? SIZES.groupWithInspectorMin : SIZES.groupMin),
		main,
	};
}

/**
 * The stored size after the person moved a divider by `delta` px (positive makes the region bigger). A move starts from the
 * size that is shown, so the line follows the pointer in a window that has taken room from its region: the first move takes
 * the shown size as the stored size and goes on from there. It stops at what this window lets the region reach. Only a move
 * of that divider, a key on it or its menu changes a stored size; the window alone never does.
 */
export function resized(
	startShown: number,
	delta: number,
	limits: Limits,
): number {
	return Math.round(clamp(startShown + delta, limits.min, limits.max));
}

/** The size that a Resize command of the region's menu or Home and End give: the minimum, the default or the maximum of the region's range. */
export function sizeOf(
	region: Sizable,
	which: "min" | "default" | "max",
	column = Number.POSITIVE_INFINITY,
): number {
	if (region === "dock") {
		if (which === "max") return Number.isFinite(column) ? dockMax(column) : 0;
		return SIZES.dock[which];
	}
	return SIZES[region][which];
}

/** The key of a stored size, by region. */
export const sizeField = {
	sidebar: "sidebarWidth",
	agent: "agentWidth",
	inspector: "inspectorWidth",
	dock: "dockHeight",
} as const satisfies Record<Sizable, keyof StoredLayout>;

/** The regions of the shell, for F6 and the landmarks. */
export type Region =
	| "topbar"
	| "sidebar"
	| "canvas"
	| "inspector"
	| "dock"
	| "agent"
	| "status";

/**
 * The regions F6 visits, in reading order: top bar, sidebar, canvas, inspector, dock, agent panel, status bar; with the
 * agent panel on the left it comes before the sidebar. Only a region that is in the window and not a sheet that is shut
 * is visited. The rail belongs to the sidebar's stop: where the sidebar is not drawn (closed, or a sheet that is shut) the
 * stop is still there while the rail is, and lands on the rail.
 */
export function f6Order(shown: ShownLayout): Region[] {
	const there = (placement: Placement) => placement === "docked";
	const order: Region[] = ["topbar"];
	const agentLeft = shown.agent.side === "left";
	if (agentLeft && there(shown.agent.placement) && shown.band !== "narrow")
		order.push("agent");
	if (there(shown.sidebar.placement) || shown.rail.shown) order.push("sidebar");
	if (!shown.canvas.hidden) order.push("canvas");
	if (there(shown.inspector.placement)) order.push("inspector");
	if (there(shown.dock.placement)) order.push("dock");
	if (!agentLeft || shown.band === "narrow") {
		if (there(shown.agent.placement)) order.push("agent");
	}
	order.push("status");
	return order;
}

/** The next region after `from` in `order`, going forward or back, wrapping at the ends. A region not in the order starts from the first or last. */
export function nextRegion(
	order: Region[],
	from: Region | null,
	backwards: boolean,
): Region {
	const at = from === null ? -1 : order.indexOf(from);
	if (at === -1) return backwards ? order[order.length - 1] : order[0];
	return order[(at + (backwards ? order.length - 1 : 1)) % order.length];
}
