// A peek: a small preview of a resource that opens beside what refers to it (docs/design/design-system.md, sections 6 and 8;
// docs/design/workspace-interaction.md, section 1). `PeekCardBody` is the card; `PeekCard` is the behaviour around an anchor.
//
// The rules, all from the design system's section 8:
// - While a request waits in the agent panel, a chip there opens its peek on a press or on focus and not for a pointer that rests
//   on it. A peek never lies on the request: it stands beside it, and in a window with no room beside it above the answers. One
//   that is open closes when a request arrives.
// - It opens after a short delay when the pointer moves onto its anchor, never when the anchor comes to rest under a pointer that
//   does not move (what was above it closed, or the list scrolled), and on keyboard focus when the person got there with a navigation key, once any
//   scrolling that the focus caused has come to rest. Focus that a closing menu or dialog handed back does not open it, and
//   neither does a pointer that was resting on the anchor while a menu closed under it.
// - It never takes focus when it opens. It is a real surface: it takes the pointer, stays open while the pointer is on it or
//   on its way to it, its text can be selected and copied, and a press on it never reaches what lies under it (or, in the
//   component tree, what the anchor sits in).
// - It closes when focus moves under it, the person scrolls it away from its anchor, presses anywhere else, or presses Escape. After Escape it stays
//   closed until focus or the pointer has moved on. Escape closes it before it closes anything below it. Only one is open.
// - For what has nothing to open, activating the anchor (`openOnActivate`) shows it at once and holds it until Escape, a press
//   elsewhere or focus leaving: the way to it by touch and by keyboard without waiting.
// - What assistive technology hears is one short sentence (`peekDescription`), always on the anchor; the card is for the eye,
//   and its preview is hidden from assistive technology.
import { Slot } from "@radix-ui/react-slot";
import type { LucideIcon } from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { growingButton } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { movedByKey, watchNavigationKeys } from "../navigation-key";
import { AgentText, agentWords } from "./AgentText";
import { ActorLabel, actorInLine, agentName, type ShownActor } from "./actors";
import { KindIcon, kindWord, type ShownKind } from "./kinds";
import { ErrorLine, LoadingWord } from "./marks";
import { usePortalContainer } from "./portal";
import { useDelayedFlag } from "./useDelayedFlag";

export type PeekContent = {
	kind: ShownKind;
	/** Its own glyph in place of the kind's, for what is no resource: the person's view. */
	icon?: LucideIcon;
	/** The title: the resource's name. */
	name: string;
	/** "v3". */
	version?: string;
	/** What is not current about it, in the words of the chip ("older · v2, now v4"), if anything is. */
	state?: string;
	/** Where it lives: "data/rna-001.fa". */
	path?: string;
	/** The last change and who made it. */
	lastChange?: { when: string; actor: ShownActor };
	/**
	 * What tells this one from others of its kind: its dataset, how long it is, its sequence, which is set in monospace. Each value
	 * says what it is, "72 nt"; `name` is for assistive technology, which has no layout to go by.
	 */
	facts?: readonly { name?: string; value: string; mono?: boolean }[];
	/** A rendering: a thumbnail, a few rows. */
	preview?: ReactNode;
	/** Or its first lines, as text. */
	firstLines?: string[];
	/**
	 * A sentence under the details, in the host's words: for a chip in the tray, exactly what will be sent; for a version that was
	 * not kept, why ("Studio copies a version into History only up to a size limit, and this file was over it"). The card only
	 * shows it.
	 */
	note?: ReactNode;
	/**
	 * What the state means for the agent, in one short sentence that assistive technology also hears in the anchor's description
	 * ("The agent cannot read it. Attach the current version."): the card shows it in `note`, which is the whole text.
	 */
	consequence?: string;
	/**
	 * The reference matches nothing in this project. The card shows no facts (kind, version, path, last change): nothing could
	 * make them true of it, and a card that showed another resource's facts over a sentence about this one misled a reader.
	 */
	unmatched?: boolean;
	status?: "ready" | "loading" | "empty" | "error";
	/** What failed, in the service's words. */
	error?: string;
};

