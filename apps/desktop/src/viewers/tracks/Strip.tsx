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

export function Strip({
	view,
	room,
	height,
	selected,
	onView,
	onHeld,
	children,
}: {
	view: Along;
	room: Room;
	height: number;
	selected: readonly Range[];
	onView: (view: Along) => void;
	/** The pointer has hold of it: it stays, also where all of the record is in sight meanwhile. */
	onHeld: (isHeld: boolean) => void;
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
	const endAt = (x: number) =>
		Math.abs(x - left) <= END && x < left + wide / 2
			? "from"
			: Math.abs(x - left - wide) <= END
				? "to"
				: undefined;
	/** From where the window is moved, or the base at which its other end stays. */
	const held = useRef<{ from: number } | { stays: number }>(undefined);
	const was = useRef(view);
	const [isHeld, setHeld] = useState(false);
	/** What a press would take here. */
	const [on, setOn] = useState<"end" | "window">();
	const holds = (now: typeof held.current) => {
		held.current = now;
		if (now) was.current = view;
		setHeld(now !== undefined);
		onHeld(now !== undefined);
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
		const at = Math.min(Math.max(x, 0), width) / unit;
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
				const end = endAt(x);
				if (end)
					return holds({
						stays:
							end === "from" ? view.before + width / view.cell : view.before,
					});
				const isIn = x >= left && x <= left + wide;
				holds({ from: isIn ? x - left : wide / 2 });
				if (isIn) return;
				setOn("window");
				goes(x);
			}}
			onPointerMove={(event) => {
				const x = placeOf(event);
				if (held.current) goes(x);
				else if (endAt(x)) setOn("end");
				else setOn(x >= left && x <= left + wide ? "window" : undefined);
			}}
			onPointerUp={() => holds(undefined)}
			onPointerCancel={() => holds(undefined)}
		>
			<svg aria-hidden className="absolute inset-0 size-full">
				{children}
				{selected.map(([from, to]) => (
					<rect
						key={from}
						x={(from - 1) * unit}
						y={height - 2}
						width={Math.max(2, (to - from + 1) * unit)}
						height={2}
						fill="var(--chalk)"
					/>
				))}
			</svg>
			<i
				data-slot="tracks-window"
				className="absolute -inset-y-0.5 rounded-sm border border-chalk/60 bg-chalk/8"
				style={{ left, width: wide }}
			/>
		</div>
	);
}
