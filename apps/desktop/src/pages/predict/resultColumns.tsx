import { memo, type ReactNode } from "react";
import type { DataTableColumn } from "@/components";
import {
	candidatePairs,
	interfacePeak,
	logOddsText,
	lowestVariant,
	type OutputKind,
	type OutputRecord,
	predictionText,
	scoresOf,
	sequenceOf,
	strongestPair,
	variantName,
	variantsOf,
} from "./outputs";
import { ProbabilityValue } from "./Probability";

type Column = DataTableColumn<OutputRecord>;

type Render = (r: OutputRecord) => ReactNode;

/** A cell's content. Its record and render function are stable, so it renders once per record and column. */
const CellContent = memo(function CellContent({
	record,
	render,
}: {
	record: OutputRecord;
	render: Render;
}) {
	return render(record);
});

/**
 * A results column whose cell content renders once per record. The kit's DataTable re-renders every row when the
 * selection moves (j / k, a click); a memoised cell limits that to the row and cell elements, not what is inside
 * them. The values the cells show are cached per record in outputs.ts.
 */
function column({
	cell,
	...rest
}: Omit<Column, "cell"> & { cell: Render }): Column {
	return { ...rest, cell: (r) => <CellContent record={r} render={cell} /> };
}

const none = <span className="text-quiet">—</span>;

const id = column({
	key: "id",
	header: "Record ID",
	mono: true,
	cell: (r) => (
		<span className="block max-w-[24ch] truncate" title={String(r.id)}>
			{String(r.id)}
		</span>
	),
});

const length = column({
	key: "length",
	header: "Length",
	numeric: true,
	width: "84px",
	cell: (r) => {
		const s = sequenceOf(r);
		return s ? (
			<>
				{s.length.toLocaleString("en-US")}{" "}
				<span className="text-quiet">nt</span>
			</>
		) : (
			none
		);
	},
});

// Classification and RNA–protein binding: the likeliest class.
const topClass = column({
	key: "top",
	header: "Top class",
	cell: (r) => {
		const top = scoresOf(r)[0];
		return top ? (
			<span className="block max-w-[28ch] truncate" title={top.label}>
				{top.label}
			</span>
		) : (
			none
		);
	},
});
const topProbability = column({
	key: "probability",
	header: "Probability",
	numeric: true,
	width: "136px",
	cell: (r) => {
		const top = scoresOf(r)[0];
		return top ? <ProbabilityValue value={top.probability} /> : none;
	},
});

// A head trained in this project: a class label, or a regression value (right-aligned).
const probeCell = (r: OutputRecord) => (
	<span title={String(r.prediction)}>{predictionText(r.prediction)}</span>
);
const probeLabel = column({
	key: "prediction",
	header: "Prediction",
	cell: probeCell,
});
const probeValue = column({
	key: "prediction",
	header: "Prediction",
	numeric: true,
	width: "120px",
	cell: probeCell,
});

// Secondary structure: candidate pairs and the strongest pair.
const pairs = column({
	key: "pairs",
	header: "Pairs",
	numeric: true,
	width: "72px",
	cell: (r) => candidatePairs(r).length,
});
const strongest = column({
	key: "strongest",
	header: "Strongest pair",
	numeric: true,
	width: "184px",
	cell: (r) => {
		const pair = strongestPair(r);
		return pair ? (
			<span className="inline-flex items-center gap-3">
				<span className="font-mono text-xs text-quiet">
					{pair.i}–{pair.j}
				</span>
				<ProbabilityValue value={pair.probability} />
			</span>
		) : (
			none
		);
	},
});

// Molecular interface: the highest per-position probability.
const peak = column({
	key: "peak",
	header: "Peak interface",
	cell: (r) => {
		const p = interfacePeak(r);
		return p ? (
			<span className="truncate">
				{p.label} <span className="text-quiet">at {p.position}</span>
			</span>
		) : (
			none
		);
	},
});
const peakProbability = column({
	key: "probability",
	header: "Probability",
	numeric: true,
	width: "136px",
	cell: (r) => {
		const p = interfacePeak(r);
		return p ? <ProbabilityValue value={p.probability} /> : none;
	},
});

// Mutation effect: how many variants, and the one the model disfavours most.
const variants = column({
	key: "variants",
	header: "Variants",
	numeric: true,
	width: "88px",
	cell: (r) => variantsOf(r).length,
});
const lowest = column({
	key: "lowest",
	header: "Lowest log odds",
	numeric: true,
	width: "160px",
	cell: (r) => {
		const v = lowestVariant(r);
		return v ? (
			<span className="inline-flex items-center gap-3">
				<span className="font-mono text-xs text-quiet">{variantName(v)}</span>
				<span title={String(v.log_odds)}>{logOddsText(v.log_odds)}</span>
			</span>
		) : (
			none
		);
	},
});

const other = column({
	key: "output",
	header: "Prediction",
	cell: () => <span className="text-quiet">See the record</span>,
});

// Module constants, so a kind always gets the same column objects and the memoised cells keep their identity.
const columns: Record<Exclude<OutputKind, "probe">, Column[]> = {
	classification: [id, length, topClass, topProbability],
	structure: [id, length, pairs, strongest],
	interface: [id, length, peak, peakProbability],
	mutation: [id, length, variants, lowest],
	other: [id, length, other],
};
const probeLabels = [id, length, probeLabel];
const probeValues = [id, length, probeValue];

/** Columns for a job's records: ID, length, then the prediction of its kind (see outputs.ts). */
export function resultColumns(
	kind: OutputKind,
	records: OutputRecord[],
): Column[] {
	if (kind === "probe")
		return typeof records[0]?.prediction === "number"
			? probeValues
			: probeLabels;
	return columns[kind];
}
