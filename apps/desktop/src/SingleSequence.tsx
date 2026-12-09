import { invoke, isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
	Badge,
	Button,
	Field,
	Kbd,
	PageHeader,
	Textarea,
	toast,
	Workbench,
} from "./components";
import { cn } from "./lib/utils";
import { ProviderPanel } from "./ProviderPanel";
import { isPageShortcut } from "./pages/predict/shortcuts";
import {
	exampleSequence,
	type Prediction,
	type ProviderStatus,
	probabilityText,
	sequenceError,
} from "./prediction";
import { ResultPanel } from "./ResultPanel";

const LIMIT = 1022;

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
	const formId = useId();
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
			// ⌘/Ctrl+Enter in the New project dialog must not also run a prediction.
			if (!isPageShortcut(e)) return;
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
			const path = await invoke<string>("export_prediction", {
				prediction: result,
			});
			setSavedPath(path);
			toast.success("Prediction exported", { description: path });
		} catch (error) {
			setSaveError(String(error));
		} finally {
			setExporting(false);
		}
	}

	const hint = !native ? (
		"Open the desktop app to run locally."
	) : checking ? (
		"Checking the local runtime."
	) : !provider?.ready ? (
		"Set up RiboLoop to run."
	) : !sequence ? (
		"Paste a sequence to run."
	) : invalidInput ? (
		"Fix the sequence to run."
	) : (
		<>
			<Kbd mod>↵</Kbd> runs on this computer
		</>
	);
	const isExample = input === exampleSequence;
	return (
		<>
			<PageHeader
				eyebrow="Models"
				title="ncRNA class prediction"
				description="Classify one RNA sequence with RiboLoop Alpha 10M, on this computer."
			/>
			<Workbench
				configTitle="Prediction setup"
				configDescription="One sequence, classified on this computer."
				config={
					<>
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
							id={formId}
							onSubmit={predict}
							aria-label="Prediction input"
						>
							<Field
								id="sequence"
								label="RNA sequence"
								aside={
									<span className="flex items-center gap-2">
										{isExample && <Badge>Example</Badge>}
										<Button
											variant="ghost"
											size="sm"
											className="-my-1.5 h-6 px-1.5"
											disabled={running || exporting}
											onClick={() => changeInput(exampleSequence)}
										>
											Load example
										</Button>
									</span>
								}
								hint={
									<span
										className={cn(
											"tabular-nums",
											sequence.length > LIMIT && "text-chalk",
										)}
									>
										{sequence.length.toLocaleString("en-US")} /{" "}
										{LIMIT.toLocaleString("en-US")} nt
									</span>
								}
								error={invalidInput || undefined}
							>
								<Textarea
									mono
									rows={7}
									placeholder="Paste one RNA sequence"
									spellCheck={false}
									autoCapitalize="characters"
									value={input}
									onChange={(e) => changeInput(e.target.value)}
									readOnly={running || exporting}
									className="h-auto break-all"
								/>
							</Field>
						</form>
					</>
				}
				action={
					<Button
						variant="primary"
						type="submit"
						form={formId}
						loading={running}
						disabled={!canRun}
					>
						{running ? "Running…" : runError ? "Run again" : "Run locally"}
					</Button>
				}
				actionNote={hint}
			>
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
			</Workbench>
			<output className="sr-only">
				{running
					? "Running."
					: result
						? `Done. Top class ${result.scores[0].label}, ${probabilityText(result.scores[0].probability)}.`
						: ""}
			</output>
		</>
	);
}
