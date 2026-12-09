import { BookOpenText, ChevronRight } from "lucide-react";
import { useState } from "react";
import {
	Badge,
	Callout,
	CodeBlock,
	DataTable,
	type DataTableColumn,
	EmptyState,
	Metric,
	MetricGroup,
	Section,
} from "@/components";
import { cn } from "@/lib/utils";
import { numberText } from "@/science";
import type { Concept, Evidence, EvidenceExample } from "./types";

const metricNames: Record<string, string> = {
	test_auprc: "Test AUPRC",
	test_auroc: "Test AUROC",
};

/**
 * What Studio shows about the order, and what the Atlas reports about its selection. Only rank 1's selection rule is
 * published; how ranks 2 and on were chosen cannot be checked from the reports, so it is not stated.
 */
export const CANDIDATE_ORDER =
	"Cards follow the Atlas's published rank order, and rank 1 is its published selection, which the Atlas reports choosing as the best on validation AUPRC among the 20 features with the highest training AUPRC, with the test set read once.";

/** Where this fit stands among its concept's published candidates. Only a rank the evidence carries is shown. */
function Standing({ evidence }: { evidence: Evidence }) {
	const rank =
		evidence.rank != null
			? `rank ${evidence.rank}${evidence.candidates ? ` of ${evidence.candidates}` : ""}`
			: null;
	if (evidence.selected === true)
		return (
			<Badge variant="brand">
				{rank ? `Selected fit · ${rank}` : "Selected fit"}
			</Badge>
		);
	if (evidence.selected === false)
		return <Badge>Candidate · {rank ?? "rank unknown"}</Badge>;
	return (
		<Badge>
			{rank
				? `${rank[0].toUpperCase()}${rank.slice(1)} · selection unknown`
				: "Rank unknown"}
		</Badge>
	);
}

/** An AUPRC tile; a value the evidence does not carry is unknown. */
function Auprc({
	label,
	value,
}: {
	label: string;
	value: number | null | undefined;
}) {
	return (
		<Metric
			label={label}
			value={
				value == null ? (
					<span className="text-sm font-normal text-quiet">Unknown</span>
				) : (
					numberText(value)
				)
			}
			exact={value ?? undefined}
		/>
	);
}

/** Selected fits first, then candidates by rank; evidence without a rank last. */
function byRank(a: Evidence, b: Evidence) {
	return (
		(a.rank ?? Number.POSITIVE_INFINITY) -
			(b.rank ?? Number.POSITIVE_INFINITY) || 0
	);
}

/** A record id that opens to show the record's title. */
function ExampleRecord({ example }: { example: EvidenceExample }) {
	const [open, setOpen] = useState(false);
	return (
		<div className="min-w-0 py-1.5">
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
				className="-ml-1 inline-flex max-w-full items-center gap-1 rounded-xs px-1 font-mono text-xs text-chalk outline-none hover:bg-ink-3 focus-visible:ring-2 focus-visible:ring-ring/60"
			>
				<ChevronRight
					aria-hidden
					className={cn(
						"size-3.5 shrink-0 text-quiet transition-transform duration-150",
						open && "rotate-90",
					)}
				/>
				<span className="truncate">{example.id}</span>
			</button>
			{open && (
				<p className="mt-0.5 whitespace-normal pl-5 text-xs text-quiet">
					{example.title}
				</p>
			)}
		</div>
	);
}

const exampleColumns: DataTableColumn<EvidenceExample>[] = [
	{
		key: "record",
		header: "Record",
		cell: (x) => <ExampleRecord example={x} />,
		className: "max-w-0 w-[46%]",
	},
	{
		key: "split",
		header: "Split",
		cell: (x) => <Badge>{x.split}</Badge>,
	},
	{
		key: "position",
		header: "Position",
		numeric: true,
		cell: (x) => x.position,
	},
	{
		key: "peak",
		header: "Peak",
		numeric: true,
		cell: (x) => <span title={String(x.peak)}>{numberText(x.peak)}</span>,
	},
];

