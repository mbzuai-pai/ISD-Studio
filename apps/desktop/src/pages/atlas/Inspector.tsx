import { type ReactNode, useMemo, useRef, useState } from "react";
import {
	Badge,
	Checkbox,
	Field,
	Input,
	Metric,
	MetricGroup,
	NativeSelect,
	Section,
} from "@/components";
import { cn } from "@/lib/utils";
import { numberText } from "@/science";
import { AttentionMap } from "./AttentionMap";
import { ConceptEvidence } from "./Evidence";
import { heatGradient, usePalette } from "./heat";
import { Tracks } from "./Tracks";
import {
	type AttentionScale,
	attentionBounds,
	attentionUpper,
	type Concept,
	type Inspection,
	parsePosition,
	type Sae,
	stageLabel,
} from "./types";

/** Where the result came from: model, dictionary, attention call and head, numerics. */
function Provenance({ data }: { data: Inspection }) {
	const numerics = [
		data.backbone_dtype ? `backbone ${data.backbone_dtype}` : "",
		data.attention_normalization ?? "",
	]
		.filter(Boolean)
		.join(" · ");
	return (
		<ul
			aria-label="Provenance"
			className="m-0 flex list-none flex-wrap justify-end gap-1.5 p-0"
		>
			<li>
				<Badge variant="outline" title="Model">
					{data.model}
					{data.model_revision && (
						<span className="font-mono font-normal text-quiet">
							{data.model_revision}
						</span>
					)}
				</Badge>
			</li>
			<li>
				<Badge title="Sparse autoencoder">
					SAE <span className="font-mono font-normal">{data.sae}</span>
					{data.sae_revision && (
						<span className="font-mono font-normal">{data.sae_revision}</span>
					)}
				</Badge>
			</li>
			<li>
				<Badge title="Attention call and head (0-based)">
					attention call {data.attention_layer}, head {data.attention_head}
				</Badge>
			</li>
			{numerics && (
				<li>
					<Badge title="Backbone precision and attention normalisation">
						{numerics}
					</Badge>
				</li>
			)}
		</ul>
	);
}

/**
 * The attention map is at most 440px square. Beside the readout (windows 1200px and wider) it also shrinks with the
 * window height, down to 240px, so that the tracks, the map and the readout fit one screen.
 */
const SIDE_BY_SIDE =
	"min-[1200px]:@[44rem]/inspector:w-[calc(var(--map)+20px)] min-[1200px]:@[44rem]/inspector:[--map:clamp(240px,100vh_-_610px,440px)]";

/**
 * A 1-based position field. It takes whole positions only: a fraction is rounded, a number outside the sequence is
 * clamped to it, and anything else is ignored until it is a number, then reset when the field loses focus.
 */
