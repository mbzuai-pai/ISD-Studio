import {
	memo,
	type ReactNode,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { cn } from "@/lib/utils";
import { numberText } from "@/science";
import { heatGradient, heatRgb, type Palette, rgbText } from "./heat";
import { type Inspection, maximum, stageLabel } from "./types";

// Lane heights in pixels. The label column and the drawing share them, so labels stay level with their lanes.
const AXIS = 20;
const SEQUENCE = 16;
const HEAT = 18;
const ATTENTION = 26;
const PAIRS = 32;
const STAGE = 14;
const GAP = 4;
const PAD = 8; // horizontal padding inside the drawing
const MIN_CELL = 5; // narrower than this and the drawing scrolls sideways
const LETTERS = 7; // nucleotide letters show from this cell width
const TICK_STEPS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500];

type Lane = { key: string; label: ReactNode; y: number; h: number };

function layout(rows: { key: string; label: ReactNode; h: number }[]) {
	let y = 0;
	return rows.map((r) => {
		const lane = { ...r, y };
		y += r.h + GAP;
		return lane;
	});
}

// Cell geometry along the drawing. Edges are whole pixels so neighbouring cells neither overlap nor leave seams.
const leftEdge = (cell: number, i: number) => Math.round(PAD + i * cell);
const rightEdge = (cell: number, i: number) => Math.round(PAD + (i + 1) * cell);
const centre = (cell: number, i: number) => PAD + (i + 0.5) * cell;
/** Drawn width of a cell: a 1px gap between cells once they are 6px wide. */
const cellWidth = (cell: number, i: number) =>
	Math.max(1, rightEdge(cell, i) - leftEdge(cell, i) - (cell >= 6 ? 1 : 0));

/** The missing-value hatching. `scale` sets its size in user units per pixel when the drawing is scaled. */
export function Hatch({ id, scale }: { id: string; scale?: number }) {
	return (
		<pattern
			id={id}
			width={4}
			height={4}
			patternUnits="userSpaceOnUse"
			patternTransform={scale ? `scale(${scale})` : undefined}
		>
			<path d="M-1 1L1 -1M0 4L4 0M3 5L5 3" stroke="var(--line-2)" />
		</pattern>
	);
}

/** Hatched swatch for the legend, matching the missing-value pattern. */
function HatchSwatch() {
	const id = useId().replaceAll(":", "");
	return (
		<svg aria-hidden="true" width="14" height="10" className="shrink-0">
			<defs>
				<Hatch id={id} />
			</defs>
			<rect
				width="14"
				height="10"
				rx="2"
				fill={`url(#${id})`}
				stroke="var(--line-2)"
			/>
		</svg>
	);
}

// The lanes below are memoised: they depend on the data and the width, not on the cursor, so a cursor move only
// redraws the attention lane and the cursor marks. At 1,022 nt with 12 stages that is about 1,000 cells, not 15,000.

/** Position grid behind the lanes, axis ticks and labels, and the axis line. */
const Ruler = memo(function Ruler({
	positions,
	cell,
	step,
	axisY,
	axisH,
	height,
	width,
}: {
	positions: number[];
	cell: number;
	step: number;
	axisY: number;
	axisH: number;
	height: number;
	width: number;
}) {
	const axis = { y: axisY, h: axisH };
	return (
		<g>
			{positions.map((p, i) =>
				p % step === 0 ? (
					<line
						key={p}
						x1={centre(cell, i)}
						x2={centre(cell, i)}
						y1={axis.y + axis.h - 4}
						y2={height}
						stroke="var(--line)"
						strokeOpacity={0.55}
					/>
				) : null,
			)}
			{positions.map((p, i) =>
				p % step === 0 || i === 0 ? (
					<g key={p}>
						<line
							x1={centre(cell, i)}
							x2={centre(cell, i)}
							y1={axis.y + axis.h - 5}
							y2={axis.y + axis.h}
							stroke="var(--quiet)"
						/>
						{(i !== 0 || step * cell >= 22) && (
							<text
								x={centre(cell, i)}
								y={axis.y + 11}
								textAnchor="middle"
								className="fill-quiet text-2xs tabular-nums"
							>
								{p}
							</text>
						)}
					</g>
				) : null,
			)}
			<line
				x1={PAD}
				x2={width - PAD}
				y1={axis.y + axis.h}
				y2={axis.y + axis.h}
				stroke="var(--line-2)"
			/>
		</g>
	);
});

