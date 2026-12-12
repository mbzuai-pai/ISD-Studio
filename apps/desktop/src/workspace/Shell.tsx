// The workspace shell's frame (docs/design/design-system.md, section 4; docs/design/workspace-interaction.md, section 11):
// eight regions on their grounds, the dividers between them, the toggles and their keys, F6, the sheets of the narrower
// windows, and the status bar. It holds no view of its own: a region is offered only when something has registered a view
// for it (`views.ts`), and the canvas is the node the host gives it.
import { PanelLeft } from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { MenuEntry } from "@/design-system/components";
import { focusWithRing } from "@/design-system/focus";
import { detectPlatform, matchesShortcut } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import { clearanceOf } from "./clearance";
import {
	type SheetName,
	type ShellApi,
	ShellContext,
	type ToggleRegion,
} from "./context";
import { Divider } from "./Divider";
import {
	focusKindOf,
	keysBoundBy,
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
	type Sizable,
	type StoredLayout,
	shownLayout,
	sizeField,
} from "./layout";
import { Rail } from "./Rail";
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
	/** Settings, at the foot of the rail. */
	railFoot?: ReactNode;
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

const shows = (el: HTMLElement) =>
	el.getClientRects().length > 0 && !el.closest("[hidden]");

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

/** The control that has focus, or none: the page itself is not somewhere to go back to. */
function activeControl(): HTMLElement | null {
	const active = document.activeElement;
	return active instanceof HTMLElement &&
		active !== document.body &&
		active !== document.documentElement
		? active
		: null;
}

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

