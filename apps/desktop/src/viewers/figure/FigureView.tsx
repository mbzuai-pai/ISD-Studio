// A figure in its pane (docs/design/design-system.md, section 6, "Viewers"): it opens as all of it, the wheel moves it and a pinch
// zooms, and a drag takes an area of it. The rest of it dims, and the area's corners show that it can be changed.
import { Check, Copy, Minus, Plus } from "lucide-react";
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
/** How long the button says that it has copied. */
const COPIED = 2000;
/** So often the view goes on while an area is drawn beyond the edge of the pane, in ms, and so far each time, in pixels. */
const HELD = 30;
const FURTHER = 12;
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
	const [pane, setPane] = useState<Size>();
	useLayoutEffect(() => {
		const at = stage.current;
		if (!at) return;
		const measure = () =>
			setPane({ width: at.clientWidth, height: at.clientHeight });
		measure();
		const watches = new ResizeObserver(measure);
		watches.observe(at);
		return () => watches.disconnect();
	}, []);

	const fit = useMemo(
		() =>
			pane && pane.width > 0 && pane.height > 0
				? fitted(figure, pane, isDrawn)
				: undefined,
		[figure, pane, isDrawn],
	);
	/** Left out while all of it is shown: it stays so in a pane that changes its size. */
	const [own, setOwn] = useState<View>();
	const view = useMemo(
		// In a pane that has grown all of it may be larger than this by now.
		() =>
			own && pane && fit && own.unit > fit.unit ? held(own, figure, pane) : fit,
		[own, figure, pane, fit],
	);
	const isPartly = Boolean(view && fit && view.unit > fit.unit);
	const change = (to: (view: View, pane: Size) => View) => {
		if (!fit || !pane) return;
		setOwn((now) => {
			const next = held(to(now ?? fit, pane), figure, pane);
			return next.unit > fit.unit ? next : undefined;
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
	const tellsSize = (unit: number) => onTell(`${Math.round(unit * 100)} %`);
	const zoomsBy = (way: number) => {
		if (!view || !pane || !fit) return;
		const factor = stepped(view.unit, way);
		if (isAtEnd(factor))
			// Its button is dim, which says it to who looks.
			return onTell(
				factor > 1 ? "It does not get any larger" : "All of it is in view",
			);
		const next = zoomed(view, pane, factor, fit.unit);
		const middle = area && {
			x: area.x + area.width / 2,
			y: area.y + area.height / 2,
		};
		// Whoever has taken an area wants a closer look at that, as long as they have not gone elsewhere.
		const isMeant =
			factor > 1 && middle && isIn(toPane(view, pane, middle), pane);
		change(() => (isMeant ? { ...next, ...middle } : next));
		tellsSize(next.unit);
	};
	const fits = () => {
		setOwn(undefined);
		onTell("All of it is in view");
	};
	/** Closer, where somebody pressed twice, and back again. */
	const goesCloser = (at: Point) => {
		if (!view || !pane || !fit) return;
		if (area && box && holdAt(box, at)) {
			const next = filled(area, pane);
			if (Math.abs(next.unit / view.unit - 1) > 0.01 && next.unit > fit.unit) {
				change(() => next);
				return tellsSize(next.unit);
			}
		}
		if (isPartly) return fits();
		const next = zoomed(
			view,
			pane,
			closerBy(figure, pane, fit.unit),
			fit.unit,
			at,
		);
		change(() => next);
		tellsSize(next.unit);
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
	const [isDragged, setDragged] = useState(false);
	const [hold, setHold] = useState<Hold>();
	/** While the space bar is down, a drag moves the figure, as in other programs that draw. */
	const [isHand, setHand] = useState(false);
	const shown = drawn ?? area;
	const box = shown && view && pane && inPane(shown, view, pane);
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
	const draws = useEffectEvent(() => {
		const from = drag.current;
		if (!from?.isMoved || from.hold === "view" || !view || !pane) return;
		const to = toLayout(view, pane, pointer.current);
		const by = { x: to.x - from.from.x, y: to.y - from.from.y };
		setDrawn(
			from.hold && from.was
				? changed(from.was, from.hold, by, figure)
				: between(from.from, to, figure),
		);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever the view has moved under the pointer
	useEffect(() => draws(), [view]);
	const goesOn = useEffectEvent(() => {
		if (!pane || drag.current?.hold === "view") return;
		const { x, y } = pointer.current;
		const along = (at: number, all: number) =>
			at < 0 ? FURTHER : at > all ? -FURTHER : 0;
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
		setDragged(false);
		setDrawn(undefined);
	};
	const rests = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(rests.current), []);
	const takes = (next: Area | undefined) => {
		clearTimeout(rests.current);
		onArea(next);
		onTell(next ? inWords(next) : "No area");
	};
	/** With a key that may be held: it is told once, at the end. */
	const goesTo = (next: Area) => {
		onArea(next);
		clearTimeout(rests.current);
		rests.current = setTimeout(() => onTell(inWords(next)), REST);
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
		if (!from) {
			const next = holdOf(at);
			if (next?.right !== hold?.right || next?.down !== hold?.down)
				setHold(next);
			return;
		}
		if (event.pointerId !== from.pointer) return;
		const before = pointer.current;
		pointer.current = at;
		if (!from.isMoved) {
			if (Math.hypot(at.x - from.at.x, at.y - from.at.y) < STILL) return;
			from.isMoved = true;
			setDragged(true);
		}
		if (from.hold === "view") pan(at.x - before.x, at.y - before.y);
		else draws();
	};
	const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
		const from = drag.current;
		if (event.pointerId !== from?.pointer) return;
		const isOver = from.isMoved && from.hold !== "view";
		if (isOver && drawn) takes(drawn);
		// A press beside the area lets it go.
		else if (!from.isMoved && !from.hold && area) takes(undefined);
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
			if (altKey || shiftKey) return;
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
				change((view, pane) => showing(next, view, pane));
				goesTo(next);
			});
		}
		if (altKey) return;
		if (key === " " && isHere) {
			// Held, it is for the pointer; what it does by itself is told when it is let go.
			event.preventDefault();
			if (!event.repeat) setHand(true);
			return;
		}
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
					if (!area && view && pane && !event.repeat)
						takes(middleOf(view, figure, pane));
				},
			}),
		};
		const other = others[key];
		if (other) does(other);
	};

	const describedBy = useId();
	const whole = view && pane && inPane({ x: 0, y: 0, ...figure }, view, pane);
	/** The area while nothing of it is in sight. */
	const lost = box && pane && !inSight(box, pane) ? shown : undefined;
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
						if (!drag.current) setHold(undefined);
					}}
					onDoubleClick={(event) => {
						if (!isHand) goesCloser(pointOf(event));
					}}
					onKeyUp={({ key }) => {
						if (key === " ") setHand(false);
					}}
					onBlur={() => setHand(false)}
					className={cn(
						"focus-over absolute inset-0 touch-none select-none overflow-clip",
						isHand
							? isDragged
								? "cursor-grabbing"
								: "cursor-grab"
							: hold
								? cursorOf(hold)
								: "cursor-crosshair",
					)}
				>
					{view && whole && (
						<div
							className="absolute overflow-clip bg-paper shadow-[0_0_0_1px_rgb(0_0_0/0.07)]"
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
						<Taken box={box} whole={whole} pane={pane} isDragged={isDragged} />
					)}
				</div>
				<div
					aria-hidden
					data-focus-over=""
					className="pointer-events-none absolute inset-0 rounded-b-2xl"
				/>
				{isPartly && view && pane && (
					<Bars
						across={{
							bar: barOf(view.x, view.unit, figure.width, pane.width, ROUND),
							marked: lost && [lost.x, lost.width],
							onGoes: (x) => change((view) => ({ ...view, x })),
						}}
						along={{
							bar: barOf(view.y, view.unit, figure.height, pane.height, ROUND),
							marked: lost && [lost.y, lost.height],
							onGoes: (y) => change((view) => ({ ...view, y })),
						}}
					/>
				)}
			</div>
			<p id={describedBy} className="sr-only">
				{area && `${inWords(area)}. `}
				Enter takes an area. The arrows move it, and with Shift they change its
				size. Escape lets it go. Plus and minus zoom, and 0 shows all of it.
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
	const rest = inSight(whole, pane);
	// The line stays in sight where the area goes on beyond the pane.
	const line = inSight(box, pane, 1);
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
					className="absolute bg-black/28"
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