/** Every nucleotide letter, once cells are wide enough to read them. */
const Letters = memo(function Letters({
	sequence,
	n,
	cell,
	y,
}: {
	sequence: string;
	n: number;
	cell: number;
	y: number;
}) {
	if (cell < LETTERS) return null;
	return (
		<g>
			{Array.from({ length: n }, (_, i) => (
				<text
					// biome-ignore lint/suspicious/noArrayIndexKey: one letter per fixed position
					key={i}
					x={centre(cell, i)}
					y={y}
					dominantBaseline="central"
					textAnchor="middle"
					className="fill-quiet font-mono text-2xs"
				>
					{sequence[i]}
				</text>
			))}
		</g>
	);
});

/** One heat lane: a cell per position, ink at zero, hatched when there is no value. */
const HeatLane = memo(function HeatLane({
	positions,
	values,
	max,
	y,
	h,
	cell,
	palette,
	pattern,
}: {
	positions: number[];
	values: (number | null)[];
	max: number;
	y: number;
	h: number;
	cell: number;
	palette: Palette | null;
	pattern: string;
}) {
	return (
		<g>
			{positions.map((p, i) => {
				const v = values[i];
				const missing = v == null || !Number.isFinite(v);
				const fill = missing
					? `url(#${pattern})`
					: v === 0 || !palette
						? "var(--ink-3)"
						: rgbText(heatRgb(palette.heat, v / (max || 1)));
				return (
					<rect
						key={p}
						x={leftEdge(cell, i)}
						y={y}
						width={cellWidth(cell, i)}
						height={h}
						fill={fill}
					>
						<title>
							{p}: {missing ? "No value" : v}
						</title>
					</rect>
				);
			})}
		</g>
	);
});

/** Attention from the cursor's row as bars, hatched where there is no value. */
const AttentionLane = memo(function AttentionLane({
	positions,
	row,
	from,
	upper,
	y,
	h,
	cell,
	width,
	pattern,
}: {
	positions: number[];
	row: (number | null)[];
	from: number;
	upper: number;
	y: number;
	h: number;
	cell: number;
	width: number;
	pattern: string;
}) {
	return (
		<g>
			{positions.map((p, i) => {
				const v = row[i];
				const missing = v == null || !Number.isFinite(v);
				const bar = missing
					? h * 0.6
					: (h - 2) * Math.min(1, Math.max(0, v / (upper || 1)));
				return (
					<rect
						key={p}
						x={leftEdge(cell, i)}
						y={y + h - bar}
						width={cellWidth(cell, i)}
						height={bar}
						fill={missing ? `url(#${pattern})` : "var(--ramp-2)"}
					>
						<title>
							{from} to {p}: {missing ? "No value" : v}
						</title>
					</rect>
				);
			})}
			<line
				x1={PAD}
				x2={width - PAD}
				y1={y + h}
				y2={y + h}
				stroke="var(--line-2)"
			/>
		</g>
	);
});

type Arc = { a: number; b: number; i: number; j: number; span: number };

function arcPath(
	arc: Arc,
	cell: number,
	base: number,
	h: number,
	widest: number,
) {
	const peak = 3 + (h - 6) * Math.sqrt(arc.span / widest);
	const x1 = centre(cell, arc.i);
	const x2 = centre(cell, arc.j);
	return `M${x1} ${base}Q${(x1 + x2) / 2} ${base - 2 * peak} ${x2} ${base}`;
}

