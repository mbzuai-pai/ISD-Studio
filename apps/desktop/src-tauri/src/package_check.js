// Packaging checks for an installed build. The shell evaluates this only when it was
// started with --smoke-test and the test driver writes a phase name to its stdin.
// The checks call the same native commands as the interface, with fixed inputs, and
// print one ISD_CHECK line to stdout. They accept no input from the driver.
(async (phase) => {
	const invoke = window.__TAURI_INTERNALS__.invoke;
	const example =
		"GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA";
	const dictionary = "RiboLoop-SAE-10M16X-Final";
	const science = (action, options = {}) =>
		invoke("scientific_request", { action, ...options });
	const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	let report;
	try {
		await invoke("connect_runtime");
		const rendered = (document.getElementById("root")?.childElementCount ?? 0) > 0;
		const provider = await invoke("riboloop_status");
		const atlas = await science("atlas");
		const sae = atlas.saes.find((entry) => entry.id === dictionary);
		const state = {
			phase,
			title: document.title,
			rendered,
			provider_ready: provider.ready,
			sae_ready: Boolean(sae?.ready),
			evidence_reports: sae?.evidence_reports ?? 0,
			evidence_complete: Boolean(sae?.evidence_complete),
		};
		if (phase === "check-cold") {
			if (provider.ready || state.sae_ready)
				throw Error("Optional resources are already present in a fresh data directory");
			if (!String(provider.setup_command).includes("--install-riboloop"))
				throw Error("The setup command is missing from the unconfigured window");
			report = { ...state, setup_command: provider.setup_command };
		} else if (phase === "check-installed") {
			if (!provider.ready || !state.sae_ready || !state.evidence_complete)
				throw Error("Resources installed by the helper are not visible to the open window");
			report = state;
		} else if (phase === "check-offline") {
			const prediction = await invoke("predict_sequence", { sequence: example });
			const predictionExport = await invoke("export_prediction", { prediction });
			let job = await science("submit", {
				body: {
					operation: "atlas.inspect",
					parameters: {
						sae: dictionary,
						feature: 296,
						sequence: example,
						attention_layer: 11,
						attention_head: 2,
					},
					device: "cpu",
				},
			});
			const deadline = Date.now() + 600_000;
			while (["queued", "running"].includes(job.status) && Date.now() < deadline) {
				await pause(500);
				job = await science("job", { jobId: job.id });
			}
			if (job.status !== "succeeded")
				throw Error(`Atlas job ${job.id} ended as ${job.status}: ${job.error ?? ""}`);
			const atlasExport = await invoke("export_scientific_result", {
				format: "json",
				content: JSON.stringify(job.result),
			});
			report = {
				...state,
				top_class: prediction.scores[0].label,
				classes: prediction.scores.length,
				prediction_export: predictionExport,
				atlas_job: job.id,
				atlas_evidence: job.result.evidence.length,
				atlas_export: atlasExport,
			};
		} else {
			throw Error(`Unknown phase ${phase}`);
		}
	} catch (error) {
		report = { phase, error: String(error?.message ?? error) };
	}
	await invoke("report_package_check", { report });
})
