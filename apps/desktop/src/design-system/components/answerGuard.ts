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
//
// The second does not hold a person who presses slowly. A card that takes the place of one that was answered has its answers where
// the pointer still rests, and there the next press is for the request that has gone. So it answers nothing until the pointer has
// moved, or until the person has been told that this is another request.
import {
	type RefObject,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { footOf } from "./panelFit";

/** How long the answers stand in view before one of them can be given, in ms. */
export const SETTLES = 1000;
/** And how long where they had been before: after a menu, and after a press that came too early. */
const BRIEF = 500;
/** So far, in px, is no move of the answers. */
const MOVED = 4;
/** And so far the pointer moves when a person goes to an answer, and not when a hand only rests on it. */
const WENT = 8;
/** So long after a press is let go its click can come, in ms. */
const CLICK = 500;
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
		// A card's own row lies over its foot.
		const row =
			up instanceof HTMLElement && up.hasAttribute("data-card-body")
				? footOf(up)
				: 0;
		part.bottom = Math.min(part.bottom, clip.bottom - row);
	}
	return part;
}

/** Whether an answer is in view, whole, with nothing over it. */
function isInView(button: Element) {
	const box = button.getBoundingClientRect();
	if (box.width === 0 || box.height === 0) return false;
	const part = visiblePart(button);
	if (
		part.left > box.left + 1 ||
		part.top > box.top + 1 ||
		part.right < box.right - 1 ||
		part.bottom < box.bottom - 1
	)
		return false;
	const on = document.elementFromPoint(
		(box.left + box.right) / 2,
		(box.top + box.bottom) / 2,
	);
	return button.contains(on);
}

/** Where the answers are, if every one of them is in view; otherwise null. */
function placeOf(group: HTMLElement | null): Rect[] | null {
	const all = [...(group?.querySelectorAll("button") ?? [])];
	return all.length > 0 && all.every(isInView)
		? all.map((button) => button.getBoundingClientRect())
		: null;
}

/** So much of an answer in a list, in px, is enough to be in view: with large letters one can be higher than what is seen of it. */
const ENOUGH = 24;
/** So long after a list was scrolled, in ms, a press can still have been meant for what stood there before. */
const SCROLLED = 200;
/** Whether enough of an answer is inside what is seen of its list. What lies over it is another matter. */
function isInList(button: Element) {
	const { left, top, right, bottom } = visiblePart(button);
	return right > left && bottom - top >= ENOUGH;
}
/** Whether nothing lies over what is seen of an answer. */
function isFree(button: Element) {
	const { left, top, right, bottom } = visiblePart(button);
	return button.contains(
		document.elementFromPoint((left + right) / 2, (top + bottom) / 2),
	);
}

/** What stands under such a list and is no answer of it, and ends the question too. */
const underList = (list: HTMLElement | null) =>
	[
		...(list?.closest("[data-card]")?.querySelectorAll("[data-answer]") ?? []),
	].filter((button) => !list?.contains(button));

/**
 * Where the answers are in a list that scrolls with what is asked, and what stands under it, if one of them is in view and nothing
 * lies over any that is. Whoever scrolls the list has moved it themselves: the place of an answer is the one that it has in the list.
 */