/** Base pairs as arcs, their height growing with the span. The cursor's pairs are drawn over these. */
const Arcs = memo(function Arcs({
	arcs,
	widest,
	cell,
	y,
	h,
	width,
	annotated,
}: {
	arcs: Arc[];
	widest: number;
	cell: number;
	y: number;
	h: number;
	width: number;
	annotated: boolean;
}) {
	return (
		<g>
			{!annotated && (
				<text
					x={PAD + 4}
					y={y + h / 2}
					dominantBaseline="central"
					className="fill-quiet text-2xs"
				>
					No base-pair annotation
				</text>
			)}
			{arcs.map((arc) => (
				<path
					key={`${arc.a}-${arc.b}`}
					d={arcPath(arc, cell, y + h, h, widest)}
					fill="none"
					stroke="var(--quiet)"
					strokeOpacity={0.55}
				>
					<title>
						{arc.a}–{arc.b}
					</title>
				</path>
			))}
			<line
				x1={PAD}
				x2={width - PAD}
				y1={y + h}
				y2={y + h}
				stroke="var(--line-2)"
			/>
		</g>
	);
});

export type TracksProps = {
	data: Inspection;
	/** The selected nucleotide (1-based position). */
	cursor: number;
	onCursor: (position: number) => void;
	palette: Palette | null;
	/** Upper bound of the attention lane, the same as the map's colour scale. */
	attentionUpper: number;
	/** How that bound was chosen, e.g. "map maximum". */
	attentionScale: string;
};

/**
 * Nucleotide tracks: position axis, sequence, SAE activation, attention from the cursor, base pairs and one lane per
 * compared stage. Labels sit in a fixed column; long sequences scroll sideways under it. Click or use the arrow keys
 * to move the cursor.
 */
