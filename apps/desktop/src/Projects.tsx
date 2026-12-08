import { useState } from "react";
import {
	api,
	type Dataset,
	type Detail,
	errorText,
	type Project,
	type Row,
} from "./science";

type Props = {
	detail: Detail | null;
	dataset: Dataset | null;
	rows: Row[];
	onOpen: (p: Project) => void;
	onImport: (dataset: Dataset) => void;
};
export function Projects({ detail, dataset, rows, onOpen, onImport }: Props) {
	const [name, setName] = useState("");
	const [file, setFile] = useState<{ filename: string; text: string } | null>(
		null,
	);
	const [mapping, setMapping] = useState<Record<string, string>>({});
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	async function create(e: React.FormEvent) {
		e.preventDefault();
		if (!name.trim()) return;
		setError("");
		setBusy(true);
		try {
			const p = await api<Project>("new_project", {
				body: { name: name.trim() },
			});
			setName("");
			onOpen(p);
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}
	async function add(e: React.FormEvent) {
		e.preventDefault();
		if (!detail || !file) return;
		setError("");
		setBusy(true);
		try {
			const added = await api<Dataset>("import_dataset", {
				projectId: detail.id,
				body: {
					...file,
					...Object.fromEntries(
						Object.entries(mapping).filter(([, v]) => v.trim()),
					),
				},
			});
			setFile(null);
			onImport(added);
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}
	const columns = ["id", "sequence", "target", "group", "split"];
	return (
		<div className="science-stack">
			<h2>Projects</h2>
			<form className="panel pad row wrap" onSubmit={create}>
				<label>
					New project name
					<input
						required
						value={name}
						onChange={(e) => setName(e.target.value)}
					/>
				</label>
				<button
					className="secondary"
					type="submit"
					disabled={busy || !name.trim()}
				>
					Create project
				</button>
			</form>
			{detail && (
				<>
					<section className="panel pad">
						<h3>{detail.name} · Datasets</h3>
						{detail.datasets.length ? (
							<table className="record-table">
								<thead>
									<tr>
										<th>Name</th>
										<th>Source</th>
										<th>Records</th>
									</tr>
								</thead>
								<tbody>
									{detail.datasets.map((d) => (
										<tr key={d.id}>
											<th>
												<button
													className="text-button"
													type="button"
													onClick={() => onImport(d)}
												>
													{d.name}
												</button>
											</th>
											<td>{d.source}</td>
											<td>{d.record_count}</td>
										</tr>
									))}
								</tbody>
							</table>
						) : (
							<p>No datasets yet. Add a FASTA, CSV or TSV file.</p>
						)}
					</section>
					<form className="panel pad" onSubmit={add}>
						<h3>Import dataset</h3>
						<label>
							Dataset file
							<input
								type="file"
								accept=".fa,.fna,.fas,.fasta,.csv,.tsv"
								onChange={async (e) => {
									const f = e.target.files?.[0];
									setError("");
									setFile(null);
									setMapping({});
									if (f) {
										try {
											setFile({ filename: f.name, text: await f.text() });
										} catch (err) {
											setError(errorText(err));
										}
									}
								}}
							/>
						</label>
						{file && (
							<>
								<details open>
									<summary>File preview · {file.filename}</summary>
									<pre className="file-preview">
										{file.text.split(/\r?\n/).slice(0, 20).join("\n")}
									</pre>
								</details>
								{!file.text.trimStart().startsWith(">") && (
									<details>
										<summary>Column mapping</summary>
										<div className="field-grid">
											{columns.map((c) => (
												<label key={c}>
													{c[0].toUpperCase() + c.slice(1)} column
													<input
														placeholder="Automatic"
														value={mapping[`${c}_column`] ?? ""}
														onChange={(e) =>
															setMapping({
																...mapping,
																[`${c}_column`]: e.target.value,
															})
														}
													/>
												</label>
											))}
										</div>
									</details>
								)}
							</>
						)}
						<button className="primary" type="submit" disabled={!file || busy}>
							{busy ? "Working…" : "Import dataset"}
						</button>
					</form>
				</>
			)}
			{dataset && (
				<section className="panel pad">
					<h3>{dataset.name} · Record preview</h3>
					<div className="table-scroll">
						<table className="record-table">
							<thead>
								<tr>
									<th>ID</th>
									<th>Length</th>
									<th>Target</th>
									<th>Group</th>
									<th>Split</th>
								</tr>
							</thead>
							<tbody>
								{rows.slice(0, 20).map((r) => (
									<tr key={r.id}>
										<th>{r.id}</th>
										<td>{r.sequence.length} nt</td>
										<td>{r.target ?? "—"}</td>
										<td>{r.group ?? "—"}</td>
										<td>{r.split ?? "—"}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				</section>
			)}
			{error && (
				<p role="alert" className="error">
					{error}
				</p>
			)}
		</div>
	);
}