/** Where it lives, unless its name says so or nothing is known of it. */
export const pathOf = ({ path, name, unmatched }: PeekContent) =>
	unmatched || path === name ? undefined : path;

/** "v2" as a sentence has it: "version 2". */
export const versionWord = (version?: string) =>
	version ? `version ${version.replace(/^v/i, "")}` : "that version";

/** Who last changed it, as a clause: "by Agent 1", "by you", "outside Studio". */
function changedBy(actor: ShownActor): string {
	switch (actor.kind) {
		case "outside":
			return actor.reportedBy
				? `outside Studio, as reported by ${agentName(actor.reportedBy)}`
				: "outside Studio";
		default:
			return `by ${actorInLine(actor)}`;
	}
}

/**
 * What assistive technology hears when focus lands on the anchor: the kind, the last change and who made it, and for an
 * unreadable reference what that means ("Artifact. Last changed by you, yesterday. The agent cannot read it. Attach the current
 * version."). The name is not in it, and neither is the state: the anchor's name says both ("Figure-2, older, version 2, now
 * version 4"), and a state read twice was a finding. The version is said here only when the name does not say it (a chip that is
 * current). Of a part of a record it says where the part is and how long. The preview (a sequence, a structure, a picture) is not in it either; it is for the eye, and the anchor's own action
 * opens the whole thing. A reference that matches nothing has no facts to say.
 */
export function peekDescription(content: PeekContent): string {
	const sentences: string[] = [];
	if (!content.unmatched) {
		const facts = [
			kindWord(content.kind),
			content.state || !content.version ? null : versionWord(content.version),
		].filter(Boolean);
		sentences.push(`${facts.join(", ")}.`);
		// Letter by letter a sequence would take the rest of the sentence with it.
		for (const { name, value, mono } of content.facts ?? [])
			if (!mono) sentences.push(`${name ? `${name} ` : ""}${value}.`);
		if (content.lastChange)
			sentences.push(
				`Last changed ${changedBy(content.lastChange.actor)}, ${content.lastChange.when}.`,
			);
		// A path is long to hear: only where nothing else is told.
		else if (pathOf(content)) sentences.push(`Path ${content.path}.`);
	}
	if (content.consequence) sentences.push(content.consequence);
	if (content.status === "loading") sentences.push("Loading the preview.");
	if (content.status === "error")
		sentences.push("The preview could not be loaded.");
	if (content.status === "empty") sentences.push("There is no preview.");
	return agentWords(sentences.join(" "));
}

