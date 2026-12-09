import { Fragment } from "react";
import { cn } from "@/lib/utils";

export type Split = {
	counts: Record<string, number>;
	dataset_fingerprint: string;
	strategy: string;
	seed: number;
	protocol: unknown;
	assignments?: Record<string, string>;
};

/** Partition fills, in the order train, validation, test: deep to pale on the project ramp. */
const fills: Record<string, string> = {
	train: "bg-ramp-5",
	validation: "bg-ramp-3",
	test: "bg-ramp-1",
};

/**
 * A previewed held-out split: the partitions as one stacked bar, their counts as text ("train: 4 · validation: 2 ·
 * test: 2"), then the split protocol and the dataset fingerprint in mono.
 */
export function SplitPreview({ split }: { split: Split }) {
	const parts = Object.entries(split.counts);
	return (
		<div className="grid gap-2.5 rounded-lg border border-line bg-ink-3/40 p-3">
			<div
				aria-hidden
				className="flex h-2 gap-0.5 overflow-hidden rounded-full"
			>
				{parts.map(([k, v]) => (
					<span
						key={k}
						className={cn("h-full min-w-0.5", fills[k] ?? "bg-quiet")}
						style={{ flexGrow: v, flexBasis: 0 }}
					/>
				))}
			</div>
			<output className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-chalk tabular-nums">
				{parts.map(([k, v], i) => (
					<Fragment key={k}>
						{i > 0 && <span className="text-quiet">{" · "}</span>}
						<span className="inline-flex items-center gap-1.5">
							<span
								aria-hidden
								className={cn("size-2 rounded-[2px]", fills[k] ?? "bg-quiet")}
							/>
							{`${k}: ${v}`}
						</span>
					</Fragment>
				))}
			</output>
			<dl className="grid gap-1.5 text-xs">
				{split.protocol != null && split.protocol !== "" && (
					<div className="grid gap-0.5">
						<dt className="text-quiet">Protocol</dt>
						<dd className="font-mono text-2xs leading-4 text-chalk">
							{typeof split.protocol === "string"
								? split.protocol
								: JSON.stringify(split.protocol)}
						</dd>
					</div>
				)}
				<div className="grid gap-0.5">
					<dt className="text-quiet">Dataset fingerprint</dt>
					<dd className="break-all font-mono text-2xs leading-4 text-chalk">
						{split.dataset_fingerprint}
					</dd>
				</div>
			</dl>
		</div>
	);
}
