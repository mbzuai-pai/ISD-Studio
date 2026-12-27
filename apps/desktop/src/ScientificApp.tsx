import { invoke, isTauri } from "@tauri-apps/api/core";
import { Monitor, RotateCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { CommandPalette } from "./app/CommandPalette";
import { NewProjectDialog } from "./app/NewProjectDialog";
import { jobPage, slug } from "./app/nav";
import { openNotices } from "./app/notices";
import { PageErrorBoundary } from "./app/PageErrorBoundary";
import { type RuntimeState, Sidebar } from "./app/Sidebar";
import { TopBar } from "./app/TopBar";
import { useMediaQuery } from "./app/useMediaQuery";
import { BatchPredict } from "./BatchPredict";
import {
	Button,
	Callout,
	EmptyState,
	Section,
	Skeleton,
	Toaster,
	TooltipProvider,
	toast,
} from "./components";
import { isPageShortcut } from "./lib/shortcuts";
import type { HeadCatalog } from "./ModelCatalog";
import { ProbeTraining } from "./ProbeTraining";
import { Atlas } from "./pages/atlas/Atlas";
import { Compare } from "./pages/compare/Compare";
import { Jobs } from "./pages/Jobs";
import { Projects } from "./pages/Projects";
import { SingleSequence } from "./SingleSequence";
import {
	api,
	type Dataset,
	type Detail,
	type Device,
	errorText,
	type Job,
	type Model,
	type PageName,
	type Params,
	type Project,
	pages,
	type Row,
	readRecords,
	running,
} from "./science";

function pageFromHash(): PageName {
	return (
		pages.find((p) => slug(p) === location.hash.slice(1)) ?? "Single sequence"
	);
}

function readSidebarPreference() {
	try {
		return localStorage.getItem("isd-sidebar") === "collapsed";
	} catch {
		return false;
	}
}

/** Shown while the shell connects to the local runtime. */
function ConnectingPage() {
	return (
		<div className="grid gap-6" aria-busy="true">
			<p role="status" className="sr-only">
				Connecting to local runtime…
			</p>
			<div className="grid gap-2">
				<Skeleton className="h-3 w-20" />
				<Skeleton className="h-7 w-56" />
				<Skeleton className="h-4 w-96 max-w-full" />
			</div>
			<div className="grid gap-4 @[62rem]/main:grid-cols-[360px_minmax(0,1fr)]">
				<Skeleton className="h-72 rounded-xl" />
				<Skeleton className="h-72 rounded-xl" />
			</div>
		</div>
	);
}

export function ScientificApp() {
	const [page, setPage] = useState<PageName>(pageFromHash);
	const [engaged, setEngaged] = useState(() => ({
		open: pageFromHash() !== "Single sequence",
	}));
	const [connected, setConnected] = useState(false);
	const [connectError, setConnectError] = useState("");
	const [singleRuntime, setSingleRuntime] = useState<RuntimeState>("idle");
	const [providerReady, setProviderReady] = useState<boolean | null>(null);
	const [error, setError] = useState("");
	const [projectList, setProjectList] = useState<Project[]>([]);
	// Whether the project list has arrived, so that "no projects yet" is never confused with "not loaded yet".
	const [projectsState, setProjectsState] = useState<
		"loading" | "ready" | "failed"
	>("loading");
	const [scope, setScope] = useState<{ id: number | null }>(() => ({
		id: Number(localStorage.getItem("isd-project")) || null,
	}));
	const projectId = scope.id;
	const [detail, setDetail] = useState<Detail | null>(null);
	const [datasetId, setDatasetId] = useState<number | null>(null);
	const [rows, setRows] = useState<Row[]>([]);
	const [rowsFailed, setRowsFailed] = useState(false);
	const [models, setModels] = useState<Model[]>([]);
	const [catalog, setCatalog] = useState<HeadCatalog | null>(null);
	const [devices, setDevices] = useState<Device[]>([]);
	const [jobs, setJobs] = useState<Job[]>([]);
	const [currentIds, setCurrentIds] = useState<
		Partial<Record<PageName, number>>
	>({});
	const [presetHead, setPresetHead] = useState<number | null>(null);
	const [singleSequence, setSingleSequence] = useState("");
	const [atlasSequence, setAtlasSequence] = useState("");
	const [atlasQuery, setAtlasQuery] = useState("");
	const [commands, setCommands] = useState(false);
	const [newProject, setNewProject] = useState(false);
	const narrow = useMediaQuery("(max-width: 1099px)");
	const [collapsedPreference, setCollapsedPreference] = useState(
		readSidebarPreference,
	);
	const [railOpen, setRailOpen] = useState(false);
	const collapsed = narrow ? !railOpen : collapsedPreference;
	const currentProject = useRef(projectId);
	currentProject.current = projectId;
	const dataset = detail?.datasets.find((d) => d.id === datasetId) ?? null;
	const activeProject =
		projectList.find((p) => p.id === projectId) ??
		(detail ? { id: detail.id, name: detail.name } : null);
	const native = isTauri();
	const shown = useRef(page);
	const go = useCallback((p: PageName) => {
		shown.current = p;
		setCommands(false);
		setRailOpen(false);
		if (p !== "Single sequence")
			setEngaged((s) => (s.open ? s : { open: true }));
		setPage(p);
		location.hash = slug(p);
	}, []);
	const engage = useCallback(
		() => setEngaged((s) => (s.open ? s : { open: true })),
		[],
	);
	useEffect(() => {
		const handle = () => {
			// The browser tells of the hash that `go` wrote only later: what was opened since then stays open.
			const to = pageFromHash();
			if (to !== shown.current) go(to);
		};
		window.addEventListener("hashchange", handle);
		return () => window.removeEventListener("hashchange", handle);
	}, [go]);
	useEffect(() => {
		function shortcut(e: KeyboardEvent) {
			if (e.key === "Escape") {
				setCommands(false);
				return;
			}
			if (!e.metaKey && !e.ctrlKey) return;
			if (page !== "Single sequence") {
				const target = { Enter: "run", ".": "cancel", e: "export" }[
					e.key === "Enter" ? e.key : e.key.toLowerCase()
				];
				if (target) {
					// Run, cancel and export act on the page: never while a dialog, popover or the palette is open,
					// and never from focus in the sidebar or top bar. Focus on the page body still counts.
					if (!isPageShortcut(e)) return;
					const button = document.querySelector<HTMLButtonElement>(
						`main [data-shortcut="${target}"]`,
					);
					if (button) {
						e.preventDefault();
						button.click();
					}
					return;
				}
			}
			if (/^[1-7]$/.test(e.key)) {
				e.preventDefault();
				go(pages[Number(e.key) - 1]);
			}
			if (e.key.toLowerCase() === "k") {
				e.preventDefault();
				setCommands((x) => !x);
			}
			if (e.key.toLowerCase() === "o") {
				e.preventDefault();
				go("Projects");
			}
		}
		window.addEventListener("keydown", shortcut);
		return () => window.removeEventListener("keydown", shortcut);
	}, [go, page]);
	useEffect(() => {
		let active = true;
		if (!engaged.open || !isTauri()) return;
		setConnected(false);
		setConnectError("");
		setError("");
		invoke("connect_runtime")
			.then(() => {
				if (active) setConnected(true);
			})
			.catch((e) => {
				if (active) {
					setConnectError(errorText(e));
					setError(errorText(e));
				}
			});
		return () => {
			active = false;
		};
	}, [engaged]);
	const refreshModels = useCallback(async () => {
		try {
			const r = await api<{ models: Model[]; catalog?: HeadCatalog }>("models");
			setModels(r.models);
			setCatalog(r.catalog ?? null);
		} catch (e) {
			setError(errorText(e));
		}
	}, []);
	useEffect(() => {
		let active = true;
		setProjectsState("loading");
		if (!connected) return;
		api<Project[]>("projects")
			.then((items) => {
				if (active) {
					setProjectList(items);
					setProjectsState("ready");
					setScope((current) =>
						items.some((p) => p.id === current.id)
							? current
							: { id: items[0]?.id ?? null },
					);
				}
			})
			.catch((e) => {
				if (active) {
					setError(errorText(e));
					setProjectsState("failed");
				}
			});
		void refreshModels();
		api<{ devices: Device[] }>("devices")
			.then((r) => {
				if (active) setDevices(r.devices);
			})
			.catch((e) => {
				if (active) setError(errorText(e));
			});
		return () => {
			active = false;
		};
	}, [connected, refreshModels]);
	useEffect(() => {
		let active = true;
		const projectId = scope.id;
		if (!connected || projectId === null) {
			setDetail(null);
			setDatasetId(null);
			return;
		}
		localStorage.setItem("isd-project", String(projectId));
		api<Detail>("project", { projectId })
			.then((p) => {
				if (active) {
					setDetail(p);
					const retained = Number(
						localStorage.getItem(`isd-dataset-${projectId}`),
					);
					setDatasetId(
						p.datasets.find((d) => d.id === retained)?.id ??
							p.datasets[0]?.id ??
							null,
					);
				}
			})
			.catch((e) => {
				if (active) {
					setError(errorText(e));
					setDetail(null);
				}
			});
		return () => {
			active = false;
		};
	}, [connected, scope]);
	useEffect(() => {
		let active = true;
		setRows([]);
		setRowsFailed(false);
		if (!detail || !dataset) return;
		readRecords(detail, dataset, () => active)
			.then((records) => {
				if (active) setRows(records);
			})
			.catch((e) => {
				if (active) {
					setError(errorText(e));
					setRowsFailed(true);
				}
			});
		return () => {
			active = false;
		};
	}, [detail, dataset]);
	useEffect(() => {
		let active = true;
		setJobs([]);
		setCurrentIds({});
		if (!connected) return;
		api<Job[]>("jobs", {
			query: projectId === null ? {} : { project_id: projectId },
		})
			.then((r) => {
				if (active)
					setJobs((current) =>
						[
							...new Map([...r, ...current].map((j) => [j.id, j])).values(),
						].sort((a, b) => b.id - a.id),
					);
			})
			.catch((e) => {
				if (active) setError(errorText(e));
			});
		return () => {
			active = false;
		};
	}, [connected, projectId]);
	const updateJob = useCallback((job: Job) => {
		if (
			currentProject.current !== null &&
			currentProject.current !== job.project_id
		)
			return;
		setJobs((old) => {
			const previous = old.find((j) => j.id === job.id);
			if (previous && !running(previous) && running(job)) return old;
			return [job, ...old.filter((j) => j.id !== job.id)].sort(
				(a, b) => b.id - a.id,
			);
		});
		// A finished training or comparison registers an experiment: reload the project to list it.
		if (
			(job.operation === "models.train_probe" ||
				job.operation === "bench.compare") &&
			job.status === "succeeded"
		)
			setScope((previous) => ({ ...previous }));
	}, []);
	useEffect(() => {
		const activeJobs = jobs.filter(running);
		if (!activeJobs.length) return;
		let active = true;
		const tick = setTimeout(async () => {
			try {
				const changes = await Promise.all(
					activeJobs.map((j) => api<Job>("job", { jobId: j.id })),
				);
				if (active) changes.forEach(updateJob);
			} catch (e) {
				if (active) {
					setError(errorText(e));
					setJobs((prev) => [...prev]);
				}
			}
		}, 650);
		return () => {
			active = false;
			clearTimeout(tick);
		};
	}, [jobs, updateJob]);
	async function submit(operation: string, parameters: Params, device: string) {
		const job = await api<Job>("submit", {
			body: { project_id: projectId, operation, parameters, device },
		});
		updateJob(job);
		setCurrentIds((ids) => ({ ...ids, [jobPage(operation)]: job.id }));
	}
	function openProject(p: Project) {
		setProjectList((old) => [...old.filter((x) => x.id !== p.id), p]);
		setDetail(null);
		setScope({ id: p.id });
		setScope((previous) => ({ ...previous }));
		setPresetHead(null);
	}
	function switchProject(p: Project) {
		if (p.id === projectId) return;
		setDetail(null);
		setScope({ id: p.id });
		setPresetHead(null);
	}
	async function createProject(name: string) {
		const p = await api<Project>("new_project", { body: { name } });
		openProject(p);
		toast.success(`Created ${p.name}`);
	}
	function chooseDataset(d: Dataset) {
		if (projectId !== null)
			localStorage.setItem(`isd-dataset-${projectId}`, String(d.id));
		setDatasetId(d.id);
		if (!detail?.datasets.some((x) => x.id === d.id))
			setScope((previous) => ({ ...previous }));
	}
	function openAtlas(s: string) {
		setAtlasSequence(s);
		setAtlasQuery("");
		go("Atlas");
	}
	function retry() {
		setError("");
		setConnectError("");
		setEngaged({ open: true });
		setScope((previous) => ({ ...previous }));
	}
	function toggleSidebar() {
		if (narrow) {
			setRailOpen((v) => !v);
			return;
		}
		setCollapsedPreference((v) => {
			try {
				localStorage.setItem("isd-sidebar", v ? "expanded" : "collapsed");
			} catch {
				// The preference is a convenience; ignore storage that is unavailable.
			}
			return !v;
		});
	}
	const latest = (p: PageName) =>
		jobs.find((j) => j.id === currentIds[p]) ??
		jobs.find((j) => jobPage(j.operation) === p) ??
		null;
	const runProps = {
		project: detail,
		dataset,
		rows,
		models,
		devices,
		submit,
		onUpdate: updateJob,
	};
	const runningCount = jobs.filter(running).length;
	const runtime: RuntimeState = !native
		? "browser"
		: engaged.open
			? connectError
				? "error"
				: connected
					? "connected"
					: "connecting"
			: singleRuntime;
	let content: React.ReactNode;
	if (page === "Single sequence")
		content = (
			<SingleSequence
				initialSequence={singleSequence}
				onSequence={setSingleSequence}
				onRuntime={setSingleRuntime}
				onProvider={setProviderReady}
			/>
		);
	else if (!native)
		content = (
			<Section className="mx-auto mt-10 max-w-xl">
				<EmptyState
					icon={<Monitor />}
					title="Open the desktop app to use local projects."
					description="Projects, datasets and runs live in the local runtime, which starts with ISD Studio on your computer."
				/>
				<p role="status" className="sr-only">
					Open the desktop app to use local projects.
				</p>
			</Section>
		);
	else if (!connected) content = connectError ? null : <ConnectingPage />;
	else if (page === "Projects")
		content = (
			<Projects
				projects={projectList}
				projectsState={projectsState}
				detail={detail}
				dataset={dataset}
				rows={rows}
				jobs={jobs}
				loading={projectId !== null && detail === null}
				onOpen={switchProject}
				onCreate={createProject}
				onNewProject={() => setNewProject(true)}
				onImport={chooseDataset}
				onNavigate={go}
			/>
		);
	else if (page === "Compare")
		content = (
			<Compare
				project={detail}
				jobs={jobs}
				job={latest("Compare")}
				submit={submit}
				onUpdate={updateJob}
				onNavigate={go}
			/>
		);
	else if (page === "Jobs")
		content = (
			<Jobs
				jobs={jobs}
				projectName={activeProject?.name ?? null}
				onUpdate={updateJob}
				onNavigate={go}
				onOpen={(j) => {
					const dst = jobPage(j.operation);
					setCurrentIds((ids) => ({ ...ids, [dst]: j.id }));
					go(dst);
				}}
			/>
		);
	else if (page === "Predict")
		content = (
			<BatchPredict
				{...runProps}
				job={latest("Predict")}
				presetHead={presetHead}
				catalog={catalog}
				onRefresh={refreshModels}
				onAtlas={openAtlas}
				recordsFailed={rowsFailed}
			/>
		);
	else if (page === "Train")
		content = (
			<ProbeTraining
				{...runProps}
				job={latest("Train")}
				onReuse={(id) => {
					setPresetHead(id);
					go("Predict");
				}}
			/>
		);
	else if (page === "Atlas")
		content = (
			<Atlas
				initialSequence={atlasSequence || singleSequence}
				initialQuery={atlasQuery}
				rows={rows}
				devices={devices}
				job={latest("Atlas")}
				submit={submit}
				onUpdate={updateJob}
			/>
		);
	return (
		<TooltipProvider delayDuration={350} skipDelayDuration={150}>
			<div
				className="flex min-h-screen bg-background text-foreground"
				data-project="riboloop"
			>
				<Sidebar
					page={page}
					onNavigate={go}
					runningCount={runningCount}
					collapsed={collapsed}
					projects={projectList}
					project={activeProject}
					connected={connected}
					onOpenProjects={engage}
					onSelectProject={switchProject}
					onNewProject={() => {
						engage();
						setNewProject(true);
					}}
					runtime={runtime}
					runtimeMessage={connectError || undefined}
					onRetry={retry}
					providerReady={providerReady}
					onNotices={openNotices}
				/>
				{narrow && railOpen && (
					<button
						type="button"
						aria-label="Close sidebar"
						className="fixed inset-0 z-30 bg-black/40"
						onClick={() => setRailOpen(false)}
					/>
				)}
				<div className="@container/main flex min-w-0 flex-1 flex-col">
					<TopBar
						page={page}
						project={activeProject}
						datasets={detail?.datasets ?? []}
						dataset={dataset}
						onDataset={chooseDataset}
						onSearch={() => setCommands(true)}
						collapsed={collapsed}
						onToggleSidebar={toggleSidebar}
					/>
					<main className="mx-auto w-full max-w-[1480px] flex-1 px-6 pb-16 pt-7 @[80rem]/main:px-10">
						{error && page !== "Single sequence" && (
							<Callout
								tone="danger"
								className="mb-6"
								action={
									<Button size="sm" variant="ghost" onClick={retry}>
										<RotateCw />
										Retry
									</Button>
								}
							>
								{error}
							</Callout>
						)}
						<PageErrorBoundary
							resetKey={`${page}:${projectId}:${datasetId}`}
							leaveLabel={page === "Projects" ? "Go to Jobs" : "Go to Projects"}
							onLeave={() => go(page === "Projects" ? "Jobs" : "Projects")}
						>
							{content}
						</PageErrorBoundary>
					</main>
				</div>
				<CommandPalette
					open={commands}
					onOpenChange={setCommands}
					rows={rows}
					projects={projectList}
					activeProjectId={projectId}
					onPage={go}
					onRecord={(r) => openAtlas(r.sequence)}
					onAtlasSearch={(q) => {
						setAtlasQuery(q);
						go("Atlas");
					}}
					onProject={(p) => {
						setCommands(false);
						switchProject(p);
					}}
					onNotices={() => {
						setCommands(false);
						openNotices();
					}}
				/>
				<NewProjectDialog
					open={newProject}
					onOpenChange={setNewProject}
					onCreate={async (name) => {
						await createProject(name);
						go("Projects");
					}}
				/>
				<Toaster />
			</div>
		</TooltipProvider>
	);
}
