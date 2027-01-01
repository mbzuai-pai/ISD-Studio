// A figure in its pane (docs/design/design-system.md, section 6, "Viewers"): it opens as all of it, the wheel moves it and a pinch
// zooms, and a drag takes an area of it. The area's size stands at the area, and its corners show that it can be changed.
import { Check, Copy, Maximize, Minus, Plus } from "lucide-react";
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
import { Moves, PAN, STEP } from "../structure/Moves";
import { usePointing } from "../structure/pointing";
import { Tool } from "../structure/Tool";
import { moved, type Size, toLayout, type View } from "../structure/view";
import { useWheel } from "../wheel";
import { copies } from "./copy";
import {
	type Area,
	between,
	changed,
	fitted,
	type Hold,
	held,
	holdAt,
	inPane,
	middleOf,
	type Point,
	showing,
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
const STILL = 4;
/** How long the button says that it has copied. */
const COPIED = 2000;
/** So often the view goes on while an area is drawn beyond the edge of the pane, in ms, and so far each time, in pixels. */
const HELD = 30;
const FURTHER = 12;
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

const sizeOf = ({ width, height }: Size) => `${width} × ${height}`;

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
		() => (own && pane ? held(own, figure, pane) : fit),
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
	const zoomsBy = (factor: number) => {
		if (!view || !pane || !fit) return;
		if (isAtEnd(factor))
			// Its button is dim, which says it to who looks.
			return onTell(
				factor > 1 ? "It does not get any larger" : "All of it is in view",
			);
		// What is taken stays in sight.
		const at = area && inPane(area, view, pane);
		const middle = at && {
			x: at.x + at.width / 2,
			y: at.y + at.height / 2,
		};
		const isSeen =
			middle &&
			middle.x > 0 &&
			middle.x < pane.width &&
			middle.y > 0 &&
			middle.y < pane.height;
		zoom(factor, isSeen ? middle : undefined);
		const next = zoomed(view, pane, factor, fit.unit).unit;
		onTell(`${Math.round(next * 100)} %`);
	};
	const fits = () => {
		setOwn(undefined);
		onTell("All of it is in view");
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
	useWheel(stage, {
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
	const takes = (next: Area | undefined) => {
		onArea(next);
		onTell(
			next
				? `Area of ${next.width} by ${next.height} pixels, ${next.x} from the left and ${next.y} from the top`
				: "No area",
		);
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
			hold:
				isMiddle || isHand
					? "view"
					: box && !event.shiftKey
						? holdAt(box, at)
						: undefined,
			was: area,
			isMoved: false,
		};
	};
	const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
		const at = pointOf(event);
		const from = drag.current;
		if (!from) {
			const next = box && holdAt(box, at);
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
			(error: unknown) =>
				onSay(
					`Not copied: ${error instanceof Error && error.message ? error.message : "the clipboard took nothing."}`,
				),
		);
	};

	// ---- The keys ----
	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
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
			if (key.toLowerCase() === "c") does(copy);
			else if (key.toLowerCase() === "a")
				does(() => takes({ x: 0, y: 0, ...figure }));
			return;
		}
		const way = PAN[key as keyof typeof PAN];
		if (way && view && pane) {
			const [right, down] = way;
			if (altKey || !area) return does(() => pan(right * STEP, down * STEP));
			// One pixel of the figure at least, and a step that is seen on the screen.
			const step = Math.max(1, Math.round(8 / view.unit));
			const next = changed(
				area,
				shiftKey
					? { right: right ? 1 : 0, down: down ? 1 : 0 }
					: { right: 0, down: 0 },
				{ x: -right * step, y: -down * step },
				figure,
			);
			return does(() => {
				change((view, pane) => showing(next, view, pane));
				takes(next);
			});
		}
		if (altKey) return;
		if (key === " ") {
			// Held, it is for the pointer; what it does by itself is told when it is let go.
			event.preventDefault();
			if (!event.repeat) setHand(true);
			return;
		}
		if (key === "Escape") {
			if (!area) return;
			event.stopPropagation();
			return does(() => takes(undefined));
		}
		const others: { [key: string]: (() => void) | undefined } = {
			"+": () => zoomsBy(1.25),
			"=": () => zoomsBy(1.25),
			"-": () => zoomsBy(0.8),
			"0": fits,
			Enter: () => {
				if (!area && view && pane && !event.repeat)
					takes(middleOf(view, figure, pane));
			},
		};
		const other = others[key];
		if (other) does(other);
	};

	const pointing = usePointing();
	const describedBy = useId();
	return (
		<section
			aria-label="Figure"
			{...pointing.handlers}
			className="group/pane relative flex h-full min-h-0 min-w-0 flex-col overflow-clip rounded-2xl bg-ink"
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
			</div>
			<div
				ref={stage}
				data-slot="figure"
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
				onKeyDown={onKeyDown}
				onKeyUp={({ key }) => {
					if (key === " ") setHand(false);
				}}
				onBlur={() => setHand(false)}
				className={cn(
					"focus-line relative min-h-0 flex-1 touch-none select-none overflow-clip rounded-xl",
					isHand
						? isDragged
							? "cursor-grabbing"
							: "cursor-grab"
						: hold
							? cursorOf(hold)
							: "cursor-crosshair",
				)}
			>
				{view && pane && (
					<div
						className="absolute overflow-clip bg-paper"
						style={placed(inPane({ x: 0, y: 0, ...figure }, view, pane))}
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
						{shown && (
							<div
								data-slot="area"
								className="absolute shadow-[0_0_0_100vmax_rgb(0_0_0/0.28)] outline-1 outline-black ring-1 ring-white ring-inset forced-colors:outline-2 forced-colors:outline-[Highlight]"
								style={placed(
									inPane(shown, view, pane),
									inPane({ x: 0, y: 0, ...figure }, view, pane),
								)}
							/>
						)}
					</div>
				)}
				{box && shown && pane && (
					<Held box={box} pane={pane} isDragged={isDragged}>
						{sizeOf(shown)}
					</Held>
				)}
				{isPartly && (
					<Moves className={cn(pointing.className, "bottom-2")} onMove={pan} />
				)}
			</div>
			<p id={describedBy} className="sr-only">
				Enter takes an area. The arrows move it, and with Shift they change its
				size. Escape lets it go. Plus and minus zoom, and 0 shows all of it.
			</p>
		</section>
	);
}

