import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { errorText, type Params } from "./science";

function delim(value: unknown, sep: string) {
	const s =
		value == null
			? ""
			: typeof value === "object"
				? JSON.stringify(value)
				: String(value);
	if (s.includes(sep) || /[\r\n"]/.test(s))
		return '"' + s.replaceAll('"', '""') + '"';
	return s;
}
export function ExportResults({
	provenance,
	records,
	selected,
}: {
	provenance: Params;
	records: Params[];
	selected: string | null;
}) {
	const [format, setFormat] = useState("json");
	const [only, setOnly] = useState(false);
	const [saved, setSaved] = useState("");
	const [error, setError] = useState("");
	async function save() {
		setError("");
		setSaved("");
		const chosen = only ? records.filter((r) => r.id === selected) : records;
		if (!chosen.length) return;
		let content: string;
		if (format === "json")
			content = JSON.stringify({ ...provenance, records: chosen }, null, 2);
		else {
			const sep = format === "csv" ? "," : "\t";
			const { split, ...common } = provenance;
			const splitInfo = split as
				| {
						assignments?: Record<string, string>;
						strategy?: string;
						seed?: number;
						dataset_fingerprint?: string;
				  }
				| undefined;
			const lines: Params[] = chosen.map((r) => ({
				...r,
				...common,
				...(splitInfo
					? {
							partition: splitInfo.assignments?.[String(r.id)] ?? "",
							split_strategy: splitInfo.strategy,
							seed: splitInfo.seed,
							dataset_fingerprint: splitInfo.dataset_fingerprint,
						}
					: {}),
			}));
			const keys = [...new Set(lines.flatMap((r) => Object.keys(r)))];
			content = [
				keys.join(sep),
				...lines.map((row) => keys.map((k) => delim(row[k], sep)).join(sep)),
			].join("\n");
		}
		try {
			setSaved(
				await invoke<string>("export_scientific_result", { format, content }),
			);
		} catch (e) {
			setError(errorText(e));
		}
	}
	return (
		<div className="export-row">
			<label>
				Export format
				<select value={format} onChange={(e) => setFormat(e.target.value)}>
					<option value="json">JSON</option>
					<option value="csv">CSV</option>
					<option value="tsv">TSV</option>
				</select>
			</label>
			{selected !== null && (
				<label className="check">
					<input
						type="checkbox"
						checked={only}
						onChange={(e) => setOnly(e.target.checked)}
					/>
					Selected record only
				</label>
			)}
			<button
				type="button"
				className="secondary"
				disabled={!records.length || (only && selected === null)}
				data-shortcut="export"
				title="Export results (⌘/Ctrl+E)"
				onClick={save}
			>
				Export results
			</button>
			{saved && <output>Saved to {saved}</output>}
			{error && (
				<p className="error" role="alert">
					{error}
				</p>
			)}
		</div>
	);
}
