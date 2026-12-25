// Where the person is in the window, and where they were (docs/design/design-system.md, section 8). A region that is hidden
// while focus is in it sends the person back to where they came from; one that is shown again gives them their place back. The
// frame asks here and moves focus only through here, so that its own moves are told from the person's.
import { controlOf } from "@/design-system/components/portal";
import { type Focusable, focusWithRing } from "@/design-system/focus";
import type { Main } from "./layout";

export const shows = (el: Element) =>
	el.getClientRects().length > 0 && !el.closest("[hidden]");

/** Still in the page, and drawn. */
export const drawn = <E extends Element>(el: E | null | undefined): el is E =>
	Boolean(el?.isConnected && shows(el));

export const isFocusable = (el: unknown): el is Focusable =>
	el instanceof HTMLElement || el instanceof SVGElement;

/** The control that has focus, or none: the page itself is not somewhere to go back to. */
export function activeControl(): Focusable | null {
	const active = document.activeElement;
	return isFocusable(active) &&
		active !== document.body &&
		active !== document.documentElement
		? active
		: null;
}

/**
 * A menu is drawn outside every region and stands for the button that opened it, which had no focus if the pointer did. So is a
 * popover, which stands for the control it is at.
 */
export function homeOf(el: Focusable): Focusable {
	const menu = el.closest('[role="menu"]');
	const button = menu
		? document.querySelector(`[aria-controls="${CSS.escape(menu.id)}"]`)
		: controlOf(el);
	return isFocusable(button) ? homeOf(button) : el;
}

/** The region an element is in; a menu's and a popover's is that of its button. */
export const regionOf = (el: Focusable): string | undefined =>
	homeOf(el).closest<HTMLElement>("[data-region]")?.dataset.region;

/** A button that shows or hides a region: a toggle, a half of the Canvas | Agent switch, the agent's state, the running jobs. */
export const isToggle = (el: Element) =>
	el.closest('[data-toggle], [data-opens], [data-slot="main-switch"]') !== null;

/** A button that hides the region it is in. */
const isCloser = (el: Element) => el.closest("[data-closes-region]") !== null;

/** A place where the person types: a field, a document, an editor, a terminal. */
export const isTypedIn = (el: Focusable) =>
	el.matches(
		'input:not([type="checkbox"], [type="radio"], [type="button"]), textarea, [contenteditable]:not([contenteditable="false"])',
	) || el.closest("[data-key-scope]") !== null;

/**
 * Focus on a region itself: a landmark with a name, where Enter does nothing and from where Tab goes to its first control. It
 * is not left a place that a press on its text would give focus to.
 */
function focusItself(region: HTMLElement) {
	if (!focusWithRing(region, { preventScroll: true })) return;
	const onBlur = () => {
		// The window lost focus, and the region did not.
		if (document.activeElement === region) return;
		region.removeEventListener("blur", onBlur);
		region.removeAttribute("tabindex");
	};
	region.addEventListener("blur", onBlur);
}

/** The page, among the names of the regions. */
const PAGE = "";

export type Places = ReturnType<typeof createPlaces>;

export function createPlaces() {
	/** The control that has focus or had it last, and its region; for what is in none, a dialog, the region before it. */
	let had: Focusable | null = null;
	let hadIn: string | null = null;
	/** Of Canvas and Agent, the one that has the person or had them last. */
	let main: Main | null = null;
	/**
	 * Where the person was in each region they have been in, a control or the region itself; the region they were in last is last.
	 * Never a toggle: whoever goes back to one and types on would press it with the space bar.
	 */
	const trail = new Map<string, Focusable | null>();
	/** They put focus on the page. It is a stop of the trail once they come into another region from there. */
	let onPage = false;
	/** For each region, the control they last used in it. */
	const last = new Map<string, Focusable>();
	/** The regions that were hidden with the person in them, and the selection in a part that is edited as a document. */
	const left = new Map<string, Range | null>();
	/** The frame is moving focus, and not the person: on, to where something is, or back to where they were. */
	let own: "on" | "back" | null = null;

	return {
		/** Focus has come to this element. */
		arrived(target: Focusable) {
			// The person has used something else: nobody is waiting for their place any more. (A window that comes back to the front
			// says again what has focus.)
			if (!own && target !== had) left.clear();
			had = target;
			const region = regionOf(target);
			if (!region) return;
			if (onPage && region !== hadIn) {
				trail.delete(PAGE);
				trail.set(PAGE, null);
			}
			onPage = false;
			hadIn = region;
			if (region === "agent") main = "agent";
			else if (["canvas", "strip", "inspector", "dock"].includes(region))
				main = "canvas";
			const home = homeOf(target);
			if (!isToggle(home)) {
				trail.delete(region);
				trail.set(region, home);
			}
			// A control to come back to: not the region itself, not a divider, and not the button that hides the region, which the
			// space bar would press again.
			if (
				!home.matches("[data-region], [data-slot=divider]") &&
				!isCloser(home)
			)
				last.set(region, home);
		},
		/** The person let go of the button on nothing: they put focus on the page, and it is not lost. */
		released() {
			if (activeControl() || !drawn(had)) return;
			had = null;
			onPage = true;
		},
		/** The person did something that is not showing or hiding a region. */
		used: () => left.clear(),
		goTo(el: Focusable, options?: FocusOptions, way: "on" | "back" = "on") {
			own = way;
			if (el instanceof HTMLElement && el.dataset.region !== undefined)
				focusItself(el);
			else focusWithRing(el, options);
			own = null;
		},

		/** This region is about to be hidden: whether the person is in it. */
		leave(region: string): boolean {
			const at = activeControl();
			if (!at || regionOf(at) !== region) {
				left.delete(region);
				return false;
			}
			const selection = document.getSelection();
			left.set(
				region,
				at instanceof HTMLElement &&
					at.isContentEditable &&
					selection &&
					selection.rangeCount > 0
					? selection.getRangeAt(0).cloneRange()
					: null,
			);
			return true;
		},
		/** The person was in it when it was hidden, and has used nothing since. */
		isAwaited: (region: string) => left.has(region),
		/** Give a document its selection back; a field keeps its own. */
		restoreSelection(region: string) {
			const range = left.get(region);
			left.delete(region);
			if (!range) return;
			const selection = document.getSelection();
			selection?.removeAllRanges();
			selection?.addRange(range);
		},
		/**
		 * Where the person was before they came into this region: in the region they were in last that is still drawn, the control
		 * they were on, else the one they used last there, else the region itself. None if they came from the page.
		 */
		before(region: string): Focusable | null {
			for (const [name, at] of [...trail].reverse()) {
				if (name === region) continue;
				if (name === PAGE) return null;
				const itself = document.querySelector(
					`[data-region="${CSS.escape(name)}"]`,
				);
				const used = [at, last.get(name)].find(
					(el) => el !== itself && drawn(el) && !isToggle(el),
				);
				if (used) return used;
				if (isFocusable(itself) && drawn(itself)) return itself;
			}
			return null;
		},
		lastIn(region: string): Focusable | null {
			const control = last.get(region);
			return drawn(control) ? control : null;
		},
		get main() {
			return main;
		},
		set main(value: Main | null) {
			main = value;
		},

		/** The control that had focus is gone, or no longer drawn, and focus is nowhere. */
		isLost: () => had !== null && !drawn(had) && !drawn(activeControl()),
		/** The control that had focus is no longer in the page. */
		isGone: () => had !== null && !had.isConnected,
		/** The region focus was lost in. It is looked for once. */
		takeLost(): string | null {
			had = null;
			return hadIn;
		},
	};
}
