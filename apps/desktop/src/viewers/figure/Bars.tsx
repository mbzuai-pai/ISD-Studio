// The bars at the edges of a figure that is larger than its pane: they say where one is, and move it for who has no wheel. Where the
// taken area lies is marked in them while it is out of sight, so that it is found again. The keys do the same as these, so they are for
// the pointer alone.
import { type PointerEvent, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { Size, View } from "../structure/view";
import { type Area, type BarOf, barOf } from "./view";

export function Bars({
	view,
	figure,
	pane,
	area,
	onGoes,
}: {
	view: View;
	figure: Size;
	pane: Size;
	/** One that is out of sight. */
	area: Area | undefined;
	/** Where the middle of the pane is to be, along one side of the figure. */
	onGoes: (to: { x: number } | { y: number }) => void;
}) {
	const across = barOf(view.x, view.unit, figure.width, pane.width);
	const along = barOf(view.y, view.unit, figure.height, pane.height);
	return (
		<div aria-hidden className="pointer-events-none absolute inset-0">
			{across && (
				<Bar
					bar={across}
					isAcross
					marked={area && [area.x, area.width]}
					onGoes={(x) => onGoes({ x })}
				/>
			)}
			{along && (
				<Bar
					bar={along}
					marked={area && [area.y, area.height]}
					onGoes={(y) => onGoes({ y })}
				/>
			)}
		</div>
	);
}

function Bar({
	bar,
	isAcross = false,
	marked,
	onGoes,
}: {
	bar: BarOf;
	isAcross?: boolean;
	/** From where on, and how long. */
	marked: [number, number] | undefined;
	onGoes: (to: number) => void;
}) {
	/** Where the thumb was taken, from its beginning. */
	const held = useRef<number>(undefined);
	const [isHeld, setHeld] = useState(false);
	const placeOf = (event: PointerEvent<HTMLDivElement>) => {
		const box = event.currentTarget.getBoundingClientRect();
		return isAcross ? event.clientX - box.left : event.clientY - box.top;
	};
	const lets = () => {
		held.current = undefined;
		setHeld(false);
	};
	const lies = (from: number, length: number) =>
		isAcross ? { left: from, width: length } : { top: from, height: length };
	const mark = marked && bar.markOf(...marked);
	return (
		<div
			data-slot={isAcross ? "bar-across" : "bar-along"}
			className={cn(
				"group/bar pointer-events-auto absolute cursor-default touch-none",
				isAcross ? "bottom-0 left-1 h-3" : "top-1 right-0 w-3",
			)}
			style={isAcross ? { width: bar.room } : { height: bar.room }}
			onPointerDown={(event) => {
				if (event.button !== 0) return;
				event.currentTarget.setPointerCapture(event.pointerId);
				const at = placeOf(event);
				const { from, length } = bar.thumb;
				if (at >= from && at <= from + length) {
					held.current = at - from;
					setHeld(true);
				} else onGoes(bar.next(at < from ? -1 : 1));
			}}
			onPointerMove={(event) => {
				if (held.current !== undefined)
					onGoes(bar.middleAt(placeOf(event) - held.current));
			}}
			onPointerUp={lets}
			onPointerCancel={lets}
		>
			{mark && (
				<i
					data-slot="bar-mark"
					className={cn(
						"absolute bg-white outline-1 outline-black forced-color-adjust-none",
						isAcross ? "bottom-1 h-1.5" : "right-1 w-1.5",
					)}
					style={lies(mark.from, mark.length)}
				/>
			)}
			<i
				data-slot="bar-thumb"
				className={cn(
					// Seen on a white figure and on a black one.
					"absolute rounded-full bg-[#74777c] group-hover/bar:bg-[#5d6065] forced-colors:bg-[ButtonText]",
					isHeld && "bg-[#5d6065]",
					isAcross ? "bottom-1 h-1.5" : "right-1 w-1.5",
				)}
				style={lies(bar.thumb.from, bar.thumb.length)}
			/>
		</div>
	);
}
