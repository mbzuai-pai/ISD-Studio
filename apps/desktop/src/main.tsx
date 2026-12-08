import { invoke, isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
	exampleSequence,
	type Prediction,
	type ProviderStatus,
	sequenceError,
} from "./prediction";

function Workspace() {
	const [provider, setProvider] = useState<ProviderStatus | null>(null);
	const [checking, setChecking] = useState(true);
	const [statusError, setStatusError] = useState("");
	const [setupOpen, setSetupOpen] = useState(false);
	const [copyStatus, setCopyStatus] = useState("");
	const [input, setInput] = useState("");
	const [running, setRunning] = useState(false);
	const [result, setResult] = useState<Prediction | null>(null);
	const [predictionError, setPredictionError] = useState("");
	const [exporting, setExporting] = useState(false);
	const [exportStatus, setExportStatus] = useState("");
	const sequence = input.replace(/\s/g, "").toUpperCase();
	const invalidInput = sequenceError(sequence);
	const native = isTauri();

	const refreshProvider = useCallback(async () => {
		setChecking(true);
		setStatusError("");
		setCopyStatus("");
		try {
			await invoke("connect_runtime");
			const status = await invoke<ProviderStatus>("riboloop_status");
			setProvider(status);
			setSetupOpen(!status.ready);
		} catch (error) {
			setProvider(null);
			setStatusError(String(error));
		} finally {
			setChecking(false);
		}
	}, []);

	useEffect(() => {
		if (native) void refreshProvider();
		else setChecking(false);
	}, [native, refreshProvider]);

	function changeInput(value: string) {
		setInput(value);
		setResult(null);
		setPredictionError("");
		setExportStatus("");
	}

	async function predict(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!sequence || invalidInput || !provider?.ready || running) return;
		setRunning(true);
		setResult(null);
		setPredictionError("");
		setExportStatus("");
		try {
			setResult(await invoke<Prediction>("predict_sequence", { sequence }));
		} catch (error) {
			setPredictionError(String(error));
		} finally {
			setRunning(false);
		}
	}

	async function save() {
		if (!result || exporting) return;
		setExportStatus("");
		setExporting(true);
		try {
			const path = await invoke<string>("export_prediction", {
				prediction: result,
			});
			setExportStatus(`Saved to ${path}`);
		} catch (error) {
			setExportStatus(`Could not save the result: ${String(error)}`);
		} finally {
			setExporting(false);
		}
	}

	async function copyCommand() {
		if (!provider?.setup_command) return;
		try {
			await navigator.clipboard.writeText(provider.setup_command);
			setCopyStatus("Command copied.");
		} catch {
			setCopyStatus("Select and copy the command below.");
		}
	}

	const runtimeLabel = !native
		? "Desktop app required"
		: checking
			? "Connecting"
			: statusError
				? "Disconnected"
				: "Connected";
	return (
		<>
			<header className="app-header">
				<h1>ISD Studio</h1>
				<span role="status">Local runtime · {runtimeLabel}</span>
			</header>
			<main>
				<h2>RNA class prediction</h2>
				<section aria-label="Provider" className="provider">
					<strong>RiboLoop Alpha 10M</strong>
					<span>
						{provider
							? provider.ready
								? "Ready · Offline"
								: "Setup required"
							: checking
								? "Checking provider…"
								: "Unavailable"}
					</span>
					{provider && (
						<button
							type="button"
							aria-expanded={setupOpen}
							onClick={() => setSetupOpen(!setupOpen)}
						>
							{setupOpen ? "Hide setup" : "Provider setup"}
						</button>
					)}
					{statusError && <p role="alert">{statusError}</p>}
					{!native && (
						<p>Open ISD Studio on your desktop to run this prediction.</p>
					)}
					{setupOpen && provider && (
						<div className="setup">
							<p>
								Install the optional provider from the official sources using uv
								and an internet connection. Once installed, prediction runs
								locally.
							</p>
							<p>
								RiboLoop code uses PolyForm Noncommercial 1.0.0. Model and head
								weights use CC BY-NC 4.0.
							</p>
							<input
								aria-label="Setup command"
								readOnly
								value={provider.setup_command}
							/>
							<button type="button" onClick={copyCommand}>
								Copy setup command
							</button>
							<span role="status">{copyStatus}</span>
						</div>
					)}
					{native && !checking && (setupOpen || statusError) && (
						<button type="button" disabled={running} onClick={refreshProvider}>
							Check setup
						</button>
					)}
				</section>
				<div className="workspace-columns">
					<form onSubmit={predict} aria-label="Prediction input">
						<label htmlFor="sequence">RNA sequence</label>
						<button
							type="button"
							disabled={running}
							onClick={() => changeInput(exampleSequence)}
						>
							Load example
						</button>
						<textarea
							id="sequence"
							spellCheck={false}
							autoCapitalize="characters"
							value={input}
							onChange={(e) => changeInput(e.target.value)}
							disabled={running}
							aria-invalid={!!invalidInput}
							aria-describedby="sequence-hint sequence-error"
						/>
						<p id="sequence-hint">
							A, C, G, U · {sequence.length.toLocaleString("en-US")} / 1,022 nt
						</p>
						<p id="sequence-error" role="alert">
							{invalidInput}
						</p>
						<button
							type="submit"
							disabled={
								!provider?.ready ||
								!sequence ||
								!!invalidInput ||
								running ||
								checking
							}
						>
							{running ? "Predicting…" : "Run prediction"}
						</button>
						{predictionError && <p role="alert">{predictionError}</p>}
					</form>
					<section aria-label="Prediction result" aria-busy={running}>
						<h3>Class scores</h3>
						{result ? (
							<>
								<p>
									Predicted class <strong>{result.scores[0]?.label}</strong>
								</p>
								<ol aria-label="Ranked class probabilities">
									{result.scores.map(({ label, probability }) => (
										<li key={label}>
											<span>{label}</span>
											<meter
												min={0}
												max={1}
												value={probability}
												aria-label={label}
											/>
											<span>{(100 * probability).toFixed(2)}%</span>
										</li>
									))}
								</ol>
								<details>
									<summary>Prediction details</summary>
									<dl>
										<dt>Model</dt>
										<dd>
											{result.model} · {result.model_revision}
										</dd>
										<dt>Head</dt>
										<dd>
											{result.head} · {result.head_revision}
										</dd>
										<dt>Runtime revision</dt>
										<dd>{result.runtime_revision}</dd>
										<dt>Depth</dt>
										<dd>{result.depth}</dd>
										<dt>Seed</dt>
										<dd>{result.seed}</dd>
									</dl>
								</details>
								<button type="button" disabled={exporting} onClick={save}>
									Export JSON
								</button>
								<output>{exportStatus}</output>
							</>
						) : (
							<p role="status">
								{running
									? "Running the local model…"
									: "Run a prediction to see the ranked class scores."}
							</p>
						)}
					</section>
				</div>
			</main>
		</>
	);
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing application root");
createRoot(root).render(<Workspace />);