function EvidenceCard({
	evidence,
	concept,
	complete,
}: {
	evidence: Evidence;
	concept?: Concept;
	complete: boolean;
}) {
	const definition = concept?.definition || evidence.definition;
	const unit = evidence.unit || concept?.unit;
	const name = concept?.name ?? evidence.concept;
	return (
		<article className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-ink">
			<div className="grid gap-3 p-4">
				<div className="grid gap-1.5">
					<div className="flex items-start justify-between gap-3">
						<h4 className="title-section min-w-0">{name}</h4>
						<span className="shrink-0">
							<Standing evidence={evidence} />
						</span>
					</div>
					{definition && <p className="text-sm text-quiet">{definition}</p>}
					{evidence.selected === false && (
						<p className="text-xs text-quiet">
							Not the selected fit for {name}
							{evidence.selected_feature != null &&
								`: the Atlas selected feature #${evidence.selected_feature}`}
							.
						</p>
					)}
					{evidence.selected == null && (
						<p className="text-xs text-quiet">
							{evidence.rank == null
								? "This evidence does not record its rank. Inspect the feature again to see whether it is the selected fit."
								: "The published report does not identify a single selected fit for this concept."}
						</p>
					)}
				</div>
				<MetricGroup>
					<Auprc label="Training AUPRC" value={evidence.train_auprc} />
					<Auprc label="Validation AUPRC" value={evidence.validation_auprc} />
					<Auprc
						label={metricNames[evidence.metric] ?? evidence.metric}
						value={evidence.value}
					/>
					{evidence.test_auroc != null && (
						<Metric
							label="Test AUROC"
							value={numberText(evidence.test_auroc)}
							exact={evidence.test_auroc}
						/>
					)}
					{unit && <Metric label="Evaluated per" value={unit} />}
				</MetricGroup>
				<p
					className="truncate font-mono text-2xs text-quiet"
					title={evidence.source}
				>
					{evidence.metric} · {evidence.source}
				</p>
			</div>
			{evidence.examples?.length ? (
				<div className="border-t border-line">
					<p className="eyebrow px-4 pb-1 pt-3">Supporting examples</p>
					<DataTable
						aria-label={`Supporting examples for ${concept?.name ?? evidence.concept}`}
						caption="Supporting examples from the release"
						columns={exampleColumns}
						rows={evidence.examples}
						rowKey={(x) => `${x.id}-${x.position}-${x.split}`}
						density="compact"
						surface="ink"
					/>
				</div>
			) : (
				<p className="border-t border-line px-4 py-3 text-xs text-quiet">
					{complete
						? "No supporting example reported."
						: "No supporting example is cached for this association."}
				</p>
			)}
		</article>
	);
}

export type ConceptEvidenceProps = {
	evidence: Evidence[];
	concepts: Concept[];
	/** True when every per-concept report of the release is cached. */
	complete: boolean;
	/** What the result itself says about completeness (older results do not say). */
	resultComplete?: boolean;
	setupCommand?: string;
	feature: number;
};

/**
 * The feature's published concept associations, as cards with their standing among the concept's candidates, their
 * training, validation and test AUPRC, source and supporting examples. Selected fits come first.
 */
export function ConceptEvidence({
	evidence,
	concepts,
	complete,
	resultComplete,
	setupCommand,
	feature,
}: ConceptEvidenceProps) {
	const sources = [...new Set(evidence.map((e) => e.source))];
	const ordered = [...evidence].sort(byRank);
	return (
		<Section
			title="Concept evidence"
			description={
				evidence.length
					? `${evidence.length} published ${evidence.length === 1 ? "association" : "associations"} of feature #${feature}${sources.length === 1 ? ` · ${sources[0]}` : ""}`
					: `Published associations of feature #${feature}`
			}
			className="@container/evidence"
		>
			<div className="grid gap-3">
				{!complete && (
					<Callout tone="warning" title="Evidence is not fully cached">
						<div className="grid gap-2">
							<p>
								Run setup to resume the per-concept reports, then inspect this
								feature again.
							</p>
							{setupCommand && (
								<CodeBlock code={setupCommand} copyLabel="Copy setup command" />
							)}
						</div>
					</Callout>
				)}
				{!evidence.length && complete && (
					<EmptyState
						size="inline"
						icon={<BookOpenText />}
						title="No concept association"
						description={
							resultComplete === true
								? "No published association for this feature in the cached release."
								: "This saved result contains no concept association. Inspect it again after confirming the report cache."
						}
					/>
				)}
				{evidence.length > 0 && (
					<p className="text-xs text-quiet">{CANDIDATE_ORDER}</p>
				)}
				{evidence.length > 0 && (
					<div className="grid items-start gap-3 @[44rem]/evidence:grid-cols-2">
						{ordered.map((e) => (
							<EvidenceCard
								key={e.concept_id}
								evidence={e}
								concept={concepts.find((c) => c.id === e.concept_id)}
								complete={complete}
							/>
						))}
					</div>
				)}
			</div>
		</Section>
	);
}
