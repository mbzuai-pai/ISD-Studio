// The bars at the edges of what is larger than its pane: they say where one is, and move it for who has no wheel. The keys do the same
// as these, so they are for the pointer alone.
import {
	type PointerEvent,
	useEffect,
	useEffectEvent,
	useRef,
	useState,
} from "react";
import { cn } from "@/lib/utils";
import type { BarOf } from "./thumb";

/** When a press that is held goes on for the first time, and then each time, in ms. */
const FIRST = 350;
const EACH = 60;

/** One of them, and where the middle of the pane is to be. */
type Along = {
	bar: BarOf | undefined;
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
	onGoes,
}: {
	bar: BarOf;
	isAcross?: boolean;
	onGoes: (to: number) => void;
}) {
	/** Where the thumb was taken, from its beginning. */
	const held = useRef<number>(undefined);
	const [isHeld, setHeld] = useState(false);
	/** Held beside the thumb it goes on, page by page, until the thumb is under the pointer. */
	const [isPaged, setPaged] = useState<-1 | 1>();
	const pointer = useRef(0);
	const pages = useEffectEvent(() => {
		const { from, length } = bar.thumb;
		if (isPaged === -1 && pointer.current < from) onGoes(bar.next(-1));
		if (isPaged === 1 && pointer.current > from + length) onGoes(bar.next(1));
	});
	useEffect(() => {
		if (!isPaged) return;
		let timer = setTimeout(function goesOn() {
			pages();
			timer = setTimeout(goesOn, EACH);
		}, FIRST);
		return () => clearTimeout(timer);
	}, [isPaged]);
	const placeOf = (event: PointerEvent<HTMLDivElement>) => {
		const box = event.currentTarget.getBoundingClientRect();
		return isAcross ? event.clientX - box.left : event.clientY - box.top;
	};
	const lets = () => {
		held.current = undefined;
		setHeld(false);
		setPaged(undefined);
	};
	const lies = (from: number, length: number) =>
		isAcross ? { left: from, width: length } : { top: from, height: length };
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
				} else {
					const way = at < from ? -1 : 1;
					pointer.current = at;
					setPaged(way);
					onGoes(bar.next(way));
				}
			}}
			onPointerMove={(event) => {
				pointer.current = placeOf(event);
				if (held.current !== undefined)
					onGoes(bar.middleAt(placeOf(event) - held.current));
			}}
			onPointerUp={lets}
			onPointerCancel={lets}
		>
			<i
				data-slot="bar-thumb"
				className={cn(
					// Seen on a white figure and on a black one. A viewer whose ground is the pane's own may have them quieter.
					"absolute rounded-full bg-(--bar,#74777c) group-hover/bar:bg-[#5d6065] forced-colors:bg-[ButtonText]",
					isHeld && "bg-[#5d6065]",
					isAcross ? "bottom-1 h-1.5" : "right-1 w-1.5",
				)}
				style={lies(bar.thumb.from, bar.thumb.length)}
			/>
		</div>
	);
}
