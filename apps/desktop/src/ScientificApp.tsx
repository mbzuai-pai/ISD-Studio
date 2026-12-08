import { invoke, isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Atlas } from "./Atlas";
import { BatchPredict } from "./BatchPredict";
import { JobView } from "./JobView";
import type { HeadCatalog } from "./ModelCatalog";
import { ProbeTraining } from "./ProbeTraining";
import { Projects } from "./Projects";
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

const navIcons: Record<PageName, string> = {
	Projects: "M3 6h7l3 3h8v10H3z",
	"Single sequence": "M4 8h16M4 12h12M4 16h16",
	Predict: "M4 18l5-5 4 2 7-10",
	Train: "M3 8l9-4 9 4-9 4zM6 10v6l6 3 6-3v-6",
	Atlas: "M10 17a7 7 0 1 1 0-14 7 7 0 0 1 0 14M15 15l6 6",
	Jobs: "M6 5h14v15H6zM3 9h6M3 14h6M11 10h6M11 15h6",
};
function pageFromHash(): PageName {
	return (
		pages.find(
			(p) => p.toLowerCase().replaceAll(" ", "-") === location.hash.slice(1),
		) ?? "Single sequence"
	);
}
function jobPage(operation: string): PageName {
	if (operation === "atlas.inspect") return "Atlas";
	if (operation === "models.train_probe") return "Train";
	if (["models.predict", "models.apply_probe"].includes(operation))
		return "Predict";
	return "Jobs";
}
export function ScientificApp() {
	const [page, setPage] = useState<PageName>(pageFromHash);
	const [engaged, setEngaged] = useState(() => ({
		open: pageFromHash() !== "Single sequence",
	}));
	const [connected, setConnected] = useState(false);
	const [error, setError] = useState("");
	const [projectList, setProjectList] = useState<Project[]>([]);
	const [scope, setScope] = useState<{ id: number | null }>(() => ({
		id: Number(localStorage.getItem("isd-project")) || null,
	}));
	const projectId = scope.id;
	const [detail, setDetail] = useState<Detail | null>(null);
	const [datasetId, setDatasetId] = useState<number | null>(null);
	const [rows, setRows] = useState<Row[]>([]);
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
	const [query, setQuery] = useState("");
	const currentProject = useRef(projectId);
	currentProject.current = projectId;
	const dataset = detail?.datasets.find((d) => d.id === datasetId) ?? null;
	const go = useCallback((p: PageName) => {
		setCommands(false);
		if (p !== "Single sequence")
			setEngaged((s) => (s.open ? s : { open: true }));
		setPage(p);
		location.hash = p.toLowerCase().replaceAll(" ", "-");
	}, []);
	useEffect(() => {
		const handle = () => go(pageFromHash());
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
			if (/^[1-6]$/.test(e.key)) {
				e.preventDefault();
				go(pages[Number(e.key) - 1]);
			}
			if (e.key.toLowerCase() === "k") {
				e.preventDefault();
				setQuery("");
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
		setError("");
		invoke("connect_runtime")
			.then(() => {
				if (active) setConnected(true);
			})
			.catch((e) => {
				if (active) setError(errorText(e));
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
		if (!connected) return;
		api<Project[]>("projects")
			.then((items) => {
				if (active) {
					setProjectList(items);
					setScope((current) =>
						items.some((p) => p.id === current.id)
							? current
							: { id: items[0]?.id ?? null },
					);
				}
			})
			.catch((e) => {
				if (active) setError(errorText(e));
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
		if (!detail || !dataset) return;
		readRecords(detail, dataset, () => active)
			.then((records) => {
				if (active) setRows(records);
			})
			.catch((e) => {
				if (active) setError(errorText(e));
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
		if (job.operation === "models.train_probe" && job.status === "succeeded")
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
	return (
		<div className="science-shell" data-project="riboloop">
			<nav className="science-nav" aria-label="Workspace navigation">
				<div className="rail-name">ISD</div>
				{pages.map((p, i) => (
					<button
						type="button"
						key={p}
						title={`${p} (⌘/Ctrl+${i + 1})`}
						aria-label={p}
						aria-current={p === page ? "page" : undefined}
						onClick={() => go(p)}
					>
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							aria-hidden="true"
						>
							<path d={navIcons[p]} />
						</svg>
						<span>
							{p}
							{p === "Jobs" && runningCount > 0 ? ` (${runningCount})` : ""}
						</span>
					</button>
				))}
			</nav>
			<div className="science-body">
				{page === "Single sequence" ? (
					<SingleSequence
						initialSequence={singleSequence}
						onSequence={setSingleSequence}
					/>
				) : (
					<>
						<header className="science-top">
							<h1>
								<b>ISD</b> Studio
							</h1>
							<label>
								Project
								<select
									aria-label="Active project"
									value={projectId ?? ""}
									onChange={(e) => {
										setDetail(null);
										setScope({ id: Number(e.target.value) });
										setPresetHead(null);
									}}
								>
									{!projectList.length && <option value="">No projects</option>}
									{projectList.map((p) => (
										<option key={p.id} value={p.id}>
											{p.name}
										</option>
									))}
								</select>
							</label>
							<label>
								Dataset
								<select
									aria-label="Active dataset"
									value={datasetId ?? ""}
									onChange={(e) => {
										const d = detail?.datasets.find(
											(d) => d.id === Number(e.target.value),
										);
										if (d) chooseDataset(d);
									}}
								>
									{!detail?.datasets.length && (
										<option value="">No datasets</option>
									)}
									{detail?.datasets.map((d) => (
										<option key={d.id} value={d.id}>
											{d.name}
										</option>
									))}
								</select>
							</label>
							<button
								type="button"
								className="secondary"
								onClick={() => {
									setQuery("");
									setCommands(true);
								}}
							>
								Search
							</button>
						</header>
						<main className="science-main">
							{(!isTauri() || !connected) && (
								<p role="status">
									{isTauri()
										? "Connecting to local runtime…"
										: "Open the desktop app to use local projects."}
								</p>
							)}
							{error && (
								<div role="alert" className="error">
									{error}{" "}
									<button
										type="button"
										onClick={() => {
											setError("");
											setEngaged({ open: true });
											setScope((previous) => ({ ...previous }));
										}}
									>
										Retry
									</button>
								</div>
							)}
							{connected && (
								<>
									{page === "Projects" && (
										<Projects
											detail={detail}
											dataset={dataset}
											rows={rows}
											onOpen={openProject}
											onImport={chooseDataset}
										/>
									)}
									{page === "Predict" && (
										<BatchPredict
											{...runProps}
											job={latest("Predict")}
											presetHead={presetHead}
											catalog={catalog}
											onRefresh={refreshModels}
											onAtlas={openAtlas}
										/>
									)}
									{page === "Train" && (
										<ProbeTraining
											{...runProps}
											job={latest("Train")}
											onReuse={(id) => {
												setPresetHead(id);
												go("Predict");
											}}
										/>
									)}
									{page === "Atlas" && (
										<Atlas
											initialSequence={atlasSequence || singleSequence}
											initialQuery={atlasQuery}
											rows={rows}
											devices={devices}
											job={latest("Atlas")}
											submit={submit}
											onUpdate={updateJob}
										/>
									)}
									{page === "Jobs" && (
										<div className="science-stack">
											<h2>Jobs · {runningCount} running</h2>
											{!jobs.length && (
												<p>No recorded jobs in this workspace.</p>
											)}
											{jobs.map((j) => (
												<section className="panel pad" key={j.id}>
													<h3>{j.operation}</h3>
													<JobView job={j} onUpdate={updateJob} />
													{jobPage(j.operation) !== "Jobs" && (
														<button
															type="button"
															className="text-button"
															onClick={() => {
																const dst = jobPage(j.operation);
																setCurrentIds((ids) => ({
																	...ids,
																	[dst]: j.id,
																}));
																go(dst);
															}}
														>
															Open in {jobPage(j.operation)}
														</button>
													)}
												</section>
											))}
										</div>
									)}
								</>
							)}
						</main>
					</>
				)}
			</div>
			{commands && (
				<dialog open className="command-dialog" aria-label="Search workspace">
					<div className="row">
						<label>
							Search pages, records or Atlas features
							<input value={query} onChange={(e) => setQuery(e.target.value)} />
						</label>
						<button type="button" onClick={() => setCommands(false)}>
							Close
						</button>
					</div>
					{pages
						.filter((p) => p.toLowerCase().includes(query.toLowerCase()))
						.map((p) => (
							<button type="button" key={p} onClick={() => go(p)}>
								{p}
							</button>
						))}
					{query &&
						rows
							.filter((r) => r.id.toLowerCase().includes(query.toLowerCase()))
							.slice(0, 8)
							.map((r) => (
								<button
									type="button"
									key={r.id}
									onClick={() => openAtlas(r.sequence)}
								>
									Open {r.id} in Atlas
								</button>
							))}
					{query && (
						<button
							type="button"
							onClick={() => {
								setAtlasQuery(query);
								go("Atlas");
							}}
						>
							Search Atlas features for “{query}”
						</button>
					)}
				</dialog>
			)}
		</div>
	);
}
