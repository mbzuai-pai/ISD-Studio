// The planar drawing of a secondary structure (docs/design/workspace-interaction.md, section 13; design system, section 5.3). A
// click takes the nearest base and a double click the stem or loop that is outlined under the pointer; dragging moves the
// drawing, and `Mod` with the wheel, a pinch and the buttons make it larger and smaller. The keys are those of every view of a record.
import {
	ArrowDown,
	ArrowLeft,
	ArrowRight,
	ArrowUp,
	Minus,
	Plus,
} from "lucide-react";
import {
	type CSSProperties,
	type KeyboardEvent,
	memo,
	type PointerEvent,
	useEffect,
	useEffectEvent,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Button } from "@/components/ui/button";
import { detectPlatform } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import { betweenBases, type Curve, type Drawn } from "./crossing";
import type { Pair, StructureElement } from "./elements";
import type { Point } from "./layout";
import { fittedWith, type Name, sizeOf, wordsAt } from "./names";
import { Cursor, Selected } from "./Outlines";
import { type Painted, type Track, usePaint } from "./paint";
import { everything, pressed } from "./pickKeys";
import { factsOf, pairKind, partAt, type Structured } from "./say";
import {
	type Picked,
	picked as pickedAlone,
	stretchedTo,
	taken,
	toggled,
} from "./selection";
import { Tool } from "./Tool";
import {
	goneTo,
	hasLetters,
	heldBy,
	isWithin,
	LETTER,
	moved,
	RADIUS,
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

const curvesPath = (curves: readonly Curve[]) =>
	curves
		.map((points) => {
			const [a, b, c, d] = points.map(
				({ x, y }) => `${x * DRAWN} ${y * DRAWN}`,
			);
			return `M${a}C${b} ${c} ${d}`;
		})
		.join("");

/** The chain, the pairs and the bases, which stay as they are while the drawing is moved or marked. */
const Bases = memo(function Bases({
	structured: { sequence, elements },
	layout,
	painted,
	withLetters,
}: {
	structured: Structured;
	layout: Drawn;
	painted: readonly Painted[];
	withLetters: boolean;
}) {
	const { bases } = layout;
	const at = (position: number) => bases[position - 1];
	const line = ([i, j]: Pair) =>
		`M${at(i).x * DRAWN} ${at(i).y * DRAWN}L${at(j).x * DRAWN} ${at(j).y * DRAWN}`;
	const marked = elements.nested.flatMap(([i, j]) => {
		const kind = pairKind(sequence[i - 1], sequence[j - 1]);
		return kind ? [{ i, j, kind }] : [];
	});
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
					d={elements.nested.map(line).join("")}
				/>
				{elements.list.map((element, index) => {
					if (layout.lines[index].length === 0) return null;
					const d = curvesPath(layout.lines[index]);
					return (
						<g key={element.name} data-slot="crossing-pairs">
							<path
								vectorEffect="non-scaling-stroke"
								className="stroke-outline"
								d={d}
							/>
							{/* What can be pointed at is wider than what is seen. */}
							<path
								data-line={index}
								vectorEffect="non-scaling-stroke"
								className="[stroke-width:10px]"
								stroke="transparent"
								d={d}
							/>
						</g>
					);
				})}
			</g>
			{/* As drawings of RNA have it: a dot for G and U, a ring for any other two that are no standard pair. */}
			{marked.map(({ i, j, kind }) => (
				<circle
					key={i}
					data-pair={kind}
					cx={((at(i).x + at(j).x) / 2) * DRAWN}
					cy={((at(i).y + at(j).y) / 2) * DRAWN}
					r={(kind === "wobble" ? 0.11 : 0.14) * DRAWN}
					className={
						kind === "wobble" ? "fill-quiet" : "fill-(--ground) stroke-quiet"
					}
				/>
			))}
			<g className="stroke-outline [stroke-width:var(--edge)]">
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
					/>
				))}
			</g>
			{withLetters && (
				<g
					aria-hidden
					className="pointer-events-none font-mono"
					fontSize={LETTER * DRAWN}
					textAnchor="middle"
				>
					{bases.map(({ x, y }, i) => (
						<text
							// biome-ignore lint/suspicious/noArrayIndexKey: a base is its position
							key={i}
							x={x * DRAWN}
							// The middle of a capital, which `dominant-baseline` finds in one engine and not in another.
							y={(y + LETTER * 0.35) * DRAWN}
							fill={painted[i]?.on}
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

export function StructureDrawing({
	structured,
	layout,
	picked,
	went,
	onPick,
	onHover,
	onSay,
	onTell,
	onGoTo,
	track,
	withCursor,
	description,
}: {
	structured: Structured;
	layout: Drawn;
	picked: Picked;
	/** What the person asked to be taken to: it is brought near, and not only into sight. */
	went?: Picked;
	onPick: (now: Picked) => void;
	/** The base and the stem or loop under the pointer. */
	onHover: (position?: number, part?: StructureElement) => void;
	/** Why a key or the wheel did nothing. */
	onSay: (why: string) => void;
	/** What a key did that is seen, for who cannot see it. */
	onTell: (what: string) => void;
	/** `G` was pressed. */
	onGoTo: () => void;
	track?: Track;
	/** The keyboard is in use. */
	withCursor: boolean;
	/** What it shows and what is selected, for who cannot see it. */
	description: string;
}) {
	const { sequence, elements, name } = structured;
	const facts = useMemo(() => factsOf(structured), [structured]);
	const { bases, parts } = layout;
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
	const [withNames, setWithNames] = useState(true);
	const fit = useMemo(
		() =>
			size && size.width > 0 && size.height > 0
				? fittedWith(layout, size, withNames)
				: undefined,
		[layout, size, withNames],
	);
	/** Left out while all of it is shown: it stays so in a pane that changes its size. */
	const [own, setOwn] = useState<View>();
	const view = own ?? fit;
	const unit = view?.unit ?? 0;
	const smallest = (fit?.unit ?? 1) / 2;
	const placed = useMemo(
		() => (unit > 0 ? wordsAt(layout, unit, withNames) : []),
		[layout, unit, withNames],
	);
	/** While all of the drawing is shown no word is cut: one that a small pane has no room for is left out. */
	const words = useMemo(() => {
		if (own || !fit || !size) return placed;
		return placed.filter(({ at, text, key }) => {
			const { width, height } = sizeOf(key, text);
			return (
				Math.abs(at.x - fit.x * fit.unit) + width / 2 <= size.width / 2 &&
				Math.abs(at.y - fit.y * fit.unit) + height / 2 <= size.height / 2
			);
		});
	}, [placed, own, fit, size]);
	const painted = usePaint(stage, track, sequence.length);
	const radius = RADIUS * unit;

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

	const change = (to: (view: View, size: Size) => View) =>
		setOwn((now) => {
			const from = now ?? fit;
			return from && size ? heldBy(layout, to(from, size)) : now;
		});
	const pan = (right: number, down: number) =>
		change((view) => moved(view, right, down));
	const zoom = (factor: number, at?: Point) =>
		change((view, size) => {
			// The middle of a large drawing is often empty: where the person is stays where it is, else what is selected.
			const isUsed = picked.ranges.length > 0 || picked.cursor[0] > 1;
			const kept = [picked.cursor, ...picked.ranges]
				.map(([from]) => toPane(view, size, bases[from - 1]))
				.find(
					({ x, y }) => x > 0 && x < size.width && y > 0 && y < size.height,
				);
			return zoomed(
				view,
				size,
				factor,
				smallest,
				at ?? (isUsed ? kept : undefined),
			);
		});

	/** With a key or a button, which say what came of it. */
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
		onTell(`${Math.round((next / fit.unit) * 100)} % of its size in full view`);
	};
	const fits = () => {
		setOwn(undefined);
		onTell("All of it is in view");
	};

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
		const next = (picked === went ? goneTo : showing)(view, size, points);
		if (next.x !== view.x || next.y !== view.y || next.unit !== view.unit)
			setOwn(next);
	}, [picked, went, own, view, size, bases]);
	/** The keyboard has come here, and the cursor can be where the pointer has moved the drawing away from. */
	const hadCursor = useRef(withCursor);
	useLayoutEffect(() => {
		const comes = withCursor && !hadCursor.current;
		hadCursor.current = withCursor;
		// It is shown while the person says where to go, too, and nothing moves before they have.
		const isHere = document.activeElement === graphic.current;
		if (!comes || !isHere || !own || !size) return;
		const [from, to] = picked.cursor;
		const next = showing(own, size, bases.slice(from - 1, to));
		if (next.x !== own.x || next.y !== own.y) setOwn(next);
	}, [withCursor, own, size, bases, picked.cursor]);
	const picks = (by: "key" | "pointer") => (now: Picked) => {
		picker.current = by;
		onPick(now);
	};
	const press = picks("key");
	const click = picks("pointer");

	// ---- The pointer ----
	const [hovered, setHovered] = useState<number>();
	const [baseUnder, setBaseUnder] = useState<number>();
	/** The line of this pair, where it is one that goes across. */
	const lineAt = (position = 0) =>
		elements.list.flatMap((element, index) =>
			element.kind === "pseudoknot"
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
		return position;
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
			Math.hypot(bases[base - 1].x - at.x, bases[base - 1].y - at.y) <= RADIUS;
		if (isOnBase) return elements.list.indexOf(partAt(elements, base));
		const around = parts
			.map((_, index) => index)
			.filter((index) =>
				parts[index].outlines.some((outline) => isWithin(outline, at)),
			);
		around.sort((a, b) => areas[a] - areas[b]);
		return around[0] ?? (base && elements.list.indexOf(partAt(elements, base)));
	};
	/** The part whose name, or the line of whose pairs, is under the pointer. */
	const partUnder = (at: Element | null, what: "part" | "line") => {
		const key = at?.closest(`[data-${what}]`)?.getAttribute(`data-${what}`);
		return key ? Number(key) : undefined;
	};
	/** What a double click would take, and a click on its name or on its line. */
	const partOf = (at: Element | null, point: Point) =>
		partUnder(at, "part") ??
		(baseNear(point) ? undefined : partUnder(at, "line")) ??
		partNear(point);
	const isMod = (event: { metaKey: boolean; ctrlKey: boolean }) =>
		detectPlatform() === "mac" ? event.metaKey : event.ctrlKey;
	/** A whole stem or loop, beside what is selected already where `Mod` or Shift is down. */
	const takes = (
		index: number,
		event: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean },
		from?: number,
	) => {
		const { ranges } = elements.list[index];
		if (ranges.length === 0) return;
		const cursor = from ?? ranges[0][0];
		click(
			taken(
				picked,
				isMod(event) || event.shiftKey ? [...picked.ranges, ...ranges] : ranges,
				[cursor, cursor],
			),
		);
	};
	const drag = useRef<{ x: number; y: number; view: View; isMoved: boolean }>(
		undefined,
	);
	const [isDragged, setDragged] = useState(false);
	const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
		if (event.button !== 0 || !view) return;
		event.currentTarget.setPointerCapture(event.pointerId);
		drag.current = {
			x: event.clientX,
			y: event.clientY,
			view,
			isMoved: false,
		};
	};
	const hovers = (base: number | undefined, part: number | undefined) => {
		setHovered(part);
		setBaseUnder(base);
		onHover(base, part === undefined ? undefined : elements.list[part]);
	};
	const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
		const from = drag.current;
		if (!from) {
			const point = pointOf(event);
			return hovers(baseNear(point), partOf(event.target as Element, point));
		}
		const right = event.clientX - from.x;
		const down = event.clientY - from.y;
		if (!from.isMoved && Math.hypot(right, down) < CLICK) return;
		from.isMoved = true;
		setDragged(true);
		hovers(undefined, undefined);
		setOwn(heldBy(layout, moved(from.view, right, down)));
	};
	const onPointerUp = (event: PointerEvent<SVGSVGElement>) => {
		const from = drag.current;
		drag.current = undefined;
		setDragged(false);
		if (!from || from.isMoved) return;
		// The graphic has taken the pointer: what is under it has to be asked for.
		const under = document.elementFromPoint(event.clientX, event.clientY);
		const position = baseNear(pointOf(event));
		const named =
			partUnder(under, "part") ??
			(position ? undefined : partUnder(under, "line"));
		if (named !== undefined) return takes(named, event);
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
			return pan(-event.deltaX * lines, -event.deltaY * lines);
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
		// Held down it would add a base and take it out again, and so on.
		if (event.repeat && key === " ") return event.preventDefault();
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
	const outline = hovered === undefined ? undefined : parts[hovered];
	const across = lineAt(
		isDragged ? undefined : (baseUnder ?? (withCursor ? picked.cursor[0] : 0)),
	);
	return (
		<section
			aria-label="2D drawing"
			className="group/pane relative flex min-h-0 min-w-0 flex-col overflow-clip rounded-2xl bg-ink [--ground:var(--ink)] forced-colors:[--chalk:CanvasText] forced-colors:[--ground:Canvas] forced-colors:[--line-2:CanvasText] forced-colors:[--outline:CanvasText] forced-colors:[--quiet:CanvasText] forced-colors:[--ring:Highlight]"
		>
			<div className="flex min-h-11 items-center gap-0.5 py-1 pr-2 pl-4">
				<h3 className="mr-auto text-base font-semibold">2D</h3>
				<Tool label="Zoom out" onClick={() => zoomsBy(0.8)}>
					<Minus aria-hidden />
				</Tool>
				<Tool label="Zoom in" onClick={() => zoomsBy(1.25)}>
					<Plus aria-hidden />
				</Tool>
				<Button variant="ghost" size="sm" onClick={fits}>
					Fit
				</Button>
				<Button
					variant="ghost"
					size="sm"
					aria-pressed={withNames}
					className="aria-pressed:bg-select-wash aria-pressed:text-chalk aria-pressed:shadow-[inset_0_0_0_1px_var(--outline)] forced-colors:aria-pressed:outline-1"
					onClick={() => setWithNames((on) => !on)}
				>
					Labels
				</Button>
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
					onPointerCancel={() => {
						drag.current = undefined;
						setDragged(false);
					}}
					onPointerLeave={() => hovers(undefined, undefined)}
					onDoubleClick={(event) => {
						const point = pointOf(event);
						const part = partOf(event.target as Element, point);
						if (part !== undefined) takes(part, event, baseNear(point));
					}}
					onKeyDown={onKeyDown}
					className={cn(
						"focus-inside absolute inset-0 size-full touch-none select-none rounded-xl",
						isDragged ? "cursor-grabbing" : "cursor-grab",
					)}
				>
					{origin && (
						<g transform={`translate(${origin.x} ${origin.y})`}>
							{outline && !isDragged && (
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
							{/* Bases of a few pixels would be all edge. */}
							<g
								transform={`scale(${unit / DRAWN})`}
								style={
									{
										"--edge": Math.min(1, unit / 10),
										"--chain": Math.min(1.5, Math.max(0.5, unit / 6)),
										// In a tiny drawing an empty base is hardly there, and the chain would seem to be broken.
										"--line-of-chain":
											unit < 6 ? "var(--outline)" : "var(--line-2)",
									} as CSSProperties
								}
							>
								<Bases
									structured={structured}
									layout={layout}
									painted={painted}
									withLetters={hasLetters(unit)}
								/>
							</g>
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
							<Words words={words} bases={bases} unit={unit} />
							{withCursor && (
								<Cursor
									at={picked.cursor}
									bases={bases}
									unit={unit}
									radius={radius}
								/>
							)}
						</g>
					)}
				</svg>
				<p id={describedBy} className="sr-only">
					{description}
				</p>
				{isPartly && (
					<div className="absolute right-2 bottom-2 flex gap-1 opacity-0 transition-opacity group-focus-within/pane:opacity-100 group-hover/pane:opacity-100 pointer-coarse:opacity-100">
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

/** The numbers with their ticks, and the names, which are pressed for what they name. */
const Words = memo(function Words({
	words,
	bases,
	unit,
}: {
	words: readonly Name[];
	bases: readonly Point[];
	unit: number;
}) {
	return (
		<g aria-hidden textAnchor="middle">
			{words.map(({ key, text, at }) => {
				const [kind, value] = key.split(" ");
				if (kind === "part")
					return (
						<text
							key={key}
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
					);
				const base = bases[Number(value) - 1];
				const [x, y] = [base.x * unit, base.y * unit];
				const away = Math.hypot(at.x - x, at.y - y) || 1;
				const on = (distance: number) =>
					`${x + ((at.x - x) * distance) / away} ${y + ((at.y - y) * distance) / away}`;
				const edge = RADIUS * unit;
				return (
					<g key={key} className="pointer-events-none">
						{kind === "number" && (
							<path
								d={`M${on(edge + 1.5)}L${on(edge + 4.5)}`}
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
			})}
		</g>
	);
});
