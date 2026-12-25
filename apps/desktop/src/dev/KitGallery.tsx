// Development-only gallery of the component kit: `npm run dev`, then open /?kit. Not in the production bundle.
import { Cpu, Database, Plus, Sparkles } from "lucide-react";
import { useState } from "react";
import {
	Badge,
	Button,
	Callout,
	Checkbox,
	CodeBlock,
	CollapsibleSection,
	Combobox,
	DataTable,
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
	EmptyState,
	Field,
	FileDrop,
	InkPicture,
	Input,
	Kbd,
	Lockup,
	Metric,
	MetricGroup,
	NativeSelect,
	PageHeader,
	Popover,
	PopoverContent,
	PopoverTrigger,
	Progress,
	RingsMark,
	RunStatus,
	Section,
	SegmentedControl,
	Skeleton,
	StatusPill,
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
	Textarea,
	Toaster,
	Tooltip,
	TooltipProvider,
	toast,
	Workbench,
} from "@/components";
import {
	readThemePreference,
	setThemePreference,
	type ThemePreference,
} from "@/design-system/theme";
import type { Job } from "@/science";

const features = [
	["23", "Hairpin"],
	["117", "Internal loop"],
	["305", "GNRA tetraloop"],
	["811", "Pseudoknot"],
	["1290", "Kink-turn"],
	["1402", "T-loop"],
].map(([value, name]) => ({
	value,
	label: `#${value} · ${name}`,
	detail: "SAE feature",
	keywords: [name],
}));

const rows = [
	{ id: "trna-0537", length: 76, target: "tRNA", score: 0.912 },
	{ id: "rrn5-0420", length: 115, target: "5S rRNA", score: 0.804 },
	{ id: "snord-0429", length: 86, target: "snoRNA", score: 0.655 },
	{ id: "mir-0131", length: 69, target: "miRNA precursor", score: 0.598 },
];

const job = (
	status: Job["status"],
	progress: number,
	extra: Partial<Job> = {},
): Job => ({
	id: 12,
	project_id: 1,
	operation: "models.predict",
	device: "cuda:0",
	status,
	progress,
	message: status === "running" ? "Embedding records · 22 / 36" : "",
	result: null,
	error: null,
	parameters: {},
	...extra,
});

function Group({
	title,
	children,
}: {
	title: string;
	children: React.ReactNode;
}) {
	return (
		<section className="grid gap-4">
			<h3 className="eyebrow">{title}</h3>
			{children}
		</section>
	);
}

