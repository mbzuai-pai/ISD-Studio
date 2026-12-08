import { useEffect, useRef } from "react";
import { type Prediction, probabilityText } from "./prediction";

type Props = {
	result: Prediction | null;
	running: boolean;
	error: string;
	exporting: boolean;
	savedPath: string;
	saveError: string;
	onSave: () => void;
	exportRef: React.RefObject<HTMLButtonElement | null>;
};

export function ResultPanel({
	result,
	running,
	error,
	exporting,
	savedPath,
	saveError,
	onSave,
	exportRef,
}: Props) {
	const title = useRef<HTMLHeadingElement>(null);
	useEffect(() => {
		if (result && window.matchMedia("(max-width: 759px)").matches)
			title.current?.focus();
	}, [result]);
	const scores = result?.scores;
	const top = scores?.[0];
	return (
		<section
			className={`panel result${running ? " running" : ""}`}
			data-project="riboloop"
			aria-labelledby="result-title"
			aria-busy={running}
		>
			<div className="result-heading">
				<h2 ref={title} id="result-title" tabIndex={-1}>
					Result
				</h2>
				{result && (
					<button
						ref={exportRef}
						type="button"
						className="secondary"
						title="Export prediction JSON (⌘/Ctrl+S)"
						disabled={exporting}
						onClick={onSave}
					>
						{exporting ? "Saving…" : "Export JSON"}
					</button>
				)}
			</div>
			{error ? (
				<p role="alert" className="error">
					<strong>Run failed:</strong> {error}
				</p>
			) : result && top && scores ? (
				<>
					<div className="top-result">
						<div>
							<p className="field-caption">Top class</p>
							<h3>{top.label}</h3>
						</div>
						<div className="top-score">
							<p className="field-caption">Model probability</p>
							<strong title={String(top.probability)}>
								{probabilityText(top.probability)}
							</strong>
						</div>
					</div>
					<div className="score-heading">
						<h3>Ranked probabilities</h3>
						<span>{scores.length} classes</span>
					</div>
					<div className="score-scroll">
						<table aria-label="Ranked probabilities">
							<thead>
								<tr>
									<th scope="col">Rank</th>
									<th scope="col">Class</th>
									<th scope="col" colSpan={2}>
										Probability
									</th>
								</tr>
							</thead>
							<tbody>
								{scores.map(({ label, probability }, index) => (
									<tr key={label}>
										<td>{index + 1}</td>
										<th scope="row" title={label}>
											{label}
										</th>
										<td className="bar-cell" aria-hidden="true">
											<span className="track">
												<span
													className="bar"
													style={{ width: `${100 * probability}%` }}
												/>
											</span>
										</td>
										<td className="number" title={String(probability)}>
											{probabilityText(probability)}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
					<p className="scientific-note">
						Scores are model predictions. Experimental validation is a separate
						step.
					</p>
					<details className="provenance">
						<summary>Provenance</summary>
						<dl>
							<dt>Model</dt>
							<dd>{result.model}</dd>
							<dt>Model revision</dt>
							<dd>{result.model_revision}</dd>
							<dt>Head</dt>
							<dd>{result.head}</dd>
							<dt>Head revision</dt>
							<dd>{result.head_revision}</dd>
							<dt>Runtime revision</dt>
							<dd>{result.runtime_revision}</dd>
							<dt>Depth / seed</dt>
							<dd>
								{result.depth} / {result.seed}
							</dd>
							<dt>Device</dt>
							<dd>{result.device}</dd>
							<dt>Input</dt>
							<dd>
								{result.sequence.length} nt · {result.data_source}
							</dd>
						</dl>
					</details>
					{savedPath && (
						<output className="saved">
							Saved to <code>{savedPath}</code>
						</output>
					)}
					{saveError && (
						<p className="error" role="alert">
							<strong>Export failed:</strong> {saveError}
						</p>
					)}
				</>
			) : (
				<div className="empty-result">
					<p>{running ? "Running RiboLoop locally…" : "No result yet."}</p>
					{!running && (
						<span>Class probabilities will appear here after a run.</span>
					)}
				</div>
			)}
		</section>
	);
}
