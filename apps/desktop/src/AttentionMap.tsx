import { useEffect, useMemo, useRef, useState } from "react";
import { numberText } from "./science";

const palette = [
	[254, 208, 211],
	[247, 144, 151],
	[226, 105, 118],
	[202, 74, 93],
	[173, 52, 72],
	[140, 43, 59],
];
export function AttentionMap({
	matrix,
	positions,
	from,
	to,
	pairs,
	pairSource,
	onSelect,
}: {
	matrix: (number | null)[][];
	positions: number[];
	from: number;
	to: number;
	pairs: number[][];
	pairSource: string | null;
	onSelect: (from: number, to: number) => void;
}) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const [scale, setScale] = useState("matrix");
	const [open, setOpen] = useState(
		() => window.matchMedia("(min-width:900px)").matches,
	);
	const [overlay, setOverlay] = useState(false);
	const n = positions.length;
	const rowMax = useMemo(
		() =>
			matrix.map((row) =>
				row.reduce<number>(
					(m, v) => (v != null && Number.isFinite(v) ? Math.max(m, v) : m),
					0,
				),
			),
		[matrix],
	);
	const observedMax = rowMax.reduce((m, v) => Math.max(m, v), 0);
	const row = positions.indexOf(from),
		col = positions.indexOf(to);
	const upper =
		scale === "matrix" ? observedMax : scale === "row" ? (rowMax[row] ?? 0) : 1;
	useEffect(() => {
		const ctx = canvas.current?.getContext("2d");
		if (!ctx || !n || !open) return;
		const pixels = ctx.createImageData(n, n);
		for (let i = 0; i < n; i++)
			for (let j = 0; j < n; j++) {
				const v = matrix[i]?.[j],
					offset = 4 * (i * n + j);
				if (v == null || !Number.isFinite(v)) {
					const value = (i + j) % 2 ? 74 : 51;
					pixels.data[offset] = value;
					pixels.data[offset + 1] = value - 3;
					pixels.data[offset + 2] = value + 5;
				} else if (v === 0) {
					pixels.data[offset] = 32;
					pixels.data[offset + 1] = 30;
					pixels.data[offset + 2] = 36;
				} else {
					const bound =
						scale === "matrix" ? observedMax : scale === "row" ? rowMax[i] : 1;
					const f =
						Math.min(1, Math.max(0, v / (bound || 1))) * (palette.length - 1);
					const low = Math.floor(f),
						hi = Math.min(palette.length - 1, low + 1);
					for (let channel = 0; channel < 3; channel++)
						pixels.data[offset + channel] = Math.round(
							palette[low][channel] +
								(palette[hi][channel] - palette[low][channel]) * (f - low),
						);
				}
				pixels.data[offset + 3] = 255;
			}
		ctx.putImageData(pixels, 0, 0);
	}, [matrix, n, observedMax, rowMax, scale, open]);
	if (!n) return null;
	const change = (i: number, j: number) =>
		onSelect(
			positions[Math.max(0, Math.min(n - 1, i))],
			positions[Math.max(0, Math.min(n - 1, j))],
		);
	return (
		<details
			className="attention-figure"
			open={open}
			onToggle={(e) => setOpen(e.currentTarget.open)}
		>
			<summary>
				Attention map · {n} × {n} nucleotides
			</summary>
			<div className="matrix-axes">
				<p className="axis-top">
					Key position (nt, columns) · {positions[0]}–{positions[n - 1]}
				</p>
				<p className="axis-side">
					Query position (nt, rows) · {positions[0]}–{positions[n - 1]}
				</p>
				<button
					className="matrix-surface"
					type="button"
					aria-label="Attention matrix cell selection"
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
					/>
					<svg
						viewBox={`0 0 ${n} ${n}`}
						aria-hidden="true"
						className="matrix-overlay"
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
						className="map-row"
						style={{ top: `${(100 * (row + 0.5)) / n}%` }}
					/>
					<span
						aria-hidden="true"
						className="map-column"
						style={{ left: `${(100 * (col + 0.5)) / n}%` }}
					/>
				</button>
			</div>
			<div className="row wrap">
				<label>
					Attention color scale
					<select value={scale} onChange={(e) => setScale(e.target.value)}>
						<option value="matrix">Map maximum</option>
						<option value="row">Row maximum</option>
						<option value="fixed">Fixed 0–1</option>
					</select>
				</label>
				<span className="map-key" aria-hidden="true" />
				<span>
					0–{numberText(upper)}
					{scale === "row" ? ` for row ${from}` : ""}
				</span>
				{pairSource && pairs.length > 0 && (
					<label className="check">
						<input
							type="checkbox"
							checked={overlay}
							onChange={(e) => setOverlay(e.target.checked)}
						/>
						Show annotated pairs
					</label>
				)}
			</div>
			<p className="quiet">
				Click a cell or use arrow keys to select a query and key. Zero uses ink;
				hatch indicates missing values.
			</p>
		</details>
	);
}
