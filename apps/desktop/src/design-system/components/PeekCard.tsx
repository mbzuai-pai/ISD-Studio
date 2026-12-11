// A peek: a small preview of a resource that opens beside what refers to it (docs/design/design-system.md, sections 6 and 8;
// docs/design/workspace-interaction.md, section 1). `PeekCardBody` is the card; `PeekCard` is the behaviour around an anchor.
//
// The rules, all from the design system's section 8:
// - It opens on hover after a short delay, and on keyboard focus when the person got there with a navigation key. Focus
//   that a closing menu or dialog handed back does not open it.
// - It never takes focus and never takes a click: the pointer passes through it. It stays open while the pointer is on it
//   (decided by where the pointer is, not by hovering the card, because the card takes no pointer events).
// - It closes when focus moves under it or the person scrolls, presses anywhere, or presses Escape. After Escape it stays
//   closed until focus or the pointer has moved on. Escape closes it before it closes anything below it.
import { Slot } from "@radix-ui/react-slot";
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
import { cn } from "@/lib/utils";
import { type Actor, ActorLabel } from "./actors";
import { KindIcon, kindWord, type ResourceKind } from "./kinds";
import { ErrorLine, LoadingWord } from "./marks";
import { usePortalContainer } from "./portal";
import { useDelayedFlag } from "./useDelayedFlag";

