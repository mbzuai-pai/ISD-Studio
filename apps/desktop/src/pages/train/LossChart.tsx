import { type KeyboardEvent, type PointerEvent, useId, useState } from "react";
import { Section } from "@/components";
import { numberText } from "@/science";
import {
	epochTicks,
	extent,
	linearScale,
	logScale,
	tickText,
	useWidth,
} from "./chart";

export type Epoch = {
	epoch: number;
	train_loss: number;
	validation_loss: number;
};

/** How the saved epoch was chosen, by the result's `selection_metric`. */
const selectionNames: Record<string, string> = {
	accuracy: "validation accuracy",
	spearman: "validation Spearman correlation",
	negative_validation_mse: "validation loss",
};

const HEIGHT = 248;
const M = { top: 28, right: 20, bottom: 44, left: 56 };
const TRAIN = "var(--ramp-3)";
const VALIDATION = "var(--ramp-1)";
const DASH = "5 4";
const READOUT_WIDTH = 176;

/** A short line sample for the legend and the readout: solid for train, dashed for validation. */
function LineSwatch({ dashed }: { dashed?: boolean }) {
	return (
		<svg aria-hidden width="20" height="8" className="shrink-0">
			<line
				x1="1"
				x2="19"
				y1="4"
				y2="4"
				stroke={dashed ? VALIDATION : TRAIN}
				strokeWidth="2"
				strokeDasharray={dashed ? "4 3" : undefined}
			/>
		</svg>
	);
}

function Legend() {
	return (
		<ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-quiet">
			<li className="flex items-center gap-1.5">
				<LineSwatch />
				Train
			</li>
			<li className="flex items-center gap-1.5">
				<LineSwatch dashed />
				Validation
			</li>
			<li className="flex items-center gap-1.5">
				<svg aria-hidden width="8" height="12" className="shrink-0">
					<line
						x1="4"
						x2="4"
						y1="0"
						y2="12"
						stroke="var(--quiet)"
						strokeWidth="1"
					/>
				</svg>
				Selected epoch
			</li>
		</ul>
	);
}

/**
 * Training and validation loss per epoch as an SVG line chart. The y axis is logarithmic when the loss spans more
 * than a factor of ten (a steep first epoch would otherwise flatten the rest), linear otherwise; the caption says
 * which. Hover or focus the chart (arrow keys, Home, End) to read each epoch's values.
 */