function placeInList(list: HTMLElement | null): Rect[] | null {
	const all = [...(list?.querySelectorAll("button") ?? [])];
	const under = underList(list);
	const seen = [...all.filter(isInList), ...under];
	if (seen.length === 0 || !seen.every(isFree)) return null;
	const by = list?.closest("[data-card-body]")?.scrollTop ?? 0;
	return [
		...all.map((button) => {
			const { left, top, right, bottom } = button.getBoundingClientRect();
			return { left, top: top + by, right, bottom: bottom + by };
		}),
		...under.map((button) => button.getBoundingClientRect()),
	];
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

/** Where the pointer was last. A finger is nowhere between two presses, and says nothing here. */
let pointer: { x: number; y: number } | null = null;
let watched = false;
/** From the first card on, for a card may come long after the answer before it, and its pointer has rested since. */
function watchPointer() {
	if (watched) return;
	watched = true;
	const is = (event: PointerEvent) => {
		if (event.pointerType !== "touch")
			pointer = { x: event.clientX, y: event.clientY };
	};
	window.addEventListener("pointermove", is, { capture: true, passive: true });
	window.addEventListener("pointerdown", is, { capture: true, passive: true });
}

/** The request that was answered last in this window: whatever is asked after it is another one, unless that answer did not arrive. */
let answered: { request: string; answer: string } | undefined;
/** Whether a card for this request comes now after another one was answered. */
export const comesAfterAnAnswer = (request: string) =>
	answered !== undefined && answered.request !== request;
/** The answer that was given last, where it was one to this request: its card can have gone and come again since. */
export const lastAnswerTo = (request: string) =>
	answered?.request === request ? answered.answer : undefined;

/** Why a press on an answer gave none: it came too early, or it was for the request that stood here before. */
export type NoAnswer = "early" | "another";

/** The keys that press a button. */
const presses = (event: KeyboardEvent) =>
	event.key === "Enter" || event.key === " ";

/**
 * The guard of the answers in `group`. `live` is whether they can be given now; `refuses()` is asked by the handler of a click and
 * says why the press that made it does not count, or null if it does; `again()` begins the second anew; `gave()` is told when an
 * answer is given, to which request, and which one; `ready()` looks now whether one can be; `held()` says whether the Enter or Space that is being dealt with was down before. `another` is whether this
 * request came after another one was answered, and `scrolls` whether the answers are a list that scrolls. `onView` runs while the answers are in view: what else the person has in front of
 * them then.
 */
export function useAnswerGuard(
	group: RefObject<HTMLElement | null>,
	{
		another,
		scrolls = false,
		onView,
	}: { another: boolean; scrolls?: boolean; onView?: () => void },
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
	const press = useRef<"counts" | NoAnswer | null>(null);
	/** Whether the person can be about to answer the request before: until the pointer goes to an answer, or they have been told. */
	const mistakes = useRef(another);
	/** Whether the last Enter or Space was one that had been down already. */
	const wasHeld = useRef(false);
	/** Where the pointer was when the card came, and whether it has moved since. */
	const came = useRef(pointer);
	const went = useRef(false);
	const inView = useRef(onView);
	inView.current = onView;

	const look = useCallback(() => {
		const at = (scrolls ? placeInList : placeOf)(group.current);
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
	}, [group, scrolls]);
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
		let ending: number | undefined;
		/** The keys that are down: one that goes down again is held, whatever the system says of it. */
		const down = new Set<string>();
		let away = false;
		const start = () => {
			window.clearInterval(timer);
			timer = window.setInterval(look, EVERY);
		};
		const isOnOne = ({ target }: Event) => {
			const button = target instanceof Element && target.closest("button");
			const list = group.current;
			return (
				!!button &&
				!!list &&
				(list.contains(button) || (scrolls && underList(list).includes(button)))
			);
		};
		/** When the list was scrolled last: another answer has come under the pointer with that. */
		let scrolled = Number.NEGATIVE_INFINITY;
		const onScroll = ({ target }: Event) => {
			if (target instanceof Element && target.contains(group.current))
				scrolled = performance.now();
		};
		const begins = (event: Event, held = false) => {
			window.clearTimeout(ending);
			press.current = null;
			if (!isOnOne(event)) return;
			const slides =
				scrolls &&
				event.type === "pointerdown" &&
				performance.now() - scrolled < SCROLLED;
			press.current = look() && !held && !slides ? "counts" : "early";
			// Not for a key that is held: it is the same press as before.
			if (press.current === "early" && !held) wait();
		};
		const onPointerMove = (event: PointerEvent) => {
			// A finger, and a pen that does not hover, move only while they press.
			if (event.pointerType === "touch" || event.buttons !== 0) return;
			const at = came.current;
			went.current ||=
				!at || Math.hypot(event.clientX - at.x, event.clientY - at.y) >= WENT;
		};
		const onPointerDown = (event: PointerEvent) => {
			const goes = went.current && event.pointerType !== "touch";
			begins(event);
			if (mistakes.current && !goes && isOnOne(event))
				press.current = "another";
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (!presses(event)) return;
			const held = event.repeat || down.has(event.key);
			wasHeld.current = held;
			// While Command is down a Mac does not tell when another key is let go.
			if (!event.metaKey) down.add(event.key);
			begins(event, held);
		};
		// The click comes with the release, or for a finger a moment after it, when a timer of no length has long run. It takes the press
		// with it (`refuses`). One that never comes, because the press was let go elsewhere, leaves nothing behind for long.
		const ends = () => {
			window.clearTimeout(ending);
			ending = window.setTimeout(() => {
				press.current = null;
			}, CLICK);
		};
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
		watchPointer();
		look();
		start();
		// A panel that is hidden and shown again between two looks has been away all the same.
		const observer = new ResizeObserver(() => look());
		const around = group.current?.parentElement;
		if (around) observer.observe(around);
		window.addEventListener("scroll", onScroll, true);
		window.addEventListener("pointermove", onPointerMove, true);
		window.addEventListener("pointerdown", onPointerDown, true);
		window.addEventListener("pointerup", ends, true);
		window.addEventListener("pointercancel", ends, true);
		window.addEventListener("keydown", onKeyDown, true);
		window.addEventListener("keyup", onKeyUp, true);
		window.addEventListener("blur", onBlur);
		window.addEventListener("focus", onFocus);
		return () => {
			window.clearInterval(timer);
			window.clearTimeout(ending);
			observer.disconnect();
			window.removeEventListener("scroll", onScroll, true);
			window.removeEventListener("pointermove", onPointerMove, true);
			window.removeEventListener("pointerdown", onPointerDown, true);
			window.removeEventListener("pointerup", ends, true);
			window.removeEventListener("pointercancel", ends, true);
			window.removeEventListener("keydown", onKeyDown, true);
			window.removeEventListener("keyup", onKeyUp, true);
			window.removeEventListener("blur", onBlur);
			window.removeEventListener("focus", onFocus);
		};
	}, [group, scrolls, look, again, wait]);

	const refuses = useCallback((): NoAnswer | null => {
		const was = press.current;
		press.current = null;
		if (was === "another") {
			// They are told now, and the next press is for this request, after a whole second of it.
			mistakes.current = false;
			again();
			return "another";
		}
		if (was === "early") return "early";
		if (look()) return null;
		wait();
		return "early";
	}, [look, wait, again]);
	const gave = useCallback(
		(request: string, answer: string) => {
			answered = { request, answer };
			again();
		},
		[again],
	);
	const held = useCallback(() => wasHeld.current, []);
	return { live, ready: look, refuses, again, gave, held };
}
