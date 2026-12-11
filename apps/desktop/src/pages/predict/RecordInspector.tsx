import { ArrowUpRight } from "lucide-react";
import { useState } from "react";
import {
	Button,
	CodeBlock,
	DataTable,
	type DataTableColumn,
	Field,
	Input,
} from "@/components";
import { probabilityText } from "@/prediction";
import { numberText } from "@/science";
import { Headline, HeadlineItem } from "./Headline";
import {
	candidatePairs,
	interfacePeak,
	logOddsText,
	lowestVariant,
	type OutputKind,
	type OutputRecord,
	outputOf,
	predictionText,
	type ScoredVariant,
	scoresOf,
	sequenceOf,
	variantName,
	variantsOf,
} from "./outputs";
import { ProbabilityTable } from "./Probability";

const note =
	"Scores are model predictions. Experimental validation is a separate step.";

function Classification({ record }: { record: OutputRecord }) {
	const scores = scoresOf(record);
	const top = scores[0];
	if (!top) return null;
	return (
		<>
			<Headline>
				<HeadlineItem label="Top class" value={top.label} />
				<HeadlineItem
					label="Probability"
					value={probabilityText(top.probability)}
					exact={String(top.probability)}
					align="end"
				/>
			</Headline>
			<ProbabilityTable
				rows={scores}
				label="Class probabilities"
				density="compact"
				maxHeight={288}
			/>
		</>
	);
}

function Probe({ record }: { record: OutputRecord }) {
	const value = record.prediction;
	return (
		<>
			<Headline>
				<HeadlineItem
					label={
						<>
							Prediction<span className="sr-only">: </span>
						</>
					}
					value={predictionText(value)}
					exact={String(value)}
				/>
			</Headline>
			<p className="text-xs text-quiet">
				{typeof value === "number"
					? "Value predicted by the head trained in this project."
					: "Class predicted by the head trained in this project."}
			</p>
		</>
	);
}

/** A 1-based position input. */
function usePosition(length: number, initial = 1) {
	const [value, setValue] = useState(initial);
	const valid = Number.isInteger(value) && value >= 1 && value <= length;
	return { value, setValue, valid };
}

function Structure({ record }: { record: OutputRecord }) {
	const length = sequenceOf(record).length || 1;
	const o = outputOf(record);
	const matrix = (o.pair_probabilities ?? []) as number[][];
	const pairs = candidatePairs(record);
	// Start the lookup on the strongest candidate pair rather than the diagonal.
	const from = usePosition(length, pairs[0]?.i ?? 1);
	const to = usePosition(length, pairs[0]?.j ?? 1);
	const shown = pairs.slice(0, 8);
	return (
		<>
			<Headline>
				<HeadlineItem label="Candidate pairs" value={pairs.length} />
				{typeof o.threshold === "number" && (
					<HeadlineItem
						label="Threshold"
						value={numberText(o.threshold)}
						align="end"
					/>
				)}
			</Headline>
			{shown.length > 0 && (
				<div className="grid gap-1.5">
					<ProbabilityTable
						rows={shown.map((p) => ({
							label: `${p.i}–${p.j}`,
							probability: p.probability,
						}))}
						label="Strongest candidate pairs"
						labelHeader="Pair"
						numericLabels
						density="compact"
					/>
					{pairs.length > shown.length && (
						<p className="text-xs text-quiet">
							The {shown.length} strongest of {pairs.length} candidate pairs.
						</p>
					)}
				</div>
			)}
			<div className="grid gap-2">
				<div className="grid grid-cols-2 gap-3">
					<Field label="Position from">
						<Input
							type="number"
							size="sm"
							min={1}
							max={length}
							value={from.value}
							onChange={(e) => from.setValue(Number(e.target.value))}
						/>
					</Field>
					<Field label="Position to">
						<Input
							type="number"
							size="sm"
							min={1}
							max={length}
							value={to.value}
							onChange={(e) => to.setValue(Number(e.target.value))}
						/>
					</Field>
				</div>
				<output className="flex items-baseline justify-between gap-3 rounded-md bg-ink-3/60 px-3 py-2 text-sm text-quiet">
					<span>
						Pair probability ({from.value}, {to.value})
					</span>
					<span className="font-medium tabular-nums text-chalk">
						{numberText(matrix[from.value - 1]?.[to.value - 1])}
					</span>
				</output>
			</div>
		</>
	);
}