/** The card's contents. `onRetry` draws a Retry button, which only a card that can take a click can use. */
export function PeekCardBody({
	content,
	onRetry,
	className,
}: {
	content: PeekContent;
	onRetry?: () => void;
	className?: string;
}) {
	const { status = "ready" } = content;
	const skeleton = useDelayedFlag(status === "loading");
	const hasPreview = Boolean(content.preview || content.firstLines?.length);
	const facts = content.unmatched ? [] : (content.facts ?? []);
	const told = facts.filter(({ mono }) => !mono).map(({ value }) => value);
	const path = pathOf(content);
	const sequence = facts.find(({ mono }) => mono)?.value;
	const hasRows =
		!content.unmatched && Boolean(content.version || content.lastChange);
	return (
		<div
			data-slot="peek-card-body"
			aria-busy={status === "loading" || undefined}
			className={cn("grid min-w-0 gap-2 text-sm text-chalk", className)}
		>
			{status === "loading" && (
				<div
					role="status"
					className="grid h-[52px] content-start gap-1 rounded-md bg-fill p-2"
				>
					{skeleton && (
						<>
							<div
								aria-hidden
								className="h-2.5 w-4/5 animate-pulse rounded-xs bg-line-2 forced-colors:hidden"
							/>
							<div
								aria-hidden
								className="h-2.5 w-3/5 animate-pulse rounded-xs bg-line-2 forced-colors:hidden"
							/>
							<div
								aria-hidden
								className="h-2.5 w-2/3 animate-pulse rounded-xs bg-line-2 forced-colors:hidden"
							/>
							<LoadingWord />
						</>
					)}
				</div>
			)}
			{status === "empty" && (
				<p className="rounded-md bg-fill p-2 text-quiet">
					No preview for this kind of file. Open it to see it.
				</p>
			)}
			{status === "error" && (
				<div className="grid gap-1.5 rounded-md bg-fill p-2">
					<ErrorLine>
						{content.error ?? "Studio could not load the preview in time."}
					</ErrorLine>
					{onRetry && (
						<button
							type="button"
							onClick={onRetry}
							className={cn(
								growingButton({ variant: "ghost", size: "sm" }),
								"w-fit text-chalk",
							)}
						>
							Retry
						</button>
					)}
				</div>
			)}
			{status === "ready" && hasPreview && (
				<div
					aria-hidden
					data-slot="peek-preview"
					className="max-h-[120px] overflow-hidden rounded-md bg-fill p-2"
				>
					{content.preview ??
						content.firstLines?.map((line, index) => (
							<div
								// biome-ignore lint/suspicious/noArrayIndexKey: lines of a text preview have no identity
								key={index}
								className="truncate font-mono text-xs leading-4 text-chalk"
							>
								{line}
							</div>
						))}
				</div>
			)}
			<div className="grid text-quiet">
				{/* Not a heading: a peek is a tooltip, and a heading inside it would take a place in the page's outline. */}
				<div
					data-slot="peek-title"
					className="flex gap-1.5 text-base font-semibold"
				>
					{/* On the first line of a long name. */}
					<span className="flex h-lh shrink-0 items-center">
						{content.icon ? (
							<content.icon aria-hidden className="size-4" />
						) : (
							<KindIcon kind={content.kind} />
						)}
					</span>
					<span className="min-w-0 text-chalk wrap-anywhere">
						<AgentText prose>{content.name}</AgentText>
					</span>
				</div>
				{/* Under the name, and not under its icon: what tells it from others needs no word before it. */}
				{told.length > 0 && (
					<p data-slot="peek-facts" className="pl-5.5 wrap-anywhere">
						<AgentText prose>{told.join(" · ")}</AgentText>
					</p>
				)}
				{sequence && (
					<p className="mt-1 pl-5.5 break-all font-mono text-xs/5 text-chalk">
						<AgentText>{sequence}</AgentText>
					</p>
				)}
				{path && (
					<p className="pl-5.5 break-all font-mono text-xs/5">
						<AgentText>{path}</AgentText>
					</p>
				)}
			</div>
			{hasRows && (
				// What kind of thing it is its icon and its name say.
				<dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
					{content.version && (
						<>
							<dt className="text-quiet">Version</dt>
							<dd className="tabular-nums">{content.version}</dd>
						</>
					)}
					{content.lastChange && (
						<>
							<dt className="text-quiet">Last change</dt>
							<dd>
								{/* Who, then when, with a separator in the words, so that "Agent 1" and "2 min ago" never run together. */}
								<ActorLabel
									actor={content.lastChange.actor}
									// Under "Last change" the word "changed" is already said.
									label={
										content.lastChange.actor.kind === "outside" &&
										!content.lastChange.actor.reportedBy
											? "Outside Studio"
											: undefined
									}
								/>
								<span className="tabular-nums text-quiet">
									{` · ${content.lastChange.when}`}
								</span>
							</dd>
						</>
					)}
				</dl>
			)}
			{content.note && <p className="text-quiet">{content.note}</p>}
		</div>
	);
}

// --- Behaviour -----------------------------------------------------------------------------------------------------

const OPEN_DELAY = 260;
const CLOSE_DELAY = 160;
/** Focus that scrolls the page: the peek opens once no scroll event has come for this long (and in the end after 800 ms). */
const SCROLL_REST = 100;
const SCROLL_REST_MAX = 800;
/** A pointer that arrives within this long of focus put there by script is the pointer of a menu that has just closed. */
const AFTER_SCRIPT_FOCUS = 700;

