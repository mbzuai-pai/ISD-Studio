import { useMemo, useRef, useState } from "react";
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

function clampPosition(value: string, n: number) {
	return Math.max(1, Math.min(n, Number(value)));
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
	const range = n ? `${data.positions[0]}–${data.positions[n - 1]}` : "";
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
						<span className="text-xs tabular-nums text-quiet">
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
						/>
						<span aria-hidden="true" />
						<figcaption className="pt-1 text-xs text-quiet">
							Click a cell or use the arrow keys to select a query and key.
						</figcaption>
					</figure>
				</Section>
				<Section
					title="Cursor readout"
					description="Click a lane or a map cell, or use the arrow keys."
				>
					<div className="grid gap-4">
						<div className="grid grid-cols-2 gap-3">
							<Field label="Nucleotide cursor">
								<Input
									type="number"
									min={1}
									max={n}
									value={cursor}
									className="tabular-nums"
									onChange={(e) => setCursor(clampPosition(e.target.value, n))}
								/>
							</Field>
							<Field label="Attention target">
								<Input
									type="number"
									min={1}
									max={n}
									value={target}
									className="tabular-nums"
									onChange={(e) => setTarget(clampPosition(e.target.value, n))}
								/>
							</Field>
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
								value={numberText(activation)}
								exact={activation ?? undefined}
							/>
							<Metric
								label={`Attention ${cursor} → ${target}`}
								value={numberText(attention)}
								exact={attention ?? undefined}
							/>
							{data.stages.map((s) => (
								<Metric
									key={s.stage}
									label={`${stageLabel(data.model, s.stage)} · ${data.stage_metric}`}
									value={numberText(s.values[i])}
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
									{scale === "row" ? `Row ${cursor} maximum. ` : ""}Zero is ink;
									a grey checker marks a missing value.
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