/** In pixels from the corner of what it lies in. */
const placed = (
	{ x, y, width, height }: Area,
	within: Point = { x: 0, y: 0 },
) => ({ left: x - within.x, top: y - within.y, width, height });

/** The corners of the area, and its size under it, where there is room. */
function Held({
	box: { x, y, width, height },
	pane,
	isDragged,
	children,
}: {
	box: Area;
	pane: Size;
	isDragged: boolean;
	children: ReactNode;
}) {
	const [end, foot] = [x + width, y + height];
	/** With the corner that it stands at it goes out of sight. */
	const isSeen =
		end > 0 && end < pane.width + 1 && foot > 0 && foot < pane.height + 1;
	return (
		<div aria-hidden className="pointer-events-none absolute inset-0">
			{!isDragged &&
				[x, x + width].flatMap((left) =>
					[y, y + height].map((top) => (
						<i
							key={`${left} ${top}`}
							className="-translate-1/2 absolute size-2 rounded-[2px] border border-black bg-white forced-colors:bg-[Highlight]"
							style={{ left, top }}
						/>
					)),
				)}
			{isSeen && (
				<span
					data-slot="area-size"
					className="-translate-x-full absolute whitespace-nowrap rounded-md bg-ink-2 px-1.5 text-chalk text-xs tabular-nums leading-5 shadow-card"
					style={{
						left: Math.max(end, 72),
						top: foot + 28 < pane.height ? foot + 8 : foot - 28,
					}}
				>
					{children}
				</span>
			)}
		</div>
	);
}