/** Where the pointer last was; and where it was when Escape closed a peek or an anchor came to it, until it has moved on. */
let pointerAt = { x: Number.NaN, y: Number.NaN };
let silencedAt: { x: number; y: number } | null = null;
/** How far the pointer moves before it is a person pointing again (a resting hand moves a pixel or two). */
const MOVED = 4;
let trackers = 0;
function trackPointer(event: PointerEvent) {
	pointerAt = { x: event.clientX, y: event.clientY };
	if (
		silencedAt &&
		Math.hypot(pointerAt.x - silencedAt.x, pointerAt.y - silencedAt.y) > MOVED
	)
		silencedAt = null;
}
function trackInput() {
	const end = watchNavigationKeys();
	if (trackers++ === 0)
		window.addEventListener("pointermove", trackPointer, true);
	return () => {
		end();
		if (--trackers === 0) {
			window.removeEventListener("pointermove", trackPointer, true);
			silencedAt = null;
		}
	};
}

/** The peek that is open: only one is, and opening another closes it. */
let openPeek: (() => void) | null = null;
/** A request arrives: what the person was looking at makes way for it. */
export const closeOpenPeek = () => openPeek?.();

/** The request that waits for an answer, if one is drawn. */
const waitingRequest = () =>
	[
		...document.querySelectorAll<HTMLElement>('[data-slot="request-card"]'),
	].find((card) => card.getClientRects().length > 0);

const inside = (x: number, y: number, box: DOMRect, margin = 0) =>
	x >= box.left - margin &&
	x <= box.right + margin &&
	y >= box.top - margin &&
	y <= box.bottom + margin;

export type PeekCardProps = {
	/** What the peek belongs to: one element that can take focus (a chip, a tab). It gets `aria-describedby`. */
	children: React.ReactElement;
	content: PeekContent;
	/**
	 * Activating the anchor (a click, Enter or Space, a tap) shows the card at once and keeps it until Escape, a press elsewhere
	 * or focus leaving; activating it again closes it. For what has nothing to open: it is how its peek is reached by touch. The
	 * anchor then has `aria-expanded`, and `aria-controls` the card while it is open.
	 */
	openOnActivate?: boolean;
	/** Over the anchor where it has room: under a word of a text it would lie on what is read next. */
	above?: boolean;
	/** Extra classes for the card. */
	className?: string;
};

/** A press, a double press, a context menu on the card is the card's: nothing the card sits in (in the component tree) hears it. */
const keep = (event: React.SyntheticEvent) => event.stopPropagation();

/**
 * Gives the one element in `children` a peek. The card is drawn in the portal container (the document's body unless a
 * gallery says otherwise), placed under the element or above it when there is no room, kept inside the window, and placed
 * again when its size changes (a card that opens while it loads grows when the preview arrives).
 */