export type PeekContent = {
	kind: ResourceKind;
	/** The title: the resource's name. */
	name: string;
	/** "v3". */
	version?: string;
	/** Where it lives: "data/rna-001.fa". */
	path?: string;
	/** The last change and who made it. */
	lastChange?: { when: string; actor: Actor };
	/** A rendering: a thumbnail, a few rows. */
	preview?: ReactNode;
	/** Or its first lines, as text. */
	firstLines?: string[];
	/** A sentence under the details: for a chip in the tray, exactly what will be sent. */
	note?: ReactNode;
	status?: "ready" | "loading" | "empty" | "error";
	/** What failed, in the service's words. */
	error?: string;
};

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
	return (
		<div
			data-slot="peek-card-body"
			aria-busy={status === "loading" || undefined}
			className={cn("grid min-w-0 gap-1.5 text-xs text-chalk", className)}
		>
			{status === "loading" && (
				<div className="grid h-[52px] content-start gap-1 rounded-sm border border-line bg-ink p-1.5">
					{skeleton && (
						<>
							<div
								aria-hidden
								className="h-2.5 w-4/5 animate-pulse rounded-xs bg-ink-3 forced-colors:hidden"
							/>
							<div
								aria-hidden
								className="h-2.5 w-3/5 animate-pulse rounded-xs bg-ink-3 forced-colors:hidden"
							/>
							<div
								aria-hidden
								className="h-2.5 w-2/3 animate-pulse rounded-xs bg-ink-3 forced-colors:hidden"
							/>
							<LoadingWord />
						</>
					)}
				</div>
			)}
			{status === "empty" && (
				<p className="rounded-sm border border-line bg-ink p-1.5 text-quiet">
					No preview for this kind of file. Open it to see it.
				</p>
			)}
			{status === "error" && (
				<div className="grid gap-1.5 rounded-sm border border-line bg-ink p-1.5">
					<ErrorLine>
						{content.error ?? "Studio could not load the preview in time."}
					</ErrorLine>
					{onRetry && (
						<button
							type="button"
							onClick={onRetry}
							className="inline-flex min-h-(--control-min-height-sm) w-fit items-center rounded-md border border-line-2 bg-ink-3 px-2.5 text-xs font-medium text-chalk hover:bg-ink-4"
						>
							Retry
						</button>
					)}
				</div>
			)}
			{status === "ready" && hasPreview && (
				<div className="max-h-[120px] overflow-hidden rounded-sm border border-line bg-ink p-1.5">
					{content.preview ??
						content.firstLines?.map((line, index) => (
							<div
								// biome-ignore lint/suspicious/noArrayIndexKey: lines of a text preview have no identity
								key={index}
								className="truncate font-mono text-2xs leading-4 text-chalk"
							>
								{line}
							</div>
						))}
				</div>
			)}
			<h4 className="flex items-center gap-1.5 text-[13px] font-medium">
				<KindIcon kind={content.kind} className="text-quiet" />
				<span className="min-w-0 break-words">{content.name}</span>
			</h4>
			<dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
				<dt className="text-quiet">Kind</dt>
				<dd>{kindWord(content.kind)}</dd>
				{content.version && (
					<>
						<dt className="text-quiet">Version</dt>
						<dd className="tabular-nums">{content.version}</dd>
					</>
				)}
				{content.path && (
					<>
						<dt className="text-quiet">Path</dt>
						<dd className="break-all font-mono text-2xs text-quiet">
							{content.path}
						</dd>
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
			{content.note && <p className="text-quiet">{content.note}</p>}
		</div>
	);
}

// --- Behaviour -----------------------------------------------------------------------------------------------------

const OPEN_DELAY = 260;
const CLOSE_DELAY = 160;
/** A key that moves focus counts for 400 ms: focus that arrives later was put there by script (a menu closing). */
const NAVIGATION_WINDOW = 400;

const navigationKeys = new Set([
	"Tab",
	"ArrowUp",
	"ArrowDown",
	"ArrowLeft",
	"ArrowRight",
	"Home",
	"End",
	"PageUp",
	"PageDown",
]);
const modifierKeys = new Set(["Shift", "Control", "Alt", "Meta"]);

let lastNavigationKey = Number.NEGATIVE_INFINITY;
let trackers = 0;
function trackKey(event: KeyboardEvent) {
	if (modifierKeys.has(event.key)) return;
	lastNavigationKey = navigationKeys.has(event.key)
		? performance.now()
		: Number.NEGATIVE_INFINITY;
}
function trackNavigationKeys() {
	if (trackers++ === 0) window.addEventListener("keydown", trackKey, true);
	return () => {
		if (--trackers === 0) window.removeEventListener("keydown", trackKey, true);
	};
}

const inside = (x: number, y: number, box: DOMRect, margin = 0) =>
	x >= box.left - margin &&
	x <= box.right + margin &&
	y >= box.top - margin &&
	y <= box.bottom + margin;

export type PeekCardProps = {
	/** What the peek belongs to: one element that can take focus (a chip, a tab). It gets `aria-describedby`. */
	children: React.ReactElement;
	content: PeekContent;
	/** Extra classes for the card. */
	className?: string;
};

/**
 * Gives the one element in `children` a peek. The card is drawn in the portal container (the document's body unless a
 * gallery says otherwise), placed under the element or above it when there is no room, and kept inside the window.
 */
export function PeekCard({ children, content, className }: PeekCardProps) {
	const id = useId();
	const container = usePortalContainer();
	const anchor = useRef<HTMLElement | null>(null);
	const card = useRef<HTMLDivElement | null>(null);
	const [open, setOpen] = useState(false);
	const opener = useRef<"pointer" | "focus">("pointer");
	const timers = useRef<{ open?: number; close?: number }>({});
	/** Escape or a press closed it: it stays closed until focus or the pointer has moved on. */
	const dismissed = useRef(false);

	useEffect(trackNavigationKeys, []);

	const clearTimers = useCallback(() => {
		window.clearTimeout(timers.current.open);
		window.clearTimeout(timers.current.close);
		timers.current = {};
	}, []);
	const close = useCallback(() => {
		clearTimers();
		setOpen(false);
	}, [clearTimers]);
	useEffect(() => clearTimers, [clearTimers]);

	// While open: where the pointer is, what moved, what was pressed.
	useEffect(() => {
		if (!open) return;
		const onMove = (event: PointerEvent) => {
			if (opener.current !== "pointer") return;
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
			close();
		};
		const onFocusIn = (event: FocusEvent) => {
			if (!anchor.current?.contains(event.target as Node)) close();
		};
		const onPress = () => {
			dismissed.current = true;
			close();
		};
		document.addEventListener("pointermove", onMove);
		window.addEventListener("keydown", onKey, true);
		document.addEventListener("focusin", onFocusIn);
		document.addEventListener("pointerdown", onPress, true);
		window.addEventListener("scroll", close, true);
		window.addEventListener("resize", close);
		return () => {
			document.removeEventListener("pointermove", onMove);
			window.removeEventListener("keydown", onKey, true);
			document.removeEventListener("focusin", onFocusIn);
			document.removeEventListener("pointerdown", onPress, true);
			window.removeEventListener("scroll", close, true);
			window.removeEventListener("resize", close);
		};
	}, [open, close]);

	// Place the card: under the anchor, or above it when there is more room there, inside the window. A fixed element
	// inside a transformed or contained ancestor is placed relative to that ancestor, so the position is corrected by what
	// the browser actually did.
	useLayoutEffect(() => {
		const box = card.current;
		const target = anchor.current;
		if (!open || !box || !target) return;
		const at = target.getBoundingClientRect();
		const width = box.offsetWidth;
		const height = box.offsetHeight;
		const gap = 6;
		const below = window.innerHeight - at.bottom;
		const top =
			below >= height + gap + 8 || below >= at.top
				? at.bottom + gap
				: at.top - gap - height;
		const left = Math.max(8, Math.min(at.left, window.innerWidth - width - 8));
		box.style.left = `${left}px`;
		box.style.top = `${Math.max(8, top)}px`;
		const placed = box.getBoundingClientRect();
		box.style.left = `${left + (left - placed.left)}px`;
		box.style.top = `${Math.max(8, top) + (Math.max(8, top) - placed.top)}px`;
		box.style.visibility = "visible";
	}, [open]);

	const show = (by: "pointer" | "focus") => {
		if (dismissed.current) return;
		opener.current = by;
		setOpen(true);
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
				aria-describedby={open ? id : undefined}
				onPointerEnter={(event: React.PointerEvent) => {
					if (event.pointerType === "touch") return;
					window.clearTimeout(timers.current.close);
					timers.current.close = undefined;
					if (!open && timers.current.open === undefined)
						timers.current.open = window.setTimeout(() => {
							timers.current.open = undefined;
							show("pointer");
						}, OPEN_DELAY);
				}}
				onPointerLeave={() => {
					window.clearTimeout(timers.current.open);
					timers.current.open = undefined;
					dismissed.current = false;
					// The pointer may be on its way to the card, which the next move will show; otherwise it is gone.
					if (open && opener.current === "pointer")
						timers.current.close = window.setTimeout(close, CLOSE_DELAY);
				}}
				onFocus={(event: React.FocusEvent<HTMLElement>) => {
					const byKeyboard =
						performance.now() - lastNavigationKey < NAVIGATION_WINDOW &&
						event.currentTarget.matches(":focus-visible");
					if (byKeyboard) show("focus");
				}}
				onBlur={() => {
					dismissed.current = false;
					close();
				}}
			>
				{children}
			</Slot>
			{open &&
				createPortal(
					<div
						ref={card}
						id={id}
						role="tooltip"
						data-slot="peek-card"
						style={{ left: 0, top: 0, visibility: "hidden" }}
						className={cn(
							"pointer-events-none fixed z-[60] w-[min(340px,calc(100vw-16px))] rounded-lg border border-line-2 bg-ink-2 px-2.5 py-2 shadow-[var(--shadow-pop)]",
							className,
						)}
					>
						<PeekCardBody content={content} />
					</div>,
					host,
				)}
		</>
	);
}
