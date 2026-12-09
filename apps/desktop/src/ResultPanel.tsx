import { Check, Dna, Download } from "lucide-react";
import { useEffect, useRef } from "react";
import {
	Button,
	Callout,
	CollapsibleSection,
	EmptyState,
	Kbd,
	Progress,
	Section,
	Skeleton,
	Tooltip,
} from "./components";
import { Headline, HeadlineItem } from "./pages/predict/Headline";
import { ProbabilityTable } from "./pages/predict/Probability";
import { PropertyList } from "./pages/predict/PropertyList";
import { type Prediction, probabilityText } from "./prediction";

type Props = {
	result: Prediction | null;
	running: boolean;
	error: string;
	exporting: boolean;
	savedPath: string;
	saveError: string;
	onSave: () => void;
	exportRef: React.RefObject<HTMLButtonElement | null>;
};

/** The Single sequence result: empty, running, failed and ready, with the export. */
export function ResultPanel({
	result,
	running,
	error,
	exporting,
	savedPath,
	saveError,
	onSave,
	exportRef,
}: Props) {
	const title = useRef<HTMLSpanElement>(null);
	useEffect(() => {
		if (result && window.matchMedia("(max-width: 759px)").matches)
			title.current?.focus();
	}, [result]);
	const scores = result?.scores;
	const top = scores?.[0];
	const heading = (
		<span ref={title} tabIndex={-1} className="outline-none">
			Result
		</span>
	);
	if (running)
		return (
			<Section title={heading} aria-label="Result">
				<div className="grid gap-4" aria-busy="true">
					<div className="grid gap-2">
						<p role="status" className="text-sm text-quiet">
							Running RiboLoop locally…
						</p>
						<Progress value={null} aria-label="Prediction progress" />
					</div>
					<div className="flex items-end justify-between gap-6">
						<div className="grid gap-2">
							<Skeleton className="h-3 w-16" />
							<Skeleton className="h-7 w-36" />
						</div>
						<div className="grid justify-items-end gap-2">
							<Skeleton className="h-3 w-24" />
							<Skeleton className="h-7 w-20" />
						</div>
					</div>
					<div className="grid gap-2">
						{[0, 1, 2, 3, 4].map((i) => (
							<Skeleton key={i} className="h-6" />
						))}
					</div>
				</div>
			</Section>
		);
	if (error)
		return (
			<Section title={heading} aria-label="Result">
				<Callout tone="danger" title="Run failed">
					{error}
				</Callout>
			</Section>
		);
	if (!result || !top || !scores)
		return (
			<Section title={heading} aria-label="Result">
				<EmptyState
					icon={<Dna />}
					title="No result yet"
					description="Class probabilities will appear here after a run."
				/>
			</Section>
		);
	return (
		<Section
			title={heading}
			aria-label="Result"
			description={`${result.sequence.length.toLocaleString("en-US")} nt · ${result.model}`}
			actions={
				<Tooltip content="Export prediction JSON" shortcut={<Kbd mod>S</Kbd>}>
					<Button
						ref={exportRef}
						size="sm"
						loading={exporting}
						onClick={onSave}
					>
						{!exporting && <Download />}
						{exporting ? "Saving…" : "Export JSON"}
					</Button>
				</Tooltip>
			}
		>
			<div className="grid gap-5">
				<Headline className="border-line border-b pb-4">
					<HeadlineItem label="Top class" value={top.label} size="lg" />
					<HeadlineItem
						label="Model probability"
						value={probabilityText(top.probability)}
						exact={String(top.probability)}
						align="end"
						size="lg"
					/>
				</Headline>
				<div className="grid gap-2">
					<div className="flex items-baseline justify-between gap-3">
						<h4 className="title-section">Ranked probabilities</h4>
						<span className="text-xs tabular-nums text-quiet">
							{scores.length} classes
						</span>
					</div>
					<ProbabilityTable
						rows={scores}
						label="Ranked probabilities"
						maxHeight={392}
					/>
				</div>
				<Callout>
					Scores are model predictions. Experimental validation is a separate
					step.
				</Callout>
				<CollapsibleSection
					bare
					defaultOpen={false}
					title="Provenance"
					className="-mb-2 border-line border-t pt-2"
				>
					<PropertyList
						items={[
							{ label: "Model", value: result.model, mono: true },
							{
								label: "Model revision",
								value: result.model_revision,
								mono: true,
							},
							{ label: "Head", value: result.head, mono: true },
							{
								label: "Head revision",
								value: result.head_revision,
								mono: true,
							},
							{
								label: "Runtime revision",
								value: result.runtime_revision,
								mono: true,
							},
							{
								label: "Depth / seed",
								value: `${result.depth} / ${result.seed}`,
							},
							{ label: "Device", value: result.device, mono: true },
							// This head's card declares no precision, so only the precision used, when reported.
							...(typeof result.precision === "string" && result.precision
								? [{ label: "Backbone precision", value: result.precision }]
								: []),
							{
								label: "Input",
								value: `${result.sequence.length} nt · ${result.data_source}`,
							},
						]}
					/>
				</CollapsibleSection>
				{savedPath && (
					<output className="flex min-w-0 items-center gap-1.5 text-xs text-quiet">
						<Check aria-hidden className="size-3.5 shrink-0 text-success" />
						<span className="min-w-0 break-all">
							Saved to <code className="font-mono text-chalk">{savedPath}</code>
						</span>
					</output>
				)}
				{saveError && (
					<Callout tone="danger" title="Export failed">
						{saveError}
					</Callout>
				)}
			</div>
		</Section>
	);
}
