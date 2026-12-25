// The workspace shell's frame (docs/design/design-system.md, section 4; docs/design/workspace-interaction.md, section 11):
// eight regions on their grounds, the dividers between them, the toggles and their keys, F6, the sheets of the narrower
// windows, and the status bar. It holds no view of its own: a region is offered only when something has registered a view
// for it (`views.ts`), and the canvas is the node the host gives it.
import { PanelLeft } from "lucide-react";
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
import type { MenuEntry } from "@/design-system/components";
import { type Focusable, ignoreActivationKeys } from "@/design-system/focus";
import {
	byPointer,
	isModifierAlone,
	watchNavigationKeys,
} from "@/design-system/navigation-key";
import { detectPlatform, matchesShortcut } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import {
	type By,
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
	reachesStudio,
	SHELL_KEYS,
	TOGGLE_KEYS,
	VIEW_KEYS,
} from "./keys";
import {
	DEFAULT_LAYOUT,
	f6Order,
	type Hosted,
	type Main,
	nextRegion,
	normalized,
	type Region,
	type Sizable,
	type StoredLayout,
	shownLayout,
	sizeField,
} from "./layout";
import {
	activeControl,
	createPlaces,
	drawn,
	isFocusable,
	isToggle,
	isTypedIn,
	regionOf,
	shows,
} from "./places";
import { Rail, type RailAction } from "./Rail";
import { RegionHeader } from "./RegionHeader";
import { StatusBar, type StatusItem } from "./StatusBar";
import {
	readLayout,
	resetLayout,
	type StorageLike,
	writeLayout,
} from "./storage";
import type { ToggleState } from "./ToggleButton";
import { TopBar } from "./TopBar";
import { useWindowSize } from "./useWindowSize";
import { useViews, type ViewRegistry, viewRegistry } from "./views";

