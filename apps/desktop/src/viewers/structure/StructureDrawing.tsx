// The drawing of a secondary structure, planar or as arcs over a line (docs/design/workspace-interaction.md, section 13; design system, section 5.3). A
// click takes the nearest base and a double click the stem or loop that is outlined under the pointer; dragging moves the
// drawing, and `Mod` with the wheel, a pinch and the buttons make it larger and smaller. The keys are those of every view of a record.
import {
	ArrowDown,
	ArrowLeft,
	ArrowRight,
	ArrowUp,
	ChevronDown,
	Maximize,
	Minus,
	Plus,
	Tag,
} from "lucide-react";
import {
	type CSSProperties,
	type KeyboardEvent,
	memo,
	type PointerEvent,
	type ReactNode,
	useEffect,
	useEffectEvent,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu } from "@/design-system/components";
import { detectPlatform } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import { arcsOf, bendFor } from "./arcs";
import {
	awayFrom,
	betweenBases,
	type Curve,
	type Drawn,
	drawnOf,
	pointOn,
} from "./crossing";
import type { Pair, StructureElement } from "./elements";
import { layoutOf, type Point } from "./layout";
import { isOnSign, Marked, type Marks, NO_MARKS } from "./Marks";
import { fittedWith, type Name, wordsAt, wordsIn } from "./names";
import { Cursor, Pointed, Selected, Taken } from "./Outlines";
import { type Painted, type Track, usePaint } from "./paint";
import { everything, pressed } from "./pickKeys";
import { useChosen, usePointing } from "./pointing";
import { factsOf, pairKind, partAt, type Structured } from "./say";
import {
	has,
	isSame,
	type Picked,
	picked as pickedAlone,
	positionsIn,
	stretchedTo,
	taken,
	toggled,
} from "./selection";
import { SWITCH, Tool } from "./Tool";
import {
	CLEAR,
	goneTo,
	hasLetters,
	heightOfLine,
	heldBy,
	isWithin,
	LETTER,
	letterAt,
	moved,
	RADIUS,
	radiusAt,
	type Size,
	showing,
	toLayout,
	toPane,
	type View,
	zoomed,
} from "./view";

const MOD_SIGN = detectPlatform() === "mac" ? "⌘" : "Ctrl";
/** The bases are drawn at this many pixels for a unit and then scaled: a letter of less than a pixel is not drawn by every engine. */
const DRAWN = 20;
/** A pointer that moves less than this has clicked. */
const CLICK = 4;
/** A click takes the nearest base this near, in pixels. */
const REACH = 12;
/** And a line that is this near, where there is no base. */
const LINE = 5;
/** So often a run goes on while the pointer is held at the edge of the pane, in ms. */
const HELD = 100;

/** Dragged by fewer pixels up or down than this, an arc diagram goes to the side only. */
const LEVEL = 8;
/** Two fingers that rest for longer, in ms, begin a new swipe. */
const PAUSE = 200;
/** Where the person has gone to. */
type Own = View & {
	/** Up or down too: else the line of an arc diagram stands where there is the most to see, at every size of the pane. */
	isMoved?: boolean;
};
/** What is shown then: never the empty ground beside the drawing. */
function seenAs(
	own: Own,
	layout: Parameters<typeof heldBy>[0] & { isLine?: boolean },
	fit: View,
	size: Size,
): Own {
	const held = { ...heldBy(layout, own), isMoved: own.isMoved };
	if (!layout.isLine || own.isMoved) return held;
	const line = heightOfLine(layout, fit, size, own.unit);
	return { ...held, y: (size.height / 2 - line) / own.unit };
}

/** The positions that the person is looking at: what is selected there, or where the cursor is, or what is in the middle. */
function lookedAt(
	view: View,
	size: Size,
	bases: readonly Point[],
	{ ranges, cursor }: Picked,
): readonly number[] {
	const isIn = (position: number) => {
		const { x, y } = toPane(view, size, bases[position - 1]);
		return x > 0 && x < size.width && y > 0 && y < size.height;
	};
	const selected = positionsIn(ranges).filter(isIn);
	if (selected.length > 0) return selected;
	const away = ({ x, y }: Point) => Math.hypot(x - view.x, y - view.y);
	const middle =
		cursor[0] > 1 && isIn(cursor[0])
			? cursor[0]
			: bases.reduce(
					(best, base, i) => (away(base) < away(bases[best]) ? i : best),
					0,
				) + 1;
	return positionsIn([
		[Math.max(1, middle - 8), Math.min(bases.length, middle + 8)],
	]);
}

const curvesAt = (curves: readonly Curve[], unit: number) =>
	curves
		.map((points) => {
			const [a, b, c, d] = points.map(({ x, y }) => `${x * unit} ${y * unit}`);
			return `M${a}C${b} ${c} ${d}`;
		})
		.join("");

