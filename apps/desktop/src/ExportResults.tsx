import { invoke } from "@tauri-apps/api/core";
import { Check, CircleExclamationPoint, Download } from "lucide-react";
import { useState } from "react";
import {
	Button,
	Checkbox,
	Kbd,
	NativeSelect,
	Tooltip,
	toast,
} from "./components";
import { cn } from "./lib/utils";
import { errorText, type Params } from "./science";

function delim(value: unknown, sep: string) {
	const s =
		value == null
			? ""
			: typeof value === "object"
				? JSON.stringify(value)
				: String(value);
	if (s.includes(sep) || /[\r\n"]/.test(s))
		return `"${s.replaceAll('"', '""')}"`;
	return s;
}

/**
 * One compact row: export format, "Selected record only" and Export results (⌘/Ctrl+E through
 * data-shortcut="export"). The saved path is confirmed under the row and in a toast. Used by Predict and Train.
 */
export function ExportResults({
	provenance,
	records,
	selected,
	className,
}: {
	provenance: Params;
	records: Params[];
	selected: string | null;
	className?: string;
}) {
	const [format, setFormat] = useState("json");
	const [only, setOnly] = useState(false);
	const [saved, setSaved] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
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
		setBusy(true);
		try {
			const path = await invoke<string>("export_scientific_result", {
				format,
				content,
			});
			setSaved(path);
			toast.success(
				`Exported ${chosen.length.toLocaleString("en-US")} ${chosen.length === 1 ? "record" : "records"} as ${format.toUpperCase()}`,
				{ description: path },
			);
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}
	return (
		<div
			data-slot="export-results"
			className={cn("grid min-w-0 justify-items-end gap-1.5", className)}
		>
			<div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
				<NativeSelect
					aria-label="Export format"
					size="sm"
					wrapperClassName="w-22"
					value={format}
					onChange={(e) => setFormat(e.target.value)}
				>
					<option value="json">JSON</option>
					<option value="csv">CSV</option>
					<option value="tsv">TSV</option>
				</NativeSelect>
				{selected !== null && (
					<Checkbox
						label="Selected record only"
						checked={only}
						onCheckedChange={(v) => setOnly(v === true)}
						className="[&+label]:text-xs"
					/>
				)}
				<Tooltip content="Export results" shortcut={<Kbd mod>E</Kbd>}>
					<Button
						size="sm"
						disabled={!records.length || (only && selected === null)}
						loading={busy}
						data-shortcut="export"
						onClick={save}
					>
						<Download />
						Export results
					</Button>
				</Tooltip>
			</div>
			{saved && (
				<output className="flex max-w-full items-center gap-1.5 text-xs text-quiet">
					<Check aria-hidden className="size-3.5 shrink-0 text-success" />
					<span className="min-w-0 truncate" title={saved}>
						Saved to <span className="font-mono text-chalk">{saved}</span>
					</span>
				</output>
			)}
			{error && (
				<p
					role="alert"
					className="flex max-w-full items-start gap-1.5 text-xs text-chalk"
				>
					<CircleExclamationPoint
						aria-hidden
						className="mt-px size-3.5 shrink-0 text-danger"
					/>
					<span className="min-w-0 break-words">Export failed: {error}</span>
				</p>
			)}
		</div>
	);
}
