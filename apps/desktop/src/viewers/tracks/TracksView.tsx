// A record along a line: its sequence, its stems and loops and what was measured at each base, one below the other
// (docs/design/workspace-interaction.md, section 13). A drag selects along it, as in every view that shows a line.
import { ChevronDown, ChevronUp, Minus, Plus } from "lucide-react";
import {
	type KeyboardEvent,
	type MouseEvent,
	type PointerEvent,
	type RefObject,
	useEffect,
	useEffectEvent,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { cn } from "@/lib/utils";
import type { Range, StructureElement } from "../structure/elements";
import { PAN, STEP } from "../structure/Moves";
import { type Track, usePaint, valueAt } from "../structure/paint";
import { everything, pressed } from "../structure/pickKeys";
import { usePointing } from "../structure/pointing";
import {
	factsOf,
	meanOf,
	partAt,
	type Structured,
	valueText,
} from "../structure/say";
import {
	countOf,
	type Picked,
	picked as pickedAlone,
	stillSelected,
	stretchedTo,
	taken,
	toggled,
	toggledParts,
} from "../structure/selection";
import { Tool } from "../structure/Tool";
import { useWheel } from "../wheel";
import {
	type Along,
	allOf,
	atSize,
	begun,
	type Column,
	columnsOf,
	EDGE,
	goneTo,
	hurried,
	isPartly,
	keptOf,
	leftOf,
	moved,
	peakOf,
	positionAt,
	positionInPane,
	type Room,
	showing,
	ticksOf,
	zoomed,
} from "./along";
import {
	APART,
	broughtIn,
	hiddenBy,
	type Row,
	rowAt,
	rowsOf,
	STRIP,
	shownOf,
} from "./heights";
import { Corners, Letters, Name, Parts, Ruler, Run, Values } from "./Rows";
import { Strip } from "./Strip";

/** A pointer that moves less than this has clicked. */
const CLICK = 4;
/** So often a run goes on while the pointer is held at the edge of the pane, in ms. */
const HELD = 60;

/** Left of the first base the names of the tracks stand, and the buttons; a base at either end is not cut off by the edge. */
const leftFor = (pane: number) => (pane >= 480 ? 156 : 124);
const RIGHT = 14;
const IN_STRIP: Row = { top: 0, height: STRIP - 3 };
/** Each press of a button or a key. */
const ZOOM = 1.5;
/** A button that says how many tracks are not shown. */
const MORE =
	"absolute left-3 flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-quiet hover:bg-fill hover:text-chalk";
const isMod = ({ metaKey, ctrlKey }: { metaKey: boolean; ctrlKey: boolean }) =>
	metaKey || ctrlKey;

/** What a pane that was closed had been left at. */
export type Kept = { view?: Along; first?: number; picked?: Picked };

/** What is under the pointer: a base, in the row of a track; or a stem or loop. */
export type Under = {
	position?: number;
	part?: StructureElement;
	track?: Track;
};

export function TracksView({
	structured,
	tracks,
	track,
	picked,
	went,
	pointed,
	onPick,
	onDrag,
	onHover,
	row,
	onRow,
	onMore,
	onFewer,
	onColour,
	kept,
	onSay,
	onTell,
	onGoTo,
	onReturn,
	withCursor,
	description,
}: {
	structured: Structured;
	tracks: readonly Track[];
	/** The one by which the bases are painted. */
	track?: Track;
	picked: Picked;
	/** What the person asked to be taken to. */
	went?: Picked;
	/** What the pointer is on in another view. */
	pointed?: { position?: number; part?: StructureElement };
	onPick: (now: Picked, by: "key" | "pointer" | "double") => void;
	/** What would be picked if the pointer were let go now; nothing where that has been given up. */
	onDrag: (now?: Picked) => void;
	onHover: (now: Under) => void;
	/** The track in whose row the keyboard is; none where it is in that of the sequence. */
	row?: Track;
	onRow: (track?: Track) => void;
	/** More room for the tracks that there is none for, where they can have it; and less again, where the person has taken it. */
	onMore?: () => void;
	onFewer?: () => void;
	onColour: (track: Track) => void;
	/** Kept for when it is there again. */
	kept: RefObject<Kept>;
	/** Why a key did nothing. */
	onSay: (why: string) => void;
	/** What a key did that is seen, for who cannot see it. */
	onTell: (what: string) => void;
	onGoTo: () => void;
	onReturn: () => void;
	/** The keyboard is in use. */
	withCursor: boolean;
	description: string;
}) {
	const { sequence, elements, name } = structured;
	const { length } = sequence;
	const facts = useMemo(() => factsOf(structured), [structured]);
	const stage = useRef<HTMLElement>(null);
	const graphic = useRef<SVGSVGElement>(null);
	const [size, setSize] = useState<{ width: number; height: number }>();
	useLayoutEffect(() => {
		const at = stage.current;
		if (!at) return;
		const measure = () =>
			setSize({ width: at.clientWidth, height: at.clientHeight });
		measure();
		const watches = new ResizeObserver(measure);
		watches.observe(at);
		return () => watches.disconnect();
	}, []);
	const left = leftFor(size?.width ?? 0);
	const width = Math.max(0, (size?.width ?? 0) - left - RIGHT);
	const room = useMemo((): Room => ({ length, width }), [length, width]);
	const [own, setOwn] = useState(kept.current.view);
	const view = useMemo(
		() => (own ? atSize(own, room) : begun(room)),
		[own, room],
	);
	const withParts = elements.list.some((element) => "pairs" in element);
	const withFewer = onFewer !== undefined;
	const rows = useMemo(
		() => rowsOf(size?.height ?? 0, tracks.length, withParts, withFewer),
		[size?.height, tracks.length, withParts, withFewer],
	);
	const { many } = rows;
	const painter = track ? tracks.indexOf(track) : -1;
	/** The track from which on they are shown: in part while the wheel is between two of them. */
	const [scrolled, setScrolled] = useState(kept.current.first);
	const last = Math.max(0, tracks.length - many);
	// Where there is room for one it is the one that paints the bases, until the person goes on.
	const from = Math.min(
		Math.max(scrolled ?? (many === 1 ? painter : 0), 0),
		last,
	);
	const first = Math.round(from);
	const [wasPainter, setWasPainter] = useState(painter);
	if (wasPainter !== painter) {
		setWasPainter(painter);
		if (many === 1) setScrolled(undefined);
	}
	const shownRows = shownOf(first, many, tracks.length, painter);
	/** The same ones from one move of the pointer to the next: else every row would be drawn anew with each. */
	const places = useMemo(
		() => Array.from({ length: many }, (_, i) => rowAt(rows, i)),
		[rows, many],
	);
	const { above, below } = hiddenBy(shownRows, tracks.length, painter);
	useEffect(() => {
		kept.current = { view: own, first: scrolled, picked };
	}, [kept, own, scrolled, picked]);
	const columns = useMemo(() => columnsOf(view, room), [view, room]);
	const ticks = useMemo(() => ticksOf(view, room), [view, room]);
	const painted = usePaint(stage, track, length);
	const [isInStrip, setInStrip] = useState(false);
	const isCut = isPartly(view, room) || isInStrip;

	const goesTo = (next: Along) => setOwn(keptOf(next, room));
	const change = (to: (view: Along) => Along) =>
		setOwn((now) => {
			const was = now ? atSize(now, room) : begun(room);
			const next = to(was);
			// Nothing has moved: a view that nobody has changed still begins as its pane allows.
			return next === was ? now : keptOf(next, room);
		});
	const isAll = view.cell === allOf(room).cell;
	const isAtEnd = (factor: number) =>
		zoomed(view, room, factor).cell === view.cell;
	const tellsView = (now: Along) =>
		onTell(
			`${positionInPane(now, room, 0)}–${positionInPane(now, room, width)} of ${length} are in view`,
		);
	const zoomsBy = (factor: number) => {
		// Who sees the button sees that too.
		if (isAtEnd(factor))
			return onTell(
				factor > 1
					? "It does not get any larger"
					: "It does not get any smaller",
			);
		/** The middle of what is seen of it. */
		const seen = ([from, to]: Range) => {
			const [a, b] = [leftOf(view, from), leftOf(view, to + 1)];
			return b > 0 && a < width
				? (Math.max(a, 0) + Math.min(b, width)) / 2
				: undefined;
		};
		const { cursor, ranges } = picked;
		const next = zoomed(
			view,
			room,
			factor,
			(withCursor ? seen(cursor) : undefined) ??
				(ranges.length > 0
					? seen([ranges[0][0], ranges[ranges.length - 1][1]])
					: undefined),
		);
		goesTo(next);
		tellsView(next);
	};
	const fits = () => {
		goesTo(allOf(room));
		onTell("All of it is in view");
	};

	// ---- What is brought into sight ----
	const shown = useRef(kept.current.picked ?? picked);
	/** What was picked here with the pointer: it is where the person looks. */
	const pointers = useRef<Picked>(undefined);
	const keyed = useRef<Picked>(undefined);
	useLayoutEffect(() => {
		if (!width) return;
		const was = shown.current;
		shown.current = picked;
		if (was === picked || picked === pointers.current) return;
		// That nothing is selected any more leads nowhere, but where the person has gone somewhere else with it, as to a ligand.
		const isCleared =
			picked.ranges.length === 0 &&
			was.ranges.length > 0 &&
			picked.cursor === was.cursor;
		if (isCleared && picked !== keyed.current) return;
		const isSelected =
			picked !== keyed.current &&
			(picked === went || picked.ranges !== was.ranges) &&
			picked.ranges.length > 0;
		const run: Range = isSelected
			? [picked.ranges[0][0], picked.ranges[picked.ranges.length - 1][1]]
			: picked.cursor;
		const next =
			picked === went ? goneTo(view, room, run) : showing(view, room, run);
		if (next !== view) setOwn(keptOf(next, room));
	}, [picked, went, view, room, width]);
	const picks = (by: "key" | "pointer" | "double") => (now: Picked) => {
		(by === "key" ? keyed : pointers).current = now;
		onPick(now, by);
	};
	const press = picks("key");
	const click = picks("pointer");

	// ---- The pointer ----
	const [under, setUnder] = useState<Under>({});
	const placeOf = (event: { clientX: number; clientY: number }) => {
		const box = stage.current?.getBoundingClientRect();
		return {
			x: event.clientX - (box?.left ?? 0) - left,
			y: event.clientY - (box?.top ?? 0),
		};
	};
	const isOn = (row: Row | undefined, y: number) =>
		row !== undefined && y >= row.top - 3 && y <= row.top + row.height + 3;
	const isBeyond = (x: number) =>
		x < -EDGE || x > Math.min(width + EDGE, leftOf(view, length + 1));
	const columnAt = (position: number): Pick<Column, "from" | "to"> =>
		columns.find(({ from, to }) => position >= from && position <= to) ?? {
			from: position,
			to: position,
		};
	/** In the row of the stems and loops it is one of these that a click takes. */
	const underAt = (event: { clientX: number; clientY: number }): Under => {
		const { x, y } = placeOf(event);
		if (isBeyond(x)) return {};
		const position = positionAt(view, room, x);
		if (isOn(rows.parts, y))
			return { part: partAt(elements, position), position };
		const inRow =
			tracks[shownRows.find((_, i) => isOn(rowAt(rows, i), y)) ?? -1];
		// Where several share a column it is the one whose value is drawn there.
		const peak = inRow && peakOf(inRow, columnAt(position));
		return { position: peak?.position ?? position, track: inRow };
	};
	/** Where the pointer lies over them: they can move under it. */
	const rests = useRef<{ clientX: number; clientY: number }>(undefined);
	const pointing = usePointing();
	const hovers = (now: Under) => {
		setUnder(now);
		onHover(now.part ? { part: now.part } : now);
	};
	const hoversAgain = useEffectEvent(() => {
		if (!rests.current || !pointing.isPointing || drag.current) return;
		hovers(underAt(rests.current));
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever they are moved or drawn larger.
	useEffect(() => hoversAgain(), [view, first]);
	const takes = (
		part: StructureElement,
		event: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean },
		from: number,
		by: "pointer" | "double",
	) => {
		if (part.ranges.length === 0) return;
		const at: Range = [from, from];
		if (isMod(event)) return picks(by)(toggledParts(picked, part.ranges, at));
		if (!event.shiftKey) return picks(by)(taken(picked, part.ranges, at));
		// As with the bases over it: from where the person was to the far end of this strand.
		const [first, last] =
			part.ranges.find(([a, b]) => a <= from && from <= b) ?? at;
		const now = stillSelected(picked);
		const begins = now.anchor ?? now.cursor[0];
		picks(by)(stretchedTo(now, begins > last ? first : last));
	};
	const drag = useRef<{
		pointer: number;
		x: number;
		y: number;
		was: Picked;
		/** The pointer has been over the line: beyond its ends it goes on then. */
		isIn: boolean;
		run: Picked;
		now?: Picked;
		at: number;
	}>(undefined);
	const [isSelecting, setSelecting] = useState(false);
	/** `goesOn`: some time has passed. Only then it goes further beyond the edge, and not with each move of the pointer too. */
	const selectsTo = useEffectEvent((goesOn: boolean) => {
		const from = drag.current;
		if (!from) return;
		const { x } = placeOf({ clientX: from.at, clientY: 0 });
		const over = x < 0 ? x : x > width ? x - width : 0;
		from.isIn ||= over === 0;
		const isFurther = goesOn && over !== 0 && from.isIn;
		const next = isFurther ? moved(view, room, hurried(over)) : view;
		if (next !== view) goesTo(next);
		const position = positionInPane(next, room, x);
		if (from.now?.cursor[0] === position) return;
		from.now = stretchedTo(from.run, position);
		pointers.current = from.now;
		onDrag(from.now);
		onHover({ position });
	});
	useEffect(() => {
		if (!isSelecting) return;
		const timer = setInterval(() => selectsTo(true), HELD);
		return () => clearInterval(timer);
	}, [isSelecting]);
	const givesUp = () => {
		setSelecting(false);
		if (drag.current?.now) {
			pointers.current = drag.current.was;
			onDrag();
		}
		drag.current = undefined;
	};
	const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
		if (event.button !== 0 || drag.current) return;
		const { x } = placeOf(event);
		event.currentTarget.setPointerCapture(event.pointerId);
		// From beside the line a drag begins at its end.
		const position = positionInPane(view, room, x);
		const at: Range = [position, position];
		drag.current = {
			pointer: event.pointerId,
			x: event.clientX,
			y: event.clientY,
			at: event.clientX,
			isIn: !isBeyond(x),
			was: picked,
			run: event.shiftKey
				? stillSelected(picked)
				: isMod(event)
					? {
							ranges: picked.ranges,
							cursor: at,
							anchor: position,
							beside: picked.ranges,
						}
					: pickedAlone(at),
		};
	};
	const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
		const from = drag.current;
		rests.current = { clientX: event.clientX, clientY: event.clientY };
		if (!from) return hovers(underAt(event));
		if (event.pointerId !== from.pointer) return;
		if (!isSelecting && Math.abs(event.clientX - from.x) < CLICK) return;
		from.at = event.clientX;
		setUnder({});
		setSelecting(true);
		selectsTo(false);
	};
	const onPointerUp = (event: PointerEvent<SVGSVGElement>) => {
		const from = drag.current;
		if (event.pointerId !== from?.pointer) return;
		drag.current = undefined;
		setSelecting(false);
		if (from.now) {
			onDrag();
			return click(from.now);
		}
		// A hand that shakes a little means what it was on.
		const { part, position } = underAt({ clientX: from.x, clientY: from.y });
		if (!position) return;
		if (part) return takes(part, event, position, "pointer");
		if (isMod(event)) click(toggled(picked, [position, position]));
		else if (event.shiftKey)
			click(stretchedTo(stillSelected(picked), position));
		else click(pickedAlone([position, position]));
	};
	// Over the names and the strip too.
	useWheel(stage, {
		pans: (right, up) => {
			const isAcross = Math.abs(right) > Math.abs(up);
			if (last > 0 && !isAcross) {
				const by = -up / (rows.high + APART);
				setScrolled((now) => Math.min(Math.max((now ?? from) + by, 0), last));
				return true;
			}
			if (!isCut) return false;
			// A mouse has one wheel, and then there is one way to go.
			change((now) => moved(now, room, isAcross ? right : up));
			return true;
		},
		zooms: (factor, at) => {
			const { x, y } = placeOf(at);
			// In the strip a place is another one than in the rows.
			const place =
				isCut && isOn(rows.strip, y)
					? undefined
					: Math.min(Math.max(x, 0), width);
			change((now) => zoomed(now, room, factor, place));
		},
	});

	// ---- The keys ----
	const atRow = row ? tracks.indexOf(row) : -1;
	const goesRow = (by: -1 | 1) => {
		const next = atRow + by;
		if (next < -1) return onTell("This is the first row");
		if (next >= tracks.length)
			return onTell(
				tracks.length > 0 ? "This is the last track" : "There is no track",
			);
		const to = tracks[next];
		onRow(to);
		if (!to) return onTell("Sequence");
		if (!shownRows.includes(next))
			setScrolled(broughtIn(first, many, tracks.length, painter, next));
		// As beside the row: of a run that the person went to it is the mean.
		const { mean: value } = meanOf([picked.cursor], to);
		const isMean = value !== undefined && countOf([picked.cursor]) > 1;
		onTell(
			`${isMean ? "mean " : ""}${to.name} ${value === undefined ? "not measured" : valueText(value)}`,
		);
	};
	const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
		const { key, altKey, ctrlKey, metaKey, shiftKey } = event;
		if (event.nativeEvent.isComposing) return;
		if (drag.current?.now) {
			event.preventDefault();
			if (key !== "Escape") return;
			event.stopPropagation();
			return givesUp();
		}
		if (event.repeat && (key === " " || key === "Enter"))
			return event.preventDefault();
		if (altKey) {
			const by = PAN[key as keyof typeof PAN];
			if (!by || ctrlKey || metaKey) return;
			event.preventDefault();
			const next = moved(view, room, by[0] * STEP);
			goesTo(next);
			return tellsView(next);
		}
		if (isMod(event) && !shiftKey && key.toLowerCase() === "a") {
			event.preventDefault();
			return press(everything(picked, { sequence }));
		}
		if (ctrlKey || metaKey) return;
		const does = {
			"+": () => zoomsBy(ZOOM),
			"=": () => zoomsBy(ZOOM),
			"-": () => zoomsBy(1 / ZOOM),
			"0": fits,
			g: onGoTo,
			G: onGoTo,
			t: onReturn,
			T: onReturn,
		}[key];
		if (does) {
			event.preventDefault();
			return does();
		}
		if (key === "ArrowUp" || key === "ArrowDown") {
			event.preventDefault();
			return goesRow(key === "ArrowUp" ? -1 : 1);
		}
		const result = pressed(picked, { key, shiftKey }, facts);
		if (!result) return;
		event.preventDefault();
		if ("why" in result) onSay(result.why);
		else press(result.now);
	};

	const describedBy = useId();
	/** The button under them goes on to the next ones, and the one over them back again. */
	const goesOn = () => {
		const [next] = below;
		if (next === undefined) {
			setScrolled(0);
			return onFewer?.();
		}
		if (onMore) return onMore();
		// The one that stays at the top has the place of one of them.
		const isBeside = many > 1 && painter >= 0 && painter < next;
		setScrolled(Math.min(isBeside ? next - 1 : next, last));
	};
	const goesBack = () =>
		// The one that is always there can have the place of one of them.
		setScrolled(Math.max(0, first - Math.max(1, many - (painter < 0 ? 0 : 1))));
	/** A button that has nothing more to lead to is gone: the keyboard goes on in the tracks then. */
	const leads = (to: () => void) => (event: MouseEvent<HTMLButtonElement>) => {
		const button = event.currentTarget;
		flushSync(to);
		if (!button.isConnected) graphic.current?.focus({ preventScroll: true });
	};
	const marked =
		pointed?.position ??
		(under.part || !pointing.isPointing ? undefined : under.position);
	const part = under.part ?? pointed?.part;
	const lit =
		marked === undefined
			? (part?.ranges.map(([from, to]) => ({ from, to })) ?? [])
			: [columnAt(marked)];
	/** Pointed at, and not in sight in the rows. */
	const away =
		marked !== undefined &&
		(leftOf(view, marked + 1) <= 0 || leftOf(view, marked) >= width)
			? marked
			: undefined;
	// What is told beside the rows: of the base, stem or loop under the pointer, of what is selected, and of the base on which the
	// keyboard is once it has gone on from there.
	const [chosen, setChosen] = useState(picked);
	if (chosen.ranges !== picked.ranges) setChosen(picked);
	const isOnBase =
		withCursor &&
		(picked.ranges.length === 0 ||
			picked.cursor[0] !== chosen.cursor[0] ||
			picked.cursor[1] !== chosen.cursor[1]);
	const { ranges } = picked;
	const on =
		marked ?? (isOnBase && !part?.ranges.length ? picked.cursor[0] : undefined);
	const meant = on === undefined ? (part?.ranges ?? ranges) : undefined;
	const told = useMemo(
		() =>
			tracks.map((one) =>
				on !== undefined
					? { value: valueAt(one, on) }
					: meant?.length
						? { value: meanOf(meant, one).mean }
						: undefined,
			),
		[tracks, on, meant],
	);
	const top = rows.sequence.top - 3;
	const bottom =
		(many > 0
			? rows.room.top + rows.room.height
			: (rows.parts ?? rows.sequence).top +
				(rows.parts ?? rows.sequence).height) + 3;
	/** Of a base that is hardly wider than a line it is still a box. */
	const boxOf = ([from, to]: Range, least = 0) => {
		const wide = (to - from + 1) * view.cell + 2;
		const more = Math.max(0, least - wide);
		return { x: leftOf(view, from) - 1.5 - more / 2, width: wide + more };
	};
	const cursor = boxOf(picked.cursor, 11);
	const atPlace = shownRows.indexOf(atRow);
	const line = atPlace < 0 ? rows.sequence : rowAt(rows, atPlace);
	const strip = useMemo(
		() => columnsOf({ cell: width / length, before: 0 }, room),
		[width, length, room],
	);
	const profile = track ?? tracks[0];
	/** Over the first track, beside the stems and loops: what there is to be said of the names and the values under it. */
	const over = rows.parts ?? rows.sequence;
	return (
		<section
			ref={stage}
			aria-label="Sequence and tracks"
			{...pointing.handlers}
			className="relative min-h-0 min-w-0 select-none overflow-clip rounded-2xl bg-ink [--ground:var(--ink)] forced-colors:[--chalk:CanvasText] forced-colors:[--ground:Canvas] forced-colors:[--outline:CanvasText] forced-colors:[--quiet:CanvasText]"
		>
			<div className="absolute z-10 top-1.5 left-2 flex gap-0.5">
				<Tool
					label="Zoom out"
					aria-disabled={isAtEnd(1 / ZOOM) || undefined}
					onClick={() => zoomsBy(1 / ZOOM)}
				>
					<Minus aria-hidden />
				</Tool>
				<Tool
					label="Zoom in"
					aria-disabled={isAtEnd(ZOOM) || undefined}
					onClick={() => zoomsBy(ZOOM)}
				>
					<Plus aria-hidden />
				</Tool>
				<Tool label="Fit" aria-disabled={isAll || undefined} onClick={fits}>
					Fit
				</Tool>
			</div>
			<svg
				ref={graphic}
				data-slot="tracks-view"
				role="application"
				aria-roledescription="sequence with its tracks"
				aria-label={`${name}, sequence`}
				aria-describedby={describedBy}
				// biome-ignore lint/a11y/noNoninteractiveTabindex: it has keys of its own
				tabIndex={0}
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
				onPointerCancel={({ pointerId }) => {
					if (pointerId === drag.current?.pointer) givesUp();
				}}
				onPointerLeave={() => {
					rests.current = undefined;
					hovers({});
				}}
				onDoubleClick={(event) => {
					const { position } = underAt(event);
					if (position)
						takes(partAt(elements, position), event, position, "double");
				}}
				onKeyDown={onKeyDown}
				onFocus={({ currentTarget }) => {
					// Who comes with the keyboard sees where they are.
					if (currentTarget.matches(":focus-visible"))
						change((now) => showing(now, room, picked.cursor));
				}}
				className="focus-line absolute inset-0 size-full cursor-text touch-none select-none rounded-2xl"
			>
				{width > 0 && (
					<svg
						aria-hidden
						x={left - EDGE}
						width={width + 2 * EDGE}
						height="100%"
					>
						<g transform={`translate(${EDGE} 0)`}>
							<Ruler ticks={ticks} view={view} row={rows.ruler} />
							{/* They end where the line does, also where it goes on. */}
							<svg aria-hidden width={width} height="100%">
								{!isSelecting &&
									lit.map(({ from, to }) => {
										const wide = Math.max(1, (to - from + 1) * view.cell - 1);
										return (
											<rect
												key={from}
												data-slot="tracks-pointed"
												x={leftOf(view, from)}
												y={top}
												width={wide}
												height={bottom - top}
												className={cn(
													"pointer-events-none",
													// As thin as a line it has to be one.
													wide < 4
														? "fill-chalk/50"
														: wide < 12
															? "fill-chalk/25"
															: "fill-chalk/12",
												)}
											/>
										);
									})}
								<Letters
									sequence={sequence}
									columns={columns}
									view={view}
									row={rows.sequence}
								/>
								{rows.parts && (
									<Parts
										list={elements.list}
										view={view}
										room={room}
										row={rows.parts}
										under={part}
									/>
								)}
								{shownRows.map((at, i) => (
									<Values
										key={tracks[at].name}
										track={tracks[at]}
										columns={columns}
										painted={tracks[at] === track ? painted : undefined}
										row={places[i]}
									/>
								))}
							</svg>
							<g data-slot="tracks-selection" className="pointer-events-none">
								{ranges.map((range) => (
									<Run
										key={range[0]}
										range={range}
										view={view}
										top={top}
										height={bottom - top}
									/>
								))}
							</g>
							{withCursor && (
								<>
									<path
										d={`M${cursor.x + cursor.width / 2 - 4} ${rows.ruler.top + 14}h8l-4 4z`}
										fill="var(--chalk)"
										className="pointer-events-none"
									/>
									{(atRow < 0 || atPlace >= 0) && (
										<Corners
											{...cursor}
											y={line.top - (atRow < 0 ? 0 : 2)}
											height={line.height + (atRow < 0 ? 0 : 4)}
										/>
									)}
								</>
							)}
						</g>
					</svg>
				)}
			</svg>
			<fieldset
				aria-label="Colour by"
				className="absolute top-0 left-4.5 text-xs text-quiet"
				style={{ width: left - 26 }}
			>
				{shownRows.map((at, i) => (
					<Name
						key={tracks[at].name}
						track={tracks[at]}
						isColour={tracks[at] === track}
						told={told[at]}
						isOn={
							tracks[at] ===
							(pointing.isPointing && under.position ? under.track : row)
						}
						style={rowAt(rows, i)}
						onColour={() => onColour(tracks[at])}
					/>
				))}
				{many > 0 && tracks.length > 0 && meant && countOf(meant) > 1 && (
					<span
						aria-hidden
						data-slot="tracks-mean"
						className="absolute right-0 leading-4"
						style={{ top: over.top + over.height / 2 - 8 }}
					>
						mean
					</span>
				)}
			</fieldset>
			{/* Between two that do not follow each other in the list, as beside the one that is always there. */}
			{shownRows.map(
				(at, i) =>
					i > 0 &&
					at > shownRows[i - 1] + 1 && (
						<i
							key={at}
							aria-hidden
							data-slot="tracks-break"
							className="pointer-events-none absolute right-3.5 left-4.5 border-outline border-t border-dashed"
							style={{ top: rowAt(rows, i).top - APART / 2 }}
						/>
					),
			)}
			{isCut && (
				<div className="absolute" style={{ top: rows.strip.top, left, width }}>
					<Strip
						view={view}
						room={room}
						height={STRIP}
						selected={ranges}
						pointed={away}
						onView={goesTo}
						onHeld={setInStrip}
						onPoint={(at) => {
							const column = strip.find(
								({ from, to }) => at !== undefined && from <= at && at <= to,
							);
							const peak = column && profile && peakOf(profile, column);
							hovers(
								at === undefined
									? {}
									: { position: peak?.position ?? at, track: profile },
							);
						}}
					>
						{profile ? (
							<Values
								track={profile}
								columns={strip}
								painted={profile === track ? painted : undefined}
								row={IN_STRIP}
							/>
						) : (
							<Parts
								list={elements.list}
								view={{ cell: width / length, before: 0 }}
								room={room}
								row={IN_STRIP}
								isSmall
							/>
						)}
					</Strip>
				</div>
			)}
			{above > 0 && (
				<button
					type="button"
					aria-label={`${above} more ${above === 1 ? "track" : "tracks"} above`}
					onClick={leads(goesBack)}
					className={MORE}
					style={{ top: over.top + over.height / 2 - 12 }}
				>
					{above} more
					<ChevronUp aria-hidden className="size-3.5" />
				</button>
			)}
			{(below.length > 0 || withFewer) && (
				<button
					type="button"
					aria-label={
						below.length > 0
							? `${below.length} more ${below.length === 1 ? "track" : "tracks"} below`
							: "Fewer tracks"
					}
					onClick={leads(goesOn)}
					className={cn(MORE, "bottom-1.5")}
				>
					{below.length > 0 ? (
						<>
							{below.length} more
							<ChevronDown aria-hidden className="size-3.5" />
						</>
					) : (
						<ChevronUp aria-hidden className="size-3.5" />
					)}
				</button>
			)}
			<p id={describedBy} className="sr-only">
				{description}
			</p>
		</section>
	);
}
