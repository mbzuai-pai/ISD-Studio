// The workspace shell's frame (docs/design/design-system.md, section 4; docs/design/workspace-interaction.md, section 11): the
// floor with the sidebar on it, and on the floor one sheet with the canvas and the agent panel; the title row over both; the
// dividers, the toggles and their keys, F6, and the sheets of the narrower windows. It holds no view of its own: a region is
// offered only when something has registered a view for it (`views.ts`), and the canvas is the node the host gives it.
import {
	type ReactNode,
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { type Focusable, ignoreActivationKeys } from "@/design-system/focus";
import { copiesClean } from "@/design-system/markedCopy";
import {
	byPointer,
	isModifierAlone,
	watchNavigationKeys,
} from "@/design-system/navigation-key";
import { detectPlatform, matchesShortcut } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import {
	type By,
	NoticeRoom,
	type SheetName,
	type ShellApi,
	ShellContext,
	type ToggleRegion,
} from "./context";
import { Divider } from "./Divider";
import { useOneThingPerDoubleClick } from "./doubleClick";
import {
	boundByEditor,
	focusKindOf,
	REQUEST_KEY,
	reachesStudio,
	SHELL_KEYS,
	TOGGLE_KEYS,
} from "./keys";
import {
	DEFAULT_LAYOUT,
	f6Order,
	type Hosted,
	type Main,
	nextRegion,
	normalized,
	type Region,
	SIZES,
	type Sizable,
	type StoredLayout,
	shownLayout,
	sizeField,
} from "./layout";
import { COMMANDS, type Found, Palette, type PaletteEntry } from "./Palette";
import {
	activeControl,
	createPlaces,
	drawn,
	homeOf,
	isFocusable,
	isToggle,
	isTypedIn,
	regionOf,
	shows,
} from "./places";
import { RegionHeader } from "./RegionHeader";
import { type Notice, ShellNotice } from "./ShellNotice";
import { SidebarContent, type SidebarProject } from "./Sidebar";
import {
	readLayout,
	resetLayout,
	type StorageLike,
	writeLayout,
} from "./storage";
import { type AgentStatus, TitleRow } from "./TitleRow";
import type { ToggleState } from "./ToggleButton";
import { useWindowSize } from "./useWindowSize";
import { useViews, type ViewRegistry, viewRegistry } from "./views";

export type ShellProps = {
	/** An opaque string that names the project: the key its layout is kept under. */
	projectKey: string;
	registry?: ViewRegistry;
	/** The project's name at the head of the sidebar, and what its menu holds. */
	project: SidebarProject;
	/** New session, at the head of the sidebar: the frame puts the person at its message box. Settings, at its foot and on `Mod+,`. */
	onNewSession?: () => void;
	onSettings?: () => void;
	/** What the palette offers beside the frame's own commands: resources, tools, commands, sessions. */
	palette?: readonly PaletteEntry[];
	/** And what it looks for while somebody types: the files of the project. */
	onFind?: (words: string) => Promise<Found>;
	/** The canvas: tab groups, or a viewer. Its first row is a `CanvasTitleRow`, and its viewer body a `ViewerBody`. */
	canvas: ReactNode;
	/** The composer's card in one row, which floats at the canvas's foot below 868 px (B04). */
	composerStrip?: ReactNode;
	/** What the agent is doing, told in the title row while its panel is closed. */
	agentStatus?: AgentStatus | null;
	/** The person goes to what `agentStatus` tells of: shows the session that it is about. The frame puts focus on it. */
	onAgentStatus?: () => void;
	/** A session uses the preset No limits: in sight whether the agent panel is open or not (ADR 0002, section 7). */
	noLimits?: {
		/** The session's name in the sentence that describes it: "Agent 1". The one that ran last, where there are several. */
		session: string;
		/** Show that session in the agent panel. The frame opens the panel and puts focus on its preset button. */
		onOpen?: () => void;
	} | null;
	/** How many jobs are running. */
	runningJobs?: number;
	/** What stops the workspace: the one line under the title row. */
	notice?: Notice | null;
	/** What is waiting in each half of the Canvas | Agent switch, in words; a dot is drawn and the name says it. */
	attention?: { canvas?: string; agent?: string };
	/** The system draws the window's own buttons over the title row, as macOS does. */
	windowButtons?: boolean;
	storage?: StorageLike | null;
};

const tabbables =
	'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';

/** How long, in ms, whoever closes something that had focus has to hand it back before the frame looks for it. */
const HAND_BACK = 60;

/** The controls in `root` that a Tab reaches, in order. */
function tabStops(root: HTMLElement, withDividers = true): HTMLElement[] {
	return [...root.querySelectorAll<HTMLElement>(tabbables)].filter(
		(el) =>
			!el.matches(":disabled") &&
			el.tabIndex >= 0 &&
			shows(el) &&
			(withDividers || el.dataset.slot !== "divider"),
	);
}

/**
 * Where focus lands when it comes into a region: what the region's view marks (`data-initial-focus`), else the first control
 * in its body (a header's menu button and a divider are not what a person came for), else the first control it has.
 */
function landing(region: HTMLElement): HTMLElement {
	const mark = [
		...region.querySelectorAll<HTMLElement>("[data-initial-focus]"),
	].find(shows);
	if (mark) return mark;
	const body = region.querySelector<HTMLElement>("[data-region-body]");
	return (
		(body ? tabStops(body, false)[0] : undefined) ??
		tabStops(region, false)[0] ??
		region
	);
}

/** The menu that has focus. It keeps it until it has gone, and then gives it to the button that opened it. */
const menuWithFocus = () =>
	activeControl()?.closest<HTMLElement>('[role="menu"]') ?? null;

/** An Escape that the frame sends: it is not a key of the person's. */
const sent = new WeakSet<Event>();

/** Close a menu as Escape closes it, if it is not closing already. */
function closeMenu(menu: HTMLElement) {
	if (menu.dataset.state !== "open") return;
	const event = new KeyboardEvent("keydown", {
		key: "Escape",
		bubbles: true,
		cancelable: true,
	});
	sent.add(event);
	menu.dispatchEvent(event);
}

/** A dialog that holds the window behind it out of reach. A sheet is one too, and it is a region of the frame. */
export const MODAL =
	'[aria-modal="true"]:not([data-region], [data-state="closed"])';

/** Where focus goes once what the last action changed has been drawn. */
type Landing = {
	/**
	 * `back`: where the person was before they came into this region. `last`: the control they last used in it, else the first
	 * one. `start`: its place to type, else the first control. `opened`: the viewer that shows what was opened. `spot`: what a word
	 * in the title row told of.
	 */
	how: "back" | "last" | "start" | "opened" | "spot";
	region: string;
	/** The region was a sheet, and has been closed. */
	sheet?: true;
	spot?: string;
};

/** What each state of the agent leads to in its panel. The panel's view marks them `data-agent-spot`. */
const AGENT_SPOT: Record<AgentStatus, string> = {
	"needs-you": "request",
	working: "live",
	finished: "answer",
	failed: "answer",
	stopped: "answer",
};

const isRegion = (el: Focusable) =>
	el instanceof HTMLElement && el.dataset.region !== undefined;

/** What `F6` stops at in the strip: "Show" of the request that waits, then the message field. */
const stripStops = (strip: HTMLElement) =>
	[
		...strip.querySelectorAll<HTMLElement>(
			"[data-shows-request], [data-initial-focus]",
		),
	].filter(drawn);

/** The regions that are opened to type in: their key takes the person there. */
const TYPED_IN: readonly string[] = ["dock", "agent"];

/** Nobody comes back to an answer, where the next Enter would give it: they come back to the request's heading. */
const comingBackTo = (el: Focusable | null): Focusable | null =>
	el
		?.closest("[data-answer]")
		?.closest("section")
		?.querySelector<HTMLElement>(
			`[data-agent-spot~="${AGENT_SPOT["needs-you"]}"]`,
		) ?? el;

const NO_ENTRIES: readonly PaletteEntry[] = [];

/** What a sheet is to a screen reader: a dialog that holds the window behind it out of reach; and what it is otherwise. */
const sheetRole = (modal: boolean, otherwise: "complementary" | "region") =>
	modal
		? ({ role: "dialog", "aria-modal": true } as const)
		: ({ role: otherwise } as const);

function useStoredLayout(
	projectKey: string,
	storage: StorageLike | null | undefined,
) {
	const [state, setState] = useState(() => ({
		key: projectKey,
		layout: readLayout(projectKey, storage),
	}));
	// One project's layout never shows in another: a new key reads its own, in the same render.
	let current = state;
	if (state.key !== projectKey) {
		current = { key: projectKey, layout: readLayout(projectKey, storage) };
		setState(current);
	}
	// What the person has kept, as against what a drag is showing: the last layout that was written (or, with no storage, that
	// an act made).
	const kept = useRef({ key: current.key, layout: current.layout });
	if (kept.current.key !== current.key)
		kept.current = { key: current.key, layout: current.layout };
	const update = useCallback(
		(patch: Partial<StoredLayout>, persist = true) => {
			setState((before) => {
				const layout = normalized({ ...before.layout, ...patch });
				if (persist) {
					writeLayout(before.key, layout, storage);
					kept.current = { key: before.key, layout };
				}
				return { key: before.key, layout };
			});
		},
		[storage],
	);
	const commit = useCallback(() => {
		setState((before) => {
			writeLayout(before.key, before.layout, storage);
			kept.current = { key: before.key, layout: before.layout };
			return before;
		});
	}, [storage]);
	// A drag that was cut off: what it previewed goes, and what was kept is what is shown again.
	const cancel = useCallback(() => {
		setState((before) => ({
			key: before.key,
			layout:
				kept.current.key === before.key ? kept.current.layout : before.layout,
		}));
	}, []);
	const reset = useCallback(() => {
		setState((before) => {
			const layout = resetLayout(before.key, storage);
			kept.current = { key: before.key, layout };
			return { key: before.key, layout };
		});
	}, [storage]);
	return { stored: current.layout, update, commit, cancel, reset };
}

/**
 * What the two rows beside the lower panel's divider (the canvas's last and the panel's header) keep above and below their
 * contents, so that no control is within 4 px of its centre with a fine pointer and 12 px with a coarse one; half of the 1 px
 * line is on each side. With a fine pointer the rows are high enough already and nothing moves when the panel opens. A viewer's
 * last row says `py-(--divider-room)`; without a lower panel below it that is nothing.
 */
const DIVIDER_ROOM =
	"[--divider-room:3.5px] pointer-coarse:[--divider-room:11.5px]";

export function Shell({
	projectKey,
	registry = viewRegistry,
	project,
	onNewSession,
	onSettings,
	palette = NO_ENTRIES,
	onFind,
	canvas,
	composerStrip,
	agentStatus = null,
	onAgentStatus,
	noLimits = null,
	runningJobs = 0,
	notice,
	attention,
	windowButtons = detectPlatform() === "mac",
	storage,
}: ShellProps) {
	const size = useWindowSize();
	const [noticeHeight, setNoticeHeight] = useState(0);
	const win = useMemo(
		() => ({ ...size, notice: noticeHeight }),
		[size, noticeHeight],
	);
	const { stored, update, commit, cancel, reset } = useStoredLayout(
		projectKey,
		storage,
	);
	const sidebarViews = useViews(registry, "sidebar");
	const inspectorViews = useViews(registry, "inspector");
	const dockViews = useViews(registry, "dock");
	const agentViews = useViews(registry, "agent");
	const hosted: Hosted = useMemo(
		() => ({
			sidebar: sidebarViews.length > 0,
			inspector: inspectorViews.length > 0,
			dock: dockViews.length > 0,
			agent: agentViews.length > 0,
		}),
		[sidebarViews, inspectorViews, dockViews, agentViews],
	);
	const shown = useMemo(
		() => shownLayout(win, stored, hosted),
		[win, stored, hosted],
	);

	const dockView =
		dockViews.find((v) => v.id === stored.dockView) ?? dockViews[0];

	const root = useRef<HTMLDivElement>(null);
	const [sheet, setSheet] = useState<SheetName | null>(null);
	const [land, setLand] = useState<Landing | null>(null);
	const [paletteOpen, setPaletteOpen] = useState(false);
	/** Where the person was when the palette opened. */
	const beforePalette = useRef<{
		from?: Focusable | null;
		region?: string | null;
	}>({});
	const [places] = useState(createPlaces);
	/** Where focus goes when the menu that has it lets go, and what is done there. */
	const owed = useRef<{ go: () => void; to: Focusable } | null>(null);
	/** Move focus. An open menu is closed first, and what it holds is not taken from it: focus goes on when the menu has gone. */
	const go = (
		to: Focusable,
		way: "on" | "back" = "on",
		then: () => void = () => {},
	) => {
		const move = () => {
			owed.current = null;
			// Nothing scrolls: a sheet that is always a sheet (868 to 1179 px) would lose the person's place in its list at every
			// opening.
			places.goTo(to, { preventScroll: true }, way);
			then();
		};
		const menu = menuWithFocus();
		if (!menu) return move();
		owed.current = { go: move, to };
		closeMenu(menu);
	};

	// The region the person is in stays when the window changes its layout, with their cursor in it. Below 868 px that is the half
	// that has them or had them last; a region that would be hidden is opened; and one that becomes a sheet is opened if the
	// person is typing in it. It is worked out before anything is drawn: a part that is hidden for a moment loses focus.
	const [band, setBand] = useState(shown.band);
	if (band !== shown.band) {
		setBand(shown.band);
		if (band === "narrow") places.main ??= stored.main;
		const patch: Partial<StoredLayout> =
			shown.band === "narrow" ? { main: places.main ?? "canvas" } : {};
		const at = activeControl();
		const region = at && regionOf(at);
		if (
			region === "sidebar" ||
			region === "dock" ||
			region === "inspector" ||
			region === "agent"
		) {
			const next = shownLayout(win, { ...stored, ...patch }, hosted);
			const { placement } = next[region];
			if (placement === "closed") patch[`${region}Open`] = true;
			else if (
				placement === "sheet" &&
				region !== "agent" &&
				at &&
				isTypedIn(at)
			)
				setSheet(region);
		}
		if (Object.entries(patch).some(([k, v]) => stored[k as "main"] !== v))
			update(patch);
	}

	const element = useCallback(
		(region: string) =>
			root.current?.querySelector<HTMLElement>(`[data-region="${region}"]`) ??
			null,
		[],
	);

	// A sheet that its window no longer has (the window grew, or its views went) is shut, and one that is drawn in a canvas that
	// is not shown: no scrim is left over the agent panel.
	useEffect(() => {
		if (!sheet) return;
		const behindAgent = shown.canvas.hidden && sheet !== "sidebar";
		if (shown[sheet].placement !== "sheet" || behindAgent) setSheet(null);
	}, [sheet, shown]);

	useOneThingPerDoubleClick();
	useEffect(watchNavigationKeys, []);
	useEffect(copiesClean, []);

	/** The region is about to go: the person who is in it goes back to where they came from. Never to a toggle. */
	const hiding = (region: string) => {
		if (places.leave(region)) setLand({ how: "back", region });
	};
	/** The region comes: the person who was in it when it went has their place back; else its key takes them into some. */
	const showing = (region: string, by: By) => {
		if (places.isAwaited(region)) setLand({ how: "last", region });
		else if (by === "key" && TYPED_IN.includes(region))
			setLand({ how: "start", region });
	};
	/** The sheet was opened by a press on its toggle or on a word of the title row, and that had focus, if it had. */
	const sheetOpener = useRef<{ focused: Focusable | null } | null>(null);
	/** A sheet holds focus, whoever opened it. */
	const openSheet = (name: SheetName, by: By) => {
		const at = activeControl();
		sheetOpener.current =
			by === "press" ? { focused: at && isToggle(at) ? at : null } : null;
		setSheet(name);
		setLand({ how: "last", region: name });
		showing(name, by);
	};
	const closeSheet = () => {
		if (!sheet) return;
		places.leave(sheet);
		setSheet(null);
		setLand({ how: "back", region: sheet, sheet: true });
	};
	const focusCanvas = () => {
		const main = [element("canvas"), element("agent")].find(drawn);
		if (main) go(main);
	};

	// Focus goes where the last action asked, once what it changed has been drawn.
	useLayoutEffect(() => {
		if (land === null) return;
		setLand(null);
		if (land.how === "back") {
			const opener = land.sheet ? sheetOpener.current : null;
			sheetOpener.current = null;
			const from = comingBackTo(places.before(land.region));
			// Whoever opened a sheet from its button with the keyboard was on that button. Whoever pressed it with the pointer goes
			// back to what they were at; and if that was nothing in particular, to the button, rather than to a whole region.
			const button =
				opener && (!from || isRegion(from))
					? root.current?.querySelector<HTMLElement>(
							`[data-toggle="${land.region}"]`,
						)
					: null;
			const to = [opener?.focused, button, from].find(drawn);
			if (to) go(to, "back");
			else focusCanvas();
			return;
		}
		const region = element(land.region);
		if (!drawn(region)) return;
		const spot =
			land.how === "spot"
				? region.querySelector<HTMLElement>(`[data-agent-spot~="${land.spot}"]`)
				: null;
		if (drawn(spot)) {
			spot.scrollIntoView({ block: "nearest" });
			const stops = [spot, ...spot.querySelectorAll<HTMLElement>(tabbables)];
			go(stops.find((el) => el.matches(tabbables)) ?? spot);
			return;
		}
		const last =
			land.how === "last" ? comingBackTo(places.lastIn(land.region)) : null;
		go(last ?? landing(region), "on", () => {
			places.restoreSelection(land.region);
			// A second press of the key that brought the person here does nothing here.
			if (land.how === "opened") ignoreActivationKeys(region);
		});
	});

	// Focus never falls to the page (docs/design/design-system.md, section 8). A window that changes size, a region that goes, a
	// menu whose button has gone, a view that takes a control away and says nothing: when the control that had focus is no longer
	// drawn, focus goes to the region it was in, which may be a sheet. It goes to the region itself and to none of its controls,
	// because the person did not ask for the move: a second Enter does nothing there, and nothing scrolls.
	const giveFocusBack = () => {
		if (!places.isLost()) return;
		// The button of the menu that had focus has gone, so the menu had nothing to give it to.
		const { current } = owed;
		owed.current = null;
		if (current && drawn(current.to)) return current.go();
		const name = places.takeLost();
		const region = name === null ? null : element(name);
		if (drawn(region)) return places.goTo(region);
		// The region went too: back to where the person was before it, else the canvas, else the agent panel.
		const from = name && places.before(name);
		if (from) places.goTo(from, { preventScroll: true }, "back");
		else focusCanvas();
	};
	const look = useRef({ give: giveFocusBack, timer: 0 });
	look.current.give = giveFocusBack;
	/**
	 * Look a little later whether focus is lost. Not at once: a menu or a dialog hands focus back to what opened it a task after
	 * it has gone, and a list to its next row, and theirs is the better place.
	 */
	const lookSoon = useCallback(() => {
		const l = look.current;
		if (l.timer !== 0) return;
		const give = () => {
			l.timer = 0;
			l.give();
		};
		// A menu that the frame has closed goes at once, and its button has focus a task later or not at all.
		l.timer = owed.current
			? window.setTimeout(() => {
					l.timer = window.setTimeout(give);
				})
			: window.setTimeout(give, HAND_BACK);
	}, []);
	useEffect(() => {
		const onIn = (event: FocusEvent) => {
			const target = event.target;
			if (!isFocusable(target) || target === document.body) return;
			const { current } = owed;
			if (current && !target.closest('[role="menu"]')) {
				owed.current = null;
				// The menu has given focus to its button, and it goes on. A dialog that the menu opened keeps it.
				if (drawn(current.to) && !target.closest(MODAL)) return current.go();
			}
			places.arrived(target);
			// Focus is somewhere again, so nobody looks for it. A look still under way would come between the next dialog that closes
			// and what it hands focus back to.
			if (!owed.current) {
				window.clearTimeout(look.current.timer);
				look.current.timer = 0;
			}
		};
		const onOut = (event: FocusEvent) => {
			if (event.relatedTarget === null) lookSoon();
		};
		// A click on nothing puts focus on the page, and it is the person who put it there. It is told by what the press has done
		// and not by when focus left: when the button is let go, focus is on the page and the control that had it is still there.
		const onMouseUp = () => places.released();
		// WebKit, which the desktop app runs in on macOS, fires no `focusout` for a control that is removed.
		const removed = new MutationObserver(() => {
			if (places.isGone()) lookSoon();
		});
		removed.observe(document.body, { childList: true, subtree: true });
		document.addEventListener("focusin", onIn);
		document.addEventListener("focusout", onOut);
		document.addEventListener("mouseup", onMouseUp, true);
		return () => {
			removed.disconnect();
			document.removeEventListener("focusin", onIn);
			document.removeEventListener("focusout", onOut);
			document.removeEventListener("mouseup", onMouseUp, true);
		};
	}, [lookSoon, places]);
	useEffect(() => {
		// A menu is drawn outside the region that has its button. If the button is hidden with its region, or with a part of it that
		// has no room any more, the menu has no place to be: it closes as Escape closes it. (A button that is not there at all
		// takes its menu with it.)
		const OPEN = '[aria-haspopup="menu"][aria-expanded="true"]';
		const sizes = new ResizeObserver((changes) => {
			for (const { target } of changes) {
				if (!target.matches(OPEN)) sizes.unobserve(target);
				else if (!shows(target)) {
					const menu = document.getElementById(
						target.getAttribute("aria-controls") ?? "",
					);
					if (menu) closeMenu(menu);
				}
			}
		});
		const opens = new MutationObserver((changes) => {
			for (const { target } of changes)
				if ((target as Element).matches(OPEN)) sizes.observe(target as Element);
		});
		opens.observe(document.body, {
			attributeFilter: ["aria-expanded"],
			subtree: true,
		});
		return () => {
			opens.disconnect();
			sizes.disconnect();
		};
	}, []);
	useEffect(() => {
		if (places.isLost()) lookSoon();
	});

	/** Below 868 px, show Canvas or Agent. */
	const showMain = (main: Main, by: By) => {
		if (shown.main !== main) {
			// The dock's and the inspector's sheets are drawn in the canvas and go with it.
			const inCanvas = sheet === "dock" || sheet === "inspector";
			// The sidebar's slide-over would hold focus back from the place to type.
			if (by === "key" && main === "agent") setSheet(null);
			hiding(inCanvas ? sheet : shown.main);
			places.main = main;
			update({ main });
		}
		showing(main, by);
	};
	const toggle = (region: ToggleRegion, by: By) => {
		const narrow = shown.band === "narrow";
		if (region === "agent" && narrow)
			return showMain(shown.main === "agent" ? "canvas" : "agent", by);
		// The inspector is drawn in a viewer's body: with no viewer open (Start) there is nothing to open.
		if (
			region === "inspector" &&
			!root.current?.querySelector("[data-viewer-body]")
		)
			return;
		const isSheet =
			region !== "agent" && shown[region].placement === "sheet" ? region : null;
		if (isSheet) {
			if (sheet === isSheet) return closeSheet();
			if (narrow && isSheet !== "sidebar" && shown.main === "agent")
				update({ main: "canvas" });
			return openSheet(isSheet, by);
		}
		const open = stored[`${region}Open`];
		// The key leads to a place to type, and a sheet would hold focus back from it: it closes, as it does for Mod+L.
		if (!open && by === "key" && TYPED_IN.includes(region)) setSheet(null);
		update({ [`${region}Open`]: !open });
		if (open) hiding(region);
		else showing(region, by);
	};

	/** To the sidebar's list, from anywhere: the row used last, else the first one. */
	const goToList = () => {
		if (shown.band !== "wide") return openSheet("sidebar", "key");
		update({ sidebarOpen: true });
		setLand({ how: "last", region: "sidebar" });
	};
	/** The tab of the lower panel that is asked for. */
	const showDockView = (id: string, by: By) => {
		update({
			...(dockViews.some((view) => view.id === id) && { dockView: id }),
			...(shown.band === "narrow" ? { main: "canvas" } : { dockOpen: true }),
		});
		if (shown.band === "narrow") openSheet("dock", by);
	};
	/** A word in the title row or in the composer strip about a session: the agent panel opens at what it told of. */
	const openAgentAt = (spot: string) => {
		setSheet(null);
		if (shown.band === "narrow") showMain("agent", "press");
		else update({ agentOpen: true });
		setLand({ how: "spot", region: "agent", spot });
	};
	const openAgentAtState = () => {
		if (!agentStatus) return;
		onAgentStatus?.();
		openAgentAt(AGENT_SPOT[agentStatus]);
	};
	const resourceOpened = () => {
		if (shown.band === "narrow" && shown.main === "agent")
			update({ main: "canvas" });
		setSheet(null);
		if (sheet || !byPointer()) setLand({ how: "opened", region: "canvas" });
	};
	/** The palette lies over the workspace: a sheet that is open goes, and the person goes back to where they were before it. */
	const openPalette = () => {
		const at = activeControl();
		const from =
			sheet && at && regionOf(at) === sheet
				? places.before(sheet)
				: at && homeOf(at);
		beforePalette.current = { from, region: from && regionOf(from) };
		if (sheet) {
			places.leave(sheet);
			setSheet(null);
		}
		const open = () => setPaletteOpen(true);
		const behind = from ?? element("canvas") ?? element("agent");
		if (menuWithFocus() && behind) go(behind, "back", open);
		else open();
	};
	const paletteClosed = (chosen: PaletteEntry | null, goneOn: boolean) => {
		const { from, region } = beforePalette.current;
		beforePalette.current = {};
		// Whoever has gone on by then is where they are. Whoever opened it from the page has the canvas, and from what is gone,
		// as the field of a name is, its region.
		if (!goneOn) {
			const around = region ? element(region) : null;
			const to =
				from && !from.isConnected && drawn(around)
					? landing(around)
					: comingBackTo(from ?? null);
			if (drawn(to)) places.goTo(to, { preventScroll: true }, "back");
			else focusCanvas();
		}
		chosen?.onSelect();
		if (chosen?.opens) resourceOpened();
		if (chosen?.leadsTo) openAgentAt(chosen.leadsTo);
	};
	const newSession =
		onNewSession &&
		(() => {
			onNewSession();
			openAgentAt("composer");
		});
	/** To the message field, from anywhere. */
	const goToComposer = () => {
		setSheet(null);
		if (shown.band === "narrow") showMain("agent", "key");
		else if (!stored.agentOpen) update({ agentOpen: true });
		setLand({ how: "start", region: "agent" });
	};

	// F6 and Shift+F6 go through the visible regions; the toggles' keys reach Studio from anywhere.
	const focusRegion = (region: Region, backwards: boolean) => {
		const el = element(region);
		// The strip has two places: "Show" of the request that waits, then the message field.
		if (el && region === "strip") {
			const [first, ...rest] = stripStops(el);
			if (first) return go(backwards ? (rest.at(-1) ?? first) : first);
		}
		// A request that waits is what the person comes for: its heading, never an answer (workspace interaction, section 4).
		const asks = el?.querySelector<HTMLElement>(
			`[data-agent-spot~="${AGENT_SPOT["needs-you"]}"]`,
		);
		if (el) go(drawn(asks) ? asks : (places.lastIn(region) ?? landing(el)));
	};

	const onKey = useEffectEvent((event: KeyboardEvent) => {
		if (isModifierAlone(event) || sent.has(event)) return;
		const platform = detectPlatform();
		const key = SHELL_KEYS.find(
			({ keys, scope }) =>
				matchesShortcut(event, keys, platform) &&
				reachesStudio(
					scope,
					focusKindOf(event.target),
					platform,
					boundByEditor(event, platform),
				),
		);
		// While a dialog asks, the window behind it is out of reach: none of the frame's keys acts. A popover is not modal and
		// lets them through. The key of the request does nothing else there either: a browser window would load the page anew
		// under the question.
		if (!paletteOpen && document.querySelector(MODAL)) {
			if (key?.id === "request") event.preventDefault();
			return;
		}
		// Whoever types, or goes somewhere else, has left the place they had in a region that was hidden. Showing and hiding
		// regions is not that.
		if (!key || !(key.id in TOGGLE_KEYS)) places.used();
		if (!key) return;
		// The palette holds the workspace behind it: its own keys close it, and the others wait.
		if (paletteOpen) {
			event.preventDefault();
			if (key.id === "palette") setPaletteOpen(false);
			return;
		}
		if (key.id === "region.next" || key.id === "region.previous") {
			event.preventDefault();
			event.stopPropagation();
			// While a sheet is open the window behind it is out of reach. The key goes to the sheet itself, which is the way
			// out of a terminal or an editor in it: Tab goes to its first control from there, and Escape closes it.
			if (sheet) {
				const open = element(sheet);
				if (open) go(open);
				return;
			}
			const at = activeControl();
			const from = (at && regionOf(at)) as Region | null;
			// The order is what can take focus, not what is stored: a region with no element (the inspector, with no viewer
			// open to draw it in) is not a stop, or F6 would stay where it is.
			const order = f6Order(shown).filter((region) => element(region));
			const backwards = key.id === "region.previous";
			const strip = from === "strip" ? element(from) : null;
			if (strip && at) {
				const stops = stripStops(strip);
				const here = at instanceof HTMLElement ? stops.indexOf(at) : -1;
				const next = backwards
					? stops[(here === -1 ? stops.length : here) - 1]
					: stops[here + 1];
				if (next && (here !== -1 || backwards)) return go(next);
			}
			focusRegion(nextRegion(order, from, backwards), backwards);
			return;
		}
		// A region that nothing has registered a view for has no key.
		if (key.id === "palette") {
			event.preventDefault();
			openPalette();
		} else if (key.id === "list") {
			if (!hosted.sidebar) return;
			event.preventDefault();
			goToList();
		} else if (key.id === "composer") {
			if (!hosted.agent) return;
			event.preventDefault();
			goToComposer();
		} else if (key.id === "request") {
			if (!hosted.agent) return;
			// Also where none waits: a browser window has a meaning of its own for this key, and it is to load the page anew.
			event.preventDefault();
			if (agentStatus === "needs-you") openAgentAtState();
		} else if (key.id === "new") {
			if (!newSession) return;
			event.preventDefault();
			newSession();
		} else if (key.id === "settings") {
			if (!onSettings) return;
			event.preventDefault();
			onSettings();
		} else if (hosted[key.id]) {
			event.preventDefault();
			toggle(key.id, "key");
		}
	});
	// Escape is for the topmost: a menu or a peek that is open takes it first (it has stopped the event by the time it
	// reaches the window in the bubble phase), then a sheet.
	const onEscape = useEffectEvent((event: KeyboardEvent) => {
		if (event.key !== "Escape" || event.defaultPrevented || !sheet) return;
		if (sent.has(event)) return;
		// In a terminal every key but the ones that always reach Studio goes to the terminal, and a terminal may use Escape.
		if (focusKindOf(event.target) === "terminal") return;
		event.preventDefault();
		closeSheet();
	});
	// A press on a control is using it, except on one that shows and hides a region.
	const onPress = useEffectEvent((event: PointerEvent) => {
		const on = event.target as Element;
		if (!isToggle(on)) places.used();
	});
	useEffect(() => {
		// In the capture phase, so that the keys that always reach Studio do so from inside an editor or a terminal.
		window.addEventListener("keydown", onKey, true);
		window.addEventListener("keydown", onEscape);
		window.addEventListener("pointerdown", onPress, true);
		return () => {
			window.removeEventListener("keydown", onKey, true);
			window.removeEventListener("keydown", onEscape);
			window.removeEventListener("pointerdown", onPress, true);
		};
	}, []);

	// A sheet holds focus: Tab goes round inside it, and focus that lands outside is brought back.
	useEffect(() => {
		if (!sheet) return;
		const region = element(sheet);
		if (!region) return;
		const onFocusIn = (event: FocusEvent) => {
			const target = event.target as HTMLElement | null;
			if (!target || region.contains(target)) return;
			// A menu opened from the sheet is drawn outside it and is part of it. A dialog lies over the sheet and holds focus
			// itself.
			if (
				target.closest(
					'[role="menu"], [data-radix-popper-content-wrapper], [role="dialog"], [role="alertdialog"]',
				)
			)
				return;
			// It went on to where it was owed.
			if (region.contains(document.activeElement)) return;
			places.goTo(region);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Tab") return;
			const stops = tabStops(region);
			if (stops.length === 0) return;
			const first = stops[0];
			const last = stops[stops.length - 1];
			const at = document.activeElement;
			if (event.shiftKey && (at === first || at === region)) {
				event.preventDefault();
				last.focus();
			} else if (!event.shiftKey && at === last) {
				event.preventDefault();
				first.focus();
			}
		};
		document.addEventListener("focusin", onFocusIn);
		region.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("focusin", onFocusIn);
			region.removeEventListener("keydown", onKey);
		};
	}, [sheet, element, places]);

	const toggles: Record<ToggleRegion, ToggleState> = useMemo(
		() => ({
			sidebar: {
				offered: hosted.sidebar,
				pressed:
					shown.band === "wide" ? stored.sidebarOpen : sheet === "sidebar",
			},
			dock: {
				offered: hosted.dock,
				pressed: shown.band === "narrow" ? sheet === "dock" : stored.dockOpen,
			},
			inspector: {
				offered: hosted.inspector,
				pressed:
					shown.band === "narrow"
						? sheet === "inspector"
						: stored.inspectorOpen,
			},
			agent: {
				offered: hosted.agent,
				pressed:
					shown.band === "narrow" ? shown.main === "agent" : stored.agentOpen,
			},
		}),
		[hosted, shown.band, shown.main, stored, sheet],
	);

	const api: ShellApi = {
		shown,
		stored,
		projectKey,
		sheet,
		closeSheet,
		resourceOpened,
		toggle: (region, by = "key") => toggle(region, by),
		toggles,
		setMain: (main) => showMain(main, "key"),
		openAgentAt,
		resetLayout: reset,
		windowButtons,
		inspector: null,
	};

	const setSize = (region: Sizable, size: number, persist: boolean) =>
		update({ [sizeField[region]]: size } as Partial<StoredLayout>, persist);

	// ---- The regions ---------------------------------------------------------------------------------------------------

	const { sidebar, agent, inspector, dock } = shown;
	// Below 868 px the title row stays in reach over the inspector's and the lower panel's sheets. The slide-over is as high as the
	// window, and the sidebar's toggle stays above it at its place.
	const underTitle = shown.titleRow.own ? SIZES.titleRow : 0;
	const modal = (name: SheetName) => sheet === name;

	const sidebarEl = hosted.sidebar && (
		<aside
			key="sidebar"
			data-region="sidebar"
			{...(modal("sidebar")
				? sheetRole(true, "complementary")
				: { role: "navigation" })}
			aria-label="Project"
			hidden={
				sidebar.placement === "closed" ||
				(sidebar.placement === "sheet" && !modal("sidebar"))
			}
			className={cn(
				"group/region focus-inside flex min-h-0 flex-col bg-ink [--fill:var(--ink-4)]",
				sidebar.placement === "docked" && "relative flex-none",
				modal("sidebar") &&
					"fixed inset-y-0 left-0 z-40 rounded-r-[14px] shadow-pop motion-safe:animate-in transition-none motion-safe:slide-in-from-left motion-safe:duration-150 forced-colors:border-r",
			)}
			style={{ width: sidebar.width }}
		>
			<RegionHeader
				movesWindow={windowButtons}
				name="Sidebar"
				region="sidebar"
				shown={sidebar.width}
				column={shown.columnHeight}
				limitsMax={sidebar.limits.max}
				resizable={sidebar.placement !== "sheet"}
				quietMenu
				onResize={(size) => setSize("sidebar", size, true)}
				onHide={modal("sidebar") ? undefined : () => toggle("sidebar", "press")}
			/>
			<SidebarContent
				project={project}
				onNewSession={newSession}
				onSearch={openPalette}
				onSettings={onSettings}
				sections={sidebarViews}
				folded={stored.folded}
				onFold={(id, folded) =>
					update({ folded: { ...stored.folded, [id]: folded } })
				}
			/>
			{sidebar.placement === "docked" && (
				<Divider
					region="sidebar"
					edge="right"
					label="Sidebar width"
					value={sidebar.width}
					limits={sidebar.limits}
					column={shown.columnHeight}
					onPreview={(size) => setSize("sidebar", size, false)}
					onCommit={commit}
					onCancel={cancel}
					onSet={(size) => setSize("sidebar", size, true)}
				/>
			)}
		</aside>
	);

	const agentDocked = agent.placement === "docked";
	const dockDocked = dock.placement === "docked";
	const narrow = shown.band === "narrow";
	const agentView = agentViews[0];

	const agentEl = agentView && (
		<aside
			key="agent"
			data-region="agent"
			aria-label="Agent panel"
			data-short={agent.short || undefined}
			hidden={!agentDocked}
			className={cn(
				"focus-inside relative flex min-h-0 flex-col bg-ink-2",
				narrow ? "min-w-0 flex-1" : "flex-none border-l border-line",
			)}
			style={narrow ? undefined : { width: agent.width }}
		>
			{agentDocked && !narrow && (
				<Divider
					region="agent"
					edge="left"
					label="Agent panel width"
					value={agent.width}
					limits={agent.limits}
					column={shown.columnHeight}
					onPreview={(size) => setSize("agent", size, false)}
					onCommit={commit}
					onCancel={cancel}
					onSet={(size) => setSize("agent", size, true)}
				/>
			)}
			<div
				// In a window with no room left for the four answers of a request it gives way, unless the person is in it.
				className="shrink-0 [[data-region]:has([data-tiny])_&]:not-focus-within:hidden"
				// The controls at the title row's right end lie over the end of this row.
				style={{ paddingRight: narrow ? undefined : "var(--title-end)" }}
			>
				<RegionHeader
					name="Agent panel"
					region="agent"
					movesWindow={windowButtons && !shown.titleRow.own}
					className={narrow ? undefined : "pr-0"}
					head={agentView.head?.() ?? agentView.title}
					shown={agent.width}
					column={shown.columnHeight}
					limitsMax={agent.limits.max}
					resizable={!narrow}
					viewEntries={agentView.menu}
					onResize={(size) => setSize("agent", size, true)}
					onHide={narrow ? undefined : () => toggle("agent", "press")}
				/>
			</div>
			<NoticeRoom />
			<div data-region-body className="min-h-0 flex-1 overflow-hidden">
				{agentView.render()}
			</div>
		</aside>
	);

	const inspectorOpenNow =
		inspector.placement === "docked" ||
		(inspector.placement === "sheet" && modal("inspector"));
	const inspectorEl = hosted.inspector && inspectorViews[0] && (
		<section
			key="inspector"
			data-region="inspector"
			{...sheetRole(modal("inspector"), "region")}
			aria-label="Inspector"
			hidden={!inspectorOpenNow}
			className={cn(
				"focus-inside flex min-h-0 flex-col bg-ink-2",
				inspector.placement === "docked" &&
					"relative flex-none border-l border-line",
				modal("inspector") &&
					"fixed z-40 rounded-l-[14px] shadow-pop motion-safe:animate-in transition-none motion-safe:slide-in-from-right motion-safe:duration-150 forced-colors:border-l",
			)}
			style={
				modal("inspector")
					? {
							top: underTitle,
							bottom: 0,
							right: 0,
							width: Math.min(inspector.width, win.width),
						}
					: { width: inspector.width }
			}
		>
			{inspector.placement === "docked" && (
				<Divider
					region="inspector"
					edge="left"
					label="Inspector width"
					value={inspector.width}
					limits={inspector.limits}
					column={shown.columnHeight}
					onPreview={(size) => setSize("inspector", size, false)}
					onCommit={commit}
					onCancel={cancel}
					onSet={(size) => setSize("inspector", size, true)}
				/>
			)}
			<RegionHeader
				name="Inspector"
				region="inspector"
				head={inspectorViews[0].title}
				shown={inspector.width}
				column={shown.columnHeight}
				limitsMax={inspector.limits.max}
				resizable={inspector.placement !== "sheet"}
				viewEntries={inspectorViews[0].menu}
				onResize={(size) => setSize("inspector", size, true)}
				onClose={() =>
					modal("inspector") ? closeSheet() : toggle("inspector", "press")
				}
			/>
			<div
				data-region-body
				className="focus-room min-h-0 flex-1 overflow-y-auto px-0"
			>
				{inspectorViews[0].render()}
			</div>
		</section>
	);

	const dockOpenNow =
		dock.placement === "docked" ||
		(dock.placement === "sheet" && modal("dock"));
	const dockEl = hosted.dock && dockView && (
		<section
			key="dock"
			data-region="dock"
			{...sheetRole(modal("dock"), "region")}
			aria-label="Lower panel"
			hidden={!dockOpenNow}
			className={cn(
				"focus-inside flex min-h-0 flex-col bg-ink-2",
				dockDocked && "relative flex-none border-t border-line",
				dockDocked && DIVIDER_ROOM,
				modal("dock") &&
					"fixed inset-x-0 bottom-0 z-40 rounded-t-[14px] shadow-pop motion-safe:animate-in transition-none motion-safe:slide-in-from-bottom motion-safe:duration-150 forced-colors:border-t",
			)}
			style={{ height: dock.height }}
		>
			{dock.placement === "docked" && (
				<Divider
					region="dock"
					edge="top"
					label="Lower panel height"
					value={dock.height}
					limits={dock.limits}
					column={shown.columnHeight}
					onPreview={(size) => setSize("dock", size, false)}
					onCommit={commit}
					onCancel={cancel}
					onSet={(size) => setSize("dock", size, true)}
				/>
			)}
			<RegionHeader
				name="Lower panel"
				region="dock"
				className="py-(--divider-room)"
				head={dockView.title}
				views={dockViews}
				current={dockView.id}
				onView={(id) => update({ dockView: id })}
				shown={dock.height}
				column={shown.columnHeight}
				limitsMax={dock.limits.max}
				resizable={dock.placement !== "sheet"}
				viewEntries={dockView.menu}
				onResize={(size) => setSize("dock", size, true)}
				onClose={() => (modal("dock") ? closeSheet() : toggle("dock", "press"))}
			/>
			<div
				data-region-body
				id={`dock-view-${dockView.id}`}
				{...(dockViews.length > 1
					? {
							role: "tabpanel",
							"aria-labelledby": `dock-tab-${dockView.id}`,
						}
					: {})}
				className="focus-room min-h-0 flex-1 overflow-y-auto px-0"
			>
				{dockView.render()}
			</div>
		</section>
	);

	/** What the frame itself offers in the palette. */
	const own: PaletteEntry[] = [
		...(newSession
			? [
					{
						id: "new-session",
						group: COMMANDS,
						label: "New session",
						shortcut: "Mod+N",
						onSelect: newSession,
					},
				]
			: []),
		...(
			[
				["sidebar", "Sidebar"],
				["dock", "Terminal, Jobs, History"],
				["inspector", "Inspector"],
				["agent", "Agent panel"],
			] as const
		)
			.filter(([region]) => hosted[region])
			.map(([region, name]) => ({
				id: `toggle-${region}`,
				group: COMMANDS,
				label: `${toggles[region].pressed ? "Hide" : "Show"} ${name}`,
				unseen: region === "dock" ? "toggle dock" : "toggle",
				shortcut: TOGGLE_KEYS[region],
				onSelect: () => toggle(region, "key"),
			})),
		...(hosted.agent && agentStatus === "needs-you"
			? [
					{
						id: "request",
						group: COMMANDS,
						label: "Go to the request",
						shortcut: REQUEST_KEY,
						onSelect: openAgentAtState,
					},
				]
			: []),
		{
			id: "reset-layout",
			group: COMMANDS,
			label: "Reset layout",
			onSelect: reset,
		},
		...(onSettings
			? [
					{
						id: "settings",
						group: COMMANDS,
						label: "Settings",
						shortcut: "Mod+,",
						onSelect: onSettings,
					},
				]
			: []),
	];

	return (
		<ShellContext.Provider value={{ ...api, inspector: inspectorEl || null }}>
			<div
				ref={root}
				data-shell
				data-band={shown.band}
				data-main={shown.main}
				className={cn(
					// Under forced colours a glyph takes the system's colour with the words beside it, whatever tone it has else.
					"fixed inset-0 grid min-w-0 overflow-hidden bg-ink text-chalk forced-colors:[&_svg]:text-inherit",
					shown.titleRow.own
						? "grid-rows-[var(--title-row-height)_minmax(0,1fr)]"
						: "grid-rows-[minmax(0,1fr)]",
				)}
				style={{
					// What the frame exposes to what it hosts.
					["--shell-agent-height" as string]: `${agent.height}px`,
					["--shell-canvas-height" as string]: `${shown.canvas.height}px`,
				}}
			>
				<TitleRow
					shown={shown}
					windowButtons={windowButtons}
					toggles={toggles}
					onToggle={(region) => toggle(region, "press")}
					sidebarOver={modal("sidebar")}
					onMain={(main) => showMain(main, "press")}
					attention={attention}
					noLimits={noLimits}
					onNoLimits={() => {
						noLimits?.onOpen?.();
						openAgentAt("preset");
					}}
					agentStatus={
						hosted.agent && !narrow && !agentDocked ? agentStatus : null
					}
					onAgentStatus={openAgentAtState}
					jobs={hosted.dock ? runningJobs : 0}
					onJobs={() => showDockView("jobs", "press")}
				/>
				<div className="relative flex min-h-0 min-w-0">
					{sidebarEl}
					{/* One sheet on the floor: its tone, its corners and one faint edge tell it, and no line. */}
					<div
						data-slot="sheet"
						className={cn(
							"relative flex min-h-0 min-w-0 flex-1 flex-col overflow-clip bg-ink-2",
							sidebar.placement === "docked" &&
								"rounded-l-lg shadow-[0_0_0_1px_var(--edge)] forced-colors:border-l",
						)}
					>
						<ShellNotice
							notice={notice}
							over={!shown.titleRow.own}
							onHeight={setNoticeHeight}
						/>
						<div className="flex min-h-0 min-w-0 flex-1">
							<div
								hidden={shown.canvas.hidden}
								className="flex min-h-0 min-w-0 flex-1 flex-col"
							>
								<main
									data-region="canvas"
									aria-label="Canvas"
									data-short={shown.canvas.short || undefined}
									data-split={shown.splitOffered || undefined}
									className={cn(
										"focus-inside flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
										dockDocked && DIVIDER_ROOM,
									)}
								>
									<h2 className="sr-only">Canvas</h2>
									<div className="flex min-h-0 min-w-0 flex-1 flex-col">
										{canvas}
									</div>
									{narrow && composerStrip && (
										<section
											data-region="strip"
											data-slot="composer-strip"
											aria-label="Message to the agent"
											className="focus-inside shrink-0 px-3 pb-3"
										>
											{composerStrip}
										</section>
									)}
								</main>
								{dockEl}
							</div>
							{agentEl}
						</div>
					</div>
				</div>
				{sheet && (
					<div
						aria-hidden
						data-slot="scrim"
						onClick={closeSheet}
						className="fixed inset-x-0 bottom-0 z-30 bg-scrim"
						style={{ top: sheet === "sidebar" ? 0 : underTitle }}
					/>
				)}
				<Palette
					open={paletteOpen}
					onOpenChange={setPaletteOpen}
					// The host's commands stand with the frame's, after what can be opened.
					entries={[
						...palette.filter((entry) => entry.group !== COMMANDS),
						...palette.filter((entry) => entry.group === COMMANDS),
						...own,
					]}
					find={onFind}
					onClosed={paletteClosed}
				/>
			</div>
		</ShellContext.Provider>
	);
}

export { DEFAULT_LAYOUT };
