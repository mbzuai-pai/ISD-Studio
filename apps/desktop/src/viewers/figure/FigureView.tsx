// A figure in its pane (docs/design/design-system.md, section 6, "Viewers"): it opens as all of it, the wheel moves it and a pinch
// zooms, and a drag takes an area of it. The rest of it dims, and the area's corners show that it can be changed.
import { ArrowRight, Check, Copy, Minus, Plus } from "lucide-react";
import {
	type KeyboardEvent,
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
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { Bars } from "../Bars";
import { PAN, STEP } from "../structure/Moves";
import { Tool } from "../structure/Tool";
import {
	moved,
	type Size,
	toLayout,
	toPane,
	type View,
} from "../structure/view";
import { barOf } from "../thumb";
import { useWheel } from "../wheel";
import { copies } from "./copy";
import {
	type Area,
	between,
	changed,
	closerBy,
	filled,
	fitted,
	type Hold,
	held,
	holdAt,
	inPane,
	middleOf,
	type Point,
	ROUND,
	showing,
	stepped,
	zoomed,
} from "./view";

export type Picture = {
	/** An address that the window made for what it has read: nothing is fetched. */
	src: string;
	width: number;
	height: number;
	/** Of lines and letters, and not of pixels. */
	isDrawn: boolean;
};

/** A press that moves no further than this is none, in pixels. */
const STILL = 6;
/** With something taken hold of it goes sooner: it is seen what moves. */
const STILL_HELD = 3;
/** How long the button says that it has copied. */
const COPIED = 2000;
/** So often the view goes on while an area is drawn beyond the edge of the pane, in ms, and so far each time, in pixels. */
const HELD = 30;
const FURTHER = 12;
/** The edge itself counts as beyond it: there may be no way further for the pointer. */
const EDGE = 3;
/** How far from the edge the way back to the area stands. */
const INSET = 24;
/** What the bars take at the sides of what is larger than its pane. */
const BAR = 12;
/** What is no more than this larger than all of it is all of it. */
const SAME = 1.001;
/** So much of the pane a page is. */
const PAGE = 0.9;
/** So many areas somebody can go back. */
const KEPT = 50;
/** The line round an area ends so far beyond the pane. */
const BEYOND = 8;
/** A key that is held goes on in steps of so many pixels, and a press of it goes one. */
const HELD_STEP = 8;
/** Once the keys have been still for so long, it is told what came of them, in ms. */
const REST = 400;
/** An area that is smaller than this on the screen has no corners drawn: they would hide what is in it. */
const CORNERS = 24;
/** From here on its pixels are seen as squares, as they are in the file. */
const SQUARES = 3;

const cursorOf = ({ right, down }: Hold) =>
	right === 0 && down === 0
		? "cursor-move"
		: down === 0
			? "cursor-ew-resize"
			: right === 0
				? "cursor-ns-resize"
				: right === down
					? "cursor-nwse-resize"
					: "cursor-nesw-resize";

const inWords = ({ x, y, width, height }: Area) =>
	`Area of ${width} by ${height} pixels, ${x} from the left and ${y} from the top`;

export function FigureView({
	name,
	picture,
	area,
	onArea,
	onTell,
	onSay,
	title,
}: {
	name: string;
	picture: Picture;
	area: Area | undefined;
	onArea: (area: Area | undefined) => void;
	/** For who listens: what came of a key or a button. */
	onTell: (what: string) => void;
	/** And for who looks too. */
	onSay: (why: string) => void;
	/** What has to be known of the file. */
	title?: ReactNode;
}) {
	const { src, isDrawn } = picture;
	const figure = useMemo(
		() => ({ width: picture.width, height: picture.height }),
		[picture.width, picture.height],
	);
	const place = useRef<HTMLDivElement>(null);
	const stage = useRef<HTMLDivElement>(null);
	/** All that there is, with the room that the bars take once it is larger than that. */
	const [all, setAll] = useState<Size>();
	useLayoutEffect(() => {
		const at = place.current;
		if (!at) return;
		const measure = () =>
			setAll({ width: at.clientWidth, height: at.clientHeight });
		measure();
		const watches = new ResizeObserver(measure);
		watches.observe(at);
		return () => watches.disconnect();
	}, []);

	const fit = useMemo(
		() =>
			all && all.width > 0 && all.height > 0
				? fitted(figure, all, isDrawn)
				: undefined,
		[figure, all, isDrawn],
	);
	const room = useMemo(
		() => all && { width: all.width - BAR, height: all.height - BAR },
		[all],
	);
	/** Left out while all of it is shown: it stays so in a pane that changes its size. */
	const [own, setOwn] = useState<View>();
	// In a pane that has grown all of it may be larger than this by now.
	const isPartly = Boolean(own && fit && own.unit > fit.unit);
	const pane = isPartly ? room : all;
	const view = useMemo(
		() => (own && room && isPartly ? held(own, figure, room) : fit),
		[own, figure, room, isPartly, fit],
	);
	const change = (to: (view: View, pane: Size) => View) => {
		if (!fit || !room) return;
		setOwn((now) => {
			// Where the bars come what is seen stays in its place.
			const shift = BAR / 2 / fit.unit;
			const from = now ?? { ...fit, x: fit.x - shift, y: fit.y - shift };
			const next = held(to(from, room), figure, room);
			return next.unit > fit.unit * SAME ? next : undefined;
		});
	};
	const pan = (right: number, down: number) =>
		change((view) => moved(view, right, down));
	const zoom = (factor: number, at?: Point) =>
		change((view, pane) => zoomed(view, pane, factor, fit?.unit ?? 1, at));
	const isAtEnd = (factor: number) =>
		Boolean(
			view &&
				pane &&
				fit &&
				zoomed(view, pane, factor, fit.unit).unit === view.unit,
		);
	const rests = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(rests.current), []);
	/** What came of a key that may be held: it is told once, at the end. */
	const tellsLater = (what: string) => {
		clearTimeout(rests.current);
		rests.current = setTimeout(() => onTell(what), REST);
	};
	const tellsSize = (unit: number) => tellsLater(`${Math.round(unit * 100)} %`);
	const zoomsBy = (way: number) => {
		if (!view || !pane || !fit) return;
		const factor = stepped(view.unit, way);
		if (isAtEnd(factor))
			// Its button is dim, which says it to who looks.
			return tellsLater(
				factor > 1 ? "It does not get any larger" : "All of it is in view",
			);
		const { unit } = zoomed(view, pane, factor, fit.unit);
		if (unit <= fit.unit * SAME) return fits();
		const middle = area && {
			x: area.x + area.width / 2,
			y: area.y + area.height / 2,
		};
		// Whoever has taken an area wants a closer look at that, as long as they have not gone elsewhere.
		const isMeant =
			factor > 1 && middle && isIn(toPane(view, pane, middle), pane);
		change((view, pane) => ({
			...zoomed(view, pane, factor, fit.unit),
			...(isMeant && middle),
		}));
		tellsSize(unit);
	};
	const fits = () => {
		setOwn(undefined);
		tellsLater("All of it is in view");
	};
	/** Closer, where somebody pressed twice, and back again. */
	const goesCloser = (at: Point) => {
		if (!view || !pane || !fit) return;
		if (area && room && box && holdAt(box, at)) {
			const next = filled(area, room);
			const isAnother = lost || Math.abs(next.unit / view.unit - 1) > 0.01;
			if (isAnother && next.unit > fit.unit) {
				change(() => next);
				return tellsSize(next.unit);
			}
		}
		if (isPartly) return fits();
		const closer = closerBy(figure, pane, fit.unit);
		change((view, pane) => zoomed(view, pane, closer, fit.unit, at));
		tellsSize(fit.unit * closer);
	};
	const pointOf = ({
		clientX,
		clientY,
	}: {
		clientX: number;
		clientY: number;
	}) => {
		const box = stage.current?.getBoundingClientRect();
		return { x: clientX - (box?.left ?? 0), y: clientY - (box?.top ?? 0) };
	};
	useWheel(place, {
		pans: (right, down) => {
			if (isPartly) pan(right, down);
			return isPartly;
		},
		zooms: (factor, at) => zoom(factor, pointOf(at)),
	});

	// ---- The area ----
	const drag = useRef<{
		pointer: number;
		/** Where it began, in the pane and in the figure. */
		at: Point;
		from: Point;
		/** What of the area that was there is held, or the view itself. */
		hold?: Hold | "view";
		was?: Area;
		isMoved: boolean;
	}>(undefined);
	/** The area while it is drawn or changed, which nobody is told of yet. */
	const [drawn, setDrawn] = useState<Area>();
	const [isDragged, setDragged] = useState<"area" | "view">();
	const [hold, setHold] = useState<Hold>();
	/** While the space bar is down, a drag moves the figure, as in other programs that draw. */
	const [isHand, setHand] = useState(false);
	const shown = drawn ?? area;
	const box = shown && view && pane && inPane(shown, view, pane);
	/** Nothing of the area is in sight. */
	const lost = box && pane && !inSight(box, pane) ? box : undefined;
	const isWhole = (one: Area) =>
		one.width === figure.width && one.height === figure.height;
	const holdOf = (at: Point) => {
		const next = box && shown && holdAt(box, at);
		// All of it cannot be moved: a drag in it takes another area.
		return next && isWhole(shown) && !next.right && !next.down
			? undefined
			: next;
	};
	/** Where the pointer is, in the pane: it lies still there while the view moves under it. */
	const pointer = useRef<Point>({ x: 0, y: 0 });
	const isOver = useRef(false);
	const holds = (next: Hold | undefined) => {
		if (next?.right !== hold?.right || next?.down !== hold?.down) setHold(next);
	};
	const draws = useEffectEvent(() => {
		const from = drag.current;
		if (!from)
			return holds(isOver.current ? holdOf(pointer.current) : undefined);
		if (!from.isMoved || from.hold === "view" || !view || !pane) return;
		const to = toLayout(view, pane, pointer.current);
		const by = { x: to.x - from.from.x, y: to.y - from.from.y };
		if (!from.hold || !from.was)
			return setDrawn(between(from.from, to, figure));
		const next = changed(from.was, from.hold, by, figure);
		setDrawn(next);
		// A side that has passed the other one is the other one.
		holds({
			right: from.hold.right && (to.x < next.x + next.width / 2 ? -1 : 1),
			down: from.hold.down && (to.y < next.y + next.height / 2 ? -1 : 1),
		});
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever something else has come under the pointer
	useEffect(() => draws(), [view, area]);
	const goesOn = useEffectEvent(() => {
		if (!pane || drag.current?.hold === "view") return;
		const { x, y } = pointer.current;
		const along = (at: number, all: number) =>
			at < EDGE ? FURTHER : at > all - EDGE ? -FURTHER : 0;
		const [right, down] = [along(x, pane.width), along(y, pane.height)];
		if (right || down) pan(right, down);
	});
	useEffect(() => {
		if (!isDragged) return;
		const timer = setInterval(() => goesOn(), HELD);
		return () => clearInterval(timer);
	}, [isDragged]);
	const givesUp = () => {
		drag.current = undefined;
		setDragged(undefined);
		setDrawn(undefined);
		draws();
	};
	/** The areas before this one, and those that were taken back: one that somebody drew with care is never lost to a stray press. */
	const before = useRef<(Area | undefined)[]>([]);
	const after = useRef<(Area | undefined)[]>([]);
	const isHeld = useRef<ReturnType<typeof setTimeout>>(undefined);
	const keeps = () => {
		before.current = [...before.current.slice(1 - KEPT), area];
		after.current = [];
	};
	const takes = (next: Area | undefined) => {
		clearTimeout(rests.current);
		keeps();
		onArea(next);
		onTell(next ? inWords(next) : "No area");
	};
	/** With a key that may be held: all that it did is one step back. */
	const goesTo = (next: Area) => {
		if (!isHeld.current) keeps();
		clearTimeout(isHeld.current);
		isHeld.current = setTimeout(() => {
			isHeld.current = undefined;
		}, REST);
		onArea(next);
		tellsLater(inWords(next));
	};
	const goesBack = (from: typeof before, to: typeof after) => {
		if (from.current.length === 0) return;
		const next = from.current.at(-1);
		from.current = from.current.slice(0, -1);
		to.current = [...to.current, area];
		onArea(next);
		if (next) change((view, pane) => showing(next, view, pane));
		tellsLater(next ? inWords(next) : "No area");
	};
	/** Brings the area back into sight. */
	const shows = () => {
		const at = area;
		if (!at) return;
		change((view, pane) => {
			const { width, height } = inPane(at, view, pane);
			return width > pane.width || height > pane.height
				? filled(at, pane)
				: showing(at, view, pane);
		});
		stage.current?.focus({ preventScroll: true });
	};
	const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
		const isMiddle = event.button === 1;
		if ((event.button !== 0 && !isMiddle) || drag.current || !view || !pane)
			return;
		if (isMiddle) event.preventDefault();
		const at = pointOf(event);
		pointer.current = at;
		event.currentTarget.setPointerCapture(event.pointerId);
		drag.current = {
			pointer: event.pointerId,
			at,
			from: toLayout(view, pane, at),
			hold: isMiddle || isHand ? "view" : holdOf(at),
			was: area,
			isMoved: false,
		};
	};
	const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
		const at = pointOf(event);
		const from = drag.current;
		isOver.current = true;
		if (!from) {
			pointer.current = at;
			return draws();
		}
		if (event.pointerId !== from.pointer) return;
		const before = pointer.current;
		pointer.current = at;
		if (!from.isMoved) {
			const { hold } = from;
			const isSide = hold && hold !== "view" && (hold.right || hold.down);
			const way = Math.hypot(at.x - from.at.x, at.y - from.at.y);
			// A side that somebody has taken hold of goes with the pointer at once.
			if (way < (isSide ? 1 : hold ? STILL_HELD : STILL)) return;
			from.isMoved = true;
			setDragged(hold === "view" ? "view" : "area");
		}
		if (from.hold === "view") pan(at.x - before.x, at.y - before.y);
		else draws();
	};
	const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
		const from = drag.current;
		if (event.pointerId !== from?.pointer) return;
		const isOver = from.isMoved && from.hold !== "view";
		if (isOver && drawn) takes(drawn);
		// A press beside the area lets it go, as long as somebody sees that.
		else if (!from.isMoved && !from.hold && area && !lost) takes(undefined);
		givesUp();
	};

	const [copied, setCopied] = useState(0);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(0), COPIED);
		return () => clearTimeout(timer);
	}, [copied]);
	const copy = () => {
		const whole = { x: 0, y: 0, ...figure };
		copies(src, area ?? whole, isDrawn).then(
			() => {
				setCopied((times) => times + 1);
				onTell(area ? "Area copied" : "Figure copied");
			},
			(error: Error) => onSay(error.message),
		);
	};

	// ---- The keys ----
	const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		const { key, altKey, ctrlKey, metaKey, shiftKey } = event;
		if (event.nativeEvent.isComposing) return;
		const does = (what: () => void) => {
			event.preventDefault();
			what();
		};
		if (drag.current) {
			if (key === " ") return event.preventDefault();
			if (key === "Escape")
				does(() => {
					event.stopPropagation();
					givesUp();
				});
			return;
		}
		if (ctrlKey || metaKey) {
			if (altKey) return;
			if (key.toLowerCase() === "z")
				return does(() =>
					shiftKey ? goesBack(after, before) : goesBack(before, after),
				);
			if (shiftKey) return;
			// Words that stand over the figure can be marked and copied too.
			if (key.toLowerCase() === "c" && getSelection()?.isCollapsed !== false)
				does(copy);
			else if (key.toLowerCase() === "a")
				does(() => takes({ x: 0, y: 0, ...figure }));
			return;
		}
		// The buttons over it have keys of their own.
		const isHere = event.target === stage.current;
		const way = isHere && PAN[key as keyof typeof PAN];
		if (way && view && pane) {
			const [right, down] = way;
			if (altKey || !area) return does(() => pan(right * STEP, down * STEP));
			// One pixel of the figure at least, and a step that is seen on the screen.
			const step = Math.max(
				1,
				Math.round((event.repeat ? HELD_STEP : 1) / view.unit),
			);
			const by = { x: -right * step, y: -down * step };
			const next = shiftKey
				? changed(
						area,
						{ right: right ? 1 : 0, down: down ? 1 : 0 },
						// With a key it does not pass the side that stays.
						{
							x: Math.max(by.x, 1 - area.width),
							y: Math.max(by.y, 1 - area.height),
						},
						figure,
					)
				: changed(area, { right: 0, down: 0 }, by, figure);
			return does(() => {
				change((view, pane) =>
					showing(next, view, pane, {
						right: right && (shiftKey ? 1 : right < 0 ? 1 : -1),
						down: down && (shiftKey ? 1 : down < 0 ? 1 : -1),
					}),
				);
				goesTo(next);
			});
		}
		if (altKey) return;
		if (key === " " && isHere) {
			event.preventDefault();
			if (!event.repeat) setHand(true);
			return;
		}
		const page = pane && { x: pane.width * PAGE, y: pane.height * PAGE };
		if (key === "Escape" || key === "Delete" || key === "Backspace") {
			if (!area) return;
			event.stopPropagation();
			return does(() => takes(undefined));
		}
		const others: { [key: string]: (() => void) | undefined } = {
			"+": () => zoomsBy(1.25),
			"=": () => zoomsBy(1.25),
			"-": () => zoomsBy(0.8),
			"0": fits,
			...(isHere && {
				Enter: () => {
					if (event.repeat || !view || !pane) return;
					if (!area) return takes(middleOf(view, figure, pane));
					goesCloser(
						toPane(view, pane, {
							x: area.x + area.width / 2,
							y: area.y + area.height / 2,
						}),
					);
				},
				PageUp: () => page && pan(0, page.y),
				PageDown: () => page && pan(0, -page.y),
				Home: () => change((view) => ({ ...view, x: 0, y: 0 })),
				End: () =>
					change((view) => ({ ...view, x: figure.width, y: figure.height })),
			}),
		};
		const other = others[key];
		if (other) does(other);
	};

	// Space is for the pointer, also where nobody has pressed in the figure yet.
	const onSpace = useEffectEvent((event: globalThis.KeyboardEvent) => {
		if (event.key !== " " || event.defaultPrevented || !isOver.current) return;
		if (document.activeElement && document.activeElement !== document.body)
			return;
		event.preventDefault();
		if (!event.repeat) setHand(true);
	});
	useEffect(() => {
		const down = (event: globalThis.KeyboardEvent) => onSpace(event);
		const up = ({ key }: globalThis.KeyboardEvent) => {
			if (key === " ") setHand(false);
		};
		const away = () => setHand(false);
		window.addEventListener("keydown", down);
		window.addEventListener("keyup", up);
		window.addEventListener("blur", away);
		return () => {
			window.removeEventListener("keydown", down);
			window.removeEventListener("keyup", up);
			window.removeEventListener("blur", away);
		};
	}, []);

	const describedBy = useId();
	const whole = view && pane && inPane({ x: 0, y: 0, ...figure }, view, pane);
	return (
		<section
			aria-label="Figure"
			onKeyDown={onKeyDown}
			// A press of a button or of a bar leaves the keys with the figure.
			onMouseDown={(event) => {
				if (!(event.target as Element).closest("button, [data-slot^=bar]"))
					return;
				event.preventDefault();
				stage.current?.focus({ preventScroll: true });
			}}
			className="flex h-full min-h-0 min-w-0 flex-col overflow-clip rounded-2xl bg-ink"
		>
			<div className="flex min-h-11 items-center gap-0.5 px-2 py-1">
				<div className="mr-auto min-w-0">{title}</div>
				<Tool
					label={copied ? "Copied" : area ? "Copy the area" : "Copy"}
					onClick={copy}
				>
					{copied ? <Check aria-hidden /> : <Copy aria-hidden />}
				</Tool>
				<Tool
					label="Zoom out"
					aria-disabled={!isPartly || undefined}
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
				<Tool label="Fit" aria-disabled={!isPartly || undefined} onClick={fits}>
					Fit
				</Tool>
			</div>
			<div ref={place} className="relative min-h-0 flex-1 overflow-clip">
				<div
					ref={stage}
					data-slot="figure"
					data-takes-keys
					role="application"
					aria-roledescription="figure"
					aria-label={`${name}, ${picture.width} by ${picture.height} pixels`}
					aria-describedby={describedBy}
					// biome-ignore lint/a11y/noNoninteractiveTabindex: the keys move it and take an area
					tabIndex={0}
					onPointerDown={onPointerDown}
					onPointerMove={onPointerMove}
					onPointerUp={onPointerUp}
					onPointerCancel={({ pointerId }) => {
						if (pointerId === drag.current?.pointer) givesUp();
					}}
					onPointerLeave={() => {
						isOver.current = false;
						if (!drag.current) setHold(undefined);
					}}
					onDoubleClick={(event) => {
						if (!isHand) goesCloser(pointOf(event));
					}}
					onBlur={() => setHand(false)}
					className={cn(
						"focus-over absolute top-0 left-0 touch-none select-none overflow-clip",
						isDragged === "view"
							? "cursor-grabbing"
							: isHand && !isDragged
								? isPartly
									? "cursor-grab"
									: "cursor-default"
								: hold
									? cursorOf(hold)
									: "cursor-crosshair",
					)}
					style={pane}
				>
					{view && whole && (
						<div
							className="absolute overflow-clip bg-paper shadow-[0_0_0_1px_rgb(0_0_0/0.07)] forced-colors:outline-1"
							style={placed(whole)}
						>
							<img
								src={src}
								alt=""
								draggable={false}
								className="size-full"
								style={{
									imageRendering:
										!isDrawn && view.unit >= SQUARES ? "pixelated" : undefined,
								}}
							/>
						</div>
					)}
					{box && pane && whole && (
						<Taken
							box={box}
							whole={whole}
							pane={pane}
							isDragged={Boolean(isDragged)}
						/>
					)}
				</div>
				<div
					aria-hidden
					data-focus-over=""
					className="pointer-events-none absolute inset-0 rounded-b-2xl forced-color-adjust-none"
				/>
				{lost && pane && <Back to={lost} pane={pane} onGoes={shows} />}
				{isPartly && view && pane && (
					<Bars
						across={{
							bar: barOf(view.x, view.unit, figure.width, pane.width, ROUND),
							onGoes: (x) => change((view) => ({ ...view, x })),
						}}
						along={{
							bar: barOf(view.y, view.unit, figure.height, pane.height, ROUND),
							onGoes: (y) => change((view) => ({ ...view, y })),
						}}
					/>
				)}
			</div>
			<p id={describedBy} className="sr-only">
				{area && `${inWords(area)}. `}
				Enter takes an area, and shows it from near. The arrows move it, and
				with Shift they change its size. Escape lets it go. Plus and minus zoom,
				and 0 shows all of it.
			</p>
		</section>
	);
}

