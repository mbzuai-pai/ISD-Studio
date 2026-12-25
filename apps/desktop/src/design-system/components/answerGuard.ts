// An answer to a request is never given by accident (docs/design/workspace-interaction.md, section 4, "An answer counts"). The
// four answers let something run, and they come into view where a person is just pressing something else: a request arrives, takes
// the place of one that was answered, or is brought by "Show", by a toggle, by previous and next.
//
// So the answers wait for a second whenever they come into view, however they came there. The second begins when all of them are
// really in view: drawn, inside every part that clips them, and with nothing over them. It begins anew when something else has come
// under the pointer: they have moved, a dialog was over them, the panel was away, the window comes back to the front. After a menu
// or a popover they stand where the person had left them, and half a second is enough. So it is after a press that came too early:
// the second click of a double one is not a new press. And a press counts by when it began: one that began while they waited
// answers nothing, also when it is let go after that.
import {
	type RefObject,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";

/** How long the answers stand in view before one of them can be given, in ms. */
export const SETTLES = 1000;
/** And how long where they had been before: after a menu, and after a press that came too early. */
const BRIEF = 500;
/** So far, in px, is no move. */
const MOVED = 4;
/** How often it is looked where they are. A press looks too, so that nothing can happen between two looks. */
const EVERY = 100;

type Rect = { left: number; top: number; right: number; bottom: number };

/** What of an element's box is inside the window and inside every part that clips it. */
export function visiblePart(el: Element): Rect {
	const box = el.getBoundingClientRect();
	const part = {
		left: Math.max(box.left, 0),
		top: Math.max(box.top, 0),
		right: Math.min(box.right, document.documentElement.clientWidth),
		bottom: Math.min(box.bottom, document.documentElement.clientHeight),
	};
	for (let up = el.parentElement; up; up = up.parentElement) {
		const { overflowX, overflowY } = getComputedStyle(up);
		if (overflowX === "visible" && overflowY === "visible") continue;
		const clip = up.getBoundingClientRect();
		part.left = Math.max(part.left, clip.left);
		part.top = Math.max(part.top, clip.top);
		part.right = Math.min(part.right, clip.right);
		part.bottom = Math.min(part.bottom, clip.bottom);
	}
	return part;
}

/** Where the answers are, if every one of them is in view, whole, with nothing over it; otherwise null. */
function placeOf(group: HTMLElement | null): Rect[] | null {
	const all = [...(group?.querySelectorAll("button") ?? [])];
	if (!all.length) return null;
	for (const button of all) {
		const box = button.getBoundingClientRect();
		if (box.width === 0 || box.height === 0) return null;
		const part = visiblePart(button);
		if (
			part.left > box.left + 1 ||
			part.top > box.top + 1 ||
			part.right < box.right - 1 ||
			part.bottom < box.bottom - 1
		)
			return null;
		const on = document.elementFromPoint(
			(box.left + box.right) / 2,
			(box.top + box.bottom) / 2,
		);
		if (!button.contains(on)) return null;
	}
	return all.map((button) => button.getBoundingClientRect());
}

/** The answers themselves: a field over them that grows moves none of them. */
const moved = (before: readonly Rect[], now: readonly Rect[]) =>
	before.length !== now.length ||
	before.some((a, at) =>
		(["left", "top", "right", "bottom"] as const).some(
			(side) => Math.abs(a[side] - now[at][side]) > MOVED,
		),
	);

/** What can lie over the answers: a menu or a popover, or something that takes the whole window. */
const over = () => ({
	menu: document.querySelector("[data-radix-popper-content-wrapper]") !== null,
	window: document.querySelector('[aria-modal="true"]') !== null,
});

/** The keys that press a button. */
const presses = (event: KeyboardEvent) =>
	event.key === "Enter" || event.key === " ";

/**
 * The guard of the answers in `group`. `live` is whether they can be given now; `counts()` is asked by the handler of a click and
 * says whether the press that made it counts; `again()` begins the second anew; `held()` says whether the Enter or Space that is
 * being dealt with was down before. `onView` runs while the answers are in view: what else the person has in front of them then.
 */
export function useAnswerGuard(
	group: RefObject<HTMLElement | null>,
	onView?: () => void,
) {
	const [live, setLive] = useState(false);
	/** Where they stood when their time began, when that was, and when it is over. */
	const from = useRef<{ at: Rect[]; since: number; until: number } | null>(
		null,
	);
	/** Where they could be given last, while they are out of view, and what has lain over them since. */
	const lost = useRef<{ at: Rect[]; menu: boolean; window: boolean } | null>(
		null,
	);
	/** The press that is going on. Assistive technology clicks without one. */
	const press = useRef<"counts" | "refused" | null>(null);
	/** Whether the last Enter or Space was one that had been down already. */
	const wasHeld = useRef(false);
	const inView = useRef(onView);
	inView.current = onView;

	const look = useCallback(() => {
		const at = placeOf(group.current);
		const now = performance.now();
		if (!at) {
			const was = from.current;
			if (was && now >= was.until)
				lost.current = { at: was.at, menu: false, window: false };
			from.current = null;
			if (lost.current) {
				const { menu, window } = over();
				lost.current.menu ||= menu;
				lost.current.window ||= window;
			}
		} else {
			if (!from.current || moved(from.current.at, at)) {
				const had = lost.current;
				const brief = had?.menu && !had.window && !moved(had.at, at);
				from.current = {
					at,
					since: now,
					until: now + (brief ? BRIEF : SETTLES),
				};
			}
			// What stood there for a moment, while the panel was still finding its form, nobody has seen.
			else if (now - from.current.since >= 2 * EVERY) inView.current?.();
			lost.current = null;
		}
		const is = from.current !== null && now >= from.current.until;
		setLive(is);
		return is;
	}, [group]);
	const again = useCallback(() => {
		from.current = null;
		lost.current = null;
		look();
	}, [look]);
	/** A press came too early: what was under it stays, and the next one is a press of its own. */
	const wait = useCallback(() => {
		if (from.current)
			from.current.until = Math.max(
				from.current.until,
				performance.now() + BRIEF,
			);
		look();
	}, [look]);

	useEffect(() => {
		let timer: number | undefined;
		/** The keys that are down: one that goes down again is held, whatever the system says of it. */
		const down = new Set<string>();
		let away = false;
		const start = () => {
			window.clearInterval(timer);
			timer = window.setInterval(look, EVERY);
		};
		const begins = (event: Event, held = false) => {
			const on = event.target instanceof Element ? event.target : null;
			if (!group.current?.contains(on?.closest("button") ?? null)) return;
			press.current = look() && !held ? "counts" : "refused";
			// Not for a key that is held: it is the same press as before.
			if (press.current === "refused" && !held) wait();
		};
		const onPointerDown = (event: PointerEvent) => begins(event);
		const onKeyDown = (event: KeyboardEvent) => {
			if (!presses(event)) return;
			const held = event.repeat || down.has(event.key);
			wasHeld.current = held;
			// While Command is down a Mac does not tell when another key is let go.
			if (!event.metaKey) down.add(event.key);
			begins(event, held);
		};
		// The click comes with the release, and after it nothing is pressed any more.
		const ends = () =>
			window.setTimeout(() => {
				press.current = null;
			});
		const onKeyUp = (event: KeyboardEvent) => {
			if (event.key === "Meta") down.clear();
			down.delete(event.key);
			if (presses(event)) ends();
		};
		// In a window behind others nobody waits for the second. Focus in a frame of the page is still in this window.
		const onBlur = () => {
			if (document.hasFocus()) return;
			away = true;
			down.clear();
			window.clearInterval(timer);
		};
		// The press that brought the window to the front was for the window.
		const onFocus = () => {
			if (!away) return;
			away = false;
			again();
			start();
		};
		look();
		start();
		// A panel that is hidden and shown again between two looks has been away all the same.
		const observer = new ResizeObserver(() => look());
		const around = group.current?.parentElement;
		if (around) observer.observe(around);
		window.addEventListener("pointerdown", onPointerDown, true);
		window.addEventListener("pointerup", ends, true);
		window.addEventListener("pointercancel", ends, true);
		window.addEventListener("keydown", onKeyDown, true);
		window.addEventListener("keyup", onKeyUp, true);
		window.addEventListener("blur", onBlur);
		window.addEventListener("focus", onFocus);
		return () => {
			window.clearInterval(timer);
			observer.disconnect();
			window.removeEventListener("pointerdown", onPointerDown, true);
			window.removeEventListener("pointerup", ends, true);
			window.removeEventListener("pointercancel", ends, true);
			window.removeEventListener("keydown", onKeyDown, true);
			window.removeEventListener("keyup", onKeyUp, true);
			window.removeEventListener("blur", onBlur);
			window.removeEventListener("focus", onFocus);
		};
	}, [group, look, again, wait]);

	const counts = useCallback(() => {
		const was = press.current;
		press.current = null;
		if (was === "refused") return false;
		const is = look();
		if (!is) wait();
		return is;
	}, [look, wait]);
	const held = useCallback(() => wasHeld.current, []);
	return { live, counts, again, held };
}
