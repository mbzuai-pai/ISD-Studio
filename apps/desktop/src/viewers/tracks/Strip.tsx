// The whole record in a thin strip over its tracks: what of it they show now, and what is selected. Its window is moved by a drag and
// made longer or shorter at its ends. The keys and the wheel do the same over the tracks, so it is for the pointer alone.
import { type PointerEvent, type ReactNode, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { Range } from "../structure/elements";
import { type Along, atSize, type Room } from "./along";
import { useEscape } from "./held";

/** So near to an end of the window it is that end which is taken, in pixels. */
const END = 5;
/** A window of a long record would be too thin to be seen. */
const LEAST = 6;
/** So much of it there is to move it by, however thin it is: then its ends are taken beside it. */
const MIDDLE = 12;
/** What is selected is seen, however short it is. */
const SELECTED = 4;

export function Strip({
	view,
	room,
	height,
	selected,
	pointed,
	onView,
	onHeld,
	onPoint,
	children,
}: {
	view: Along;
	room: Room;
	height: number;
	selected: readonly Range[];
	/** The base that is pointed at, here or in another view. */
	pointed?: number;
	onView: (view: Along) => void;
	/** The pointer has hold of it: it stays, also where all of the record is in sight meanwhile. */
	onHeld: (isHeld: boolean) => void;
	/** The pointer is over this base, and has hold of nothing. */
	onPoint: (position?: number) => void;
	/** The record as it is drawn here, from end to end. */
	children: ReactNode;
}) {
	const { length, width } = room;
	/** Pixels for one base of it. */
	const unit = width / length;
	const wide = Math.max(LEAST, (width / view.cell) * unit);
	const hidden = length - width / view.cell;
	const left = hidden > 0 ? (view.before / hidden) * (width - wide) : 0;
	const placeOf = (event: PointerEvent<HTMLDivElement>) =>
		event.clientX - event.currentTarget.getBoundingClientRect().left;
	const placeAt = (x: number): "from" | "window" | "to" | undefined => {
		const from = x - left - wide / 2;
		const half = Math.max(wide / 2 - END, MIDDLE / 2);
		if (Math.abs(from) <= half) return "window";
		if (Math.abs(from) > Math.max(wide / 2, half) + END) return;
		return from < 0 ? "from" : "to";
	};
	/**
	 * From where the window is moved; or the base at which its other end stays, and how far beside the end that moves the pointer took
	 * hold: a thin window is drawn wider than it is.
	 */
	const held = useRef<{ from: number } | { stays: number; beside: number }>(
		undefined,
	);
	const was = useRef(view);
	const [isHeld, setHeld] = useState(false);
	/** What a press would take here. */
	const [on, setOn] = useState<"end" | "window">();
	const holds = (now: typeof held.current) => {
		held.current = now;
		if (now) was.current = view;
		setHeld(now !== undefined);
		onHeld(now !== undefined);
		if (now) onPoint();
	};
	useEscape(isHeld, () => {
		onView(was.current);
		holds(undefined);
	});
	const goes = (x: number) => {
		const now = held.current;
		if (!now) return;
		if ("from" in now)
			return onView(
				atSize(
					{
						...view,
						before: ((x - now.from) / Math.max(width - wide, 1)) * hidden,
					},
					room,
				),
			);
		const at = Math.min(Math.max(x - now.beside, 0), width) / unit;
		const next = atSize(
			{ cell: width / Math.max(Math.abs(at - now.stays), 1), before: 0 },
			room,
		);
		const before = at < now.stays ? now.stays - width / next.cell : now.stays;
		onView(atSize({ ...next, before }, room));
	};
	return (
		<div
			aria-hidden
			data-slot="tracks-strip"
			className={cn(
				"absolute inset-x-0 touch-none",
				on === "end"
					? "cursor-ew-resize"
					: on === "window"
						? isHeld
							? "cursor-grabbing"
							: "cursor-grab"
						: "cursor-pointer",
			)}
			style={{ height }}
			// The keys stay with whoever has them.
			onMouseDown={(event) => event.preventDefault()}
			onPointerDown={(event) => {
				if (event.button !== 0) return;
				event.currentTarget.setPointerCapture(event.pointerId);
				const x = placeOf(event);
				const place = placeAt(x);
				const ends = [view.before, view.before + width / view.cell];
				if (place === "from")
					return holds({ stays: ends[1], beside: x - ends[0] * unit });
				if (place === "to")
					return holds({ stays: ends[0], beside: x - ends[1] * unit });
				holds({ from: place ? x - left : wide / 2 });
				if (place) return;
				setOn("window");
				goes(x);
			}}
			onPointerMove={(event) => {
				const x = placeOf(event);
				if (held.current) return goes(x);
				const place = placeAt(x);
				setOn(place === "window" || !place ? place : "end");
				onPoint(Math.min(Math.max(Math.floor(x / unit), 0), length - 1) + 1);
			}}
			onPointerLeave={() => onPoint()}
			onPointerUp={() => holds(undefined)}
			onPointerCancel={() => holds(undefined)}
		>
			<svg aria-hidden className="absolute inset-0 size-full">
				{children}
				{/* What is not shown below is the quieter part of it. */}
				{[
					[0, left],
					[left + wide, width],
				].map(([from, to]) => (
					<rect
						key={from}
						x={from}
						width={Math.max(0, to - from)}
						height={height}
						fill="var(--ground)"
						fillOpacity={0.45}
					/>
				))}
				{selected.map(([from, to]) => {
					const long = Math.max(SELECTED, (to - from + 1) * unit);
					const middle = ((from - 1 + to) / 2) * unit;
					return (
						<rect
							key={from}
							x={Math.min(Math.max(middle - long / 2, 0), width - long)}
							y={height - 2}
							width={long}
							height={2}
							fill="var(--chalk)"
						/>
					);
				})}
				{pointed !== undefined && (
					<rect
						data-slot="strip-pointed"
						x={Math.min((pointed - 1) * unit, width - 2)}
						width={2}
						height={height}
						fill="var(--chalk)"
					/>
				)}
			</svg>
			<i
				data-slot="tracks-window"
				className="absolute -inset-y-0.5 rounded-sm border border-chalk/60 bg-chalk/8"
				style={{ left, width: wide }}
			/>
		</div>
	);
}
