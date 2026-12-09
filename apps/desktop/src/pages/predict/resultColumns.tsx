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

const none = <span className="text-quiet">—</span>;

const id: DataTableColumn<OutputRecord> = {
	key: "id",
	header: "Record ID",
	mono: true,
	cell: (r) => (
		<span className="block max-w-[24ch] truncate" title={String(r.id)}>
			{String(r.id)}
		</span>
	),
};

const length: DataTableColumn<OutputRecord> = {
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
};

/** The prediction columns of the results table, by output kind (see outputs.ts). */
function predictionColumns(
	kind: OutputKind,
	numeric: boolean,
): DataTableColumn<OutputRecord>[] {
	switch (kind) {
		case "classification":
			return [
				{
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
				},
				{
					key: "probability",
					header: "Probability",
					numeric: true,
					width: "136px",
					cell: (r) => {
						const top = scoresOf(r)[0];
						return top ? <ProbabilityValue value={top.probability} /> : none;
					},
				},
			];
		case "probe":
			return [
				{
					key: "prediction",
					header: "Prediction",
					numeric,
					width: numeric ? "120px" : undefined,
					cell: (r) => (
						<span title={String(r.prediction)}>
							{predictionText(r.prediction)}
						</span>
					),
				},
			];
		case "structure":
			return [
				{
					key: "pairs",
					header: "Pairs",
					numeric: true,
					width: "72px",
					cell: (r) => candidatePairs(r).length,
				},
				{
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
				},
			];
		case "interface":
			return [
				{
					key: "peak",
					header: "Peak interface",
					cell: (r) => {
						const peak = interfacePeak(r);
						return peak ? (
							<span className="truncate">
								{peak.label}{" "}
								<span className="text-quiet">at {peak.position}</span>
							</span>
						) : (
							none
						);
					},
				},
				{
					key: "probability",
					header: "Probability",
					numeric: true,
					width: "136px",
					cell: (r) => {
						const peak = interfacePeak(r);
						return peak ? <ProbabilityValue value={peak.probability} /> : none;
					},
				},
			];
		case "mutation":
			return [
				{
					key: "variants",
					header: "Variants",
					numeric: true,
					width: "88px",
					cell: (r) => variantsOf(r).length,
				},
				{
					key: "lowest",
					header: "Lowest log odds",
					numeric: true,
					width: "160px",
					cell: (r) => {
						const v = lowestVariant(r);
						return v ? (
							<span className="inline-flex items-center gap-3">
								<span className="font-mono text-xs text-quiet">
									{variantName(v)}
								</span>
								<span title={String(v.log_odds)}>
									{logOddsText(v.log_odds)}
								</span>
							</span>
						) : (
							none
						);
					},
				},
			];
		default:
			return [
				{
					key: "output",
					header: "Prediction",
					cell: () => <span className="text-quiet">See the record</span>,
				},
			];
	}
}

/** Columns for a job's records: ID, length, then the prediction of its kind. Regression values are right-aligned. */
export function resultColumns(
	kind: OutputKind,
	records: OutputRecord[],
): DataTableColumn<OutputRecord>[] {
	const numeric = typeof records[0]?.prediction === "number";
	return [id, length, ...predictionColumns(kind, numeric)];
}
