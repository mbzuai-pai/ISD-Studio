// What stands between the tracks and the views below them: dragged, it gives room to the one or the other.
import { type PointerEvent, useRef } from "react";

const STEP = 16;

export function Divider({
	label,
	now,
	least,
	most,
	onMoved,
	onReset,
}: {
	label: string;
	/** In pixels, all of these. */
	now: number;
	least: number;
	most: number;
	onMoved: (to: number) => void;
	/** As it was at first. */
	onReset: () => void;
}) {
	const held = useRef<number>(undefined);
	const lets = () => {
		held.current = undefined;
	};
	const goes = (to: number) => onMoved(Math.min(Math.max(to, least), most));
	return (
		// biome-ignore lint/a11y/useSemanticElements: a line that can be moved is a separator, and an <hr> holds nothing
		<div
			role="separator"
			aria-orientation="horizontal"
			aria-label={label}
			aria-valuenow={Math.round(now)}
			aria-valuemin={Math.round(least)}
			aria-valuemax={Math.round(most)}
			tabIndex={0}
			className="group/divider relative h-2 shrink-0 cursor-row-resize touch-none outline-none"
			onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
				if (event.button !== 0) return;
				event.currentTarget.setPointerCapture(event.pointerId);
				held.current = event.clientY - now;
			}}
			onPointerMove={({ clientY }) => {
				if (held.current !== undefined) goes(clientY - held.current);
			}}
			onPointerUp={lets}
			onPointerCancel={lets}
			onDoubleClick={onReset}
			onKeyDown={(event) => {
				const by = { ArrowUp: -STEP, ArrowDown: STEP }[event.key];
				if (!by || event.altKey || event.ctrlKey || event.metaKey) return;
				event.preventDefault();
				goes(now + by);
			}}
		>
			<i
				aria-hidden
				className="absolute inset-x-0 top-1/2 mx-auto h-0.5 w-12 -translate-y-1/2 rounded-full group-hover/divider:bg-outline group-active/divider:bg-quiet group-focus-visible/divider:h-1 group-focus-visible/divider:bg-ring"
			/>
		</div>
	);
}
