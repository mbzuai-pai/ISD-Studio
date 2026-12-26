// A divider (docs/design/design-system.md, section 4, "Rules"): a 1 px line, which the region's own border draws, with a
// transparent grab area centred on it, 8 px wide and 24 px where the primary pointer is coarse. Dragging resizes without
// animation; a double click restores the default; the arrow keys move it 16 px, and Home and End go to the minimum and the
// maximum. A drag that ends at the size it began with keeps the size that was stored, and Escape during a drag puts the size
// back. It is a focus stop between its two regions, a separator with its orientation, value, limits and a name that says
// what it resizes.
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import {
	clamp,
	KEY_STEP,
	type Limits,
	resized,
	type Sizable,
	sizeOf,
} from "./layout";

// A window splitter (WAI-ARIA authoring practices): a separator that takes focus and has a value and limits. <hr> takes none
// of them, so the role is written here and not as an attribute that a linter reads as a missing <hr>.
const SPLITTER = { role: "separator", tabIndex: 0 } as const;

export type DividerProps = {
	region: Sizable;
	/** The region's edge the divider is on: it sits on the hairline there, or, right of the sidebar, on the sheet's edge. */
	edge: "left" | "right" | "top";
	/** What it resizes, in words: "Sidebar width". */
	label: string;
	/** The size shown now, and what this window lets it reach. A drag and the keys start from the size shown. */
	value: number;
	limits: Limits;
	/** The height of the column, for the lower panel's maximum. */
	column: number;
	/** While the pointer moves: show the size without keeping it. */
	onPreview: (size: number) => void;
	/** Keep what was previewed. */
	onCommit: () => void;
	/** Drop what was previewed: the drag was cut off (the divider went, or the pointer was taken from it) and not ended by the person. */
	onCancel: () => void;
	/** The size from the keys, a double click: kept at once. */
	onSet: (size: number) => void;
};

export function Divider({
	region,
	edge,
	label,
	value,
	limits,
	column,
	onPreview,
	onCommit,
	onCancel,
	onSet,
}: DividerProps) {
	const vertical = edge !== "top";
	/** Where the pointer went down, the size shown then, and the size shown now. */
	const drag = useRef<{ at: number; from: number; now: number } | null>(null);
	const [dragging, setDragging] = useState(false);
	// Which way the pointer has to move along the axis to make the region bigger: the left region's right edge grows to the
	// right, the right region's left edge grows to the left, the dock's top edge grows upwards.
	const grows = edge === "right" ? 1 : -1;
	const along = (event: { clientX: number; clientY: number }) =>
		vertical ? event.clientX : event.clientY;
	// A drag that loses its divider (a window that changes band takes it away while the button is down) is not the person's act:
	// what it previewed is dropped, and nothing is stored from it.
	const cancel = useRef(onCancel);
	cancel.current = onCancel;
	useEffect(
		() => () => {
			if (drag.current) {
				drag.current = null;
				cancel.current();
			}
		},
		[],
	);

	// During a drag Escape is the drag's, wherever focus is, and nothing else that Escape closes hears of it.
	useEffect(() => {
		if (!dragging) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopImmediatePropagation();
			drag.current = null;
			setDragging(false);
			cancel.current();
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [dragging]);

	const set = (size: number) => {
		if (Math.round(size) !== Math.round(value)) onSet(size);
	};

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: it is a separator by the role spread below, which the linter cannot read
		// biome-ignore lint/a11y/useAriaPropsSupportedByRole: a separator that takes focus has a value, limits and an orientation
		<div
			{...SPLITTER}
			data-slot="divider"
			data-region-divider={region}
			data-dragging={dragging || undefined}
			aria-orientation={vertical ? "vertical" : "horizontal"}
			aria-label={label}
			aria-valuenow={Math.round(value)}
			aria-valuemin={limits.min}
			aria-valuemax={limits.max}
			aria-valuetext={`${Math.round(value)} px`}
			className={cn(
				// Over everything in the window but a sheet and its scrim: a list's rows run under it.
				"group absolute z-25 touch-none outline-offset-0 [--grab:8px] pointer-coarse:[--grab:24px]",
				vertical
					? "inset-y-0 w-(--grab) cursor-col-resize"
					: "inset-x-0 h-(--grab) cursor-row-resize",
				// The hairline is the region's own border, which the absolute box measures from inside: half a pixel in. The sheet's edge
				// is where the sidebar ends.
				edge === "left" && "left-[calc(var(--grab)/-2-0.5px)]",
				edge === "right" && "right-[calc(var(--grab)/-2)]",
				edge === "top" && "top-[calc(var(--grab)/-2-0.5px)]",
			)}
			onPointerDown={(event) => {
				if (event.button !== 0) return;
				event.currentTarget.setPointerCapture(event.pointerId);
				drag.current = { at: along(event), from: value, now: value };
				setDragging(true);
			}}
			onPointerMove={(event) => {
				const d = drag.current;
				if (!d) return;
				d.now = resized(d.from, grows * (along(event) - d.at), limits);
				onPreview(d.now);
			}}
			onPointerUp={(event) => {
				const d = drag.current;
				if (!d) return;
				drag.current = null;
				setDragging(false);
				if (event.currentTarget.hasPointerCapture(event.pointerId))
					event.currentTarget.releasePointerCapture(event.pointerId);
				// Nothing has changed on the screen: a window that squeezes the region keeps what the person set for a wider one.
				if (Math.round(d.now) === Math.round(d.from)) onCancel();
				else onCommit();
			}}
			onPointerCancel={() => {
				if (!drag.current) return;
				drag.current = null;
				setDragging(false);
				onCancel();
			}}
			onLostPointerCapture={() => {
				// After a release the drag is already over; a capture lost with the button still down is a cut-off drag.
				if (!drag.current) return;
				drag.current = null;
				setDragging(false);
				onCancel();
			}}
			onDoubleClick={() => onSet(sizeOf(region, "default", column))}
			onKeyDown={(event) => {
				if (event.ctrlKey || event.metaKey || event.altKey) return;
				const keys: Record<string, number> = vertical
					? { ArrowRight: 1, ArrowLeft: -1 }
					: { ArrowDown: 1, ArrowUp: -1 };
				const direction = keys[event.key];
				if (direction !== undefined) {
					event.preventDefault();
					// A key moves what is shown, so that a press always changes what the person sees; a window that is squeezing the
					// region has already taken what it took from the stored size. Where it would move nothing, it does nothing: the
					// stored size is not the shown size's to overwrite.
					set(
						clamp(value + grows * direction * KEY_STEP, limits.min, limits.max),
					);
				} else if (event.key === "Home") {
					event.preventDefault();
					set(limits.min);
				} else if (event.key === "End") {
					event.preventDefault();
					set(limits.max);
				}
			}}
		>
			{/* The line that shows where it is: it appears on hover, while dragging and under focus, centred on the hairline. */}
			<span
				aria-hidden
				className={cn(
					"pointer-events-none absolute bg-select opacity-0 group-hover:opacity-60 group-data-[dragging]:opacity-100 group-focus-visible:opacity-100 group-[[data-focus-moved]:focus]:opacity-100 forced-colors:bg-[Highlight]",
					vertical
						? "inset-y-0 left-[calc(50%-1px)] w-0.5"
						: "inset-x-0 top-[calc(50%-1px)] h-0.5",
				)}
			/>
		</div>
	);
}
