import { useEffect, useMemo, useRef } from "react";
import { cn } from "@/lib/utils";
import { heatRgb, type Palette } from "./heat";
import { type AttentionScale, attentionBounds } from "./types";

export type AttentionMapProps = {
	/** Attention from query rows to key columns, one row per position. */
	matrix: (number | null)[][];
	/** 1-based positions of the rows and columns. */
	positions: number[];
	/** Selected query (row) and key (column), as positions. */
	from: number;
	to: number;
	/** Annotated base pairs, as position pairs. */
	pairs: number[][];
	/** Outline the annotated pairs on the map. */
	overlay: boolean;
	scale: AttentionScale;
	palette: Palette | null;
	onSelect: (from: number, to: number) => void;
	className?: string;
};

/**
 * The attention matrix as pixels: one canvas pixel per cell, scaled up without smoothing. Click a cell or use the
 * arrow keys to move the query (row) and key (column); dashed lines mark both. Zero is ink-3, a missing value is a
 * grey checker, and the rest follows the heat scale up to the chosen bound.
 */
export function AttentionMap({
	matrix,
	positions,
	from,
	to,
	pairs,
	overlay,
	scale,
	palette,
	onSelect,
	className,
}: AttentionMapProps) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const n = positions.length;
	const bounds = useMemo(() => attentionBounds(matrix), [matrix]);
	const row = positions.indexOf(from);
	const col = positions.indexOf(to);
	useEffect(() => {
		const ctx = canvas.current?.getContext("2d");
		if (!ctx || !n || !palette) return;
		const pixels = ctx.createImageData(n, n);
		for (let i = 0; i < n; i++)
			for (let j = 0; j < n; j++) {
				const v = matrix[i]?.[j];
				const offset = 4 * (i * n + j);
				let color: number[];
				if (v == null || !Number.isFinite(v))
					color = palette.missing[(i + j) % 2 ? 0 : 1];
				else if (v === 0) color = palette.heat[0];
				else {
					const bound =
						scale === "matrix"
							? bounds.max
							: scale === "row"
								? bounds.rows[i]
								: 1;
					color = heatRgb(palette.heat, v / (bound || 1));
				}
				pixels.data[offset] = color[0];
				pixels.data[offset + 1] = color[1];
				pixels.data[offset + 2] = color[2];
				pixels.data[offset + 3] = 255;
			}
		ctx.putImageData(pixels, 0, 0);
	}, [matrix, n, bounds, scale, palette]);
	if (!n) return null;
	const change = (i: number, j: number) =>
		onSelect(
			positions[Math.max(0, Math.min(n - 1, i))],
			positions[Math.max(0, Math.min(n - 1, j))],
		);
	return (
		<button
			type="button"
			aria-label="Attention matrix cell selection"
			className={cn(
				"relative block aspect-square w-full cursor-crosshair overflow-hidden rounded-xs bg-ink-3 p-0 outline-none",
				"focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-2 focus-visible:ring-offset-card",
				className,
			)}
			onClick={(e) => {
				if (!e.detail) return;
				const b = e.currentTarget.getBoundingClientRect();
				change(
					Math.floor(((e.clientY - b.top) / b.height) * n),
					Math.floor(((e.clientX - b.left) / b.width) * n),
				);
			}}
			onKeyDown={(e) => {
				const offsets: Record<string, [number, number]> = {
					ArrowUp: [-1, 0],
					ArrowDown: [1, 0],
					ArrowLeft: [0, -1],
					ArrowRight: [0, 1],
				};
				const delta = offsets[e.key];
				if (delta) {
					e.preventDefault();
					change(row + delta[0], col + delta[1]);
				}
			}}
		>
			<canvas
				ref={canvas}
				width={n}
				height={n}
				aria-label="Attention from query rows to key columns"
				className="block size-full [image-rendering:pixelated]"
			/>
			<svg
				viewBox={`0 0 ${n} ${n}`}
				preserveAspectRatio="none"
				aria-hidden="true"
				className="pointer-events-none absolute inset-0 size-full"
			>
				<line
					x1={0}
					y1={0}
					x2={n}
					y2={n}
					stroke="var(--quiet)"
					opacity=".55"
					vectorEffect="non-scaling-stroke"
				/>
				{overlay &&
					pairs
						.flatMap(([a, b]) => [
							[a, b],
							[b, a],
						])
						.map(([a, b]) => (
							<rect
								key={`${a}-${b}`}
								x={b - 1}
								y={a - 1}
								width={1}
								height={1}
								fill="none"
								stroke={
									a === from || b === to ? "var(--accent)" : "var(--chalk)"
								}
								vectorEffect="non-scaling-stroke"
							/>
						))}
			</svg>
			<span
				aria-hidden="true"
				className="pointer-events-none absolute inset-x-0 border-t border-dashed border-chalk/90"
				style={{ top: `${(100 * (row + 0.5)) / n}%` }}
			/>
			<span
				aria-hidden="true"
				className="pointer-events-none absolute inset-y-0 border-l border-dashed border-chalk/90"
				style={{ left: `${(100 * (col + 0.5)) / n}%` }}
			/>
		</button>
	);
}
