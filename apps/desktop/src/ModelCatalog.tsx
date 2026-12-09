import {
	ChevronLeft,
	ChevronRight,
	CircleCheck,
	Download,
	RotateCw,
	Search,
} from "lucide-react";
import { useState } from "react";
import {
	Badge,
	Button,
	Callout,
	CodeBlock,
	CollapsibleSection,
	DataTable,
	type DataTableColumn,
	EmptyState,
	Field,
	Input,
	Tooltip,
} from "./components";
import { commandWrap } from "./pages/predict/styles";
import { api, errorText, type Model } from "./science";

export type HeadCatalog = {
	ready: boolean;
	count: number;
	expected_count: number;
	source: string;
	revision: string;
	license: string;
	setup_command: string;
};
type Head = {
	model: string;
	task: string;
	path: string;
	seed: number;
	ready: boolean;
	revision: string;
	setup_command: string;
	/** The backbone precision the head card declares; null when none is declared or the card is not set up yet. */
	declared_precision?: string | null;
};

const PAGE = 10;

function ReadyBadge({ ready, missing }: { ready: boolean; missing: string }) {
	return ready ? (
		<Badge variant="success">
			<CircleCheck aria-hidden />
			Ready
		</Badge>
	) : (
		<Badge variant="warning">
			<Download aria-hidden />
			{missing}
		</Badge>
	);
}

function modelColumns(inUse: string): DataTableColumn<Model>[] {
	return [
		{
			key: "id",
			header: "Model",
			cell: (m) => (
				<span className="grid py-1.5">
					<span className="flex items-center gap-2">
						<span className="font-medium">{m.id}</span>
						{m.id === inUse && <Badge variant="brand">In use</Badge>}
					</span>
					<span className="font-mono text-xs text-quiet">
						{m.source} · {m.width}-d
					</span>
				</span>
			),
		},
		{
			key: "ready",
			header: "Status",
			cell: (m) => <ReadyBadge ready={m.ready} missing="Not cached" />,
		},
		{
			key: "revision",
			header: "Revision",
			mono: true,
			cell: (m) => m.revision,
		},
		{
			key: "cached",
			header: "Cached revisions",
			mono: true,
			cell: (m) =>
				m.cached_revisions?.length ? (
					m.cached_revisions.join(", ")
				) : (
					<span className="text-quiet">none</span>
				),
		},
		{ key: "license", header: "Licence", cell: (m) => m.license },
	];
}

const headColumns: DataTableColumn<Head>[] = [
	{
		key: "task",
		header: "Task",
		mono: true,
		cell: (h) => (
			<span className="block max-w-[40ch] truncate" title={h.path}>
				{h.task}
			</span>
		),
	},
	{
		key: "seed",
		header: "Seed",
		numeric: true,
		width: "72px",
		cell: (h) => h.seed,
	},
	{
		key: "ready",
		header: "Cache",
		width: "132px",
		cell: (h) => <ReadyBadge ready={h.ready} missing="Setup required" />,
	},
];
// Shown only when the runtime lists the card's precision (older runtimes do not).
const precisionColumn: DataTableColumn<Head> = {
	key: "precision",
	header: "Card precision",
	width: "128px",
	cell: (h) =>
		h.declared_precision ?? (
			<span className="text-quiet">{h.ready ? "none" : "—"}</span>
		),
};

