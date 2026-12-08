import { useState } from "react";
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
};
export function ModelCatalog({
	model,
	catalog,
	onRefresh,
}: {
	model: Model;
	catalog: HeadCatalog | null;
	onRefresh: () => void;
}) {
	const [query, setQuery] = useState("");
	const [page, setPage] = useState<{ total: number; heads: Head[] } | null>(
		null,
	);
	const [offset, setOffset] = useState(0);
	const [error, setError] = useState("");
	async function search(start: number) {
		setError("");
		try {
			const found = await api<{ total: number; heads: Head[] }>("heads", {
				query: {
					model: model.id,
					...(query.trim() ? { task: query.trim() } : {}),
					offset: start,
					limit: 10,
				},
			});
			setOffset(start);
			setPage(found);
		} catch (e) {
			setError(errorText(e));
		}
	}
	return (
		<details className="panel pad">
			<summary>Model resources and head catalog</summary>
			<p className="identifier">
				{model.source} · {model.revision} · {model.license}
			</p>
			<p>
				{model.width} embedding dimensions · cached revisions:{" "}
				{model.cached_revisions?.join(", ") || "none"}
			</p>
			{[
				["Download", model.download_command],
				["Update", model.update_command],
				["Remove cached model", model.remove_command],
			].map(
				([label, cmd]) =>
					cmd && (
						<details key={label}>
							<summary>{label} command</summary>
							<pre className="file-preview">{cmd}</pre>
						</details>
					),
			)}
			<button type="button" onClick={onRefresh}>
				Refresh available resources
			</button>
			{catalog && (
				<>
					<h3>Head catalog</h3>
					<p>
						{catalog.count} / {catalog.expected_count} released heads catalogued
						· {catalog.license}
					</p>
					{!catalog.ready ? (
						<pre className="file-preview">{catalog.setup_command}</pre>
					) : (
						<>
							<label>
								Catalog task filter
								<input
									value={query}
									onChange={(e) => setQuery(e.target.value)}
									placeholder="e.g. function/ncrna_class"
								/>
							</label>
							<button type="button" onClick={() => search(0)}>
								Search head catalog
							</button>
							{page && (
								<>
									<p>{page.total} matching heads</p>
									<div className="table-scroll">
										<table className="record-table">
											<thead>
												<tr>
													<th>Task / seed</th>
													<th>Cache</th>
												</tr>
											</thead>
											<tbody>
												{page.heads.map((h) => (
													<tr key={h.path}>
														<th>
															<details>
																<summary>
																	{h.task} · {h.seed}
																</summary>
																<span className="identifier">{h.path}</span>
																{h.setup_command && (
																	<pre className="file-preview">
																		{h.setup_command}
																	</pre>
																)}
															</details>
														</th>
														<td>{h.ready ? "Available" : "Setup required"}</td>
													</tr>
												))}
											</tbody>
										</table>
									</div>
									<div className="row">
										<button
											type="button"
											disabled={!offset}
											onClick={() => search(Math.max(0, offset - 10))}
										>
											Previous heads
										</button>
										<button
											type="button"
											disabled={offset + 10 >= page.total}
											onClick={() => search(offset + 10)}
										>
											Next heads
										</button>
									</div>
								</>
							)}
						</>
					)}
				</>
			)}
			{error && (
				<p role="alert" className="error">
					{error}
				</p>
			)}
		</details>
	);
}
