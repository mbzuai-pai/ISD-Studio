// The buttons in the corner of a view that move it (docs/design/workspace-interaction.md, section 13, "2D"), and the keys that do.
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from "lucide-react";
import { Tool } from "./Tool";

/** Which way the view goes with a key, in steps to the right and down. */
export const PAN = {
	ArrowLeft: [1, 0],
	ArrowRight: [-1, 0],
	ArrowUp: [0, 1],
	ArrowDown: [0, -1],
} as const;
/** In pixels. */
export const STEP = 40;
const MOVES = [
	["ArrowLeft", "Move the view left", ArrowLeft],
	["ArrowRight", "Move the view right", ArrowRight],
	["ArrowUp", "Move the view up", ArrowUp],
	["ArrowDown", "Move the view down", ArrowDown],
] as const;

export function Moves({
	className,
	onMove,
}: {
	className?: string;
	/** In pixels to the right and down. */
	onMove: (right: number, down: number) => void;
}) {
	return (
		<div className={className}>
			{MOVES.map(([key, label, Icon]) => (
				<Tool
					key={key}
					label={label}
					onClick={() => onMove(PAN[key][0] * STEP, PAN[key][1] * STEP)}
					className="bg-ink-2 shadow-card"
				>
					<Icon aria-hidden />
				</Tool>
			))}
		</div>
	);
}