const isIn = ({ x, y }: Point, { width, height }: Size) =>
	x > 0 && x < width && y > 0 && y < height;

/** In pixels from the corner of what it lies in. */
const placed = (
	{ x, y, width, height }: Area,
	within: Point = { x: 0, y: 0 },
) => ({ left: x - within.x, top: y - within.y, width, height });

/** What of it is in the pane. */
const inSight = ({ x, y, width, height }: Area, pane: Size, edge = 0) => {
	const [left, top] = [Math.max(x, edge), Math.max(y, edge)];
	const [right, foot] = [
		Math.min(x + width, pane.width - edge),
		Math.min(y + height, pane.height - edge),
	];
	return right > left && foot > top
		? { x: left, y: top, width: right - left, height: foot - top }
		: undefined;
};

/** The figure dims but for the area. Round that is a line, black and white, since one of them is seen on any figure, and its corners. */
function Taken({
	box,
	whole,
	pane,
	isDragged,
}: {
	box: Area;
	whole: Area;
	pane: Size;
	isDragged: boolean;
}) {
	const { x, y, width, height } = box;
	// Far from the area its colours are those of the figure.
	const rest = inSight(box, pane) && inSight(whole, pane);
	// Where the area goes on beyond the pane it has no side there.
	const line = rest && inSight(box, pane, -BEYOND);
	const ring = (one: Area) =>
		[
			[0, 0],
			[one.width, 0],
			[one.width, one.height],
			[0, one.height],
			[0, 0],
		]
			.map(
				([right, down]) =>
					`${one.x + right - (rest?.x ?? 0)}px ${one.y + down - (rest?.y ?? 0)}px`,
			)
			.join(", ");
	return (
		<div
			aria-hidden
			data-slot="area"
			className="pointer-events-none absolute inset-0 forced-color-adjust-none"
		>
			{rest && (
				<div
					data-slot="area-rest"
					className="absolute bg-black/20"
					style={{
						...placed(rest),
						clipPath: `polygon(evenodd, ${ring(rest)}, ${ring(box)})`,
					}}
				/>
			)}
			{line && (
				<div
					data-slot="area-line"
					className="absolute outline-1 outline-black ring-1 ring-white ring-inset"
					style={placed(line)}
				/>
			)}
			{!isDragged &&
				Math.min(width, height) >= CORNERS &&
				[x, x + width].flatMap((left) =>
					[y, y + height].map((top) => (
						<i
							key={`${left} ${top}`}
							data-slot="area-corner"
							className="-translate-1/2 absolute size-2 rounded-[2px] border border-black bg-white"
							style={{ left, top }}
						/>
					)),
				)}
		</div>
	);
}

/** At the edge towards the area: a press brings that back into sight. */
function Back({
	to,
	pane,
	onGoes,
}: {
	to: Area;
	pane: Size;
	onGoes: () => void;
}) {
	const [x, y] = [to.x + to.width / 2, to.y + to.height / 2];
	const along = (at: number, all: number) =>
		Math.min(Math.max(at, INSET), all - INSET);
	const way = Math.atan2(y - pane.height / 2, x - pane.width / 2);
	return (
		<Tooltip content="Show the area">
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label="Show the area"
				aria-describedby={undefined}
				className="-translate-1/2 absolute rounded-full bg-ink-2 text-chalk shadow-pop hover:bg-ink-2 forced-colors:border"
				style={{ left: along(x, pane.width), top: along(y, pane.height) }}
				onClick={onGoes}
			>
				<ArrowRight aria-hidden style={{ rotate: `${way}rad` }} />
			</Button>
		</Tooltip>
	);
}