/** The chain and the pairs, which stay as they are while the drawing is moved or marked. */
const Lines = memo(function Lines({
	structured: { sequence, elements },
	layout,
}: {
	structured: Structured;
	layout: Drawn;
}) {
	const { bases } = layout;
	const at = (position: number) => bases[position - 1];
	const line = ([i, j]: Pair) =>
		`M${at(i).x * DRAWN} ${at(i).y * DRAWN}L${at(j).x * DRAWN} ${at(j).y * DRAWN}`;
	/** The pairs that a straight line joins. */
	const straight = elements.list.flatMap((element, index) =>
		"pairs" in element && layout.lines[index].length === 0 ? element.pairs : [],
	);
	const marked = elements.list.flatMap((element, index) =>
		"pairs" in element
			? element.pairs.flatMap(([i, j], n) => {
					const kind = pairKind(sequence[i - 1], sequence[j - 1]);
					if (!kind) return [];
					const curve = layout.lines[index][n];
					const middle = curve
						? pointOn(curve, 0.5)
						: { x: (at(i).x + at(j).x) / 2, y: (at(i).y + at(j).y) / 2 };
					return [{ i, middle, kind }];
				})
			: [],
	);
	return (
		<>
			<g
				fill="none"
				className="stroke-(--line-of-chain) [stroke-width:var(--chain)]"
			>
				<path
					vectorEffect="non-scaling-stroke"
					d={bases
						.map(({ x, y }, i) => `${i ? "L" : "M"}${x * DRAWN} ${y * DRAWN}`)
						.join("")}
				/>
				<path
					vectorEffect="non-scaling-stroke"
					d={straight.map(line).join("")}
				/>
				{elements.list.map((element, index) => {
					if (layout.lines[index].length === 0) return null;
					const d = curvesAt(layout.lines[index], DRAWN);
					return (
						<g
							key={element.name}
							data-slot={
								element.kind === "pseudoknot" ? "crossing-pairs" : "arcs"
							}
						>
							<path
								vectorEffect="non-scaling-stroke"
								className={
									layout.isLine && element.kind === "pseudoknot"
										? "stroke-chalk/70 [stroke-dasharray:5_3]"
										: "stroke-outline"
								}
								d={d}
							/>
						</g>
					);
				})}
			</g>
			{/* As drawings of RNA have it: a dot for G and U, a ring for any other two that are no standard pair. */}
			{marked.map(({ i, middle, kind }) => (
				<circle
					key={i}
					data-pair={kind}
					cx={middle.x * DRAWN}
					cy={middle.y * DRAWN}
					r={(kind === "wobble" ? 0.11 : 0.14) * DRAWN}
					className={cn(
						"[transform-box:fill-box] [transform-origin:center] [transform:scale(var(--mark))]",
						kind === "wobble" ? "fill-quiet" : "fill-(--ground) stroke-quiet",
					)}
				/>
			))}
		</>
	);
});

const AWAY = "opacity-45 forced-colors:opacity-100";
/** The bases, which stay as they are for as long. */
const Bases = memo(function Bases({
	structured: { sequence },
	layout,
	painted,
	missing,
	withLetters,
}: {
	structured: Structured;
	layout: Drawn;
	painted: readonly Painted[];
	/** The model has none of these: they stand back, as what is not there. */
	missing: readonly number[];
	withLetters: boolean;
}) {
	const { bases } = layout;
	const isAway = new Set(missing);
	return (
		<>
			<g
				className="stroke-outline [stroke-width:var(--edge)]"
				style={layout.isLine ? { transform: "scaleY(var(--tall))" } : undefined}
			>
				{bases.map(({ x, y }, i) => (
					<circle
						// biome-ignore lint/suspicious/noArrayIndexKey: a base is its position
						key={i}
						data-position={i + 1}
						cx={x * DRAWN}
						cy={y * DRAWN}
						r={RADIUS * DRAWN}
						vectorEffect="non-scaling-stroke"
						fill={painted[i]?.fill ?? "var(--ground)"}
						strokeDasharray={painted[i]?.fill ? undefined : "1.5 2"}
						className={isAway.has(i + 1) ? AWAY : undefined}
					/>
				))}
			</g>
			{withLetters && (
				<g
					aria-hidden
					data-slot="letters"
					// The middle of a capital, which `dominant-baseline` finds in one engine and not in another.
					className="pointer-events-none font-mono [font-size:calc(var(--letter)*1px)] [transform:translateY(calc(var(--letter)*0.35px))]"
					textAnchor="middle"
				>
					{bases.map(({ x, y }, i) => (
						<text
							// biome-ignore lint/suspicious/noArrayIndexKey: a base is its position
							key={i}
							x={x * DRAWN}
							y={y * DRAWN}
							fill={painted[i]?.on}
							className={isAway.has(i + 1) ? AWAY : undefined}
						>
							{sequence[i]}
						</text>
					))}
				</g>
			)}
		</>
	);
});

const PAN = {
	ArrowLeft: [1, 0],
	ArrowRight: [-1, 0],
	ArrowUp: [0, 1],
	ArrowDown: [0, -1],
} as const;
const MOVES = [
	["ArrowLeft", "Move the view left", ArrowLeft],
	["ArrowRight", "Move the view right", ArrowRight],
	["ArrowUp", "Move the view up", ArrowUp],
	["ArrowDown", "Move the view down", ArrowDown],
] as const;

/** Where the buttons for these moves are: no word is half under them. */
const cornerOf = ({ width, height }: Size, isLine = false) => ({
	x: width - 136,
	y: isLine ? 0 : height - 40,
	width: 136,
	height: 40,
});

/** How a structure is drawn. */
export type Form = "drawing" | "arcs";
const FORMS: Record<Form, string> = {
	drawing: "Drawing",
	arcs: "Arc diagram",
};

const isLoop = ({ element }: { element: StructureElement }) =>
	"closing" in element;
/** Whether this is on the loop's side of every pair around it, and not on one of these or behind it. */
const isInLoop = (
	element: StructureElement,
	bases: readonly Point[],
	at: Point,
	least: number,
) => {
	const own = positionsIn(element.ranges).map((one) => bases[one - 1]);
	if (!("closing" in element) || own.length === 0) return true;
	const middle = {
		x: own.reduce((sum, { x }) => sum + x, 0) / own.length,
		y: own.reduce((sum, { y }) => sum + y, 0) / own.length,
	};
	return element.closing.every(([i, j]) => {
		const [a, b] = [bases[i - 1], bases[j - 1]];
		const long = Math.hypot(b.x - a.x, b.y - a.y) || 1;
		const beside = ({ x, y }: Point) =>
			((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)) / long;
		return beside(at) * Math.sign(beside(middle)) > least;
	});
};