function Interface({ record }: { record: OutputRecord }) {
	const length = sequenceOf(record).length || 1;
	const o = outputOf(record);
	const labels = (o.labels ?? []) as string[];
	const values = (o.probabilities ?? []) as number[][];
	const peak = interfacePeak(record);
	// Start on the peak position, where the interface call is made.
	const position = usePosition(values.length || length, peak?.position ?? 1);
	const row = position.valid ? values[position.value - 1] : undefined;
	return (
		<>
			{peak && (
				<Headline>
					<HeadlineItem label="Peak interface" value={peak.label} />
					<HeadlineItem
						label={`At position ${peak.position}`}
						value={probabilityText(peak.probability)}
						exact={String(peak.probability)}
						align="end"
					/>
				</Headline>
			)}
			<Field label="Position" className="max-w-36">
				<Input
					type="number"
					size="sm"
					min={1}
					max={values.length || length}
					value={position.value}
					onChange={(e) => position.setValue(Number(e.target.value))}
				/>
			</Field>
			{row ? (
				<ProbabilityTable
					rows={labels
						.map((label, i) => ({ label, probability: row[i] ?? 0 }))
						.sort((a, b) => b.probability - a.probability)}
					label={`Interface probabilities at position ${position.value}`}
					labelHeader="Interface"
					density="compact"
				/>
			) : (
				<p className="text-xs text-quiet">
					Choose a position from 1 to {values.length}.
				</p>
			)}
		</>
	);
}

const variantColumns: DataTableColumn<ScoredVariant>[] = [
	{
		key: "variant",
		header: "Variant",
		mono: true,
		cell: (v) => variantName(v),
	},
	{
		key: "log_odds",
		header: "Log odds",
		numeric: true,
		cell: (v) => (
			<span
				title={String(v.log_odds)}
				className={v.log_odds < 0 ? "text-chalk" : "text-quiet"}
			>
				{logOddsText(v.log_odds)}
			</span>
		),
	},
];

function Mutation({ record }: { record: OutputRecord }) {
	const variants = variantsOf(record);
	const lowest = lowestVariant(record);
	return (
		<>
			<Headline>
				<HeadlineItem label="Variants" value={variants.length} />
				{lowest && (
					<HeadlineItem
						label={`Lowest · ${variantName(lowest)}`}
						value={logOddsText(lowest.log_odds)}
						exact={String(lowest.log_odds)}
						align="end"
					/>
				)}
			</Headline>
			<div className="overflow-hidden rounded-lg border border-line">
				<DataTable
					aria-label="Variant effects"
					columns={variantColumns}
					rows={variants}
					rowKey={variantName}
					density="compact"
					maxHeight={240}
				/>
			</div>
			<p className="text-xs text-quiet">
				Log odds of the alternate over the reference nucleotide, with the
				position masked. Negative values are disfavoured by the model.
			</p>
		</>
	);
}

/** The selected record of a batch prediction: its sequence and its full output. */
export function RecordInspector({
	record,
	kind,
	onAtlas,
}: {
	record: OutputRecord;
	kind: OutputKind;
	onAtlas: (sequence: string) => void;
}) {
	const sequence = sequenceOf(record);
	return (
		<div data-slot="record-inspector" className="grid content-start gap-4 p-4">
			<header className="flex items-start justify-between gap-3">
				<div className="min-w-0">
					<h3 className="title-section truncate">
						Record · <span className="font-mono">{String(record.id)}</span>
					</h3>
					{sequence && (
						<p className="text-xs tabular-nums text-quiet">
							{sequence.length.toLocaleString("en-US")} nt
						</p>
					)}
				</div>
				{sequence && (
					<Button size="sm" onClick={() => onAtlas(sequence)}>
						Open in Atlas
						<ArrowUpRight />
					</Button>
				)}
			</header>
			{sequence && (
				<CodeBlock code={sequence} copyLabel="Copy sequence" maxHeight={112} />
			)}
			{kind === "classification" && <Classification record={record} />}
			{kind === "probe" && <Probe record={record} />}
			{kind === "structure" && <Structure record={record} />}
			{kind === "interface" && <Interface record={record} />}
			{kind === "mutation" && <Mutation record={record} />}
			{kind === "other" && (
				<CodeBlock
					label="Output"
					code={JSON.stringify(outputOf(record), null, 2)}
					wrap={false}
					copyable={false}
					maxHeight={200}
				/>
			)}
			{kind !== "probe" && kind !== "other" && (
				<p className="text-xs text-quiet">{note}</p>
			)}
		</div>
	);
}