export function Tracks({
	data,
	cursor,
	onCursor,
	palette,
	attentionUpper,
	attentionScale,
}: TracksProps) {
	const pattern = useId().replaceAll(":", "");
	const scroller = useRef<HTMLDivElement>(null);
	const [available, setAvailable] = useState(560);
	useEffect(() => {
		const node = scroller.current;
		if (!node) return;
		const observer = new ResizeObserver(() => setAvailable(node.clientWidth));
		observer.observe(node);
		return () => observer.disconnect();
	}, []);
	const n = data.positions.length;
	const cell = Math.max(MIN_CELL, (available - 2 * PAD) / Math.max(n, 1));
	const width = Math.ceil(2 * PAD + n * cell);
	const selected = Math.max(0, data.positions.indexOf(cursor));
	const activationMax = useMemo(
		() => maximum(data.activations),
		[data.activations],
	);
	const stageMax = useMemo(
		() => data.stages.reduce((m, s) => Math.max(m, maximum(s.values)), 0),
		[data.stages],
	);
	const { arcs, widest } = useMemo(() => {
		const lookup = new Map(data.positions.map((p, i) => [p, i]));
		const arcs: Arc[] = [];
		for (const [a, b] of data.base_pairs) {
			const i = lookup.get(a);
			const j = lookup.get(b);
			if (i != null && j != null)
				arcs.push({ a, b, i, j, span: Math.abs(j - i) });
		}
		let widest = 1;
		for (const arc of arcs) widest = Math.max(widest, arc.span);
		return { arcs, widest };
	}, [data.positions, data.base_pairs]);
	const lanes = layout([
		{
			key: "axis",
			label: (
				<>
					Position <span className="text-quiet/70">1-based</span>
				</>
			),
			h: AXIS,
		},
		{ key: "sequence", label: "Sequence", h: SEQUENCE },
		{ key: "activation", label: "SAE activation", h: HEAT },
		{ key: "attention", label: `Attention from ${cursor}`, h: ATTENTION },
		{ key: "pairs", label: "Base pairs", h: PAIRS },
		...data.stages.map((s) => ({
			key: `stage-${s.stage}`,
			label: stageLabel(data.model, s.stage),
			h: STAGE,
		})),
	]);
	const lane = (key: string) => lanes.find((l) => l.key === key) as Lane;
	const last = lanes.at(-1);
	const height = last ? last.y + last.h : 0;
	const step =
		TICK_STEPS.find((s) => s * cell >= 36) ?? TICK_STEPS[TICK_STEPS.length - 1];

	// Keep the cursor in view when it moves outside the visible part of a long sequence.
	useEffect(() => {
		const node = scroller.current;
		if (!node || node.scrollWidth <= node.clientWidth) return;
		const x = centre(cell, selected);
		if (x < node.scrollLeft + 24 || x > node.scrollLeft + node.clientWidth - 24)
			node.scrollTo({ left: x - node.clientWidth / 2 });
	}, [selected, cell]);

	const axis = lane("axis");
	const sequence = lane("sequence");
	const activation = lane("activation");
	const att = lane("attention");
	const pairs = lane("pairs");
	const top = sequence.y;
	const cursorX = centre(cell, selected);
	const cursorLabel = String(cursor);
	const cursorWidth = 10 + 6.5 * cursorLabel.length;
	return (
		<figure className="m-0 grid gap-3">
			<div className="flex min-w-0 overflow-hidden rounded-lg border border-line bg-ink">
				<div
					aria-hidden="true"
					className="relative w-[144px] shrink-0 border-r border-line"
					style={{ height: height + 16 }}
				>
					{lanes.map((l) => (
						<div
							key={l.key}
							className={cn(
								"absolute inset-x-0 flex items-center truncate px-3 text-xs leading-none",
								l.key === "axis" ? "text-quiet" : "text-chalk",
							)}
							style={{ top: l.y + 8, height: l.h }}
						>
							<span className="truncate">{l.label}</span>
						</div>
					))}
				</div>
				<div
					ref={scroller}
					role="slider"
					tabIndex={0}
					aria-label={`Cursor on the tracks of feature ${data.feature}: activation, attention, base pairs and stages`}
					aria-valuemin={data.positions[0]}
					aria-valuemax={data.positions[n - 1]}
					aria-valuenow={cursor}
					aria-valuetext={`Position ${cursor}, ${data.sequence[selected] ?? ""}`}
					className="min-w-0 flex-1 overflow-x-auto outline-none focus-visible:bg-ink-3/30"
					onKeyDown={(e) => {
						if (e.key === "ArrowRight") {
							e.preventDefault();
							onCursor(data.positions[Math.min(n - 1, selected + 1)]);
						}
						if (e.key === "ArrowLeft") {
							e.preventDefault();
							onCursor(data.positions[Math.max(0, selected - 1)]);
						}
					}}
				>
					<svg
						width={width}
						height={height + 16}
						viewBox={`0 -8 ${width} ${height + 16}`}
						aria-hidden="true"
						className="block cursor-crosshair"
						onClick={(e) => {
							const b = e.currentTarget.getBoundingClientRect();
							const i = Math.floor(
								(((e.clientX - b.left) * width) / b.width - PAD) / cell,
							);
							if (i >= 0 && i < n) onCursor(data.positions[i]);
						}}
					>
						<defs>
							<Hatch id={pattern} />
						</defs>
						<Ruler
							positions={data.positions}
							cell={cell}
							step={step}
							axisY={axis.y}
							axisH={axis.h}
							height={height}
							width={width}
						/>
						{/* Cursor column */}
						<rect
							x={leftEdge(cell, selected)}
							y={top}
							width={rightEdge(cell, selected) - leftEdge(cell, selected)}
							height={height - top}
							fill="var(--chalk)"
							fillOpacity={0.07}
							pointerEvents="none"
						/>
						<Letters
							sequence={data.sequence}
							n={n}
							cell={cell}
							y={sequence.y + sequence.h / 2}
						/>
						<text
							x={cursorX}
							y={sequence.y + sequence.h / 2}
							dominantBaseline="central"
							textAnchor="middle"
							className="fill-chalk font-mono text-2xs font-semibold"
						>
							{data.sequence[selected]}
						</text>
						<HeatLane
							positions={data.positions}
							values={data.activations}
							max={activationMax}
							y={activation.y}
							h={activation.h}
							cell={cell}
							palette={palette}
							pattern={pattern}
						/>
						<AttentionLane
							positions={data.positions}
							row={data.attention[selected] ?? []}
							from={cursor}
							upper={attentionUpper}
							y={att.y}
							h={att.h}
							cell={cell}
							width={width}
							pattern={pattern}
						/>
						<Arcs
							arcs={arcs}
							widest={widest}
							cell={cell}
							y={pairs.y}
							h={pairs.h}
							width={width}
							annotated={data.base_pairs.length > 0}
						/>
						{/* The cursor's pairs, over the others */}
						{arcs
							.filter((arc) => arc.a === cursor || arc.b === cursor)
							.map((arc) => (
								<path
									key={`${arc.a}-${arc.b}`}
									d={arcPath(arc, cell, pairs.y + pairs.h, pairs.h, widest)}
									fill="none"
									stroke="var(--accent-2)"
									strokeWidth={1.75}
								>
									<title>
										{arc.a}–{arc.b}
									</title>
								</path>
							))}
						{data.stages.map((s) => {
							const l = lane(`stage-${s.stage}`);
							return (
								<HeatLane
									key={s.stage}
									positions={data.positions}
									values={s.values}
									max={stageMax}
									y={l.y}
									h={l.h}
									cell={cell}
									palette={palette}
									pattern={pattern}
								/>
							);
						})}
						{/* Cursor line and its position on the axis */}
						<line
							x1={cursorX}
							x2={cursorX}
							y1={axis.y + axis.h}
							y2={height}
							stroke="var(--chalk)"
							strokeDasharray="3 3"
							pointerEvents="none"
						/>
						<g pointerEvents="none">
							<rect
								x={Math.min(
									width - cursorWidth - 1,
									Math.max(1, cursorX - cursorWidth / 2),
								)}
								y={axis.y + 1}
								width={cursorWidth}
								height={14}
								rx={4}
								fill="var(--chalk)"
							/>
							<text
								x={Math.min(
									width - cursorWidth / 2 - 1,
									Math.max(1 + cursorWidth / 2, cursorX),
								)}
								y={axis.y + 8}
								dominantBaseline="central"
								textAnchor="middle"
								className="fill-ink text-2xs font-semibold tabular-nums"
							>
								{cursorLabel}
							</text>
						</g>
					</svg>
				</div>
			</div>
			<figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-quiet">
				<span className="inline-flex items-center gap-1.5">
					<span className="tabular-nums">0</span>
					<span
						aria-hidden="true"
						className="h-2 w-16 rounded-full"
						style={{ backgroundImage: heatGradient }}
					/>
					<span>max</span>
				</span>
				<span>
					SAE activation{" "}
					<span className="tabular-nums text-chalk">
						0–{numberText(activationMax)}
					</span>
				</span>
				<span>
					Attention{" "}
					<span className="tabular-nums text-chalk">
						0–{numberText(attentionUpper)}
					</span>
					, {attentionScale}
				</span>
				{data.stages.length > 0 && (
					<span>
						Stages{" "}
						<span className="tabular-nums text-chalk">
							0–{numberText(stageMax)}
						</span>{" "}
						{data.stage_metric}
					</span>
				)}
				<span
					className="inline-flex items-center gap-1.5"
					title="0 or near 0: the low end of each scale is ink"
				>
					<span
						aria-hidden="true"
						className="size-2.5 rounded-[2px] border border-line-2 bg-ink-3"
					/>
					≈ 0
				</span>
				<span className="inline-flex items-center gap-1.5">
					<HatchSwatch />
					No value
				</span>
			</figcaption>
		</figure>
	);
}
