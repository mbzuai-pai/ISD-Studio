// The agent panel under its header (docs/design/design-system.md, section 4, "The agent panel's height"): the turns, which
// scroll; a request that waits, or what has to be read before the first message; and the composer, which is always in view. It
// decides three things, and nothing about what a turn or a message is.
//
// Who gives way in a short panel. The turns first, down to 120 px; then the composer, which becomes one row; and in the end
// everything above the composer scrolls as one, as it does in a panel under 480 px. While a request waits its four answers are in
// view whatever happens, with the words under them, and its command stands whole for as long as there is room: the turns give way
// down to 72 px, then the agent's reason, the composer, then the command, which scrolls, and in the end the turns altogether. How
// things look in each case is CSS under `data-low`, `data-one` and `data-away`, so that it can be tried and measured before it is
// drawn, and nothing jumps.
//
// What a request stands on does not move under the hand. How the panel gave way for a request stays as it is once its answers can
// be given, until the person changes the size of the panel or answers.
//
// What it follows. It shows the newest words while the person is at the end. Scrolling up stops that, and so does focus that the
// person puts on a line, and marking words in the turns; focus that Studio puts there does not. Then the button "Latest" says how
// much is new.
//
// What stays where it is. While it does not follow, the first row in view keeps its place when something above it opens, folds
// or grows.
import { ArrowDown } from "lucide-react";
import {
	type FocusEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { growingButton } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { movedByKey } from "../navigation-key";
import { AIR, FOOT_ROW, PanelFit, tellHeights } from "./panelFit";

/** The least height of the turns, alone and beside a request that waits; and what shows less than a line of them. */
const TURNS = { alone: 120, withRequest: 72, none: 52 };
/** One line of the message field, how many it has at least and at most, and what stands above and below them; also in one row. */
const LINE = { height: 21, most: 8 };
const FIELD = { fewest: 2, around: 16 };
const FIELD_LOW = { fewest: 1, around: 12 };
/** How a panel gives way to a request, in this order. */
const WAYS = [
	// The turns, and the agent's reason.
	{ low: false, tight: false, away: false },
	// The composer.
	{ low: true, tight: false, away: false },
	// The command.
	{ low: true, tight: true, away: false },
	// What is left of the turns.
	{ low: true, tight: true, away: true },
] as const;
/** So near to the end counts as the end. */
const AT_END = 24;
/** For so long (ms) a scroll can be on its way to where the end was when it set out. */
const ON_ITS_WAY = 500;
/** What is brought into sight stands this far from the edges of the turns, where they fade. */
const CLEAR = 22;
/** Three lines of what the agent says, with the room above and below them. */
const FEW_LINES = 100;
/** A row of Studio's own sentence over a command: of a long one as many stand there as have room. */
const SAYS = 20;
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

/**
 * Where a card scrolls above its answers, what is in sight at first ends on something whole, the command or a fact, with the row
 * under it that names the rest. What is left of the room goes to the command, and what a whole command does not need the card does
 * not take. Where nothing but the command has room it is cut, and the names stand in the row of its own button: it loses no line.
 */
function endOnALine(card: HTMLElement) {
	const body = card.querySelector<HTMLElement>("[data-card-body]");
	if (!body) return;
	body.style.removeProperty("--more");
	if (body.scrollHeight <= body.clientHeight + 1) return;
	const give = (px: number) => body.style.setProperty("--more", `${px}px`);
	/** Less of the room than there is, but for a little air. */
	const leave = (px: number) => {
		if (px > AIR)
			card.style.maxHeight = `${Number.parseFloat(card.style.maxHeight) - px + AIR}px`;
	};
	const command = body.querySelector<HTMLElement>(
		"[data-slot=request-command]",
	);
	const below = (part: Element) =>
		part.getBoundingClientRect().bottom -
		body.getBoundingClientRect().top +
		body.scrollTop;
	const fold = Math.max(0, body.clientHeight - FOOT_ROW);
	if (command) {
		const [whole, least, line] = ["--whole", "--least", "--line"].map((name) =>
			Number.parseFloat(command.style.getPropertyValue(name)),
		);
		const room = body.clientHeight - below(command) + command.offsetHeight;
		const after = body.querySelector(
			"[data-slot=hidden-parts], [data-slot=hidden-characters], dd, [data-answer]",
		);
		if (whole > room - FOOT_ROW && (!after || below(after) > fold + 1)) {
			// There can be next to no room for it. A line of it stands between the rows that say what is above it and below it all the
			// same, and the card scrolls to it.
			const style = getComputedStyle(command);
			const rows = ["--above", "--under"].reduce(
				(px, name) => px + Number.parseFloat(style.getPropertyValue(name)),
				3 * line,
			);
			const has = Math.max(Math.min(room, whole - line), Math.min(rows, whole));
			give(has - least);
			leave(room - has);
			return;
		}
	}
	/** What stands between the last part that is whole and the row that names the others; nothing where all of it is in sight. */
	const left = () => {
		if (body.scrollHeight <= body.clientHeight + 1) return 0;
		const ends = [
			...body.querySelectorAll(
				"[data-card-heading], [data-lines], [data-slot=hidden-parts], [data-slot=hidden-characters], dd, [data-answer]",
			),
		]
			.map(below)
			.concat(
				[...body.querySelectorAll("[data-slot=request-says]")].flatMap((says) =>
					Array.from(
						{ length: Math.round((says as HTMLElement).offsetHeight / SAYS) },
						(_, row) => below(says) - row * SAYS,
					),
				),
			)
			.filter((end) => end <= fold + 1);
		return ends.length > 0 ? Math.max(0, fold - Math.max(...ends)) : fold;
	};
	give(left());
	leave(left());
}

export type ConversationProps = {
	/** The turns, oldest first, or an empty state. */
	children: ReactNode;
	/** How many things there are to read. What is added while the person reads further up is counted on "Latest". */
	count: number;
	/**
	 * How often the person did something that stands at the end of the turns: a message that a turn answers at once, or an answer that
	 * they gave while they read further up. With each the turns go to their end.
	 */
	sent?: number;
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
	sent = 0,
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
	/** How the panel gave way for the request that is shown, and at what size: a way out of `WAYS`. */
	const given = useRef<{ card: Element; size: string; way: number } | null>(
		null,
	);

	const following = useRef(true);
	/** The person put focus on a line of the turns: it stays in view. */
	const held = useRef(false);
	/** Words in the turns are marked: what is marked is read or about to be copied, and stays where it is. */
	const marked = useRef(false);
	const pressed = useRef(false);
	/** "Latest": while it has focus it stays, and nothing scrolls. */
	const latestButton = useRef<HTMLButtonElement>(null);
	/** What is read: it keeps its place. If it goes, because its group folds, the group's line comes into view instead. */
	const kept = useRef<{
		el: Element;
		top: number;
		group: Element | null;
		/** What scrolled then, and how far it was. */
		within: Element | null;
		scrolled: number;
	}>(null);
	/** How high the turns were when they last came to rest. */
	const room = useRef(0);
	/** Where the panel itself scrolled to: its own scrolling is not the person's, and says nothing about what they read. */
	const own = useRef<number | null>(null);
	/** Where the end was when the turns last stood at it or were scrolled. */
	const end = useRef<number | null>(null);
	/** Where a scroll of the person's has got to that is still close to the end. */
	const leaving = useRef<number | null>(null);
	/** Where the end is, and where it was a moment ago, with when it left there. */
	const ends = useRef({ at: 0, were: [] as { at: number; left: number }[] });
	const [behind, setBehind] = useState<{ since: number } | null>(null);
	const latest = useRef(count);
	latest.current = count;

	/** What scrolls: the turns, or in the last resort all that is above the composer. */
	const scroller = useCallback(
		() =>
			root.current?.hasAttribute("data-one") ? outer.current : turns.current,
		[],
	);
	/** Where the newest is: the end. */
	const newest = useCallback(() => {
		const el = scroller();
		return el ? el.scrollHeight - el.clientHeight : 0;
	}, [scroller]);
	/**
	 * The person has gone to the end, by a scroll of this far. While the agent writes, that arrives where the end was when it set
	 * out: taken for a place above the end, it would leave them there, and they would have to scroll once for every line.
	 */
	const reachesEnd = useCallback(
		(by: number) => {
			const top = scroller()?.scrollTop ?? 0;
			const now = performance.now();
			const at = newest();
			const were = ends.current.were.filter(
				({ left }) => now - left < ON_ITS_WAY,
			);
			if (at !== ends.current.at) were.push({ at: ends.current.at, left: now });
			ends.current = { at, were };
			return by >= 1 && were.some((end) => Math.abs(end.at - top) < 1);
		},
		[scroller, newest],
	);
	const follow = useCallback(() => {
		const el = scroller();
		if (!el || !following.current) return;
		// The end is where it was, and the person has begun to scroll away from it: they are not brought back.
		if (leaving.current !== null && newest() === end.current) {
			if (el.scrollTop !== leaving.current) el.scrollTop = leaving.current;
			return;
		}
		el.scrollTop = Math.max(el.scrollTop, newest());
		// What grows before the browser tells of it (a row with "More" comes) is not the person going away from the end.
		own.current = el.scrollTop;
		end.current = newest();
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
					within: el,
					scrolled: el?.scrollTop ?? 0,
				}
			: null;
	}, [scroller]);
	/**
	 * The person may have scrolled since, and the browser not have told of it yet: it moves the turns first and sends the event
	 * after. What they read has gone with their scroll. Taken for a change above it, it would be put back, and an animated scroll
	 * would end that much short. Asked before anything is measured, because measuring moves the turns too.
	 */
	const goWithTheirScroll = useCallback(() => {
		const el = scroller();
		const was = kept.current;
		leaving.current = null;
		if (!el) return;
		if (following.current) {
			const now = el.scrollTop;
			const isOwn = own.current !== null && Math.abs(now - own.current) < 1;
			if (!isOwn && newest() === end.current) leaving.current = now;
			reachesEnd(0);
			return;
		}
		if (!was || was.within !== el) return;
		const by = el.scrollTop - was.scrolled;
		if (reachesEnd(by) && !held.current && !marked.current) {
			following.current = true;
			setBehind(null);
			return;
		}
		// Where there is less to scroll than before, the browser has brought it to the end: that is not theirs.
		if (Math.abs(by) < 1 || (by < 0 && newest() - el.scrollTop < 1)) return;
		own.current = null;
		was.top -= by;
		was.scrolled = el.scrollTop;
	}, [scroller, newest, reachesEnd]);
	/** What has the person's focus and was in sight stays in sight where a request takes room from the turns. */
	const holdInSight = useCallback(() => {
		const el = scroller();
		if (!el) return;
		const had = room.current;
		room.current = el.clientHeight;
		const focus = document.activeElement;
		if (!held.current || !focus || !turns.current?.contains(focus)) return;
		// An opened record is read as a whole, from its beginning.
		const at = focus.closest("[data-slot=answer-record]") ?? focus;
		if (el.clientHeight === 0 || el.clientHeight >= had) return;
		const edge = el.getBoundingClientRect().top;
		const { top, bottom } = at.getBoundingClientRect();
		if (bottom <= edge || top >= edge + had) return;
		const under = bottom + CLEAR - (edge + el.clientHeight);
		if (under <= 0) return;
		// Its beginning comes before its end.
		el.scrollTop += Math.max(0, Math.min(under, top - CLEAR - edge));
		own.current = el.scrollTop;
		keep();
	}, [scroller, keep]);
	/** After something changed its height: go on with the newest, or keep what is being read where it is. */
	const settle = useCallback(() => {
		const el = scroller();
		if (!el) return;
		if (following.current) {
			room.current = el.clientHeight;
			return follow();
		}
		if (!kept.current) return;
		const { el: row, top, group } = kept.current;
		const at = (what: Element) =>
			what.getBoundingClientRect().top - el.getBoundingClientRect().top;
		// A group that folds takes its time over it, and its rows are there until the end: they are gone from the moment it folds.
		// The group's own line stays.
		const folded =
			group?.getAttribute("data-state") === "closed" &&
			row.parentElement !== group;
		const isThere =
			row.isConnected && row.getClientRects().length > 0 && !folded;
		if (isThere) {
			const moved = at(row) - top;
			if (Math.abs(moved) >= 0.5) {
				el.scrollTop += moved;
				own.current = el.scrollTop;
			}
		} else {
			if (group?.isConnected) {
				el.scrollTop += Math.min(0, at(group) - AT_END);
				// From here on that is what is read.
				keep();
			}
			own.current = el.scrollTop;
		}
		// Also where nothing had to move: turns that were hidden are back where they were, and in another form of the panel another
		// part scrolls. Neither is the person's scroll.
		if (kept.current) {
			kept.current.within = el;
			kept.current.scrolled = el.scrollTop;
		}
		holdInSight();
	}, [scroller, follow, keep, holdInSight]);

	/** Try each way in its order, and stay with the first that fits. */
	const fit = useCallback(() => {
		const panel = root.current;
		const write = writes.current;
		if (!panel || !write || panel.clientHeight === 0) return;
		goWithTheirScroll();
		const card = asks.current;
		const least = card ? TURNS.withRequest : TURNS.alone;
		const height = (el: Element | null | undefined) =>
			el instanceof HTMLElement ? el.offsetHeight : 0;
		/** What has to stand of a request: the answers, or where they are a list that scrolls a few lines of that. */
		const mustStand = (card: HTMLElement | null) =>
			height(card?.firstElementChild?.lastElementChild) +
			(card?.querySelector("[data-card-body] [data-answer]") ? FEW_LINES : 0);
		/** What the composer takes with the message at its least height: how much is written never moves the rest. */
		const composerTakes = (low: boolean) => {
			const field = write.querySelector('[data-slot="message-field"]');
			const tray = low
				? write.querySelector('[data-slot="composer-tray"]')
				: null;
			const form = low ? FIELD_LOW : FIELD;
			return (
				height(write) -
				height(field) -
				height(tray) +
				form.fewest * LINE.height +
				form.around
			);
		};
		/** The panel in one of its ways, and what is left for a request then. */
		const take = (way: (typeof WAYS)[number]) => {
			write.toggleAttribute("data-low", way.low);
			card?.toggleAttribute("data-low", way.tight);
			panel.toggleAttribute("data-away", way.away);
			// How high its texts are, for this width and this form.
			if (card) tellHeights(card);
			return (
				panel.clientHeight -
				height(says.current) -
				(way.away ? height(write) : composerTakes(way.low) + least)
			);
		};
		if (card) {
			panel.toggleAttribute("data-one", false);
			panel.toggleAttribute("data-tiny", false);
			const shown = card.firstElementChild;
			const size = `${panel.clientWidth} ${panel.clientHeight}`;
			const was = given.current;
			// From when a request is there until it is answered, what its answers stand on stays as it is: only another size of the
			// panel moves them. What comes and goes in the card takes its room from the command and the reason.
			const stands = was?.card === shown && was?.size === size;
			let way = stands && was ? was.way : 0;
			// Measured without a limit nothing in it scrolls, and what was scrolled would be at its beginning again.
			const scrolled = [
				...card.querySelectorAll("[role=group], [data-card-body]"),
			].map((el) => [el, el.scrollTop] as const);
			if (!stands) card.style.maxHeight = "";
			write.toggleAttribute("data-bare", false);
			let room = take(WAYS[way]);
			for (; !stands; room = take(WAYS[++way])) {
				card.dataset.measure = WAYS[way].tight ? "least" : "reason";
				const needs = height(card);
				delete card.dataset.measure;
				if (needs <= room || way === WAYS.length - 1) break;
			}
			if (shown) given.current = { card: shown, size, way };
			const must = mustStand(card);
			// The chips of a composer that is written in would push the answers out of a window this low.
			if (WAYS[way].away && room < must) {
				write.toggleAttribute("data-bare", true);
				room = take(WAYS[way]);
			}
			// And in the lowest of all the panel's own header gives way, for the frame around this.
			if (WAYS[way].away && room < must) {
				panel.toggleAttribute("data-tiny", true);
				room = take(WAYS[way]);
			}
			card.style.maxHeight = `${Math.max(0, room)}px`;
			endOnALine(card);
			for (const [el, top] of scrolled) el.scrollTop = top;
			// A line of them that still has room is better than none.
			if (WAYS[way].away)
				panel.toggleAttribute("data-away", room - height(card) < TURNS.none);
		} else {
			given.current = null;
			write.toggleAttribute("data-bare", false);
			panel.toggleAttribute("data-tiny", false);
			for (const way of short ? [2] : [0, 1, 2]) {
				write.toggleAttribute("data-low", way > 0);
				panel.toggleAttribute("data-one", way > 1);
				panel.toggleAttribute("data-away", false);
				const taken = height(says.current) + composerTakes(way > 0);
				if (panel.clientHeight - taken >= least) break;
			}
		}
		// What is written may take what the turns have over their least height, also while a low panel shows the chips.
		const low = write.hasAttribute("data-low");
		const form = low ? FIELD_LOW : FIELD;
		const tray = low
			? write.querySelector('[data-slot="composer-tray"]')
			: null;
		// The answer to a question is written here: the turns give their room for that, and where the card has all of it, what scrolls
		// in the card. It moves with that, and nobody presses there while they write.
		const question = write.hasAttribute("data-bare")
			? null
			: card?.querySelector("[data-question]");
		const gives =
			question && given.current
				? least +
					(WAYS[given.current.way].away
						? Math.max(0, height(card) - mustStand(card))
						: 0)
				: 0;
		const room =
			panel.clientHeight -
			height(card) -
			height(says.current) -
			composerTakes(low) -
			height(tray) -
			least +
			gives;
		// Where all scrolls as one the turns have no least height.
		const lines = panel.hasAttribute("data-one")
			? LINE.most
			: form.fewest + Math.floor(room / LINE.height);
		write.style.setProperty(
			"--field-lines",
			String(Math.max(form.fewest, Math.min(LINE.most, lines))),
		);
		settle();
	}, [short, settle, goWithTheirScroll]);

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
			if (!changed) return;
			fit();
			// What opens or comes below what is read takes the end out of sight, and what folds brings it back.
			offerLatest();
		});
		for (const el of watched) if (el) observer.observe(el);
		return () => observer.disconnect();
	});

	const [away, setAway] = useState(false);
	const atEnd = useCallback(() => {
		const el = scroller();
		return !el || newest() - el.scrollTop <= AT_END;
	}, [scroller, newest]);
	/** On three lines or fewer the button would lie on what there is to read. */
	const isLow = useCallback(
		() => (scroller()?.clientHeight ?? 0) < FEW_LINES,
		[scroller],
	);
	const onScroll = () => {
		const el = scroller();
		if (!el) return;
		if (own.current !== null && Math.abs(el.scrollTop - own.current) < 1)
			return;
		own.current = null;
		end.current = newest();
		const by = el.scrollTop - (kept.current?.scrolled ?? el.scrollTop);
		const isAtEnd =
			end.current - el.scrollTop <= AT_END ||
			(reachesEnd(by) && !following.current);
		if (isAtEnd && !held.current && !marked.current) {
			following.current = true;
			setBehind(null);
		} else if (!isAtEnd && following.current) {
			following.current = false;
			setBehind({ since: latest.current });
		}
		if (!following.current) keep();
		// Also where it was a key that took the person away: focus goes to a line, and the turns go with it.
		offerLatest();
	};
	const press = () => {
		pressed.current = true;
		window.setTimeout(() => {
			pressed.current = false;
		});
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
		const to = event.relatedTarget;
		// From the turns to "Latest" and back the person has not gone away from what they read.
		if (turns.current?.contains(to) || latestButton.current?.contains(to))
			return;
		held.current = false;
		// Whoever has gone from a line at the end is at the end, also where the panel itself has scrolled there.
		own.current = null;
		onScroll();
		setAway(!atEnd() && !isLow());
	};
	const onMark = useEffectEvent(() => {
		const marks = document.getSelection();
		// Also where the marking began or ended outside the turns, and where all there is was marked.
		const now =
			marks !== null &&
			!marks.isCollapsed &&
			list.current !== null &&
			marks.getRangeAt(0).intersectsNode(list.current);
		if (now === marked.current) return;
		marked.current = now;
		if (now) {
			if (!following.current) return;
			following.current = false;
			setBehind({ since: latest.current });
			keep();
		} else if (!held.current) {
			// Whoever has gone from words at the end goes on with what comes.
			own.current = null;
			onScroll();
			offerLatest();
		}
	});
	useEffect(() => {
		document.addEventListener("selectionchange", onMark);
		return () => document.removeEventListener("selectionchange", onMark);
	}, []);
	const toLatest = () => {
		held.current = false;
		following.current = true;
		// The button goes with this press: focus goes where it leads, to the heading of the newest turn. The turns scroll with the
		// render that this brings, and not with focus.
		const heads = list.current?.querySelectorAll<HTMLElement>(
			"[data-slot=agent-turn] > h3",
		);
		(heads?.[heads.length - 1] ?? turns.current)?.focus({
			preventScroll: true,
		});
		held.current = false;
		// What is still marked is left behind with it. Marking more of it holds the turns again.
		marked.current = false;
		following.current = true;
		end.current = null;
		setBehind(null);
	};
	const wentOut = useRef(sent);
	useLayoutEffect(() => {
		if (wentOut.current === sent) return;
		wentOut.current = sent;
		held.current = false;
		following.current = true;
		end.current = null;
		setBehind(null);
		follow();
	}, [sent, follow]);
	const added = behind ? count - behind.since : 0;
	const latestName = added > 0 ? `Latest, ${added} new` : "Latest";
	/** The button is there while the end is out of sight. It is not taken from under the person: it goes when focus has left it. */
	const offerLatest = () => {
		if (latestButton.current?.matches(":focus")) return;
		setAway(!following.current && !atEnd() && !isLow());
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: whether the end is in view changes with what there is to read
	useLayoutEffect(offerLatest, [behind, count, atEnd, isLow]);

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
						// The focus that a press gives comes with it; focus that comes later is Studio's.
						onPointerDown={press}
						// A record that has focus from Studio goes on to what opens it by the person's own Enter.
						onKeyDownCapture={(event) => {
							if (event.key === "Enter" || event.key === " ") press();
						}}
						className={cn(
							"focus-inside min-h-0 flex-1 overflow-y-auto overscroll-contain px-[max(16px,calc((100%-720px)/2))] pt-3 pb-4.5 [overflow-anchor:none]",
							// What focus goes to stands clear of the edges, where the text fades, with room for its ring.
							"scroll-pt-5 scroll-pb-7",
							"[mask-image:linear-gradient(transparent,black_14px,black_calc(100%-22px),transparent)] forced-colors:[mask-image:none]",
							// Its own ring stands inside its edge, where the text fades out.
							"focus-visible:[mask-image:none] data-focus-moved:focus:[mask-image:none]",
							"group-data-away/panel:hidden",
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
					// It stands at the right end: at the left of the last line is what the agent does now.
					<div className="pointer-events-none sticky bottom-0 z-1 h-0">
						<div className="absolute inset-x-0 bottom-2 flex justify-end px-[max(16px,calc((100%-720px)/2))]">
							<Tooltip content={latestName}>
								<button
									ref={latestButton}
									type="button"
									data-slot="latest"
									onClick={toLatest}
									onBlur={onBlur}
									// It lies on what is read: no larger than it must be.
									aria-label={latestName}
									className={cn(
										growingButton({ size: added > 0 ? "sm" : "icon-sm" }),
										"pointer-events-auto floating rounded-full shadow-card",
									)}
								>
									{added > 0 && "New"}
									<ArrowDown aria-hidden />
								</button>
							</Tooltip>
						</div>
					</div>
				)}
				{request && (
					<PanelFit.Provider value={fit}>
						<div
							ref={asks}
							// Without the turns above it, room for the card's own edge.
							className="flex shrink-0 flex-col px-3 pb-2.5 group-data-away/panel:pt-1"
						>
							{request}
						</div>
					</PanelFit.Provider>
				)}
				{notice && (
					<div ref={says} className="shrink-0 px-3 pb-2.5">
						{notice}
					</div>
				)}
			</div>
			<div ref={writes} className="group/writes shrink-0 px-3 pb-3">
				{composer}
			</div>
		</div>
	);
}
