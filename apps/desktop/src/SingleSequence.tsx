import { invoke, isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { PageHeader } from "./components/PageHeader";
import { Badge } from "./components/ui/badge";
import { ProviderPanel } from "./ProviderPanel";
import {
	exampleSequence,
	type Prediction,
	type ProviderStatus,
	probabilityText,
	sequenceError,
} from "./prediction";
import { ResultPanel } from "./ResultPanel";

export function SingleSequence({
	initialSequence,
	onSequence,
	onRuntime,
	onProvider,
}: {
	initialSequence: string;
	onSequence: (value: string) => void;
	/** Reports the local runtime connection for the shell's status footer. */
	onRuntime?: (state: "connecting" | "connected" | "error") => void;
	/** Reports whether the RiboLoop provider is set up. */
	onProvider?: (ready: boolean | null) => void;
}) {
	const [provider, setProvider] = useState<ProviderStatus | null>(null);
	const [checking, setChecking] = useState(true);
	const [statusError, setStatusError] = useState("");
	const [setupOpen, setSetupOpen] = useState(false);
	const [input, setInput] = useState(initialSequence);
	const [running, setRunning] = useState(false);
	const [result, setResult] = useState<Prediction | null>(null);
	const [runError, setRunError] = useState("");
	const [exporting, setExporting] = useState(false);
	const [savedPath, setSavedPath] = useState("");
	const [saveError, setSaveError] = useState("");
	const form = useRef<HTMLFormElement>(null);
	const exportRef = useRef<HTMLButtonElement>(null);
	const sequence = input.replace(/\s/g, "").toUpperCase();
	const invalidInput = sequenceError(sequence);
	const native = isTauri();

	const refresh = useCallback(async () => {
		setChecking(true);
		setStatusError("");
		onRuntime?.("connecting");
		let reached = false;
		try {
			await invoke("connect_runtime");
			reached = true;
			onRuntime?.("connected");
			const current = await invoke<ProviderStatus>("riboloop_status");
			setProvider(current);
			onProvider?.(current.ready);
			setSetupOpen(!current.ready);
		} catch (error) {
			setProvider(null);
			onProvider?.(null);
			if (!reached) onRuntime?.("error");
			setSetupOpen(true);
			setStatusError(String(error));
		} finally {
			setChecking(false);
		}
	}, [onRuntime, onProvider]);
	useEffect(() => {
		if (native) void refresh();
		else setChecking(false);
	}, [native, refresh]);
	useEffect(() => {
		function shortcut(e: KeyboardEvent) {
			if (!e.ctrlKey && !e.metaKey) return;
			if (e.key === "Enter") {
				e.preventDefault();
				form.current?.requestSubmit();
			} else if (e.key.toLowerCase() === "s" && native) {
				e.preventDefault();
				exportRef.current?.click();
			}
		}
		window.addEventListener("keydown", shortcut);
		return () => window.removeEventListener("keydown", shortcut);
	}, [native]);

	function changeInput(value: string) {
		setInput(value);
		onSequence(value.replace(/\s/g, "").toUpperCase());
		setResult(null);
		setRunError("");
		setSavedPath("");
		setSaveError("");
	}

	const canRun =
		!!sequence &&
		!invalidInput &&
		!!provider?.ready &&
		!checking &&
		!running &&
		!exporting;
	async function predict(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!canRun) return;
		setRunning(true);
		setResult(null);
		setRunError("");
		setSavedPath("");
		setSaveError("");
		try {
			setResult(await invoke<Prediction>("predict_sequence", { sequence }));
		} catch (error) {
			setRunError(String(error));
		} finally {
			setRunning(false);
		}
	}

	async function save() {
		if (!result || exporting) return;
		setSaveError("");
		setSavedPath("");
		setExporting(true);
		try {
			setSavedPath(
				await invoke<string>("export_prediction", { prediction: result }),
			);
		} catch (error) {
			setSaveError(String(error));
		} finally {
			setExporting(false);
		}
	}

	const state = !native
		? "Desktop app required"
		: checking
			? "Checking…"
			: statusError
				? "Unavailable"
				: provider?.ready
					? "Ready"
					: "Not set up";
	const hint = !native
		? "Open the desktop app to run locally."
		: checking
			? "Checking the local runtime."
			: !provider?.ready
				? "Set up RiboLoop to run."
				: !sequence
					? "Paste a sequence to run."
					: "Runs on this computer.";
	return (
		<>
			<PageHeader
				eyebrow="Models"
				title="ncRNA class prediction"
				description="Classify one RNA sequence with RiboLoop Alpha 10M, on this computer."
				actions={
					<Badge
						role="status"
						variant={
							provider?.ready ? "success" : statusError ? "danger" : "neutral"
						}
						className="h-6 px-2 text-xs"
					>
						RiboLoop · {state}
					</Badge>
				}
			/>
			<div>
				<div className="workspace-grid">
					<div className="input-column">
						<ProviderPanel
							provider={provider}
							open={setupOpen}
							checking={checking}
							running={running}
							native={native}
							error={statusError}
							onToggle={setSetupOpen}
							onRefresh={refresh}
						/>
						<form
							ref={form}
							className="panel sequence"
							onSubmit={predict}
							aria-label="Prediction input"
						>
							<div className="sequence-heading">
								<label htmlFor="sequence">RNA sequence</label>
								{input === exampleSequence && (
									<span className="example-tag">Example</span>
								)}
							</div>
							<textarea
								id="sequence"
								rows={6}
								placeholder="Paste one RNA sequence"
								spellCheck={false}
								autoCapitalize="characters"
								value={input}
								onChange={(e) => changeInput(e.target.value)}
								readOnly={running || exporting}
								aria-invalid={!!invalidInput}
								aria-describedby={
									invalidInput
										? "sequence-hint sequence-error"
										: "sequence-hint"
								}
							/>
							<div className="input-meta">
								<span id="sequence-hint">
									{sequence.length.toLocaleString("en-US")} / 1,022 nt
								</span>
								<button
									className="text-button"
									type="button"
									disabled={running || exporting}
									onClick={() => changeInput(exampleSequence)}
								>
									Load example
								</button>
							</div>
							{invalidInput && (
								<p id="sequence-error" role="alert" className="error">
									<strong>Error:</strong> {invalidInput}
								</p>
							)}
							<button
								className="primary"
								type="submit"
								title="Run locally (⌘/Ctrl+Enter)"
								disabled={!canRun}
							>
								{running ? "Running…" : runError ? "Run again" : "Run locally"}
							</button>
							<p className="run-note">{hint}</p>
						</form>
					</div>
					<ResultPanel
						result={result}
						running={running}
						error={runError}
						exporting={exporting}
						savedPath={savedPath}
						saveError={saveError}
						exportRef={exportRef}
						onSave={save}
					/>
				</div>
				<output className="sr-only">
					{running
						? "Running."
						: result
							? `Done. Top class ${result.scores[0].label}, ${probabilityText(result.scores[0].probability)}.`
							: ""}
				</output>
			</div>
		</>
	);
}