export function StructureDrawing({
	structured,
	form,
	onForm,
	picked,
	went,
	pointed,
	onPick,
	onDrag,
	onHover,
	onSay,
	onTell,
	onGoTo,
	onReturn,
	onFormChosen,
	track,
	withCursor,
	description,
	marks = NO_MARKS,
	touched = [],
	title,
}: {
	structured: Structured;
	form: Form;
	onForm: (form: Form) => void;
	picked: Picked;
	/** What the person asked to be taken to: it is brought near, and not only into sight. */
	went?: Picked;
	/** What the pointer is on in another view. */
	pointed?: { position?: number; part?: StructureElement };
	onPick: (now: Picked, by: "key" | "pointer" | "double") => void;
	/** What would be picked if the pointer were let go now; nothing where that has been given up. It comes back as `picked`. */
	onDrag: (now?: Picked) => void;
	/** The base and the stem or loop under the pointer. */
	onHover: (position?: number, part?: StructureElement) => void;
	/** Why a key or the wheel did nothing. */
	onSay: (why: string) => void;
	/** What a key did that is seen, for who cannot see it. */
	onTell: (what: string) => void;
	/** `G` was pressed. */
	onGoTo: () => void;
	/** `T` was pressed: back to what is selected. */
	onReturn: () => void;
	/** Another drawing was chosen in the menu, which has closed: with a key, or with the pointer. */
	onFormChosen: (byKey: boolean) => void;
	track?: Track;
	/** The keyboard is in use. */
	withCursor: boolean;
	/** What it shows and what is selected, for who cannot see it. */
	description: string;
	/** What a model tells of these bases. */
	marks?: Marks;
	/** What is selected and is not the record touches these. */
	touched?: readonly number[];
	/** The file that this is. */
	title?: ReactNode;
}) {
	const { sequence, elements, name } = structured;
	const facts = useMemo(() => factsOf(structured), [structured]);
	const stage = useRef<HTMLDivElement>(null);
	const graphic = useRef<SVGSVGElement>(null);
	const [size, setSize] = useState<Size>();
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
	const bend = form === "arcs" && size ? bendFor(elements, size) : 0;
	const layout = useMemo(
		() =>
			form === "arcs"
				? arcsOf(elements, bend)
				: drawnOf(elements, layoutOf(elements)),
		[elements, form, bend],
	);
	const { bases, parts } = layout;
	const [withNames, setWithNames] = useState(true);
	const fit = useMemo(
		() =>
			size && size.width > 0 && size.height > 0
				? // With room for the names also while there are none: nothing moves when they come and go.
					fittedWith(layout, size, true)
				: undefined,
		[layout, size],
	);
	/** Left out while all of it is shown: it stays so in a pane that changes its size. */
	const [own, setOwn] = useState<Own>();
	// The other form shows what this one was moved to.
	const [seen, setSeen] = useState(layout);
	if (seen !== layout) {
		setSeen(layout);
		if (seen.isLine !== layout.isLine && own && fit && size) {
			const kept = lookedAt(own, size, seen.bases, picked);
			setOwn(
				goneTo(
					fit,
					size,
					kept.map((position) => bases[position - 1]),
					layout.isLine,
				),
			);
		}
	}
	const view = useMemo(
		() => (own && fit && size ? seenAs(own, layout, fit, size) : fit),
		[own, layout, fit, size],
	);
	const unit = view?.unit ?? 0;
	const smallest = (fit?.unit ?? 1) / 2;
	const placed = useMemo(
		() => (unit > 0 ? wordsAt(layout, unit, withNames) : []),
		[layout, unit, withNames],
	);
	/** The stems that are selected as a whole, while they are few. */
	const wanted = useMemo(() => {
		const all = elements.list.flatMap((element, index) =>
			"pairs" in element &&
			element.ranges.every(([from, to]) =>
				picked.ranges.some(([a, b]) => a <= from && to <= b),
			)
				? [index]
				: [],
		);
		return withNames && all.length <= 8 ? all : [];
	}, [elements, picked.ranges, withNames]);
	const painted = usePaint(stage, track, sequence.length);
	const radius = radiusAt(unit, layout.isLine);
	/** What depends on the size, for lines and bases that are drawn once. */
	const drawnAt = {
		// Bases of a few pixels would be all edge.
		"--edge": Math.min(1, unit / 10),
		"--tall": radius / (RADIUS * unit),
		"--letter": (layout.isLine ? letterAt(unit) : LETTER) * DRAWN,
		// On an arc there is nothing beside it that says what kind of pair it is.
		"--mark": layout.isLine
			? Math.max(1, Math.min(2.2, unit * 0.3) / (0.11 * unit))
			: 1,
		"--chain": Math.min(1.5, Math.max(0.5, unit / 6)),
		// In a tiny drawing an empty base is hardly there, and the chain would seem to be broken.
		"--line-of-chain": unit < 6 ? "var(--outline)" : "var(--line-2)",
	} as CSSProperties;

	const origin = view &&
		size && {
			x: size.width / 2 - view.x * unit,
			y: size.height / 2 - view.y * unit,
		};
	/** Some of it is out of sight. While all of it is shown there is nowhere to move to. */
	const isPartly =
		origin &&
		size &&
		(origin.x + layout.box.x * unit < 0 ||
			origin.y + layout.box.y * unit < 0 ||
			origin.x + (layout.box.x + layout.box.width) * unit > size.width ||
			origin.y + (layout.box.y + layout.box.height) * unit > size.height);

	const words = useMemo(
		() =>
			view && size
				? wordsIn(
						layout,
						placed,
						view,
						size,
						wanted,
						isPartly ? cornerOf(size, layout.isLine) : undefined,
					)
				: [],
		[layout, placed, view, size, wanted, isPartly],
	);

	const change = (to: (view: Own, size: Size) => Own) =>
		setOwn((now) => {
			if (!fit || !size) return now;
			const from = now ? seenAs(now, layout, fit, size) : fit;
			return seenAs(to(from, size), layout, fit, size);
		});
	const pan = (right: number, down: number) =>
		change((view) => ({
			...moved(view, right, down),
			isMoved: view.isMoved || down !== 0,
		}));
	/** Two fingers that go along the line are never quite level. A swipe is many small events, and is judged as a whole. */
	const swipe = useRef({ right: 0, down: 0, at: 0, isLevel: true });
	const swipes = (right: number, down: number, at: number) => {
		if (!layout.isLine || own?.isMoved) return pan(right, down);
		const before =
			at - swipe.current.at < PAUSE
				? swipe.current
				: { right: 0, down: 0, isLevel: true };
		const all = { right: before.right + right, down: before.down + down };
		const isLevel =
			before.isLevel &&
			Math.abs(all.down) < Math.max(LEVEL, Math.abs(all.right) / 2);
		swipe.current = { ...all, at, isLevel };
		if (isLevel) return pan(right, 0);
		// What it had gone up or down until it was seen not to be level comes with it.
		pan(right, before.isLevel ? all.down : down);
	};
	const zoom = (factor: number, at?: Point) =>
		change((view, size) => {
			// The line stays in the pane: with the arcs in the middle it would soon be out of sight, and all bases with it.
			const line = layout.isLine ? toPane(view, size, bases[0]).y : -1;
			const onLine = line > 0 && line < size.height ? { y: line } : undefined;
			// The middle of a large drawing is often empty: where the person is stays where it is, else what is selected.
			const isUsed =
				withCursor || picked.ranges.length > 0 || picked.cursor[0] > 1;
			const kept = [picked.cursor, ...picked.ranges]
				.map(([from]) => toPane(view, size, bases[from - 1]))
				.find(
					({ x, y }) => x > 0 && x < size.width && y > 0 && y < size.height,
				);
			const next = zoomed(view, size, factor, smallest, {
				x: size.width / 2,
				y: size.height / 2,
				...(at ?? (isUsed ? kept : undefined)),
				...onLine,
			});
			return { ...next, isMoved: view.isMoved };
		});

	/** With a key or a button, which say what came of it. */
	/** It does not get any larger, or any smaller. */
	const isAtEnd = (factor: number) =>
		view !== undefined &&
		size !== undefined &&
		zoomed(view, size, factor, smallest).unit === view.unit;
	const zoomsBy = (factor: number) => {
		if (!view || !size || !fit) return;
		const next = zoomed(view, size, factor, smallest).unit;
		if (next === view.unit)
			return onSay(
				factor > 1
					? "It does not get any larger"
					: "It does not get any smaller",
			);
		zoom(factor);
		onTell(
			`${Math.round((next / fit.unit) * 100)} % of its size in full view, ${hasLetters(next, layout.isLine) ? "with" : "without"} letters`,
		);
	};
	const fits = () => {
		setOwn(undefined);
		onTell("All of it is in view");
	};

	/** The arcs of the pairs whose bases are both selected. */
	const selectedArcs = useMemo(
		() =>
			(["stem", "pseudoknot"] as const).flatMap((kind) => {
				const curves = elements.list.flatMap((element, index) =>
					layout.isLine && "pairs" in element && element.kind === kind
						? layout.lines[index].filter((_, i) =>
								element.pairs[i].every((one) => has(picked.ranges, one)),
							)
						: [],
				);
				return curves.length > 0 ? [{ kind, curves }] : [];
			}),
		[layout, elements, picked.ranges],
	);

	// ---- What is brought into sight ----
	const shown = useRef(picked);
	/** What this view picked itself: by a key, and then the cursor is followed, or with the pointer, which was there already. */
	const picker = useRef<"key" | "pointer">(undefined);
	useLayoutEffect(() => {
		const was = shown.current;
		shown.current = picked;
		const by = picker.current;
		picker.current = undefined;
		if (was === picked || by === "pointer" || !view || !size) return;
		// Nothing is out of sight while all of it is shown.
		if (!own && picked !== went) return;
		const isSelected =
			!by && picked.ranges !== was.ranges && picked.ranges.length > 0;
		const points = (isSelected ? picked.ranges : [picked.cursor]).flatMap(
			([from, to]) => bases.slice(from - 1, to),
		);
		// In full view all of it is there already, and large enough.
		if (!own && !layout.isLine && view.unit >= CLEAR) return;
		const next =
			picked === went
				? goneTo(
						view,
						size,
						points,
						layout.isLine,
						Math.max(
							0,
							...selectedArcs.flatMap(({ curves }) =>
								curves.map((curve) => -pointOn(curve, 0.5).y),
							),
						),
					)
				: showing(view, size, points, layout.isLine);
		if (next.x !== view.x || next.y !== view.y || next.unit !== view.unit)
			setOwn({ ...next, isMoved: picked !== went && own?.isMoved });
	}, [picked, went, own, view, size, bases, layout, selectedArcs]);
	/** The keyboard has come here, and the cursor can be where the pointer has moved the drawing away from. */
	const hadCursor = useRef(withCursor);
	useLayoutEffect(() => {
		const comes = withCursor && !hadCursor.current;
		hadCursor.current = withCursor;
		// It is shown at the buttons of the view and while the person says where to go, too: whoever comes from there has moved the
		// drawing on purpose, or not at all.
		const isHere = document.activeElement === graphic.current;
		if (!comes || !isHere || !own || !view || !size) return;
		const [from, to] = picked.cursor;
		const next = showing(view, size, bases.slice(from - 1, to), layout.isLine);
		if (next.x !== view.x || next.y !== view.y)
			setOwn({ ...next, isMoved: own.isMoved });
	}, [withCursor, own, view, size, bases, layout, picked.cursor]);
	const picks = (by: "key" | "pointer" | "double") => (now: Picked) => {
		picker.current = by === "key" ? "key" : "pointer";
		onPick(now, by);
	};
	const press = picks("key");
	const click = picks("pointer");
	const doubleClick = picks("double");

	// ---- The pointer ----
	const [hovered, setHovered] = useState<number>();
	const [baseUnder, setBaseUnder] = useState<number>();
	/** The line of this pair, where it has one of its own. */
	const lineAt = (position = 0) =>
		elements.list.flatMap((element, index) =>
			"pairs" in element
				? layout.lines[index].filter((_, i) =>
						element.pairs[i].includes(position),
					)
				: [],
		);
	const pointOf = (event: { clientX: number; clientY: number }) => {
		const box = stage.current?.getBoundingClientRect();
		return {
			x: event.clientX - (box?.left ?? 0),
			y: event.clientY - (box?.top ?? 0),
		};
	};
	const baseNear = (point: Point): number | undefined => {
		if (!view || !size) return undefined;
		const at = toLayout(view, size, point);
		let nearest = Math.max(REACH, radius) / unit;
		let position: number | undefined;
		bases.forEach(({ x, y }, i) => {
			const away = Math.hypot(x - at.x, y - at.y);
			if (away <= nearest) {
				nearest = away;
				position = i + 1;
			}
		});
		// The sign of a base is a part of it, and no way to its stem.
		const signed = marks.toCheck.find((one) => {
			const { x, y } = bases[one - 1];
			const from = { x: (at.x - x) * unit, y: (at.y - y) * unit };
			return isOnSign(from, unit, radius, layout.isLine);
		});
		return signed ?? position;
	};
	const areas = useMemo(
		() =>
			parts.map(({ outlines }) =>
				outlines.reduce(
					(sum, points) =>
						sum +
						Math.abs(
							points.reduce((all, { x, y }, i) => {
								const next = points[(i + 1) % points.length];
								return all + x * next.y - next.x * y;
							}, 0),
						),
					0,
				),
			),
		[parts],
	);
	/** The stem or loop that a double click would take here, by its place in the list. */
	const partNear = (point: Point): number | undefined => {
		if (!view || !size) return undefined;
		const base = baseNear(point);
		const at = toLayout(view, size, point);
		const isOnBase =
			base !== undefined &&
			(marks.toCheck.includes(base) ||
				Math.hypot(bases[base - 1].x - at.x, bases[base - 1].y - at.y) <=
					RADIUS);
		if (isOnBase) return elements.list.indexOf(partAt(elements, base));
		const inside = parts
			.map((_, index) => index)
			.filter((index) =>
				parts[index].outlines.some((outline) => isWithin(outline, at)),
			);
		// The pair that closes a loop, and what is behind it, belongs to the stem.
		const inStem = inside.some((index) => parts[index].element.kind === "stem");
		const around = inside.filter(
			(index) =>
				layout.isLine ||
				!inStem ||
				!isLoop(parts[index]) ||
				isInLoop(parts[index].element, bases, at, LINE / unit),
		);
		around.sort((a, b) => areas[a] - areas[b]);
		return around[0] ?? (base && elements.list.indexOf(partAt(elements, base)));
	};
	/** The part whose name is under the pointer. */
	const namedAt = (at: Element | null) => {
		const key = at?.closest("[data-part]")?.getAttribute("data-part");
		return key ? Number(key) : undefined;
	};
	/** The part of whose pairs this is the nearest line. */
	const lineNear = (point: Point) => {
		if (!view || !size) return undefined;
		const at = toLayout(view, size, point);
		let nearest = LINE / unit;
		let part: number | undefined;
		layout.lines.forEach((curves, index) => {
			for (const curve of curves) {
				const away = awayFrom(curve, at, nearest);
				if (away > nearest) continue;
				nearest = away;
				part = index;
			}
		});
		return part;
	};
	/** The graphic takes the pointer while it is down, so what is under it has to be asked for. */
	const underAt = ({
		clientX,
		clientY,
	}: {
		clientX: number;
		clientY: number;
	}) => document.elementFromPoint(clientX, clientY);
	/** What a double click would take, and a click on its name or on its line. */
	const partOf = (at: Element | null, point: Point) =>
		namedAt(at) ??
		(baseNear(point) ? undefined : lineNear(point)) ??
		partNear(point);
	const isMod = (event: { metaKey: boolean; ctrlKey: boolean }) =>
		detectPlatform() === "mac" ? event.metaKey : event.ctrlKey;
	/** A whole stem or loop, beside what is selected already where `Mod` or Shift is down. */
	const takes = (
		index: number,
		event: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean },
		from?: number,
		isDouble = false,
	) => {
		const { ranges } = elements.list[index];
		if (ranges.length === 0) return;
		const cursor = from ?? ranges[0][0];
		(isDouble ? doubleClick : click)(
			taken(
				picked,
				isMod(event) || event.shiftKey ? [...picked.ranges, ...ranges] : ranges,
				[cursor, cursor],
			),
		);
	};
	const drag = useRef<{
		pointer: number;
		x: number;
		y: number;
		view: Own;
		isMoved: boolean;
		/** It began on a base of a straight line: it selects from there, and does not move the drawing. */
		run?: Picked;
		/** As far as the pointer has come. */
		now?: Picked;
	}>(undefined);
	const [isDragged, setDragged] = useState(false);
	/** What a run that is dragged from this base begins with. */
	const runFrom = (
		base: number,
		event: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean },
	): Picked => {
		if (event.shiftKey) return picked;
		if (!isMod(event)) return pickedAlone([base, base]);
		const { ranges } = picked;
		return { ranges, cursor: [base, base], anchor: base, beside: ranges };
	};
	const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
		// A second finger does nothing while the first one is down.
		if (event.button !== 0 || !view || drag.current) return;
		event.currentTarget.setPointerCapture(event.pointerId);
		const base = layout.isLine ? baseNear(pointOf(event)) : undefined;
		const isNamed = namedAt(event.target as Element) !== undefined;
		drag.current = {
			pointer: event.pointerId,
			x: event.clientX,
			y: event.clientY,
			view,
			isMoved: false,
			run: base && !isNamed ? runFrom(base, event) : undefined,
		};
	};
	/** Where the pointer lies over the drawing. */
	const rests = useRef<{ clientX: number; clientY: number }>(undefined);
	const hovers = (base: number | undefined, part: number | undefined) => {
		setHovered(part);
		setBaseUnder(base);
		onHover(base, part === undefined ? undefined : elements.list[part]);
	};
	const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
		const from = drag.current;
		rests.current = { clientX: event.clientX, clientY: event.clientY };
		if (!from) {
			const point = pointOf(event);
			return hovers(baseNear(point), partOf(event.target as Element, point));
		}
		if (event.pointerId !== from.pointer) return;
		const right = event.clientX - from.x;
		const down = event.clientY - from.y;
		if (!from.isMoved && Math.hypot(right, down) < CLICK) return;
		from.isMoved = true;
		if (from.run) {
			at.current = { clientX: event.clientX, clientY: event.clientY };
			setSelecting(true);
			return selectsTo();
		}
		setDragged(true);
		hovers(undefined, undefined);
		// The line stays where it is until the drawing is moved up or down on purpose.
		const isLevel =
			layout.isLine && !from.view.isMoved && Math.abs(down) < LEVEL;
		setOwn({
			...moved(from.view, right, isLevel ? 0 : down),
			isMoved: from.view.isMoved || !isLevel,
		});
	};
	/** The drawing has moved under a pointer that lies still. */
	const hoversAgain = useEffectEvent(() => {
		if (!rests.current || !pointing.isPointing || drag.current) return;
		const point = pointOf(rests.current);
		hovers(baseNear(point), partOf(underAt(rests.current), point));
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever it is looked at from elsewhere.
	useEffect(() => hoversAgain(), [view, layout]);
	const at = useRef({ clientX: 0, clientY: 0 });
	const [isSelecting, setSelecting] = useState(false);
	/** The run goes to where the pointer is now. */
	const selectsTo = useEffectEvent(() => {
		const from = drag.current;
		if (!from?.run || !view || !size) return;
		const { x } = toLayout(view, size, pointOf(at.current));
		const position = Math.min(Math.max(Math.round(x), 1), bases.length);
		if (from.now?.cursor[0] === position) return;
		hovers(position, undefined);
		from.now = stretchedTo(from.run, position);
		// As with a key the view follows, so that the run can go on where the pane ends.
		picker.current = "key";
		onDrag(from.now);
	});
	// And on and on while the pointer is held there.
	useEffect(() => {
		if (!isSelecting) return;
		const timer = setInterval(() => selectsTo(), HELD);
		return () => clearInterval(timer);
	}, [isSelecting]);
	const pointing = usePointing();
	const menu = useChosen(() => onFormChosen(!pointing.isPointing));
	const givesUp = () => {
		setSelecting(false);
		if (drag.current?.now) {
			// What was selected before is there again, and the person stays where they are.
			picker.current = "pointer";
			onDrag();
		}
		drag.current = undefined;
		setDragged(false);
	};
	const onPointerUp = (event: PointerEvent<SVGSVGElement>) => {
		const from = drag.current;
		if (event.pointerId !== from?.pointer) return;
		drag.current = undefined;
		setDragged(false);
		setSelecting(false);
		if (from.now) {
			onDrag();
			// It is what is shown already: nothing has to be brought into sight.
			onPick(from.now, "pointer");
		}
		if (from.isMoved) return;
		const under = underAt(event);
		const position = baseNear(pointOf(event));
		// What is shaded under the pointer is what it takes.
		const part = position ? namedAt(under) : partOf(under, pointOf(event));
		if (part !== undefined) return takes(part, event);
		if (!position) return;
		if (isMod(event)) click(toggled(picked, [position, position]));
		else if (event.shiftKey) click(stretchedTo(picked, position));
		else click(pickedAlone([position, position]));
	};

	// ---- The wheel, and a pinch ----
	const onWheel = useEffectEvent((event: WheelEvent) => {
		// A pinch on a trackpad comes as the wheel with Ctrl, in every system.
		const lines = event.deltaMode === 1 ? 16 : 1;
		if (!event.ctrlKey && !event.metaKey) {
			if (!isPartly)
				return onSay(
					`All of it is in sight. A pinch, or ${MOD_SIGN} and the wheel, zooms`,
				);
			event.preventDefault();
			return swipes(
				-event.deltaX * lines,
				-event.deltaY * lines,
				event.timeStamp,
			);
		}
		event.preventDefault();
		zoom(
			Math.exp(
				-Math.max(-60, Math.min(60, event.deltaY * lines)) *
					(Math.abs(event.deltaY) < 10 ? 0.01 : 0.004),
			),
			pointOf(event),
		);
	});
	/** WebKit has events of its own for a pinch. */
	const pinched = useRef(1);
	const onPinch = useEffectEvent((event: Event) => {
		event.preventDefault();
		const { scale, clientX, clientY } = event as Event & {
			scale: number;
			clientX: number;
			clientY: number;
		};
		if (event.type === "gesturestart") pinched.current = 1;
		zoom(scale / pinched.current, pointOf({ clientX, clientY }));
		pinched.current = scale;
	});
	useEffect(() => {
		const at = graphic.current;
		if (!at) return;
		// React listens to the wheel passively, and then the page would zoom too.
		const wheel = (event: WheelEvent) => onWheel(event);
		const pinch = (event: Event) => onPinch(event);
		at.addEventListener("wheel", wheel, { passive: false });
		at.addEventListener("gesturestart", pinch);
		at.addEventListener("gesturechange", pinch);
		return () => {
			at.removeEventListener("wheel", wheel);
			at.removeEventListener("gesturestart", pinch);
			at.removeEventListener("gesturechange", pinch);
		};
	}, []);

	// ---- The keys ----
	const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
		const { key, altKey, ctrlKey, metaKey, shiftKey } = event;
		if (event.nativeEvent.isComposing) return;
		// While the pointer selects, the keys have nothing to do but to end that.
		if (drag.current?.now) {
			event.preventDefault();
			if (key === "Escape") {
				event.stopPropagation();
				givesUp();
			}
			return;
		}
		// Held down it would add a base and take it out again, and so on.
		// A key that is held down led here, or has selected what it can.
		if (event.repeat && (key === " " || key === "Enter"))
			return event.preventDefault();
		if (altKey) {
			const by = PAN[key as keyof typeof PAN];
			if (!by || ctrlKey || metaKey) return;
			event.preventDefault();
			return pan(by[0] * 40, by[1] * 40);
		}
		if (isMod(event) && !shiftKey && key.toLowerCase() === "a") {
			event.preventDefault();
			return press(everything(picked, { sequence }));
		}
		if (ctrlKey || metaKey) return;
		const does = {
			"+": () => zoomsBy(1.25),
			"=": () => zoomsBy(1.25),
			"-": () => zoomsBy(0.8),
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
		const result = pressed(picked, { key, shiftKey }, facts);
		if (!result) return;
		event.preventDefault();
		if ("why" in result) onSay(result.why);
		else press(result.now);
	};

	const describedBy = useId();
	/** What a click would take: on a base it is that base, and its stem or loop only on the name or the line of that. */
	const outline =
		hovered === undefined
			? parts.find(({ element }) => element === pointed?.part)
			: baseUnder === undefined
				? parts[hovered]
				: undefined;
	const underIs = isDragged ? undefined : baseUnder;
	const ringed = bases[(pointed?.position ?? underIs ?? 0) - 1];
	const across = lineAt(
		isDragged ? undefined : (baseUnder ?? (withCursor ? picked.cursor[0] : 0)),
	);
	return (
		<section
			aria-label="2D drawing"
			{...pointing.handlers}
			className="group/pane @container/pane relative flex min-h-0 min-w-0 flex-col overflow-clip rounded-2xl bg-ink [--ground:var(--ink)] forced-colors:[--chalk:CanvasText] forced-colors:[--ground:Canvas] forced-colors:[--line-2:CanvasText] forced-colors:[--outline:CanvasText] forced-colors:[--quiet:CanvasText] forced-colors:[--ring:Highlight]"
		>
			<div className="flex min-h-11 items-center gap-0.5 px-2 py-1 @max-[20rem]/pane:gap-0 @max-[20rem]/pane:px-1">
				{title}
				<div className="mr-auto @max-[26rem]/pane:[&_svg]:hidden">
					<DropdownMenu
						label="Drawn as"
						onCloseAutoFocus={menu.onCloseAutoFocus}
						entries={(Object.keys(FORMS) as Form[]).map((one) => ({
							type: "radio",
							id: one,
							label: FORMS[one],
							checked: one === form,
							onSelect: () => {
								menu.chooses();
								onForm(one);
								onTell(`Drawn as: ${FORMS[one]}`);
							},
						}))}
					>
						<Button
							variant="ghost"
							size="sm"
							aria-label={`Drawn as: ${FORMS[form]}`}
							className="text-quiet"
						>
							{FORMS[form]}
							<ChevronDown aria-hidden />
						</Button>
					</DropdownMenu>
				</div>
				<Tool
					label="Zoom out"
					aria-disabled={isAtEnd(0.8) || undefined}
					onClick={() => zoomsBy(0.8)}
				>
					<Minus aria-hidden />
				</Tool>
				<Tool
					label="Zoom in"
					aria-disabled={isAtEnd(1.25) || undefined}
					onClick={() => zoomsBy(1.25)}
				>
					<Plus aria-hidden />
				</Tool>
				<Tool label="Fit" onClick={fits}>
					<Maximize aria-hidden />
				</Tool>
				<Tool
					label="Labels"
					aria-pressed={withNames}
					className={SWITCH}
					onClick={() => setWithNames((on) => !on)}
				>
					<Tag aria-hidden />
				</Tool>
			</div>
			<div ref={stage} className="relative min-h-0 flex-1">
				<svg
					ref={graphic}
					data-slot="structure-drawing"
					role="application"
					aria-roledescription="structure drawing"
					aria-label={`${name}, secondary structure`}
					aria-describedby={describedBy}
					// biome-ignore lint/a11y/noNoninteractiveTabindex: as above
					tabIndex={0}
					onPointerDown={onPointerDown}
					onPointerMove={onPointerMove}
					onPointerUp={onPointerUp}
					onPointerCancel={({ pointerId }) => {
						if (pointerId === drag.current?.pointer) givesUp();
					}}
					onPointerLeave={() => {
						rests.current = undefined;
						hovers(undefined, undefined);
					}}
					onDoubleClick={(event) => {
						const point = pointOf(event);
						const part = partOf(underAt(event), point);
						if (part !== undefined) takes(part, event, baseNear(point), true);
					}}
					onKeyDown={onKeyDown}
					className={cn(
						"focus-line absolute inset-0 size-full touch-none select-none rounded-xl",
						isDragged
							? "cursor-grabbing"
							: layout.isLine && baseUnder !== undefined
								? "cursor-text"
								: "cursor-grab",
					)}
				>
					{origin && (
						<g transform={`translate(${origin.x} ${origin.y})`}>
							{outline && !isDragged && !layout.isLine && isLoop(outline) && (
								<Taken
									name={outline.element.name}
									ranges={outline.element.ranges}
									bases={bases}
									unit={unit}
									radius={radius}
								/>
							)}
							{outline && !isDragged && (layout.isLine || !isLoop(outline)) && (
								<g
									data-slot="drawing-outline"
									data-name={outline.element.name}
									className="pointer-events-none fill-chalk/7 stroke-chalk/40"
									strokeDasharray="3 3"
									strokeLinejoin="round"
								>
									{outline.outlines.map((points) => (
										<path
											key={`${points[0]?.x} ${points[0]?.y}`}
											d={`${points.map(({ x, y }, i) => `${i ? "L" : "M"}${x * unit} ${y * unit}`).join("")}Z`}
										/>
									))}
								</g>
							)}
							{picked.ranges.length > 0 && (
								<Selected
									ranges={picked.ranges}
									bases={bases}
									unit={unit}
									radius={radius}
								/>
							)}
							<g transform={`scale(${unit / DRAWN})`} style={drawnAt}>
								<Lines structured={structured} layout={layout} />
							</g>
							{/* Under the bases, or they would go through the letters. */}
							{selectedArcs.map(({ kind, curves }) => (
								<path
									key={kind}
									data-slot="selected-arcs"
									d={curvesAt(curves, unit)}
									className={cn(
										"pointer-events-none fill-none stroke-chalk [stroke-width:2px] forced-colors:[stroke-width:3.5px]",
										kind === "pseudoknot" && "[stroke-dasharray:5_3]",
									)}
								/>
							))}
							<g transform={`scale(${unit / DRAWN})`} style={drawnAt}>
								<Bases
									structured={structured}
									layout={layout}
									painted={painted}
									missing={marks.missing}
									withLetters={hasLetters(unit, layout.isLine)}
								/>
							</g>
							{marks.toCheck.length > 0 && (
								<Marked
									positions={marks.toCheck}
									bases={bases}
									unit={unit}
									radius={radius}
									isLine={layout.isLine}
								/>
							)}
							{across.length > 0 && (
								<path
									data-slot="line-of-pair"
									d={across
										.map((line) =>
											betweenBases(line)
												.map(
													({ x, y }, i) =>
														`${i ? "L" : "M"}${x * unit} ${y * unit}`,
												)
												.join(""),
										)
										.join("")}
									className="pointer-events-none fill-none stroke-chalk [stroke-width:3px]"
								/>
							)}
							<g aria-hidden textAnchor="middle">
								{words.map((word) => (
									<Word
										key={word.key}
										word={word}
										bases={bases}
										unit={unit}
										radius={radius}
									/>
								))}
							</g>
							{touched.map((position) => {
								// What is selected has its own line there.
								if (has(picked.ranges, position)) return null;
								const { x, y } = bases[position - 1];
								return (
									<Pointed
										key={position}
										at={{ x: x * unit, y: y * unit }}
										radius={radius + 4}
										isQuiet
									/>
								);
							})}
							{ringed && (
								<Pointed
									at={{ x: ringed.x * unit, y: ringed.y * unit }}
									radius={radius + 4}
								/>
							)}
							{withCursor && (
								<Cursor
									at={picked.cursor}
									bases={bases}
									unit={unit}
									radius={radius}
									isOutside={picked.ranges.some((range) =>
										isSame([range], [picked.cursor]),
									)}
								/>
							)}
						</g>
					)}
				</svg>
				<p id={describedBy} className="sr-only">
					{description}
				</p>
				{isPartly && (
					<div
						// Under the line there are names all along, and over it there is more room.
						className={cn(
							pointing.className,
							layout.isLine ? "top-2" : "bottom-2",
						)}
					>
						{MOVES.map(([key, label, Icon]) => (
							<Tool
								key={key}
								label={label}
								onClick={() => pan(PAN[key][0] * 40, PAN[key][1] * 40)}
								className="bg-ink-2 shadow-card"
							>
								<Icon aria-hidden />
							</Tool>
						))}
					</div>
				)}
			</div>
		</section>
	);
}

/** A number with its tick, or a name, which is pressed for what it names. */
const Word = memo(function Word({
	word: { key, text, at, leads },
	bases,
	unit,
	radius,
}: {
	word: Name;
	bases: readonly Point[];
	unit: number;
	radius: number;
}) {
	const [kind, value] = key.split(" ");
	if (kind === "part")
		return (
			<g>
				{leads && (
					<path
						d={`M${leads.x} ${leads.y}L${at.x} ${at.y - 7}`}
						className="pointer-events-none stroke-outline"
					/>
				)}
				<text
					data-part={value}
					x={at.x}
					y={at.y + 4}
					className="cursor-pointer fill-chalk text-xs font-medium"
					stroke="var(--ground)"
					strokeWidth="4"
					paintOrder="stroke"
				>
					{text}
				</text>
			</g>
		);
	const base = bases[Number(value) - 1];
	const [x, y] = [base.x * unit, base.y * unit];
	const away = Math.hypot(at.x - x, at.y - y) || 1;
	const on = (distance: number) =>
		`${x + ((at.x - x) * distance) / away} ${y + ((at.y - y) * distance) / away}`;
	return (
		<g className="pointer-events-none">
			{kind === "number" && (
				<path
					d={`M${on(radius + 1.5)}L${on(radius + 4.5)}`}
					className="stroke-quiet"
				/>
			)}
			<text
				x={at.x}
				y={at.y + 4}
				className="fill-quiet text-[11px] tabular-nums"
				stroke="var(--ground)"
				strokeWidth="3"
				paintOrder="stroke"
			>
				{text}
			</text>
		</g>
	);
});