export function Shell({
	projectKey,
	registry = viewRegistry,
	project,
	search,
	railFoot,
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
	const opener = useRef<HTMLElement | null>(null);
	// Where focus goes after the next render: the region to land in, or the control of a toggle.
	const [land, setLand] = useState<string | null>(null);
	const lastFocus = useRef<Partial<Record<string, HTMLElement>>>({});

	const element = useCallback(
		(region: string) =>
			root.current?.querySelector<HTMLElement>(`[data-region="${region}"]`) ??
			null,
		[],
	);

	// A sheet that its window no longer has (the window grew, or its views went) is shut.
	useEffect(() => {
		if (sheet && shown[sheet].placement !== "sheet") setSheet(null);
	}, [sheet, shown]);

	const openSheet = useCallback(
		(name: SheetName, from?: HTMLElement | null) => {
			opener.current = from ?? activeControl();
			setSheet(name);
			setLand(`sheet:${name}`);
		},
		[],
	);
	const closeSheet = useCallback(() => {
		setSheet(null);
		setLand("opener");
	}, []);

	// Focus goes where the last action asked, once what it changed has been drawn.
	useLayoutEffect(() => {
		if (land === null) return;
		setLand(null);
		if (land === "opener") {
			const back = opener.current;
			opener.current = null;
			if (back?.isConnected && shows(back)) focusWithRing(back);
			else if (element("canvas")) focusRegion("canvas");
			return;
		}
		if (land.startsWith("sheet:")) {
			const name = land.slice(6);
			const region = element(name);
			if (!region) return;
			// The control the person last used in it, when it is still there, else the first one; and where the list was scrolled to
			// stays: a sheet that is always a sheet (868 to 1179 px) would otherwise lose the person's place at every opening.
			const last = lastFocus.current[name];
			const target =
				last?.isConnected && shows(last) && region.contains(last)
					? last
					: landing(region);
			focusWithRing(target, { preventScroll: true });
			return;
		}
		if (land.startsWith("toggle:")) {
			const toggle = root.current?.querySelector<HTMLElement>(
				`[data-toggle="${land.slice(7)}"]`,
			);
			if (toggle && shows(toggle)) focusWithRing(toggle);
			else focusRegion("canvas");
			return;
		}
		if (land === "inspector") {
			const region = element("inspector");
			if (region) focusWithRing(landing(region));
			return;
		}
		if (land === "region:agent") focusRegion("agent");
	});

	// Showing Agent below 868 px takes the canvas out of the window, and with it the dock's and the inspector's sheets, which are
	// drawn inside it: the sheet is shut, so that no scrim is left over the agent panel, and focus lands in the agent panel. It
	// does not matter which way Agent was shown: the key, the switch, or a command.
	useEffect(() => {
		if (
			shown.band === "narrow" &&
			shown.main === "agent" &&
			(sheet === "dock" || sheet === "inspector")
		) {
			opener.current = null;
			setSheet(null);
			setLand("region:agent");
		}
	}, [shown.band, shown.main, sheet]);

	// Focus never falls to the page (docs/design/design-system.md, section 8). A window that changes size, a region that goes, a
	// menu whose button has gone: when the control that had focus is no longer drawn, focus goes back to the control that opened
	// the sheet, else to the canvas, else to the agent panel where that is what is shown. A person who moves focus to the page
	// themselves (a click on nothing) has nothing to give back; a mouse button going down in the same task is how that is told
	// from a control that was taken away.
	const had = useRef<HTMLElement | null>(null);
	const pointerAt = useRef(Number.NEGATIVE_INFINITY);
	const armedAt = useRef(Number.NEGATIVE_INFINITY);
	const giveFocusBack = () => {
		// A sheet that is open is where focus belongs; its opener is for when it is shut.
		const open = sheet ? element(sheet) : null;
		if (open && shows(open)) {
			focusWithRing(landing(open));
			return;
		}
		const back = opener.current;
		opener.current = null;
		const canvas = element("canvas");
		if (back?.isConnected && shows(back)) focusWithRing(back);
		else if (canvas && shows(canvas)) focusRegion("canvas");
		else if (element("agent")) focusRegion("agent");
	};
	/**
	 * Where focus is when it should be somewhere: on the page, or on a control that is no longer drawn. Where the frame has just
	 * put it somewhere (`armedAt`) and something took it off again, as a menu's focus scope does a tick after the menu has gone,
	 * it is put back (`restore`). Anywhere else a page with no focus is what the person or the view left, and stays.
	 */
	const rescue = (restore: boolean) => {
		const before = had.current;
		if (!before || !document.hasFocus()) return;
		const now = activeControl();
		if (now && shows(now)) return;
		if (before.isConnected && shows(before)) {
			if (
				restore &&
				performance.now() - armedAt.current < 500 &&
				!before.matches(":disabled")
			)
				focusWithRing(before);
			return;
		}
		had.current = null;
		armedAt.current = performance.now();
		giveFocusBack();
	};
	const rescueNow = useRef(rescue);
	rescueNow.current = rescue;
	useEffect(() => {
		const onMouseDown = () => {
			pointerAt.current = performance.now();
		};
		const onIn = (event: FocusEvent) => {
			had.current =
				event.target instanceof HTMLElement && event.target !== document.body
					? event.target
					: null;
		};
		// Focus left for nowhere and the pointer did not do it: look again once what is going has gone. A menu's focus scope gives
		// focus back to the control that opened it a tick after the menu has closed, and when that control is hidden that is the
		// page too, so there is more than one look.
		const later = (restore: boolean) => {
			for (const delay of [0, 60, 200])
				setTimeout(() => rescueNow.current(restore), delay);
		};
		const onOut = (event: FocusEvent) => {
			if (event.relatedTarget !== null) return;
			if (performance.now() - pointerAt.current < 50) had.current = null;
			else later(true);
		};
		const onResize = () =>
			requestAnimationFrame(() => requestAnimationFrame(() => later(false)));
		document.addEventListener("mousedown", onMouseDown, true);
		document.addEventListener("focusin", onIn);
		document.addEventListener("focusout", onOut);
		window.addEventListener("resize", onResize);
		return () => {
			document.removeEventListener("mousedown", onMouseDown, true);
			document.removeEventListener("focusin", onIn);
			document.removeEventListener("focusout", onOut);
			window.removeEventListener("resize", onResize);
		};
	}, []);
	useEffect(() => {
		// A menu is drawn outside the region that has its button. If the button is hidden with its region, the menu has no place
		// to be: it closes as Escape closes it. (A button that is not there at all takes its menu with it.)
		for (const trigger of document.querySelectorAll<HTMLElement>(
			'[aria-haspopup="menu"][aria-expanded="true"]',
		)) {
			if (shows(trigger)) continue;
			document
				.getElementById(trigger.getAttribute("aria-controls") ?? "")
				?.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "Escape",
						bubbles: true,
						cancelable: true,
					}),
				);
		}
		rescue(false);
	});

	const setMain = useCallback((main: Main) => update({ main }), [update]);

	const toggle = useCallback(
		(region: ToggleRegion, from?: HTMLElement | null) => {
			const narrow = shown.band === "narrow";
			const regionElement = element(region);
			const inside = Boolean(
				regionElement?.contains(document.activeElement) &&
					document.activeElement !== document.body,
			);
			// A region that is closed while focus is in it hands focus to its toggle, never to the page.
			const closing = (open: boolean) => {
				if (open && inside) setLand(`toggle:${region}`);
			};
			if (region === "agent") {
				if (narrow)
					update({ main: shown.main === "agent" ? "canvas" : "agent" });
				else {
					closing(stored.agentOpen);
					update({ agentOpen: !stored.agentOpen });
				}
				return;
			}
			if (region === "sidebar") {
				if (shown.band === "wide") {
					closing(stored.sidebarOpen);
					update({ sidebarOpen: !stored.sidebarOpen });
				} else if (sheet === "sidebar") closeSheet();
				else openSheet("sidebar", from);
				return;
			}
			if (region === "dock") {
				if (!narrow) {
					closing(stored.dockOpen);
					update({ dockOpen: !stored.dockOpen });
				} else if (sheet === "dock") closeSheet();
				else {
					if (shown.main === "agent") update({ main: "canvas" });
					openSheet("dock", from);
				}
				return;
			}
			// The inspector. Its toggle is in a viewer's toolbar, and it is drawn in a viewer's body: with no viewer open (Start) the key
			// has nothing to open.
			if (!root.current?.querySelector("[data-viewer-body]")) return;
			if (narrow) {
				if (sheet === "inspector") closeSheet();
				else {
					if (shown.main === "agent") update({ main: "canvas" });
					openSheet("inspector", from);
				}
				return;
			}
			if (stored.inspectorOpen) {
				// Closed from inside it (Escape or its close button), focus returns to the toggle that opened it; closed by its key from
				// elsewhere, focus stays where the person is.
				closing(true);
				update({ inspectorOpen: false });
			} else {
				opener.current = from ?? activeControl();
				update({ inspectorOpen: true });
				// Over the viewer's body it takes focus; beside it, it takes none.
				if (
					!shown.inspector.pushes &&
					shown.canvas.width - stored.inspectorWidth < 360
				)
					setLand("inspector");
			}
		},
		[shown, stored, sheet, update, openSheet, closeSheet, element],
	);

	const pickSidebarView = useCallback(
		(id: string, from: HTMLElement | null) => {
			if (shown.band === "wide") {
				if (stored.sidebarOpen && sidebarView?.id === id)
					update({ sidebarOpen: false });
				else update({ sidebarView: id, sidebarOpen: true });
				return;
			}
			if (sheet === "sidebar" && sidebarView?.id === id) closeSheet();
			else {
				update({ sidebarView: id });
				openSheet("sidebar", from);
			}
		},
		[
			shown.band,
			stored.sidebarOpen,
			sidebarView,
			sheet,
			update,
			openSheet,
			closeSheet,
		],
	);

	// F6 and Shift+F6 go through the visible regions; the toggles' keys reach Studio from anywhere.
	const focusRegion = useCallback(
		(region: Region) => {
			// The rail belongs to the sidebar's stop: where the sidebar is not drawn, the stop lands on the rail.
			const target =
				region === "sidebar" && shown.sidebar.placement !== "docked"
					? "rail"
					: region;
			const el = element(target);
			if (!el) return;
			const last = lastFocus.current[target];
			if (last?.isConnected && shows(last) && el.contains(last)) {
				focusWithRing(last);
				return;
			}
			focusWithRing(landing(el));
		},
		[element, shown.sidebar.placement],
	);

	useEffect(() => {
		const onFocusIn = (event: FocusEvent) => {
			const target = event.target;
			if (!(target instanceof HTMLElement)) return;
			const region =
				target.closest<HTMLElement>("[data-region]")?.dataset.region;
			if (region && target.dataset.slot !== "divider")
				lastFocus.current[region] = target;
		};
		document.addEventListener("focusin", onFocusIn);
		return () => document.removeEventListener("focusin", onFocusIn);
	}, []);

	useEffect(() => {
		const platform = detectPlatform();
		const onKey = (event: KeyboardEvent) => {
			const focus = focusKindOf(event.target);
			for (const key of SHELL_KEYS) {
				if (!matchesShortcut(event, key.keys, platform)) continue;
				const bound = keysBoundBy(event.target).some((keys) =>
					matchesShortcut(event, keys, platform),
				);
				if (!reachesStudio(key.scope, focus, platform, bound)) return;
				if (key.id === "region.next" || key.id === "region.previous") {
					event.preventDefault();
					event.stopPropagation();
					// While a sheet is open the window behind it is out of reach.
					if (sheet) return;
					const where =
						document.activeElement instanceof HTMLElement
							? document.activeElement.closest<HTMLElement>("[data-region]")
									?.dataset.region
							: undefined;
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
				// A region with no view has no toggle and no key.
				if (!hosted[key.id]) return;
				event.preventDefault();
				toggle(key.id, null);
				return;
			}
		};
		// In the capture phase, so that the keys that always reach Studio do so from inside an editor or a terminal.
		window.addEventListener("keydown", onKey, true);
		// Escape is for the topmost: a menu or a peek that is open takes it first (it has stopped the event by the time it
		// reaches the window in the bubble phase), then a sheet, then the inspector that lies over the viewer.
		const onEscape = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			// In a terminal every key but the ones that always reach Studio goes to the terminal, and a terminal may use Escape.
			if (focusKindOf(event.target) === "terminal") return;
			if (sheet) {
				event.preventDefault();
				closeSheet();
			} else if (
				shown.inspector.placement === "docked" &&
				!shown.inspector.pushes &&
				element("inspector")?.contains(document.activeElement)
			) {
				event.preventDefault();
				toggle("inspector", null);
			}
		};
		window.addEventListener("keydown", onEscape);
		return () => {
			window.removeEventListener("keydown", onKey, true);
			window.removeEventListener("keydown", onEscape);
		};
	}, [shown, sheet, hosted, toggle, closeSheet, focusRegion, element]);

	// A sheet holds focus: Tab goes round inside it, and focus that lands outside is brought back.
	useEffect(() => {
		if (!sheet) return;
		const region = element(sheet);
		if (!region) return;
		const onFocusIn = (event: FocusEvent) => {
			const target = event.target as HTMLElement | null;
			if (!target || region.contains(target)) return;
			// A menu opened from the sheet is drawn outside it and is part of it.
			if (target.closest('[role="menu"], [data-radix-popper-content-wrapper]'))
				return;
			focusWithRing(landing(region));
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Tab") return;
			const stops = tabStops(region);
			if (stops.length === 0) return;
			const first = stops[0];
			const last = stops[stops.length - 1];
			if (event.shiftKey && document.activeElement === first) {
				event.preventDefault();
				last.focus();
			} else if (!event.shiftKey && document.activeElement === last) {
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
	}, [sheet, element]);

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

	const api: ShellApi = useMemo(
		() => ({
			shown,
			stored,
			projectKey,
			sheet,
			closeSheet,
			resourceOpened: () => {
				if (shown.band === "narrow" && shown.main === "agent")
					update({ main: "canvas" });
				closeSheet();
			},
			toggle: (region, opener) => toggle(region, opener ?? null),
			toggles,
			setMain,
			resetLayout: reset,
			setAgentSide: (side) => update({ agentSide: side }),
			inspector: null,
		}),
		[
			shown,
			stored,
			projectKey,
			sheet,
			closeSheet,
			toggle,
			toggles,
			setMain,
			reset,
			update,
		],
	);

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
				"flex flex-col bg-ink",
				sidebar.placement === "docked" &&
					"relative flex-none border-r border-line",
				modal("sidebar") &&
					"fixed z-40 border-r border-line shadow-pop motion-safe:animate-in motion-safe:slide-in-from-left motion-safe:duration-150",
			)}
			style={
				modal("sidebar")
					? { ...sheetOffsets, left: shown.rail.width, width: sidebar.width }
					: sidebar.placement === "docked"
						? {
								width: sidebar.width,
								// Its right edge is its own divider's; with the agent panel on the left its left edge is the agent panel's.
								...clearanceOf({
									start:
										agent.side === "left" &&
										agent.placement === "docked" &&
										shown.band !== "narrow",
									end: true,
								}),
							}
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
				className="focus-room min-h-0 flex-1 overflow-y-auto"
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

	// The canvas and the dock keep clear of a divider's centre: 12 px on a side that has one.
	const sidebarDocked = sidebar.placement === "docked";
	const leftDivider =
		sidebarDocked || (agentOnLeft && agentDocked && shown.band !== "narrow");
	const rightDivider = !agentOnLeft && agentDocked && shown.band !== "narrow";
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
				"relative flex min-h-0 flex-col bg-ink-2",
				shown.band === "narrow" ? "min-w-0 flex-1" : "flex-none",
				shown.band !== "narrow" &&
					(agentOnLeft ? "border-r border-line" : "border-l border-line"),
			)}
			style={
				shown.band === "narrow"
					? undefined
					: {
							width: agent.width,
							...clearanceOf({ start: !agentOnLeft, end: agentOnLeft }),
						}
			}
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
			data-over={
				(inspector.placement === "docked" && !inspector.pushes) || undefined
			}
			hidden={!inspectorOpenNow}
			className={cn(
				"flex min-h-0 flex-col bg-ink-2",
				inspector.placement === "docked" &&
					inspector.pushes &&
					"relative flex-none border-l border-line",
				inspector.placement === "docked" &&
					!inspector.pushes &&
					"absolute inset-y-0 right-0 z-20 border-l border-line shadow-pop",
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
					: {
							width: inspector.width,
							// Its divider is on its left edge; its right edge is the canvas's, whose clearance it inherits.
							...clearanceOf({ start: inspector.placement === "docked" }),
						}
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
					modal("inspector") ? closeSheet() : toggle("inspector", null)
				}
			/>
			<div
				data-region-body
				className="focus-room min-h-0 flex-1 overflow-y-auto"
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
				"flex min-h-0 flex-col bg-ink-2",
				dock.placement === "docked" &&
					"relative flex-none border-t border-line",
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
					: {
							height: dock.height,
							...clearanceOf({
								start: leftDivider,
								end: rightDivider,
								top: dock.placement === "docked",
							}),
						}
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
				className="focus-room min-h-0 flex-1 overflow-y-auto"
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
			onSelect: () =>
				pickSidebarView(
					view.id,
					root.current?.querySelector<HTMLElement>('[data-slot="top-menu"]') ??
						null,
				),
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
									onCheckedChange: () => toggle("dock", null),
								},
							]
						: []),
				] as MenuEntry[])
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
					onToggle={(region, from) => toggle(region, from)}
					main={shown.main}
					onMain={setMain}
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
							onPick={(view, from) => pickSidebarView(view.id, from)}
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
								className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-ink-2"
								style={clearanceOf({
									start: leftDivider,
									end: rightDivider,
									bottom: dockDocked,
								})}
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