function HeadSearch({ model }: { model: Model }) {
	const [query, setQuery] = useState("");
	const [page, setPage] = useState<{ total: number; heads: Head[] } | null>(
		null,
	);
	const [searched, setSearched] = useState("");
	const [offset, setOffset] = useState(0);
	const [selected, setSelected] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	async function search(start: number) {
		setError("");
		setBusy(true);
		try {
			const found = await api<{ total: number; heads: Head[] }>("heads", {
				query: {
					model: model.id,
					...(query.trim() ? { task: query.trim() } : {}),
					offset: start,
					limit: PAGE,
				},
			});
			setOffset(start);
			setPage(found);
			setSearched(query.trim());
			setSelected(null);
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}
	const head = page?.heads.find((h) => h.path === selected);
	return (
		<div className="grid grid-cols-[minmax(0,1fr)] gap-3">
			<form
				className="flex items-end gap-2"
				onSubmit={(e) => {
					e.preventDefault();
					void search(0);
				}}
			>
				<Field label="Catalog task filter" className="flex-1">
					<Input
						mono
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder="e.g. function/ncrna_class"
					/>
				</Field>
				<Button type="submit" loading={busy}>
					<Search />
					Search head catalog
				</Button>
			</form>
			{error && <Callout tone="danger">{error}</Callout>}
			{page ? (
				<div className="overflow-hidden rounded-lg border border-line">
					<DataTable
						aria-label="Released heads"
						columns={
							page.heads.some((h) => "declared_precision" in h)
								? [...headColumns, precisionColumn]
								: headColumns
						}
						rows={page.heads}
						rowKey={(h) => h.path}
						selectedKey={selected}
						onRowClick={(h) =>
							setSelected((s) => (s === h.path ? null : h.path))
						}
						density="compact"
						empty={
							<EmptyState
								size="inline"
								title={
									searched
										? `No heads match “${searched}”`
										: "No heads for this model"
								}
								description="Try part of a task name, such as ncrna_class."
							/>
						}
						footer={
							page.total > 0 && (
								<>
									<span className="tabular-nums">
										{(offset + 1).toLocaleString("en-US")}–
										{(offset + page.heads.length).toLocaleString("en-US")} of{" "}
										{page.total.toLocaleString("en-US")} heads
										{searched && (
											<>
												{" "}
												matching{" "}
												<span className="font-mono text-chalk">{searched}</span>
											</>
										)}
									</span>
									<span className="flex items-center gap-1">
										<Button
											size="sm"
											variant="ghost"
											aria-label="Previous heads"
											disabled={!offset || busy}
											onClick={() => search(Math.max(0, offset - PAGE))}
										>
											<ChevronLeft />
											Previous
										</Button>
										<Button
											size="sm"
											variant="ghost"
											aria-label="Next heads"
											disabled={offset + PAGE >= page.total || busy}
											onClick={() => search(offset + PAGE)}
										>
											Next
											<ChevronRight />
										</Button>
									</span>
								</>
							)
						}
					/>
				</div>
			) : (
				<p className="text-xs text-quiet">
					Search by task, or leave the filter empty to list every released head.
					Choose a head to see its path and setup command.
				</p>
			)}
			{head && (
				<div className="grid gap-3">
					<CodeBlock label={`Path · seed ${head.seed}`} code={head.path} />
					{head.setup_command && (
						<CodeBlock
							label="Set up this head"
							code={head.setup_command}
							className={commandWrap}
						/>
					)}
				</div>
			)}
		</div>
	);
}

/**
 * The foundation models with their cache state and commands, and the searchable catalog of released heads (about
 * 1,300; searched and paged by the runtime, ten at a time).
 */
export function ModelCatalog({
	models,
	model,
	catalog,
	onRefresh,
}: {
	models: Model[];
	/** The model in use on the page: its commands are shown. */
	model: Model;
	catalog: HeadCatalog | null;
	onRefresh: () => void;
}) {
	const commands = [
		["Download", model.download_command],
		["Update", model.update_command],
		["Remove cached model", model.remove_command],
	].filter((c): c is [string, string] => !!c[1]);
	return (
		<CollapsibleSection
			title="Model resources and head catalog"
			description={
				<>
					{models.length} foundation {models.length === 1 ? "model" : "models"}
					{catalog &&
						` · ${catalog.count.toLocaleString("en-US")} of ${catalog.expected_count.toLocaleString("en-US")} released heads catalogued`}
				</>
			}
			defaultOpen={false}
			actions={
				<Tooltip content="Check the model cache and the head catalog again">
					<Button
						size="sm"
						variant="ghost"
						aria-label="Refresh available resources"
						onClick={onRefresh}
					>
						<RotateCw />
						Refresh
					</Button>
				</Tooltip>
			}
		>
			<div className="@container/catalog grid grid-cols-[minmax(0,1fr)] gap-5">
				<div className="-mx-4 min-w-0 border-line border-y">
					<DataTable
						aria-label="Foundation models"
						columns={modelColumns(model.id)}
						rows={models}
						rowKey={(m) => m.id}
						density="compact"
					/>
				</div>
				{commands.length > 0 && (
					<div className="grid gap-2">
						<h4 className="title-section">Commands for {model.id}</h4>
						<div className="grid gap-3 @2xl/catalog:grid-cols-2">
							{commands.map(([label, code]) => (
								<CodeBlock
									key={label}
									label={label}
									code={code}
									className={commandWrap}
								/>
							))}
						</div>
					</div>
				)}
				{catalog && (
					<div className="grid gap-3 border-t border-line pt-4">
						<div className="flex flex-wrap items-start justify-between gap-3">
							<div className="min-w-0">
								<h4 className="title-section">Head catalog</h4>
								<p className="mt-0.5 text-xs text-quiet">
									{catalog.count.toLocaleString("en-US")} of{" "}
									{catalog.expected_count.toLocaleString("en-US")} released
									heads catalogued · {catalog.license}
									{catalog.revision && (
										<>
											{" "}
											· <span className="font-mono">{catalog.revision}</span>
										</>
									)}
								</p>
							</div>
							<ReadyBadge ready={catalog.ready} missing="Setup required" />
						</div>
						{catalog.ready ? (
							<HeadSearch key={model.id} model={model} />
						) : (
							<CodeBlock
								label="Download the head catalog · run in your terminal"
								code={catalog.setup_command}
								className={commandWrap}
							/>
						)}
					</div>
				)}
			</div>
		</CollapsibleSection>
	);
}
