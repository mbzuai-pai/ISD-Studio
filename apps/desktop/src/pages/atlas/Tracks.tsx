import { type ReactNode, useEffect, useId, useRef, useState } from "react";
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

function Hatch({ id }: { id: string }) {
	return (
		<pattern id={id} width={4} height={4} patternUnits="userSpaceOnUse">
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
	const left = (i: number) => Math.round(PAD + i * cell);
	const right = (i: number) => Math.round(PAD + (i + 1) * cell);
	const mid = (i: number) => PAD + (i + 0.5) * cell;
	const selected = Math.max(0, data.positions.indexOf(cursor));
	const attention = data.attention[selected] ?? [];
	const activationMax = maximum(data.activations);
	const stageMax = data.stages.reduce(
		(m, s) => Math.max(m, maximum(s.values)),
		0,
	);
	const lookup = new Map(data.positions.map((p, i) => [p, i]));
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
	const height = lanes.at(-1)
		? (lanes.at(-1) as Lane).y + (lanes.at(-1) as Lane).h
		: 0;
	const step =
		TICK_STEPS.find((s) => s * cell >= 36) ?? TICK_STEPS[TICK_STEPS.length - 1];
	const gap = cell >= 6 ? 1 : 0;

	// Keep the cursor in view when it moves outside the visible part of a long sequence.
	useEffect(() => {
		const node = scroller.current;
		if (!node || node.scrollWidth <= node.clientWidth) return;
		const x = PAD + (selected + 0.5) * cell;
		if (x < node.scrollLeft + 24 || x > node.scrollLeft + node.clientWidth - 24)
			node.scrollTo({ left: x - node.clientWidth / 2 });
	}, [selected, cell]);

	function heatLane(
		key: string,
		values: (number | null)[],
		max: number,
		title: (p: number, v: number | null) => string,
	) {
		const { y, h } = lane(key);
		return data.positions.map((p, i) => {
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
					x={left(i)}
					y={y}
					width={Math.max(1, right(i) - left(i) - gap)}
					height={h}
					fill={fill}
				>
					<title>{title(p, missing ? null : v)}</title>
				</rect>
			);
		});
	}

	const axis = lane("axis");
	const sequence = lane("sequence");
	const att = lane("attention");
	const pairs = lane("pairs");
	const top = sequence.y;
	const spans = data.base_pairs.map(([a, b]) => {
		const i = lookup.get(a);
		const j = lookup.get(b);
		return i == null || j == null ? 0 : Math.abs(j - i);
	});
	const widest = Math.max(1, ...spans);
	const cursorLabel = String(cursor);
	const cursorWidth = 10 + 6.5 * cursorLabel.length;
	return (
		<figure className="m-0 grid gap-3">
			<div className="flex min-w-0 overflow-hidden rounded-lg border border-line bg-ink">
				<div
					aria-hidden="true"
					className="relative w-[128px] shrink-0 border-r border-line"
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
						{/* Position grid behind the lanes */}
						{data.positions.map((p, i) =>
							p % step === 0 ? (
								<line
									key={p}
									x1={mid(i)}
									x2={mid(i)}
									y1={axis.y + axis.h - 4}
									y2={height}
									stroke="var(--line)"
									strokeOpacity={0.55}
								/>
							) : null,
						)}
						{/* Axis ticks and labels */}
						{data.positions.map((p, i) =>
							p % step === 0 || i === 0 ? (
								<g key={p}>
									<line
										x1={mid(i)}
										x2={mid(i)}
										y1={axis.y + axis.h - 5}
										y2={axis.y + axis.h}
										stroke="var(--quiet)"
									/>
									{(i !== 0 || step * cell >= 22) && (
										<text
											x={mid(i)}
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
						{/* Cursor column */}
						<rect
							x={left(selected)}
							y={top}
							width={right(selected) - left(selected)}
							height={height - top}
							fill="var(--chalk)"
							fillOpacity={0.07}
							pointerEvents="none"
						/>
						{/* Sequence */}
						{data.positions.map((p, i) =>
							cell >= LETTERS || i === selected ? (
								<text
									key={p}
									x={mid(i)}
									y={sequence.y + sequence.h / 2}
									dominantBaseline="central"
									textAnchor="middle"
									className={cn(
										"font-mono text-2xs",
										i === selected ? "fill-chalk font-semibold" : "fill-quiet",
									)}
								>
									{data.sequence[i]}
								</text>
							) : null,
						)}
						{heatLane(
							"activation",
							data.activations,
							activationMax,
							(p, v) => `${p}: ${v ?? "No value"}`,
						)}
						{/* Attention from the cursor */}
						{data.positions.map((p, i) => {
							const v = attention[i];
							const missing = v == null || !Number.isFinite(v);
							const h = missing
								? att.h * 0.6
								: (att.h - 2) *
									Math.min(1, Math.max(0, v / (attentionUpper || 1)));
							return (
								<rect
									key={p}
									x={left(i)}
									y={att.y + att.h - h}
									width={Math.max(1, right(i) - left(i) - gap)}
									height={h}
									fill={missing ? `url(#${pattern})` : "var(--ramp-2)"}
								>
									<title>
										{cursor} to {p}: {missing ? "No value" : v}
									</title>
								</rect>
							);
						})}
						<line
							x1={PAD}
							x2={width - PAD}
							y1={att.y + att.h}
							y2={att.y + att.h}
							stroke="var(--line-2)"
						/>
						{/* Base pairs as arcs; pairs at the cursor are drawn last, in the ramp */}
						{data.base_pairs.length === 0 && (
							<text
								x={PAD + 4}
								y={pairs.y + pairs.h / 2}
								dominantBaseline="central"
								className="fill-quiet text-2xs"
							>
								No base-pair annotation
							</text>
						)}
						{data.base_pairs
							.map((pair, k) => ({ pair, span: spans[k] }))
							.sort(
								(a, b) =>
									Number(a.pair.includes(cursor)) -
									Number(b.pair.includes(cursor)),
							)
							.map(({ pair: [a, b], span }) => {
								const i = lookup.get(a);
								const j = lookup.get(b);
								if (i == null || j == null) return null;
								const at = a === cursor || b === cursor;
								const base = pairs.y + pairs.h;
								const peak = 3 + (pairs.h - 6) * Math.sqrt(span / widest);
								return (
									<path
										key={`${a}-${b}`}
										d={`M${mid(i)} ${base}Q${(mid(i) + mid(j)) / 2} ${base - 2 * peak} ${mid(j)} ${base}`}
										fill="none"
										stroke={at ? "var(--accent-2)" : "var(--quiet)"}
										strokeOpacity={at ? 1 : 0.55}
										strokeWidth={at ? 1.75 : 1}
									>
										<title>
											{a}–{b}
										</title>
									</path>
								);
							})}
						<line
							x1={PAD}
							x2={width - PAD}
							y1={pairs.y + pairs.h}
							y2={pairs.y + pairs.h}
							stroke="var(--line-2)"
						/>
						{data.stages.map((s) =>
							heatLane(
								`stage-${s.stage}`,
								s.values,
								stageMax,
								(p, v) => `${p}: ${v ?? "No value"}`,
							),
						)}
						{/* Cursor line and its position on the axis */}
						<line
							x1={mid(selected)}
							x2={mid(selected)}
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
									Math.max(1, mid(selected) - cursorWidth / 2),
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
									Math.max(1 + cursorWidth / 2, mid(selected)),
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
				<span className="inline-flex items-center gap-1.5">
					<span
						aria-hidden="true"
						className="size-2.5 rounded-[2px] border border-line-2 bg-ink-3"
					/>
					Zero
				</span>
				<span className="inline-flex items-center gap-1.5">
					<HatchSwatch />
					No value
				</span>
			</figcaption>
		</figure>
	);
}
