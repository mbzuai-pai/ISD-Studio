// The agent panel under its header (docs/design/design-system.md, section 4, "The agent panel's height"): the turns, which
// scroll; a request that waits, or what has to be read before the first message; and the composer, which is always in view. It
// decides three things, and nothing about what a turn or a message is.
//
// Who gives way in a short panel. The turns first, down to 120 px (72 while a request waits); then the composer, which becomes
// one row; then the lines of the request; and in the end everything above the composer scrolls as one, as it does in a panel
// under 480 px. How things look in each case is CSS under `data-low` and `data-one`, so that it can be tried and measured before
// it is drawn, and nothing jumps.
//
// What it follows. It shows the newest words while the person is at the end. Scrolling up stops that, and so does focus that the
// person puts on a line; focus that Studio puts there does not. Then the button "Latest" says how much is new.
//
// What stays where it is. While it does not follow, the first row in view keeps its place when something above it opens, folds
// or grows.
import { ArrowDown } from "lucide-react";
import {
	type FocusEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { growingButton } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { movedByKey } from "../navigation-key";

/** The least height of the turns, alone and beside a request that waits. */
const TURNS = { alone: 120, withRequest: 72 };
/** One line of the message field, how many it has at least and at most, and what stands above and below them; also in one row. */
const LINE = { height: 21, most: 8 };
const FIELD = { fewest: 2, around: 16 };
const FIELD_LOW = { fewest: 1, around: 12 };
/** So near to the end counts as the end. */
const AT_END = 24;
/** A group of the agent's actions, and what a person can be reading: the first of these in view keeps its place. */
const GROUP = "[data-slot=activity-group]";
const READ = [
	"[data-slot=person-message]",
	"[data-slot=prose] > *",
	`${GROUP} > button`,
	"[data-slot=activity-row]",
	"[data-slot=live-line]",
	"[data-slot=answer-record]",
	"[data-slot=artifact-card]",
	"[data-slot=turn-summary]",
].join(",");

export type ConversationProps = {
	/** The turns, oldest first, or an empty state. */
	children: ReactNode;
	/** How many things there are to read. What is added while the person reads further up is counted on "Latest". */
	count: number;
	/** The request that waits: a `RequestCard`. */
	request?: ReactNode;
	/** What has to be read before the first message: a `FirstMessageNotice`. */
	notice?: ReactNode;
	/** The message: a `Composer`. */
	composer: ReactNode;
	/** The panel is under 480 px high with its header. */
	short?: boolean;
	className?: string;
};

export function Conversation({
	children,
	count,
	request,
	notice,
	composer,
	short = false,
	className,
}: ConversationProps) {
	const root = useRef<HTMLDivElement>(null);
	const outer = useRef<HTMLDivElement>(null);
	const turns = useRef<HTMLDivElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const asks = useRef<HTMLDivElement>(null);
	const says = useRef<HTMLDivElement>(null);
	const writes = useRef<HTMLDivElement>(null);
	const sizes = useRef(new Map<Element, string>());

	const following = useRef(true);
	/** The person put focus on a line of the turns: it stays in view. */
	const held = useRef(false);
	const pressed = useRef(false);
	/** What is read: it keeps its place. If it goes, because its group folds, the group's line comes into view instead. */
	const kept = useRef<{ el: Element; top: number; group: Element | null }>(
		null,
	);
	/** Where the panel itself scrolled to: its own scrolling is not the person's, and says nothing about what they read. */
	const own = useRef<number | null>(null);
	const [behind, setBehind] = useState<{ since: number } | null>(null);
	const latest = useRef(count);
	latest.current = count;

	/** What scrolls: the turns, or in the last resort all that is above the composer. */
	const scroller = useCallback(
		() =>
			root.current?.hasAttribute("data-one") ? outer.current : turns.current,
		[],
	);
	/** Where the newest is: the end, or the start of a request that is higher than what there is to see. */
	const newest = useCallback(() => {
		const el = scroller();
		if (!el) return 0;
		const end = el.scrollHeight - el.clientHeight;
		const card = asks.current;
		return el === outer.current && card
			? Math.min(end, card.offsetTop - 8)
			: end;
	}, [scroller]);
	const follow = useCallback(() => {
		const el = scroller();
		if (!el || !following.current) return;
		el.scrollTop = Math.max(el.scrollTop, newest());
		// What grows before the browser tells of it (a row with "More" comes) is not the person going away from the end.
		own.current = el.scrollTop;
	}, [scroller, newest]);
	const keep = useCallback(() => {
		const el = scroller();
		const at = el?.getBoundingClientRect().top ?? 0;
		const first = [...(list.current?.querySelectorAll(READ) ?? [])].find(
			(row) => row.getBoundingClientRect().bottom > at + 1,
		);
		kept.current = first
			? {
					el: first,
					top: first.getBoundingClientRect().top - at,
					group: first.closest(GROUP),
				}
			: null;
	}, [scroller]);
	/** After something changed its height: go on with the newest, or keep what is being read where it is. */
	const settle = useCallback(() => {
		const el = scroller();
		if (!el) return;
		if (following.current) return follow();
		if (!kept.current) return;
		const { el: row, top, group } = kept.current;
		const at = (what: Element) =>
			what.getBoundingClientRect().top - el.getBoundingClientRect().top;
		if (row.isConnected && row.getClientRects().length > 0) {
			const moved = at(row) - top;
			if (Math.abs(moved) < 0.5) return;
			el.scrollTop += moved;
		} else if (group?.isConnected)
			el.scrollTop += Math.min(0, at(group) - AT_END);
		own.current = el.scrollTop;
	}, [scroller, follow]);

	/** Try each way in its order, and stay with the first that fits. */
	const fit = useCallback(() => {
		const panel = root.current;
		const write = writes.current;
		if (!panel || !write || panel.clientHeight === 0) return;
		const card = asks.current;
		const waits = card !== null;
		const least = waits ? TURNS.withRequest : TURNS.alone;
		const height = (el: Element | null | undefined) =>
			el instanceof HTMLElement ? el.offsetHeight : 0;
		/** What is not the turns, with the message at its least height: how much is written never moves the rest. */
		const taken = (low: boolean) => {
			const field = write.querySelector('[data-slot="message-field"]');
			const tray = low
				? write.querySelector('[data-slot="composer-tray"]')
				: null;
			const least = low ? FIELD_LOW : FIELD;
			return (
				height(asks.current) +
				height(says.current) +
				height(write) -
				height(field) -
				height(tray) +
				least.fewest * LINE.height +
				least.around
			);
		};
		// What the person has opened in a request is no reason for another way: it is folded while the ways are tried, and has the
		// room that is left then.
		if (card) {
			card.style.maxHeight = "";
			card.toggleAttribute("data-folded", true);
		}
		const ways = short ? [3] : waits ? [0, 1, 2, 3] : [0, 1, 3];
		for (const way of ways) {
			write.toggleAttribute("data-low", way > 0);
			card?.toggleAttribute("data-low", way > 1);
			panel.toggleAttribute("data-one", way > 2);
			if (panel.clientHeight - taken(way > 0) >= least) break;
		}
		// What is written may take what the turns have over their least height, also while a low panel shows the chips.
		const form = write.hasAttribute("data-low") ? FIELD_LOW : FIELD;
		const tray = write.querySelector('[data-slot="composer-tray"]');
		const room =
			panel.clientHeight -
			taken(form === FIELD_LOW) -
			(form === FIELD_LOW ? height(tray) : 0) -
			least;
		// Where all scrolls as one the turns have no least height.
		const lines = panel.hasAttribute("data-one")
			? LINE.most
			: form.fewest + Math.floor(room / LINE.height);
		write.style.setProperty(
			"--field-lines",
			String(Math.max(form.fewest, Math.min(LINE.most, lines))),
		);
		if (card) {
			const most =
				panel.clientHeight - height(write) - height(says.current) - least;
			const folded = height(card);
			card.toggleAttribute("data-folded", false);
			// Where all scrolls as one there is no room to give, and what is long scrolls in its own lines.
			if (!panel.hasAttribute("data-one"))
				card.style.maxHeight = `${Math.max(folded, most)}px`;
		}
		settle();
	}, [short, settle]);

	// After every change that comes from the host, before it is drawn.
	useLayoutEffect(fit);
	// And when the panel changes its size, or something in it does by itself: a tray that shows all its chips, a row that opens.
	useEffect(() => {
		const watched = [root, list, asks, says, writes].map((ref) => ref.current);
		const observer = new ResizeObserver((entries) => {
			let changed = false;
			for (const { target } of entries) {
				const size = `${target.clientWidth} ${target.clientHeight}`;
				changed ||= sizes.current.get(target) !== size;
				sizes.current.set(target, size);
			}
			if (changed) fit();
		});
		for (const el of watched) if (el) observer.observe(el);
		return () => observer.disconnect();
	});

	const onScroll = () => {
		const el = scroller();
		if (!el) return;
		if (own.current !== null && Math.abs(el.scrollTop - own.current) < 1)
			return;
		own.current = null;
		const end = newest() - el.scrollTop <= AT_END;
		if (end && !held.current) {
			following.current = true;
			setBehind(null);
		} else if (!end && following.current) {
			following.current = false;
			setBehind({ since: latest.current });
		}
		if (!following.current) keep();
	};
	const onFocus = (event: FocusEvent) => {
		if (event.target === turns.current || !(movedByKey() || pressed.current))
			return;
		held.current = true;
		if (!following.current) return;
		following.current = false;
		setBehind({ since: latest.current });
		keep();
	};
	const onBlur = (event: FocusEvent) => {
		if (turns.current?.contains(event.relatedTarget)) return;
		held.current = false;
		onScroll();
	};
	const toLatest = () => {
		held.current = false;
		following.current = true;
		// It scrolls with the render that this brings.
		setBehind(null);
	};
	const added = behind ? count - behind.since : 0;
	const [away, setAway] = useState(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: whether the end is in view changes with what there is to read
	useLayoutEffect(() => {
		const el = scroller();
		setAway(behind !== null && el !== null && newest() - el.scrollTop > AT_END);
	}, [behind, count, scroller, newest]);

	return (
		<div
			ref={root}
			data-slot="conversation"
			className={cn("group/panel flex h-full min-h-0 flex-col", className)}
		>
			<div
				ref={outer}
				onScroll={(event) => {
					if (event.target === outer.current) onScroll();
				}}
				className="relative flex min-h-0 flex-1 flex-col group-data-one/panel:block group-data-one/panel:overflow-y-auto group-data-one/panel:overscroll-contain scroll-py-2"
			>
				<div className="relative flex min-h-0 flex-1 flex-col group-data-one/panel:block">
					<div
						ref={turns}
						role="log"
						// The end of a turn and a request are announced by the host; words are not read out one by one as they come.
						aria-live="off"
						aria-label="Conversation"
						// biome-ignore lint/a11y/noNoninteractiveTabindex: what scrolls has to be reached with the keyboard
						tabIndex={0}
						onScroll={onScroll}
						onFocus={onFocus}
						onBlur={onBlur}
						onPointerDown={() => {
							// The focus that a press gives comes with it; focus that comes later is Studio's.
							pressed.current = true;
							window.setTimeout(() => {
								pressed.current = false;
							});
						}}
						className={cn(
							"focus-inside min-h-0 flex-1 overflow-y-auto overscroll-contain px-[max(16px,calc((100%-720px)/2))] pt-3 pb-4.5 [overflow-anchor:none]",
							// What focus goes to stands clear of the edges, where the text fades, with room for its ring.
							"scroll-pt-5 scroll-pb-7",
							"[mask-image:linear-gradient(transparent,black_14px,black_calc(100%-22px),transparent)] forced-colors:[mask-image:none]",
							// Its own ring stands inside its edge, where the text fades out.
							"focus-visible:[mask-image:none]",
							"group-data-one/panel:overflow-visible group-data-one/panel:[mask-image:none]",
						)}
					>
						<div ref={list} className="flex min-h-full flex-col">
							{children}
						</div>
					</div>
				</div>
				{away && (
					// In a panel that scrolls as one it stays at the foot of what is in view.
					<div className="pointer-events-none sticky bottom-0 z-1 h-0">
						<div className="absolute inset-x-0 bottom-2 flex justify-center">
							<button
								type="button"
								data-slot="latest"
								onClick={toLatest}
								className={cn(
									growingButton({ size: "sm" }),
									"pointer-events-auto floating rounded-full shadow-card",
								)}
							>
								Latest{added > 0 && ` · ${added} new`}
								<ArrowDown aria-hidden />
							</button>
						</div>
					</div>
				)}
				{request && (
					<div ref={asks} className="flex shrink-0 flex-col px-3 pb-2.5">
						{request}
					</div>
				)}
				{notice && (
					<div ref={says} className="shrink-0 px-3 pb-2.5">
						{notice}
					</div>
				)}
			</div>
			<div ref={writes} className="shrink-0 px-3 pb-3">
				{composer}
			</div>
		</div>
	);
}