export function LossChart({
	history,
	best,
	selection,
}: {
	history: Epoch[];
	best?: number;
	selection?: string;
}) {
	const [ref, width] = useWidth<HTMLDivElement>();
	const [active, setActive] = useState<number | null>(null);
	const [keyboard, setKeyboard] = useState(false);
	const readoutId = useId();
	const rows = history
		.filter((r) => Number.isFinite(r.epoch))
		.sort((a, b) => a.epoch - b.epoch);
	const range = extent(
		rows
			.flatMap((r) => [r.train_loss, r.validation_loss])
			.filter((v) => Number.isFinite(v)),
	);
	if (!rows.length || !range) return null;

	const [min, max] = range;
	const log = min > 0 && max / min >= 10;
	const y = log ? logScale(min, max) : linearScale(min, max);
	const first = rows[0].epoch;
	const last = rows[rows.length - 1].epoch;
	const plotW = Math.max(0, width - M.left - M.right);
	const plotH = HEIGHT - M.top - M.bottom;
	const px = (e: number) =>
		M.left +
		(last === first ? plotW / 2 : ((e - first) / (last - first)) * plotW);
	const valid = (v: number) => Number.isFinite(v) && (!log || v > 0);
	const py = (v: number) => M.top + plotH * (1 - y.at(v));
	const path = (key: "train_loss" | "validation_loss") => {
		let d = "";
		let pen = false;
		for (const r of rows) {
			if (!valid(r[key])) {
				pen = false;
				continue;
			}
			d += `${pen ? "L" : "M"}${px(r.epoch).toFixed(1)},${py(r[key]).toFixed(1)}`;
			pen = true;
		}
		return d;
	};
	const bestIndex = rows.findIndex((r) => r.epoch === best);
	const bestRow = bestIndex >= 0 ? rows[bestIndex] : undefined;
	const shown = active != null ? rows[active] : undefined;
	const markers = rows.length <= 24;

	function nearest(e: PointerEvent<SVGRectElement>) {
		const box = e.currentTarget.getBoundingClientRect();
		const epoch =
			first + ((e.clientX - box.left) / (box.width || 1)) * (last - first);
		let index = 0;
		for (let i = 1; i < rows.length; i++)
			if (Math.abs(rows[i].epoch - epoch) < Math.abs(rows[index].epoch - epoch))
				index = i;
		setKeyboard(false);
		setActive(index);
	}
	function onKey(e: KeyboardEvent<HTMLDivElement>) {
		const current = active ?? (bestIndex >= 0 ? bestIndex : rows.length - 1);
		const next =
			e.key === "ArrowRight" || e.key === "ArrowUp"
				? current + 1
				: e.key === "ArrowLeft" || e.key === "ArrowDown"
					? current - 1
					: e.key === "Home"
						? 0
						: e.key === "End"
							? rows.length - 1
							: null;
		if (next == null) return;
		e.preventDefault();
		setKeyboard(true);
		setActive(Math.min(rows.length - 1, Math.max(0, next)));
	}

	const scaleWords = log
		? "Log scale, because the loss falls more than tenfold: later epochs stay readable after a steep start."
		: "Linear scale.";
	const rule = selection ? selectionNames[selection] : undefined;
	// Regression heads saved before v1.0 were chosen by validation Spearman correlation; say that it is the old rule.
	const selectionWords = !bestRow
		? " The selected epoch was not reported."
		: selection === "spearman"
			? ` The head from epoch ${bestRow.epoch} was saved, chosen by ${rule}: the earlier rule for regression heads. This version chooses by validation loss.`
			: ` The head from epoch ${bestRow.epoch}${rule ? `, chosen by ${rule},` : ""} was saved.`;
	const finalRow = rows[rows.length - 1];
	const summary = `Train and validation loss over ${rows.length} epochs on a ${log ? "log" : "linear"} scale. ${
		bestRow
			? `Selected epoch ${bestRow.epoch}: train ${numberText(bestRow.train_loss)}, validation ${numberText(bestRow.validation_loss)}. `
			: ""
	}Last epoch ${finalRow.epoch}: train ${numberText(finalRow.train_loss)}, validation ${numberText(finalRow.validation_loss)}.`;
	const readoutText = shown
		? `Epoch ${shown.epoch}${shown === bestRow ? " (selected)" : ""}: train ${numberText(shown.train_loss)}, validation ${numberText(shown.validation_loss)}`
		: "";
	const readoutX = shown ? px(shown.epoch) : 0;
	const readoutLeft =
		readoutX + 12 + READOUT_WIDTH <= width
			? readoutX + 12
			: readoutX - 12 - READOUT_WIDTH;
	const selectedX = bestRow ? px(bestRow.epoch) : 0;
	const selectedAnchor =
		selectedX > width - M.right - 60
			? "end"
			: selectedX < M.left + 60
				? "start"
				: "middle";

	return (
		<Section
			title="Loss by epoch"
			description={`${scaleWords}${selectionWords}`}
			bodyClassName="grid gap-3"
		>
			<Legend />
			{/* biome-ignore lint/a11y/useSemanticElements: an interactive chart, not a fieldset */}
			<div
				ref={ref}
				role="group"
				aria-label="Loss by epoch chart. Use the arrow keys to read each epoch."
				aria-describedby={readoutId}
				// biome-ignore lint/a11y/noNoninteractiveTabindex: the chart is read with the keyboard
				tabIndex={0}
				onKeyDown={onKey}
				onFocus={() => {
					setKeyboard(true);
					setActive((a) => a ?? (bestIndex >= 0 ? bestIndex : rows.length - 1));
				}}
				onBlur={() => setActive(null)}
				className="relative rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-4 focus-visible:ring-offset-card"
				style={{ height: HEIGHT }}
			>
				{width > 0 && (
					<svg
						width={width}
						height={HEIGHT}
						role="img"
						aria-label={summary}
						className="block overflow-visible"
					>
						{/* Gridlines and y ticks */}
						{y.ticks.map((t) => (
							<g key={t}>
								<line
									x1={M.left}
									x2={M.left + plotW}
									y1={py(t)}
									y2={py(t)}
									stroke="var(--line)"
									strokeOpacity={0.7}
								/>
								<text
									x={M.left - 8}
									y={py(t)}
									dy="0.32em"
									textAnchor="end"
									fill="var(--quiet)"
									fontSize={11}
									className="tabular-nums"
								>
									{tickText(t)}
								</text>
							</g>
						))}
						{/* x axis */}
						<line
							x1={M.left}
							x2={M.left + plotW}
							y1={M.top + plotH}
							y2={M.top + plotH}
							stroke="var(--line-2)"
						/>
						{epochTicks(first, last).map((t) => (
							<g key={t}>
								<line
									x1={px(t)}
									x2={px(t)}
									y1={M.top + plotH}
									y2={M.top + plotH + 4}
									stroke="var(--line-2)"
								/>
								<text
									x={px(t)}
									y={M.top + plotH + 17}
									textAnchor="middle"
									fill="var(--quiet)"
									fontSize={11}
									className="tabular-nums"
								>
									{t}
								</text>
							</g>
						))}
						<text
							x={M.left + plotW / 2}
							y={HEIGHT - 4}
							textAnchor="middle"
							fill="var(--quiet)"
							fontSize={11}
						>
							Epoch
						</text>
						<text
							transform={`translate(14 ${M.top + plotH / 2}) rotate(-90)`}
							textAnchor="middle"
							fill="var(--quiet)"
							fontSize={11}
						>
							{log ? "Loss (log scale)" : "Loss"}
						</text>
						{/* Selected epoch */}
						{bestRow && (
							<g>
								<line
									x1={selectedX}
									x2={selectedX}
									y1={M.top - 6}
									y2={M.top + plotH}
									stroke="var(--quiet)"
									strokeOpacity={0.7}
								/>
								<text
									x={selectedX}
									y={M.top - 12}
									textAnchor={selectedAnchor}
									fill="var(--chalk)"
									fontSize={11}
									className="tabular-nums"
								>
									Selected · epoch {bestRow.epoch}
								</text>
							</g>
						)}
						{/* Hover or focus cursor */}
						{shown && (
							<line
								x1={readoutX}
								x2={readoutX}
								y1={M.top}
								y2={M.top + plotH}
								stroke="var(--chalk)"
								strokeOpacity={0.35}
							/>
						)}
						<path
							d={path("train_loss")}
							fill="none"
							stroke={TRAIN}
							strokeWidth={2}
							strokeLinejoin="round"
							strokeLinecap="round"
						/>
						<path
							d={path("validation_loss")}
							fill="none"
							stroke={VALIDATION}
							strokeWidth={2}
							strokeDasharray={DASH}
							strokeLinejoin="round"
						/>
						{markers &&
							rows.map((r) => (
								<g key={r.epoch}>
									{valid(r.train_loss) && (
										<circle
											cx={px(r.epoch)}
											cy={py(r.train_loss)}
											r={2.5}
											fill={TRAIN}
										/>
									)}
									{valid(r.validation_loss) && (
										<circle
											cx={px(r.epoch)}
											cy={py(r.validation_loss)}
											r={2.5}
											fill="var(--ink-2)"
											stroke={VALIDATION}
											strokeWidth={1.5}
										/>
									)}
								</g>
							))}
						{[bestRow, shown].map(
							(r, i) =>
								r && (
									// biome-ignore lint/suspicious/noArrayIndexKey: two fixed markers (selected, cursor)
									<g key={i}>
										{valid(r.train_loss) && (
											<circle
												cx={px(r.epoch)}
												cy={py(r.train_loss)}
												r={4}
												fill={TRAIN}
												stroke="var(--ink-2)"
												strokeWidth={2}
											/>
										)}
										{valid(r.validation_loss) && (
											<circle
												cx={px(r.epoch)}
												cy={py(r.validation_loss)}
												r={4}
												fill="var(--ink-2)"
												stroke={VALIDATION}
												strokeWidth={2}
											/>
										)}
									</g>
								),
						)}
						<rect
							x={M.left}
							y={M.top}
							width={plotW}
							height={plotH}
							fill="transparent"
							onPointerMove={nearest}
							onPointerLeave={() => !keyboard && setActive(null)}
						/>
					</svg>
				)}
				{shown && (
					<div
						aria-hidden
						className="pointer-events-none absolute grid gap-1 rounded-lg border border-line-2 bg-popover px-2.5 py-2 text-xs shadow-lg"
						style={{ left: readoutLeft, top: M.top, width: READOUT_WIDTH }}
					>
						<p className="font-medium text-chalk">
							Epoch {shown.epoch}
							{shown === bestRow && (
								<span className="font-normal text-quiet"> · selected</span>
							)}
						</p>
						<p className="flex items-center gap-2 text-quiet">
							<LineSwatch />
							Train
							<span className="ml-auto tabular-nums text-chalk">
								{numberText(shown.train_loss)}
							</span>
						</p>
						<p className="flex items-center gap-2 text-quiet">
							<LineSwatch dashed />
							Validation
							<span className="ml-auto tabular-nums text-chalk">
								{numberText(shown.validation_loss)}
							</span>
						</p>
					</div>
				)}
				<p id={readoutId} aria-live="polite" className="sr-only">
					{keyboard ? readoutText : ""}
				</p>
			</div>
		</Section>
	);
}
