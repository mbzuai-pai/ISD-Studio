import {
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { cn } from "@/lib/utils";
import { heatRgb, type Palette } from "./heat";
import { maxPool, pickCell } from "./pool";
import { Hatch } from "./Tracks";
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
	/** Told the cells per pixel along each side whenever it changes: 1 when every cell has its own pixel. */
	onPool?: (factor: number) => void;
	className?: string;
};

/**
 * The attention matrix as pixels, scaled up without smoothing. When the matrix has more cells than the map has
 * screen pixels, it is max-pooled: each pixel shows the strongest cell of its block and a click picks that cell, so
 * no single strong cell is lost. Click a cell or use the arrow keys (one nucleotide per press) to move the query
 * (row) and key (column); dashed lines mark both. Zero is ink-3, a missing value is hatched, and the rest follows the
 * heat scale up to the chosen bound.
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
	onPool,
	className,
}: AttentionMapProps) {
	const button = useRef<HTMLButtonElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const hatch = useId().replaceAll(":", "");
	const n = positions.length;
	const bounds = useMemo(() => attentionBounds(matrix), [matrix]);
	const row = positions.indexOf(from);
	const col = positions.indexOf(to);

	// The map's width in CSS pixels, and in device pixels for pooling.
	const [display, setDisplay] = useState<{ css: number; device: number }>();
	useLayoutEffect(() => {
		const node = button.current;
		if (!node) return;
		const measure = () => {
			const css = node.clientWidth;
			const device = Math.floor(css * (window.devicePixelRatio || 1));
			setDisplay((d) =>
				d && d.css === css && d.device === device ? d : { css, device },
			);
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(node);
		// Zoom and moving to another display change the device pixel ratio.
		window.addEventListener("resize", measure);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", measure);
		};
	}, []);

	const pooled = useMemo(() => {
		if (!display) return null;
		const rowScale =
			scale === "matrix"
				? new Float64Array(n).fill(bounds.max)
				: scale === "row"
					? bounds.rows
					: undefined;
		return maxPool(matrix, display.device, rowScale);
	}, [matrix, n, display, scale, bounds]);
	const factor = pooled?.factor ?? 1;
	useEffect(() => onPool?.(factor), [factor, onPool]);

	useEffect(() => {
		const ctx = canvas.current?.getContext("2d");
		if (!ctx || !pooled || !palette) return;
		const { size, values } = pooled;
		const pixels = ctx.createImageData(size, size);
		for (let p = 0; p < size * size; p++) {
			const v = values[p];
			// No value: left transparent over the ink ground, and hatched by the overlay below.
			if (Number.isNaN(v)) continue;
			const color = v <= 0 ? palette.heat[0] : heatRgb(palette.heat, v);
			pixels.data[4 * p] = color[0];
			pixels.data[4 * p + 1] = color[1];
			pixels.data[4 * p + 2] = color[2];
			pixels.data[4 * p + 3] = 255;
		}
		ctx.putImageData(pixels, 0, 0);
	}, [pooled, palette]);

	// Blocks with no value, merged into runs along each row, in cell units.
	const missing = useMemo(() => {
		if (!pooled) return "";
		const { size, values, factor: f } = pooled;
		let d = "";
		for (let r = 0; r < size; r++)
			for (let c = 0; c < size; c++) {
				if (!Number.isNaN(values[r * size + c])) continue;
				const start = c;
				while (c + 1 < size && Number.isNaN(values[r * size + c + 1])) c++;
				d += `M${start * f} ${r * f}h${(c + 1 - start) * f}v${f}h${-(c + 1 - start) * f}z`;
			}
		return d;
	}, [pooled]);

	if (!n) return null;
	const change = (i: number, j: number) =>
		onSelect(
			positions[Math.max(0, Math.min(n - 1, i))],
			positions[Math.max(0, Math.min(n - 1, j))],
		);
	// A pooled canvas covers size × factor cells, a little more than n when the last block is short; drawing it
	// that much larger keeps every block over its own cells, and the button clips the excess.
	const extent = pooled
		? `${(100 * pooled.size * pooled.factor) / n}%`
		: "100%";
	return (
		<button
			ref={button}
			type="button"
			aria-label="Attention matrix cell selection"
			className={cn(
				"relative block aspect-square w-full cursor-crosshair overflow-hidden rounded-xs bg-ink p-0 outline-none",
				"focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-2 focus-visible:ring-offset-card",
				className,
			)}
			onClick={(e) => {
				if (!e.detail) return;
				const b = e.currentTarget.getBoundingClientRect();
				const x = (e.clientX - b.left) / b.width;
				const y = (e.clientY - b.top) / b.height;
				const [i, j] = pooled
					? pickCell(pooled, x, y)
					: [Math.floor(y * n), Math.floor(x * n)];
				change(i, j);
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
				width={pooled?.size ?? n}
				height={pooled?.size ?? n}
				aria-label="Attention from query rows to key columns"
				className="absolute top-0 left-0 block [image-rendering:pixelated]"
				style={{ width: extent, height: extent }}
			/>
			<svg
				viewBox={`0 0 ${n} ${n}`}
				preserveAspectRatio="none"
				aria-hidden="true"
				className="pointer-events-none absolute inset-0 size-full"
			>
				{missing && display && (
					<>
						<defs>
							<Hatch id={hatch} scale={n / display.css} />
						</defs>
						<path d={missing} fill={`url(#${hatch})`} />
					</>
				)}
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