export function PeekCard({
	children,
	content,
	openOnActivate = false,
	above = false,
	className,
}: PeekCardProps) {
	const id = useId();
	const descriptionId = `${id}-description`;
	const container = usePortalContainer();
	const anchor = useRef<HTMLElement | null>(null);
	const card = useRef<HTMLDivElement | null>(null);
	const [open, setOpen] = useState(false);
	const opener = useRef<"pointer" | "focus" | "activate">("pointer");
	const timers = useRef<{ open?: number; close?: number }>({});
	/** Escape or a press closed it: it stays closed until focus or the pointer has moved on. */
	const dismissed = useRef(false);
	/** When script last put focus on the anchor (a menu or a dialog handing it back). */
	const scriptFocusAt = useRef(Number.NEGATIVE_INFINITY);
	/** The person has pressed on the card, to select its text: it stays open until the press ends. */
	const selecting = useRef(false);
	/** A press gave the card focus: when it ends, focus goes back to the anchor. */
	const refocus = useRef(false);
	const settling = useRef<(() => void) | null>(null);
	/** Where the anchor was when the card was last placed: a scroll that moves it closes the card. */
	const placedAt = useRef<DOMRect | null>(null);

	useEffect(trackInput, []);

	const clearTimers = useCallback(() => {
		window.clearTimeout(timers.current.open);
		window.clearTimeout(timers.current.close);
		timers.current = {};
	}, []);
	const stopSettling = useCallback(() => {
		settling.current?.();
		settling.current = null;
	}, []);
	const close = useCallback(() => {
		clearTimers();
		stopSettling();
		// Focus that was on the card (a press on its text) goes back to the anchor, never to the page.
		if (card.current?.contains(document.activeElement)) anchor.current?.focus();
		if (openPeek === close) openPeek = null;
		setOpen(false);
	}, [clearTimers, stopSettling]);
	useEffect(
		() => () => {
			clearTimers();
			stopSettling();
			if (openPeek === close) openPeek = null;
		},
		[clearTimers, stopSettling, close],
	);

	// While open: where the pointer is, what moved, what was pressed. A layout effect, like the placing of the card: it runs
	// before the frame in which the card is first seen, so that an Escape pressed the moment the card appears is heard (in a
	// passive effect, which runs after that frame, nothing listened in between).
	useLayoutEffect(() => {
		if (!open) return;
		const onMove = (event: PointerEvent) => {
			if (opener.current !== "pointer" || selecting.current) return;
			const here = anchor.current?.getBoundingClientRect();
			const there = card.current?.getBoundingClientRect();
			const on =
				(here && inside(event.clientX, event.clientY, here, 2)) ||
				(there && inside(event.clientX, event.clientY, there, 2));
			if (on) {
				window.clearTimeout(timers.current.close);
				timers.current.close = undefined;
			} else if (timers.current.close === undefined)
				timers.current.close = window.setTimeout(close, CLOSE_DELAY);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			// The top of the stack closes first: nothing below the peek sees this Escape.
			event.stopImmediatePropagation();
			event.preventDefault();
			dismissed.current = true;
			// Closing it can put another chip under a pointer that has not moved (the card was covering it): no peek opens for any
			// chip until the pointer has moved.
			if (!Number.isNaN(pointerAt.x)) silencedAt = { ...pointerAt };
			close();
		};
		const onFocusIn = (event: FocusEvent) => {
			const to = event.target as Node;
			if (!anchor.current?.contains(to) && !card.current?.contains(to)) close();
		};
		const onPress = (event: PointerEvent) => {
			// A press on the card is the person selecting its text, not a press elsewhere.
			if (card.current?.contains(event.target as Node)) return;
			// A press on the anchor of a peek that opens on activation is its click: the click opens or closes it.
			if (openOnActivate && anchor.current?.contains(event.target as Node))
				return;
			dismissed.current = true;
			close();
		};
		const onRelease = () => {
			selecting.current = false;
			if (refocus.current) {
				refocus.current = false;
				anchor.current?.focus({ preventScroll: true });
			}
		};
		// Scrolling that takes the anchor away closes it. A scroll event arrives a frame after the scroll itself, so one that
		// the focus caused just before the card opened finds the anchor where the card was placed and changes nothing.
		const onScroll = () => {
			const was = placedAt.current;
			const now = anchor.current?.getBoundingClientRect();
			if (
				!was ||
				!now ||
				Math.abs(now.top - was.top) > 0.5 ||
				Math.abs(now.left - was.left) > 0.5
			)
				close();
		};
		document.addEventListener("pointermove", onMove);
		window.addEventListener("keydown", onKey, true);
		document.addEventListener("focusin", onFocusIn);
		document.addEventListener("pointerdown", onPress, true);
		window.addEventListener("pointerup", onRelease, true);
		window.addEventListener("pointercancel", onRelease, true);
		window.addEventListener("scroll", onScroll, true);
		window.addEventListener("resize", close);
		return () => {
			document.removeEventListener("pointermove", onMove);
			window.removeEventListener("keydown", onKey, true);
			document.removeEventListener("focusin", onFocusIn);
			document.removeEventListener("pointerdown", onPress, true);
			window.removeEventListener("pointerup", onRelease, true);
			window.removeEventListener("pointercancel", onRelease, true);
			window.removeEventListener("scroll", onScroll, true);
			window.removeEventListener("resize", close);
			selecting.current = false;
		};
	}, [open, close, openOnActivate]);

	// Place the card: under the anchor, or above it when there is more room there, inside the window. A fixed element
	// inside a transformed or contained ancestor is placed relative to that ancestor, so the position is corrected by what
	// the browser actually did.
	const place = useCallback(() => {
		const box = card.current;
		const target = anchor.current;
		if (!box || !target) return;
		const at = target.getBoundingClientRect();
		placedAt.current = at;
		const width = box.offsetWidth;
		const height = box.offsetHeight;
		const gap = 6;
		const below = window.innerHeight - at.bottom;
		const fitsAbove = at.top >= height + gap + 8;
		const top =
			!(above && fitsAbove) && (below >= height + gap + 8 || below >= at.top)
				? at.bottom + gap
				: at.top - gap - height;
		const to = {
			left: Math.max(8, Math.min(at.left, window.innerWidth - width - 8)),
			top: Math.max(8, top),
		};
		box.style.maxHeight = "";
		const request = waitingRequest();
		const asks = request?.getBoundingClientRect();
		if (
			request &&
			asks &&
			to.left < asks.right &&
			to.left + width > asks.left &&
			to.top < asks.bottom &&
			to.top + height > asks.top
		) {
			const beside = [asks.left - gap - width, asks.right + gap].find(
				(x) => x >= 8 && x + width <= window.innerWidth - 8,
			);
			if (beside === undefined) {
				// No room beside it: over what is above its answers, and no higher than that.
				const answers = request.querySelector('[role="group"] [data-answer]');
				const room = (answers ?? request).getBoundingClientRect().top - gap;
				to.top = Math.max(8, room - height);
				box.style.maxHeight = `${Math.max(0, room - 8)}px`;
			} else {
				to.left = beside;
				to.top = Math.max(
					8,
					Math.min(at.bottom, window.innerHeight - 8) - height,
				);
			}
		}
		box.style.left = `${to.left}px`;
		box.style.top = `${to.top}px`;
		const placed = box.getBoundingClientRect();
		box.style.left = `${to.left + (to.left - placed.left)}px`;
		box.style.top = `${to.top + (to.top - placed.top)}px`;
		box.style.visibility = "visible";
	}, [above]);
	// When it opens and whenever what it shows changes, and when its size changes for any other reason, or that of something
	// around its anchor: a line that comes above the panel, or a request that grows, moves the anchor without any scroll.
	// biome-ignore lint/correctness/useExhaustiveDependencies: `content` is what changes the card's size, `open` is when it exists
	useLayoutEffect(() => {
		if (open) place();
	}, [open, content, place]);
	useEffect(() => {
		const box = card.current;
		if (!open || !box || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(place);
		observer.observe(box);
		for (let el = anchor.current?.parentElement; el; el = el.parentElement)
			observer.observe(el);
		return () => observer.disconnect();
	}, [open, place]);

	const show = (by: "pointer" | "focus" | "activate") => {
		// Activating it is asking for it: Escape or a press before does not hold it back.
		if (by === "activate") dismissed.current = false;
		if (dismissed.current) return;
		// The pointer has not moved since Escape closed a peek, or since this anchor came to lie under it: it points at nothing.
		if (by === "pointer" && silencedAt) return;
		// The pointer of a menu that has just closed, resting on the anchor: not a person pointing at it.
		if (
			by === "pointer" &&
			performance.now() - scriptFocusAt.current < AFTER_SCRIPT_FOCUS
		) {
			dismissed.current = true;
			return;
		}
		if (openPeek && openPeek !== close) openPeek();
		openPeek = close;
		opener.current = by;
		setOpen(true);
	};

	// Focus put there by a key opens it where the chip comes to rest: the browser has scrolled the chip into view, and the
	// scroll events that follow neither cancel the peek nor close it.
	const showWhenScrollingRests = () => {
		stopSettling();
		const started = performance.now();
		let timer = 0;
		const finish = () => {
			stopSettling();
			show("focus");
		};
		const wait = () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(
				finish,
				performance.now() - started > SCROLL_REST_MAX ? 0 : SCROLL_REST,
			);
		};
		window.addEventListener("scroll", wait, true);
		settling.current = () => {
			window.removeEventListener("scroll", wait, true);
			window.clearTimeout(timer);
		};
		wait();
	};

	const armHover = () => {
		if (!open && timers.current.open === undefined)
			timers.current.open = window.setTimeout(() => {
				timers.current.open = undefined;
				show("pointer");
			}, OPEN_DELAY);
	};

	const target = anchor.current?.closest("[data-theme]");
	const host =
		container ??
		(target && target !== document.documentElement
			? (target as HTMLElement)
			: document.body);

	return (
		<>
			<Slot
				ref={anchor}
				aria-describedby={descriptionId}
				// An anchor that opens its peek on activation is a disclosure: it says whether the peek is open and which element it
				// is, so that a screen reader hears that something happened when it is activated. The card is there only while open.
				aria-expanded={openOnActivate ? open : undefined}
				aria-controls={openOnActivate && open ? id : undefined}
				onClick={() => {
					if (!openOnActivate) return;
					if (open && opener.current === "activate") close();
					else {
						clearTimers();
						show("activate");
					}
				}}
				onPointerEnter={(event: React.PointerEvent) => {
					if (event.pointerType === "touch") return;
					window.clearTimeout(timers.current.close);
					timers.current.close = undefined;
					// The pointer is where it was: the anchor came to it. It points at nothing until it moves.
					if (event.clientX === pointerAt.x && event.clientY === pointerAt.y)
						silencedAt = { ...pointerAt };
				}}
				// It opens for a pointer that moves on it.
				onPointerMove={(event: React.PointerEvent) => {
					if (event.pointerType === "touch" || open || dismissed.current)
						return;
					// On its way to an answer the pointer rests on chips.
					if (
						waitingRequest()
							?.closest('[data-slot="conversation"]')
							?.contains(event.currentTarget)
					)
						return;
					armHover();
				}}
				onPointerLeave={() => {
					window.clearTimeout(timers.current.open);
					timers.current.open = undefined;
					dismissed.current = false;
					// The pointer may be on its way to the card, which the next move will show; otherwise it is gone.
					if (open && opener.current === "pointer" && !selecting.current)
						timers.current.close = window.setTimeout(close, CLOSE_DELAY);
				}}
				onFocus={(event: React.FocusEvent<HTMLElement>) => {
					const byKeyboard =
						movedByKey() && event.currentTarget.matches(":focus-visible");
					if (byKeyboard) showWhenScrollingRests();
					else scriptFocusAt.current = performance.now();
				}}
				onBlur={(event: React.FocusEvent<HTMLElement>) => {
					// A press on the card moves focus to it: the peek stays.
					if (card.current?.contains(event.relatedTarget as Node | null))
						return;
					dismissed.current = false;
					close();
				}}
			>
				{children}
			</Slot>
			{createPortal(
				<>
					{/* The anchor's description: a few short sentences, always there. The card itself is for the eye. It is `hidden`, not
					    visually hidden: aria-describedby reads it either way, and a screen reader's browse mode no longer reads it as
					    loose sentences at the end of the page. */}
					<span id={descriptionId} hidden>
						{peekDescription(content)}
					</span>
					{open && (
						// biome-ignore lint/a11y/useKeyWithClickEvents: the card has no action of its own; its click handler only keeps the click from reaching what the card sits in
						<div
							ref={card}
							id={id}
							role="tooltip"
							tabIndex={-1}
							data-slot="peek-card"
							style={{ left: 0, top: 0, visibility: "hidden" }}
							onPointerDown={(event) => {
								selecting.current = true;
								event.stopPropagation();
							}}
							// A press on the card gives it focus (that is how the browser selects its text); when the press ends, focus goes
							// back to the chip it belongs to, so that Tab goes on from the chip and the peek closes when focus leaves it.
							// Moving it during the press would end the selection; moving it after leaves the selection as it is.
							onFocus={(event) => {
								if (event.target === card.current) refocus.current = true;
							}}
							onPointerUp={keep}
							onMouseDown={keep}
							onMouseUp={keep}
							onClick={keep}
							onDoubleClick={keep}
							onContextMenu={keep}
							onPointerLeave={() => {
								if (opener.current === "pointer" && !selecting.current)
									timers.current.close ??= window.setTimeout(
										close,
										CLOSE_DELAY,
									);
							}}
							className={cn(
								"fixed z-[60] w-[min(340px,calc(100vw-16px))] cursor-auto select-text overflow-y-auto floating rounded-xl px-3.5 py-3 shadow-pop outline-none",
								className,
							)}
						>
							<PeekCardBody content={content} />
						</div>
					)}
				</>,
				host,
			)}
		</>
	);
}
