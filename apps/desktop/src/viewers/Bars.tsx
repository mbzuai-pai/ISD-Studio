// The bars at the edges of what is larger than its pane: they say where one is, and move it for who has no wheel. Something that is out
// of sight can be marked in them, so that it is found again. The keys do the same as these, so they are for the pointer alone.
import { type PointerEvent, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { BarOf } from "./thumb";

/** One of them: what it marks, from where on and how long, and where the middle of the pane is to be. */
type Along = {
	bar: BarOf | undefined;
	marked?: [number, number];
	onGoes: (to: number) => void;
};

export const Bars = ({ across, along }: { across: Along; along: Along }) => (
	<div aria-hidden className="pointer-events-none absolute inset-0">
		{across.bar && <Bar {...across} bar={across.bar} isAcross />}
		{along.bar && <Bar {...along} bar={along.bar} />}
	</div>
);

function Bar({
	bar,
	isAcross = false,
	marked,
	onGoes,
}: {
	bar: BarOf;
	isAcross?: boolean;
	marked?: [number, number];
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
		// biome-ignore lint/a11y/noStaticElementInteractions: for the pointer alone, since the keys of the viewer do the same
		<div
			data-slot={isAcross ? "bar-across" : "bar-along"}
			className={cn(
				"group/bar pointer-events-auto absolute cursor-default touch-none",
				isAcross ? "bottom-0 left-1 h-3" : "top-1 right-0 w-3",
			)}
			style={isAcross ? { width: bar.room } : { height: bar.room }}
			// The keys stay with whoever has them.
			onMouseDown={(event) => event.preventDefault()}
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
