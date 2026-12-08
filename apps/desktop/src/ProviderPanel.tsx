import { useState } from "react";
import type { ProviderStatus } from "./prediction";

type Props = {
	provider: ProviderStatus | null;
	open: boolean;
	checking: boolean;
	running: boolean;
	error: string;
	native: boolean;
	onToggle: (open: boolean) => void;
	onRefresh: () => void;
};

export function ProviderPanel({
	provider,
	open,
	checking,
	running,
	error,
	native,
	onToggle,
	onRefresh,
}: Props) {
	const [copyMessage, setCopyMessage] = useState("");
	async function copyCommand() {
		if (!provider?.setup_command) return;
		try {
			await navigator.clipboard.writeText(provider.setup_command);
			setCopyMessage("Copied");
		} catch {
			setCopyMessage("Select and copy the setup command.");
		}
	}
	return (
		<section
			className="panel provider"
			data-project="riboloop"
			aria-label="Prediction provider"
			onKeyDown={(event) => {
				if (event.key === "Escape" && open) {
					onToggle(false);
					event.currentTarget.querySelector("button")?.focus();
				}
			}}
		>
			<button
				type="button"
				className="disclosure"
				aria-expanded={open}
				aria-controls="provider-setup"
				onClick={() => {
					setCopyMessage("");
					onToggle(!open);
				}}
			>
				<span>
					<span className="field-caption">Provider</span>
					<strong>RiboLoop Alpha 10M</strong>
				</span>
				<span className="disclosure-action">
					{open ? "Hide setup" : "Provider setup"}{" "}
					<span className="chevron" aria-hidden="true">
						{open ? "⌃" : "⌄"}
					</span>
				</span>
			</button>
			{open && (
				<div className="setup" id="provider-setup">
					{!native ? (
						<p>Open the desktop app to set up this optional provider.</p>
					) : (
						<>
							<p>
								Setup uses uv and an internet connection. After setup,
								predictions run offline.
							</p>
							<dl>
								<dt>Code license</dt>
								<dd>PolyForm Noncommercial 1.0.0</dd>
								<dt>Weights</dt>
								<dd>CC BY-NC 4.0</dd>
								{provider && (
									<>
										<dt>Model source</dt>
										<dd className="identifier">{provider.model}</dd>
									</>
								)}
							</dl>
							{provider?.setup_command && (
								<>
									<label htmlFor="setup-command">Run in your terminal</label>
									<div className="command-row">
										<input
											id="setup-command"
											aria-label="Setup command"
											readOnly
											value={provider.setup_command}
											onFocus={(ev) => ev.target.select()}
										/>
										<button
											className="secondary"
											type="button"
											onClick={copyCommand}
										>
											Copy
										</button>
									</div>
									{copyMessage && (
										<output className="quiet">{copyMessage}</output>
									)}
								</>
							)}
							{error && (
								<p role="alert" className="error">
									<strong>Error:</strong> {error}
								</p>
							)}
							<button
								className="text-button"
								type="button"
								disabled={checking || running}
								onClick={onRefresh}
							>
								{checking ? "Checking…" : "Check again"}
							</button>
						</>
					)}
				</div>
			)}
		</section>
	);
}