function PositionField({
	label,
	value,
	first,
	last,
	onChange,
}: {
	label: string;
	value: number;
	first: number;
	last: number;
	onChange: (position: number) => void;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	return (
		<Field label={label}>
			<Input
				type="number"
				inputMode="numeric"
				min={first}
				max={last}
				step={1}
				value={draft ?? value}
				className="tabular-nums"
				onChange={(e) => {
					const position = parsePosition(e.target.value, first, last);
					setDraft(position == null ? e.target.value : null);
					if (position != null) onChange(position);
				}}
				onBlur={() => setDraft(null)}
			/>
		</Field>
	);
}

/** A readout value, or "No value" when the cell has none. */
function reading(value: number | null | undefined): ReactNode {
	return value == null || !Number.isFinite(value) ? (
		<span className="text-sm font-normal text-quiet">No value</span>
	) : (
		numberText(value)
	);
}

export type InspectorProps = {
	data: Inspection;
	concepts: Concept[];
	/** The catalog entry of the result's SAE, for evidence completeness and its setup command. */
	resource?: Sae;
};

/**
 * One inspection result: nucleotide tracks, the attention map beside a cursor readout, the feature's concept
 * evidence. Positions are 1-based; the cursor selects the query row, the target the key column.
 */
export function Inspector({ data, concepts, resource }: InspectorProps) {
	const n = data.positions.length;
	const [cursor, setCursor] = useState(data.positions[0] ?? 1);
	const [target, setTarget] = useState(data.positions[0] ?? 1);
	const [scale, setScale] = useState<AttentionScale>("matrix");
	const [overlay, setOverlay] = useState(false);
	const [pool, setPool] = useState(1);
	const root = useRef<HTMLDivElement>(null);
	const palette = usePalette(root);
	const bounds = useMemo(
		() => attentionBounds(data.attention),
		[data.attention],
	);
	const i = data.positions.indexOf(cursor);
	const j = data.positions.indexOf(target);
	const upper = attentionUpper(scale, bounds, i);
	const scaleName =
		scale === "matrix"
			? "map max"
			: scale === "row"
				? `row ${cursor} max`
				: "fixed";
	const evidenceComplete =
		data.evidence_complete ??
		resource?.evidence_complete ??
		(resource?.evidence_reports != null &&
			concepts.length > 0 &&
			resource.evidence_reports >= concepts.length);
	const partners = data.base_pairs
		.filter(([a, b]) => a === cursor || b === cursor)
		.map(([a, b]) => (a === cursor ? b : a));
	const activation = data.activations[i];
	const attention = data.attention[i]?.[j];
	const first = data.positions[0] ?? 1;
	const last = data.positions[n - 1] ?? 1;
	const range = n ? `${first}–${last}` : "";
	return (
		<div ref={root} className="@container/inspector grid min-w-0 gap-4">
			<Section
				title={`Feature #${data.feature}`}
				actions={<Provenance data={data} />}
			>
				<Tracks
					data={data}
					cursor={cursor}
					onCursor={setCursor}
					palette={palette}
					attentionUpper={upper}
					attentionScale={scaleName}
				/>
			</Section>
			<div className="grid items-start gap-4 min-[1200px]:@[44rem]/inspector:grid-cols-[auto_minmax(0,1fr)]">
				<Section
					title="Attention map"
					actions={
						<span className="flex items-center gap-2 text-xs tabular-nums text-quiet">
							{pool > 1 && (
								<Badge title="Each pixel shows the strongest cell of its block">
									Max-pooled {pool} × {pool}
								</Badge>
							)}
							{n} × {n} nt
						</span>
					}
				>
					<figure
						className={cn(
							"m-0 mx-auto grid w-full max-w-[calc(var(--map)+20px)] grid-cols-[14px_minmax(0,1fr)] gap-x-1.5 gap-y-1 [--map:440px]",
							SIDE_BY_SIDE,
						)}
					>
						<span aria-hidden="true" />
						<p className="text-center text-2xs text-quiet">
							Key position (nt, columns) · {range}
						</p>
						<p className="rotate-180 text-center text-2xs text-quiet [writing-mode:vertical-rl]">
							Query position (nt, rows) · {range}
						</p>
						<AttentionMap
							matrix={data.attention}
							positions={data.positions}
							pairs={data.base_pairs}
							overlay={overlay}
							scale={scale}
							palette={palette}
							from={cursor}
							to={target}
							onSelect={(a, b) => {
								setCursor(a);
								setTarget(b);
							}}
							onPool={setPool}
						/>
						<span aria-hidden="true" />
						<figcaption className="pt-1 text-xs text-quiet">
							{pool > 1
								? `Each pixel shows the strongest of up to ${pool * pool} cells, and a click picks that cell. Arrow keys move one nucleotide.`
								: "Click a cell or use the arrow keys to select a query and key."}
						</figcaption>
					</figure>
				</Section>
				<Section
					title="Cursor readout"
					description="Click a lane or a map cell, or use the arrow keys."
				>
					<div className="grid gap-4">
						<div className="grid grid-cols-2 gap-3">
							<PositionField
								label="Nucleotide cursor"
								value={cursor}
								first={first}
								last={last}
								onChange={setCursor}
							/>
							<PositionField
								label="Attention target"
								value={target}
								first={first}
								last={last}
								onChange={setTarget}
							/>
						</div>
						<MetricGroup className="grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-x-4 [&_dt]:overflow-visible [&_dt]:whitespace-normal">
							<Metric
								label={`Nucleotide ${cursor}`}
								value={
									<span className="font-mono">{data.sequence[i] ?? "—"}</span>
								}
							/>
							<Metric
								label="Activation"
								value={reading(activation)}
								exact={activation ?? undefined}
							/>
							<Metric
								label={`Attention ${cursor} → ${target}`}
								value={reading(attention)}
								exact={attention ?? undefined}
							/>
							{data.stages.map((s) => (
								<Metric
									key={s.stage}
									label={`${stageLabel(data.model, s.stage)} · ${data.stage_metric}`}
									value={reading(s.values[i])}
									exact={s.values[i] ?? undefined}
								/>
							))}
						</MetricGroup>
						<p className="text-xs text-quiet">
							{data.base_pair_source
								? `Structure: ${data.base_pair_source}. Position ${cursor}: ${partners.length ? partners.join(", ") : "unpaired"}.`
								: "No base-pair annotation supplied. Attention weights describe attention, not base pairing."}
						</p>
						<div className="grid gap-3 border-t border-line pt-4">
							<Field label="Attention color scale">
								<NativeSelect
									size="sm"
									wrapperClassName="max-w-[240px]"
									value={scale}
									onChange={(e) => setScale(e.target.value as AttentionScale)}
								>
									<option value="matrix">Map maximum</option>
									<option value="row">Row maximum</option>
									<option value="fixed">Fixed 0–1</option>
								</NativeSelect>
							</Field>
							<div className="grid max-w-[360px] gap-1.5 text-xs text-quiet">
								<div className="flex items-center gap-2">
									<span className="tabular-nums">0</span>
									<span
										aria-hidden="true"
										className="h-2 min-w-0 flex-1 rounded-full"
										style={{ backgroundImage: heatGradient }}
									/>
									<span className="tabular-nums text-chalk">
										{numberText(upper)}
									</span>
								</div>
								<p>
									{scale === "row" &&
										`Each query row is scaled to its own maximum; this key shows row ${cursor} only. `}
									Ink is 0 or near 0; hatching marks a missing value.
								</p>
							</div>
							{data.base_pair_source && data.base_pairs.length > 0 && (
								<Checkbox
									label="Show annotated pairs"
									checked={overlay}
									onCheckedChange={(v) => setOverlay(v === true)}
								/>
							)}
						</div>
					</div>
				</Section>
			</div>
			<ConceptEvidence
				evidence={data.evidence}
				concepts={concepts}
				complete={!!evidenceComplete}
				resultComplete={data.evidence_complete}
				setupCommand={resource?.setup_command}
				feature={data.feature}
			/>
		</div>
	);
}
