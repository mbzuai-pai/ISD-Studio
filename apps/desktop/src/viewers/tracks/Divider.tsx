// What stands between the tracks and the views below them: dragged, it gives room to the one or the other.
import { type PointerEvent, useRef, useState } from "react";
import { useEscape } from "./held";

const STEP = 16;

export function Divider({
	label,
	now,
	least,
	most,
	skips,
	onMoved,
	onReset,
}: {
	label: string;
	/** In pixels, all of these. */
	now: number;
	least: number;
	most: number;
	/** Between these two it does not rest: there would be room that nothing fills. */
	skips?: readonly [number, number];
	onMoved: (to: number) => void;
	/** As it was at first. */
	onReset: () => void;
}) {
	const held = useRef<{ from: number; was: number }>(undefined);
	const [isHeld, setHeld] = useState(false);
	const lets = () => {
		held.current = undefined;
		setHeld(false);
	};
	const goes = (to: number, isStep = false) => {
		const at = Math.min(Math.max(to, least), most);
		const [from, until] = skips ?? [at, at];
		if (at <= from || at >= until) return onMoved(at);
		const isOver = isStep ? at > now : at > (from + until) / 2;
		onMoved(isOver ? until : from);
	};
	useEscape(isHeld, () => {
		if (held.current) onMoved(held.current.was);
		lets();
	});
	return (
		// biome-ignore lint/a11y/useSemanticElements: a line that can be moved is a separator, and an <hr> holds nothing
		<div
			role="separator"
			aria-orientation="horizontal"
			aria-label={label}
			aria-valuenow={Math.round(now)}
			aria-valuemin={Math.round(least)}
			aria-valuemax={Math.round(most)}
			aria-valuetext={`${Math.round(((now - least) / Math.max(most - least, 1)) * 100)} %`}
			tabIndex={0}
			// It is taken where it is not seen too: there is nothing to press so near to the edges of what is beside it.
			className="group/divider relative z-10 h-2 shrink-0 cursor-row-resize touch-none outline-none before:absolute before:-inset-y-2 before:inset-x-0"
			onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
				if (event.button !== 0) return;
				event.currentTarget.setPointerCapture(event.pointerId);
				held.current = { from: event.clientY - now, was: now };
				setHeld(true);
			}}
			onPointerMove={({ clientY }) => {
				if (held.current) goes(clientY - held.current.from);
			}}
			onPointerUp={lets}
			onPointerCancel={lets}
			onDoubleClick={onReset}
			onKeyDown={(event) => {
				const to = {
					ArrowUp: now - STEP,
					ArrowDown: now + STEP,
					PageUp: now - 5 * STEP,
					PageDown: now + 5 * STEP,
					Home: least,
					End: most,
				}[event.key];
				if (event.altKey || event.ctrlKey || event.metaKey) return;
				if (to === undefined && event.key !== "Enter") return;
				event.preventDefault();
				if (to === undefined) onReset();
				else goes(to, true);
			}}
		>
			<i
				aria-hidden
				className="absolute inset-x-0 top-1/2 mx-auto h-0.5 w-12 -translate-y-1/2 rounded-full bg-fill-hover group-hover/divider:bg-outline forced-colors:bg-[CanvasText] group-active/divider:bg-quiet group-focus-visible/divider:h-1 group-focus-visible/divider:bg-ring"
			/>
		</div>
	);
}