export type ShellProps = {
	/** An opaque string that names the project: the key its layout is kept under. */
	projectKey: string;
	registry?: ViewRegistry;
	/** The project switcher. It is told when the bar has room only for an icon. */
	project: (iconOnly: boolean) => ReactNode;
	/** The search and command field (piece C). Below 868 px it is a button. */
	search?: (asButton: boolean) => ReactNode;
	/** Settings, at the foot of the rail, and at the end of the menu that the rail folds into. */
	railFoot?: readonly RailAction[];
	/** The canvas: tab groups, or a viewer. Its viewer body is a `ViewerBody`, where the inspector is drawn. */
	canvas: ReactNode;
	/** The one-line strip at the canvas's foot below 868 px (B04). */
	composerStrip?: ReactNode;
	status?: StatusItem[];
	/** What is waiting in each half of the Canvas | Agent switch, in words; a dot is drawn and the name says it. */
	attention?: { canvas?: string; agent?: string };
	/** More entries for the menu that the top bar is left with when the window is narrow. */
	menuEntries?: MenuEntry[];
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
const MODAL = '[aria-modal="true"]:not([data-region], [data-state="closed"])';

/** Where focus goes once what the last action changed has been drawn. */
type Landing = {
	/**
	 * `back`: where the person was before they came into this region. `last`: the control they last used in it, else the first
	 * one. `start`: its place to type, else the first control. `opened`: the viewer that shows what was opened.
	 */
	how: "back" | "last" | "start" | "opened";
	region: string;
};

/** The regions that are opened to type in: their key takes the person there. */
const TYPED_IN: readonly string[] = ["dock", "agent"];

const NO_ACTIONS: readonly RailAction[] = [];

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
 * What the two rows beside the dock's divider (the canvas's last and the dock's header) keep above and below their contents, so
 * that no control is within 4 px of its centre with a fine pointer and 12 px with a coarse one; half of the 1 px line is on
 * each side. With a fine pointer the rows are high enough already and nothing moves when the dock opens. A viewer's last row
 * says `py-(--divider-room)`; without a dock below it that is nothing.
 */
const DIVIDER_ROOM =
	"[--divider-room:3.5px] pointer-coarse:[--divider-room:11.5px]";

export function Shell({
	projectKey,
	registry = viewRegistry,
	project,
	search,
	railFoot = NO_ACTIONS,
	canvas,
	composerStrip,
	status = [],
	attention,
	menuEntries = [],
	storage,
}: ShellProps) {
	const win = useWindowSize();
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

	const sidebarView =
		sidebarViews.find((v) => v.id === stored.sidebarView) ?? sidebarViews[0];
	const dockView =
		dockViews.find((v) => v.id === stored.dockView) ?? dockViews[0];

	const root = useRef<HTMLDivElement>(null);
	const [sheet, setSheet] = useState<SheetName | null>(null);
	const [land, setLand] = useState<Landing | null>(null);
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

	/** Whether opening the sidebar on this view puts the cursor in its field. */
	const startsInField = (id: string | undefined) =>
		sidebarViews.some((view) => view.id === id && view.startsInField);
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
	/** A sheet holds focus, whoever opened it. */
	const openSheet = (name: SheetName, by: By, view = sidebarView?.id) => {
		setSheet(name);
		setLand({ how: "last", region: name });
		showing(name, by);
		if (name === "sidebar" && startsInField(view))
			setLand({ how: "start", region: name });
	};
	const closeSheet = () => {
		if (!sheet) return;
		places.leave(sheet);
		setSheet(null);
		setLand({ how: "back", region: sheet });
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
			const from = places.before(land.region);
			if (from) go(from, "back");
			else focusCanvas();
			return;
		}
		const region = element(land.region);
		if (!drawn(region)) return;
		const last = land.how === "last" ? places.lastIn(land.region) : null;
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
		l.timer = window.setTimeout(() => {
			l.timer = 0;
			l.give();
		}, HAND_BACK);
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
		// A menu is drawn outside the region that has its button. If the button is hidden with its region, the menu has no place
		// to be: it closes as Escape closes it. (A button that is not there at all takes its menu with it.)
		for (const trigger of document.querySelectorAll<HTMLElement>(
			'[aria-haspopup="menu"][aria-expanded="true"]',
		)) {
			if (shows(trigger)) continue;
			const menu = document.getElementById(
				trigger.getAttribute("aria-controls") ?? "",
			);
			if (menu) closeMenu(menu);
		}
		if (places.isLost()) lookSoon();
	});

	/** Below 868 px, show Canvas or Agent. */
	const showMain = (main: Main, by: By) => {
		if (shown.main !== main) {
			// The dock's and the inspector's sheets are drawn in the canvas and go with it.
			const inCanvas = sheet === "dock" || sheet === "inspector";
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
		update({ [`${region}Open`]: !open });
		if (open) hiding(region);
		else showing(region, by);
	};

	/** Show a view of the sidebar, and go into it if asked or if it starts in its field. */
	const showView = (id: string, go: boolean) => {
		update({
			sidebarView: id,
			...(shown.band === "wide" && { sidebarOpen: true }),
		});
		if (shown.band !== "wide") openSheet("sidebar", "press", id);
		else if (startsInField(id)) setLand({ how: "start", region: "sidebar" });
		else if (go) setLand({ how: "last", region: "sidebar" });
		else if (sidebarView?.id === id) showing("sidebar", "press");
		else places.used();
	};
	/** The rail's button of a view: it shows the view, and hides the sidebar that shows it. */
	const pickSidebarView = (id: string) => {
		const open = toggles.sidebar.pressed && sidebarView?.id === id;
		if (open) toggle("sidebar", "press");
		else showView(id, false);
	};
	/** To the message field, from anywhere. */
	const goToComposer = () => {
		setSheet(null);
		if (shown.band === "narrow") showMain("agent", "key");
		else if (!stored.agentOpen) update({ agentOpen: true });
		setLand({ how: "start", region: "agent" });
	};

	// F6 and Shift+F6 go through the visible regions; the toggles' keys reach Studio from anywhere.
	const focusRegion = (region: Region) => {
		// The rail belongs to the sidebar's stop: where the sidebar is not drawn, the stop lands on the rail.
		const target =
			region === "sidebar" && shown.sidebar.placement !== "docked"
				? "rail"
				: region;
		const el = element(target);
		if (el) go(places.lastIn(target) ?? landing(el));
	};

	const onKey = useEffectEvent((event: KeyboardEvent) => {
		if (isModifierAlone(event) || sent.has(event)) return;
		// While a dialog asks, the window behind it is out of reach: none of the frame's keys acts. A popover is not modal and
		// lets them through.
		if (document.querySelector(MODAL)) return;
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
		// Whoever types, or goes somewhere else, has left the place they had in a region that was hidden. Showing and hiding
		// regions is not that.
		if (!key || !(key.id in TOGGLE_KEYS)) places.used();
		if (!key) return;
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
			const where = at && regionOf(at);
			// The rail is part of the sidebar's stop.
			const from = ((where === "rail" ? "sidebar" : where) ??
				null) as Region | null;
			// The order is what can take focus, not what is stored: a region with no element (the inspector, with no viewer
			// open to draw it in) is not a stop, or F6 would stay where it is.
			const order = f6Order(shown).filter((region) =>
				element(
					region === "sidebar" && shown.sidebar.placement !== "docked"
						? "rail"
						: region,
				),
			);
			focusRegion(nextRegion(order, from, key.id === "region.previous"));
			return;
		}
		// A region or a view that nothing has registered has no key.
		if (key.id === "explorer" || key.id === "search") {
			if (!sidebarViews.some((view) => view.id === key.id)) return;
			event.preventDefault();
			showView(key.id, true);
		} else if (key.id === "composer") {
			if (!hosted.agent) return;
			event.preventDefault();
			goToComposer();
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
		if (!isToggle(on) && !on.closest("[data-rail-view]")) places.used();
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
		resourceOpened: () => {
			if (shown.band === "narrow" && shown.main === "agent")
				update({ main: "canvas" });
			setSheet(null);
			if (sheet || !byPointer()) setLand({ how: "opened", region: "canvas" });
		},
		toggle: (region, by = "key") => toggle(region, by),
		toggles,
		setMain: (main) => showMain(main, "key"),
		resetLayout: reset,
		setAgentSide: (side) => update({ agentSide: side }),
		inspector: null,
	};

	const setSize = (region: Sizable, size: number, persist: boolean) =>
		update({ [sizeField[region]]: size } as Partial<StoredLayout>, persist);

	// ---- The regions ---------------------------------------------------------------------------------------------------

	const { sidebar, agent, inspector, dock } = shown;
	const sheetOffsets = {
		top: shown.topbar.height,
		bottom: shown.status.height,
	};
	const modal = (name: SheetName) => sheet === name;

	const sidebarEl = hosted.sidebar && sidebarView && (
		<aside
			key="sidebar"
			data-region="sidebar"
			{...sheetRole(modal("sidebar"), "complementary")}
			aria-label="Sidebar"
			hidden={
				sidebar.placement === "closed" ||
				(sidebar.placement === "sheet" && !modal("sidebar"))
			}
			className={cn(
				"focus-inside flex flex-col bg-ink",
				sidebar.placement === "docked" &&
					"relative flex-none border-r border-line",
				modal("sidebar") &&
					"fixed z-40 border-r border-line shadow-pop motion-safe:animate-in motion-safe:slide-in-from-left motion-safe:duration-150",
			)}
			style={
				modal("sidebar")
					? { ...sheetOffsets, left: shown.rail.width, width: sidebar.width }
					: sidebar.placement === "docked"
						? { width: sidebar.width }
						: undefined
			}
		>
			<RegionHeader
				name="Sidebar"
				region="sidebar"
				views={sidebarViews}
				current={sidebarView.id}
				shown={sidebar.width}
				column={shown.columnHeight}
				limitsMax={sidebar.limits.max}
				resizable={sidebar.placement === "docked"}
				viewEntries={sidebarView.menu}
				onResize={(size) => setSize("sidebar", size, true)}
				onClose={modal("sidebar") ? closeSheet : undefined}
			/>
			<div
				data-region-body
				className="focus-room min-h-0 flex-1 overflow-y-auto px-0"
			>
				{sidebarView.render()}
			</div>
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

	const agentOnLeft = agent.side === "left";
	const agentDocked = agent.placement === "docked";

	const dockDocked = dock.placement === "docked";

	const agentDivider = agentDocked && shown.band !== "narrow" && (
		<Divider
			region="agent"
			edge={agentOnLeft ? "right" : "left"}
			label="Agent panel width"
			value={agent.width}
			limits={agent.limits}
			column={shown.columnHeight}
			onPreview={(size) => setSize("agent", size, false)}
			onCommit={commit}
			onCancel={cancel}
			onSet={(size) => setSize("agent", size, true)}
		/>
	);
	const agentEl = hosted.agent && agentViews[0] && (
		<aside
			key="agent"
			data-region="agent"
			aria-label="Agent panel"
			data-short={agent.short || undefined}
			hidden={!agentDocked}
			className={cn(
				"focus-inside relative flex min-h-0 flex-col bg-ink-2",
				shown.band === "narrow" ? "min-w-0 flex-1" : "flex-none",
				shown.band !== "narrow" &&
					(agentOnLeft ? "border-r border-line" : "border-l border-line"),
			)}
			style={shown.band === "narrow" ? undefined : { width: agent.width }}
		>
			{!agentOnLeft && agentDivider}
			<RegionHeader
				name="Agent panel"
				region="agent"
				views={agentViews}
				current={agentViews[0].id}
				shown={agent.width}
				column={shown.columnHeight}
				limitsMax={agent.limits.max}
				resizable={shown.band !== "narrow"}
				viewEntries={agentViews[0].menu}
				onResize={(size) => setSize("agent", size, true)}
			/>
			<div data-region-body className="min-h-0 flex-1 overflow-hidden">
				{agentViews[0].render()}
			</div>
			{agentOnLeft && agentDivider}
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
					"fixed z-40 border-l border-line shadow-pop motion-safe:animate-in motion-safe:slide-in-from-right motion-safe:duration-150",
			)}
			style={
				modal("inspector")
					? {
							...sheetOffsets,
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
				views={inspectorViews}
				current={inspectorViews[0].id}
				shown={inspector.width}
				column={shown.columnHeight}
				limitsMax={inspector.limits.max}
				resizable={inspector.placement === "docked"}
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
			aria-label="Dock"
			hidden={!dockOpenNow}
			className={cn(
				"focus-inside flex min-h-0 flex-col bg-ink-2",
				dockDocked && "relative flex-none border-t border-line",
				dockDocked && DIVIDER_ROOM,
				modal("dock") &&
					"fixed inset-x-0 z-40 border-t border-line shadow-pop motion-safe:animate-in motion-safe:slide-in-from-bottom motion-safe:duration-150",
			)}
			style={
				modal("dock")
					? {
							bottom: shown.status.height,
							left: shown.rail.width,
							height: dock.height,
						}
					: { height: dock.height }
			}
		>
			{dock.placement === "docked" && (
				<Divider
					region="dock"
					edge="top"
					label="Dock height"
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
				name="Dock"
				region="dock"
				views={dockViews}
				current={dockView.id}
				onView={(id) => update({ dockView: id })}
				shown={dock.height}
				column={shown.columnHeight}
				limitsMax={dock.limits.max}
				resizable={dock.placement === "docked"}
				viewEntries={dockView.menu}
				onResize={(size) => setSize("dock", size, true)}
				onClose={modal("dock") ? closeSheet : undefined}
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

	const railMenu: MenuEntry[] = [
		...sidebarViews.map((view) => ({
			id: `view-${view.id}`,
			label: view.title,
			icon: view.icon ?? PanelLeft,
			shortcut: VIEW_KEYS[view.id],
			onSelect: () => pickSidebarView(view.id),
		})),
		...menuEntries,
	];
	const compact = shown.topbar.tier === "compact";
	const menuEntriesAll: MenuEntry[] = [
		...railMenu,
		...(compact
			? ([
					{ type: "separator", id: "sep-toggles" },
					...(hosted.dock
						? [
								{
									id: "dock",
									type: "check" as const,
									label: "Dock",
									shortcut: TOGGLE_KEYS.dock,
									checked: sheet === "dock",
									onCheckedChange: () => toggle("dock", "press"),
								},
							]
						: []),
				] as MenuEntry[])
			: []),
		...(shown.rail.folded && railFoot.length > 0
			? [
					{ type: "separator" as const, id: "sep-foot" },
					...railFoot.map(({ id, ...action }) => ({
						...action,
						id: `foot-${id}`,
					})),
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
				data-agent-side={agent.side}
				className="fixed inset-0 grid min-w-0 overflow-hidden bg-ink text-chalk"
				style={{
					gridTemplateRows: `${shown.topbar.height}px minmax(0, 1fr) ${shown.status.height}px`,
					// What the frame exposes to what it hosts.
					["--shell-agent-height" as string]: `${agent.height}px`,
					["--shell-canvas-height" as string]: `${shown.canvas.height}px`,
				}}
			>
				<TopBar
					shown={shown}
					project={project}
					search={search}
					toggles={toggles}
					onToggle={(region) => toggle(region, "press")}
					main={shown.main}
					onMain={(main) => showMain(main, "press")}
					attention={attention}
					menuEntries={menuEntriesAll}
					showMenu={shown.rail.folded || (compact && menuEntriesAll.length > 0)}
				/>
				<div className="relative flex min-h-0 min-w-0">
					{shown.rail.shown && (
						<Rail
							views={sidebarViews}
							current={sidebarView?.id ?? null}
							open={
								shown.band === "wide" ? stored.sidebarOpen : sheet === "sidebar"
							}
							onPick={(view) => pickSidebarView(view.id)}
							foot={railFoot}
						/>
					)}
					<div className="relative flex min-h-0 min-w-0 flex-1">
						{agentOnLeft && agentEl}
						{sidebarEl}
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
									"focus-inside flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-ink-2",
									dockDocked && DIVIDER_ROOM,
								)}
							>
								<div className="flex min-h-0 min-w-0 flex-1 flex-col">
									{canvas}
								</div>
								{shown.band === "narrow" && composerStrip && (
									<div
										data-slot="composer-strip"
										className="shrink-0 border-t border-line bg-ink-2"
									>
										{composerStrip}
									</div>
								)}
							</main>
							{dockEl}
						</div>
						{!agentOnLeft && agentEl}
						{sheet && (
							<div
								aria-hidden
								data-slot="scrim"
								onClick={closeSheet}
								className="fixed z-30 bg-scrim"
								style={{
									...sheetOffsets,
									left: shown.rail.width,
									right: 0,
								}}
							/>
						)}
					</div>
				</div>
				<StatusBar items={status} iconsOnly={shown.status.iconsOnly} />
			</div>
		</ShellContext.Provider>
	);
}

export { DEFAULT_LAYOUT };