export function KitGallery() {
	const [feature, setFeature] = useState<string | null>("23");
	const [segment, setSegment] = useState<"all" | "running" | "failed">("all");
	const [selected, setSelected] = useState("rrn5-0420");
	const [file, setFile] = useState<File | null>(null);
	const [checked, setChecked] = useState(true);
	const [theme, setTheme] = useState<ThemePreference>(readThemePreference());
	return (
		<TooltipProvider delayDuration={200}>
			<div
				className="mx-auto grid max-w-[1180px] gap-12 px-8 py-10"
				data-project="riboloop"
			>
				<PageHeader
					eyebrow="Development"
					title="Component kit"
					description="Every component of src/components in its states. See src/components/README.md for props and when to use each."
					actions={
						<>
							<SegmentedControl
								aria-label="Theme"
								value={theme}
								onValueChange={(v) => {
									setTheme(v);
									setThemePreference(v);
								}}
								items={[
									{ value: "system", label: "System" },
									{ value: "dark", label: "Dark" },
									{ value: "light", label: "Light" },
								]}
							/>
							<Lockup size={18} />
						</>
					}
				/>
				<Group title="Brand">
					<div className="flex items-end gap-8">
						<RingsMark size={16} />
						<RingsMark size={24} />
						<RingsMark size={40} />
						<Lockup />
						<InkPicture width={120} />
					</div>
				</Group>
				<Group title="Buttons">
					<div className="flex flex-wrap items-center gap-3">
						<Button variant="primary">Run prediction</Button>
						<Button>Secondary</Button>
						<Button variant="ghost">Ghost</Button>
						<Button variant="danger">Stop job</Button>
						<Button variant="link">Open in Atlas</Button>
						<Button variant="primary" loading>
							Running…
						</Button>
						<Button variant="primary" disabled>
							Disabled
						</Button>
						<Button size="sm">
							<Plus />
							Small
						</Button>
						<Button size="lg">Large</Button>
						<Tooltip content="Add a dataset" shortcut={<Kbd mod>O</Kbd>}>
							<Button size="icon" variant="ghost" aria-label="Add">
								<Plus />
							</Button>
						</Tooltip>
					</div>
				</Group>
				<Group title="Fields">
					<div className="grid grid-cols-3 gap-6">
						<Field
							label="Predictor name"
							hint="Shown in Predict and in exports."
						>
							<Input defaultValue="Linear probe" />
						</Field>
						<Field label="Device">
							<NativeSelect defaultValue="cuda:0">
								<option value="auto">Automatic</option>
								<option value="cpu">CPU</option>
								<option value="cuda:0">NVIDIA RTX A5000</option>
							</NativeSelect>
						</Field>
						<Field label="Feature" aside={`${features.length} matching`}>
							<Combobox
								options={features}
								value={feature}
								onValueChange={setFeature}
								searchPlaceholder="Search features…"
							/>
						</Field>
						<Field
							label="RNA sequence"
							error="Use A, C, G, or U only. Remove FASTA headers."
							className="col-span-2"
						>
							<Textarea
								mono
								defaultValue="GCGGAUUUAGCUCAGXUGGGAGAGCGCCAGACUGAAGAUCUGG"
								rows={2}
							/>
						</Field>
						<div className="grid content-start gap-3 pt-6">
							<Checkbox
								label="Selected record only"
								checked={checked}
								onCheckedChange={(v) => setChecked(!!v)}
							/>
							<Checkbox label="Show annotated pairs" />
							<Checkbox label="Disabled" disabled />
						</div>
						<Field label="Dataset file" className="col-span-3">
							<FileDrop
								accept=".fa,.fasta,.csv,.tsv"
								hint="FASTA, CSV or TSV"
								file={file}
								onFile={setFile}
							/>
						</Field>
					</div>
				</Group>
				<Group title="Navigation within a view">
					<div className="grid grid-cols-2 gap-6">
						<Tabs defaultValue="table">
							<TabsList>
								<TabsTrigger value="table">Table</TabsTrigger>
								<TabsTrigger value="tracks">Tracks</TabsTrigger>
								<TabsTrigger value="attention">Attention</TabsTrigger>
							</TabsList>
							<TabsContent value="table" className="text-sm text-quiet">
								Tabs switch between views of the same result.
							</TabsContent>
							<TabsContent value="tracks" className="text-sm text-quiet">
								Tracks view.
							</TabsContent>
							<TabsContent value="attention" className="text-sm text-quiet">
								Attention view.
							</TabsContent>
						</Tabs>
						<div className="grid content-start gap-3">
							<SegmentedControl
								aria-label="Filter"
								value={segment}
								onValueChange={setSegment}
								items={[
									{ value: "all", label: "All", count: 12 },
									{ value: "running", label: "Running", count: 1 },
									{ value: "failed", label: "Failed", count: 2 },
								]}
							/>
							<p className="text-sm text-quiet">
								Press <Kbd mod>K</Kbd> to search, <Kbd mod>↵</Kbd> to run,{" "}
								<Kbd mod>.</Kbd> to cancel.
							</p>
						</div>
					</div>
				</Group>
				<Group title="Status">
					<div className="flex flex-wrap items-center gap-3">
						{(
							["queued", "running", "succeeded", "failed", "cancelled"] as const
						).map((s) => (
							<StatusPill key={s} status={s} />
						))}
						{(["running", "succeeded", "failed"] as const).map((s) => (
							<StatusPill key={s} status={s} variant="plain" />
						))}
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<Badge>train</Badge>
						<Badge variant="outline">CC-BY-NC-4.0</Badge>
						<Badge variant="brand">In use</Badge>
						<Badge variant="success">Ready</Badge>
						<Badge variant="warning">Setup required</Badge>
						<Badge variant="danger">Incompatible</Badge>
						<Badge mono>sha256:9c41e07b</Badge>
					</div>
					<div className="grid grid-cols-2 gap-3">
						<Callout
							tone="danger"
							action={
								<Button size="sm" variant="ghost">
									Retry
								</Button>
							}
						>
							Could not reach the local runtime.
						</Callout>
						<Callout tone="warning" title="Evidence is not fully cached">
							Resume setup to fetch the remaining reports.
						</Callout>
						<Callout tone="success">
							Imported rfam-pilot.csv · 36 records.
						</Callout>
						<Callout>
							Scores are model predictions. Experimental validation is a
							separate step.
						</Callout>
					</div>
					<div className="grid max-w-md gap-3">
						<Progress value={0.25} aria-label="25%" />
						<Progress value={0.7} size="md" aria-label="70%" />
						<Progress value={null} aria-label="Indeterminate" />
					</div>
					<div className="grid gap-3">
						<RunStatus job={job("queued", 0)} onUpdate={() => {}} />
						<RunStatus job={job("running", 0.62)} onUpdate={() => {}} />
						<RunStatus
							job={job("succeeded", 1, { message: "Predicted 36 records" })}
							onUpdate={() => {}}
						/>
						<RunStatus
							job={job("failed", 0.35, {
								message: "Training stopped at epoch 7 of 20",
								error:
									"CUDA out of memory: tried to allocate 2.1 GiB on cuda:0. Lower the batch size or run on CPU.",
							})}
							onUpdate={() => {}}
						/>
					</div>
				</Group>
				<Group title="Data">
					<div className="grid grid-cols-[minmax(0,1fr)_320px] gap-6">
						<Section
							title="Prediction results"
							description="4 records · rna_classification"
							flush
						>
							<DataTable
								aria-label="Example records"
								className="border-t border-line"
								columns={[
									{
										key: "id",
										header: "Record",
										mono: true,
										cell: (r) => r.id,
									},
									{
										key: "length",
										header: "Length",
										numeric: true,
										cell: (r) => `${r.length} nt`,
									},
									{ key: "target", header: "Top class", cell: (r) => r.target },
									{
										key: "score",
										header: "Probability",
										numeric: true,
										cell: (r) => r.score.toFixed(3),
									},
								]}
								rows={rows}
								rowKey={(r) => r.id}
								selectedKey={selected}
								onRowClick={(r) => setSelected(r.id)}
								rowAction={() => (
									<Button size="sm" variant="ghost">
										Open in Atlas
									</Button>
								)}
								footer={<span>4 of 36 records</span>}
							/>
						</Section>
						<div className="grid content-start gap-4">
							<Section>
								<MetricGroup>
									<Metric
										label="Accuracy"
										value="0.844"
										exact={0.84375}
										baseline={{ label: "majority", value: 0.2, current: 0.844 }}
									/>
									<Metric label="Macro F1" value="0.812" />
									<Metric label="Length" value="60–118" unit="nt" />
								</MetricGroup>
							</Section>
							<CodeBlock
								label="Run in your terminal"
								code="uv run isd-runtime --install-riboloop --revision 7f3c2a1"
							/>
						</div>
					</div>
				</Group>
				<Group title="Surfaces">
					<div className="grid grid-cols-3 gap-6">
						<Section
							title="Section"
							description="A panel: ink-2, hairline, 14px."
							actions={<Badge>meta</Badge>}
						>
							<p className="text-sm text-quiet">
								Body text sits 16px from the edge.
							</p>
						</Section>
						<CollapsibleSection
							title="Training parameters"
							description="Epochs, learning rate, hidden size"
						>
							<div className="grid gap-3">
								<Field label="Epochs">
									<Input defaultValue="20" />
								</Field>
							</div>
						</CollapsibleSection>
						<Section>
							<div className="grid gap-2">
								<Skeleton className="h-4 w-32" />
								<Skeleton className="h-8" />
								<Skeleton className="h-8" />
							</div>
						</Section>
						<Section className="col-span-2">
							<EmptyState
								icon={<Database />}
								title="No datasets yet"
								description="Import a FASTA, CSV or TSV file to preview its records here."
								action={<Button variant="primary">Import dataset</Button>}
							/>
						</Section>
						<div className="flex flex-wrap content-start gap-3">
							<Dialog>
								<DialogTrigger asChild>
									<Button>Open dialog</Button>
								</DialogTrigger>
								<DialogContent>
									<DialogHeader>
										<DialogTitle>Stop job #12?</DialogTitle>
										<DialogDescription>
											Batch prediction will stop where it is.
										</DialogDescription>
									</DialogHeader>
									<DialogFooter>
										<DialogClose asChild>
											<Button variant="ghost">Keep running</Button>
										</DialogClose>
										{/* Its tooltip lies on the button beside it: a press there is that button's, in a dialog too. */}
										<Tooltip content="Results so far are kept" side="left">
											<Button variant="danger">Stop job</Button>
										</Tooltip>
									</DialogFooter>
								</DialogContent>
							</Dialog>
							<Popover>
								<PopoverTrigger asChild>
									<Button>
										<Cpu />
										Popover
									</Button>
								</PopoverTrigger>
								<PopoverContent className="w-60 p-3 text-sm text-quiet">
									Floating surface for pickers and confirmations.
								</PopoverContent>
							</Popover>
							<Button
								onClick={() =>
									toast.success("Imported rfam-pilot.csv", {
										description: "36 records in ncRNA pilot",
									})
								}
							>
								<Sparkles />
								Toast
							</Button>
							<Button
								onClick={() =>
									toast.error("Could not stop job #12", {
										description: "The runtime did not answer.",
									})
								}
							>
								Error toast
							</Button>
						</div>
					</div>
				</Group>
				<Group title="Layout: Workbench">
					<Workbench
						configTitle="Prediction setup"
						configDescription="rfam-pilot.csv · 36 records"
						config={
							<>
								<Field label="Foundation model">
									<NativeSelect defaultValue="10M-Alpha">
										<option>10M-Alpha</option>
									</NativeSelect>
								</Field>
								<Field label="Workflow / head">
									<Combobox
										options={[
											{
												value: "cls",
												label: "RNA classification",
												group: "Workflows",
											},
											{
												value: "ss",
												label: "Secondary structure",
												group: "Workflows",
											},
											{
												value: "probe:17",
												label: "Linear probe · #17",
												group: "Trained in this project",
											},
										]}
										value="cls"
										onValueChange={() => {}}
									/>
								</Field>
								<CollapsibleSection bare defaultOpen={false} title="Advanced">
									<Field label="Head seed">
										<Input defaultValue="44" />
									</Field>
								</CollapsibleSection>
							</>
						}
						action={
							<Button variant="primary" data-shortcut="run">
								Run prediction
							</Button>
						}
						actionNote={
							<>
								<Kbd mod>↵</Kbd> runs on this computer
							</>
						}
					>
						<RunStatus job={job("running", 0.45)} onUpdate={() => {}} />
						<Section title="Prediction results">
							<EmptyState
								size="inline"
								title="Results appear here"
								description="Each record's class probabilities, ranked."
							/>
						</Section>
					</Workbench>
				</Group>
			</div>
			<Toaster />
		</TooltipProvider>
	);
}
