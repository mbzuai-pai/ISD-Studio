import { Fragment } from "react";
import { Callout } from "@/components";
import { cn } from "@/lib/utils";

/** What a group or similarity split kept together: how many units, and how many records the largest holds. */
export type SplitUnits = {
	rule: string;
	rule_version?: number;
	threshold?: number;
	count: number;
	largest: number;
	sizes?: Record<string, number>;
};

export type Split = {
	counts: Record<string, number>;
	dataset_fingerprint: string;
	strategy: string;
	seed: number;
	protocol: unknown;
	assignments?: Record<string, string>;
	/** Group and similarity splits from v1.0 on; absent from older results and from random or predefined splits. */
	units?: SplitUnits;
	/** Sentences about the split to read before training, e.g. short records that link by chance. */
	warnings?: string[];
};

const plural = (n: number, word: string) =>
	`${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

/** A runtime's list of sentences, verbatim: anything that is not a sentence is skipped, a repeated one shown once. Null when there is no list. */
export function sentences(list: unknown) {
	return Array.isArray(list)
		? [
				...new Set(
					list.filter(
						(w): w is string => typeof w === "string" && w.trim() !== "",
					),
				),
			]
		: null;
}

/** The split's warnings; an older split without the field has none to show. */
export function splitWarnings(split: Split | undefined) {
	return sentences(split?.warnings) ?? [];
}

/** "214 groups, the largest 9 records" when the split reports its units, else null. */
export function unitsText(units: unknown) {
	const u = units as Partial<SplitUnits> | null | undefined;
	if (
		!u ||
		!Number.isInteger(u.count) ||
		!Number.isInteger(u.largest) ||
		(u.count as number) < 1
	)
		return null;
	return `${plural(u.count as number, "group")}, the largest ${plural(u.largest as number, "record")}`;
}

/** Partition fills, in the order train, validation, test: the first three chart slots, which stay apart for every reader. */
const fills: Record<string, string> = {
	train: "bg-chart-1",
	validation: "bg-chart-2",
	test: "bg-chart-3",
};

/**
 * A previewed held-out split: the partitions as one stacked bar, their counts as text ("train: 4 · validation: 2 ·
 * test: 2"), the runtime's warnings about the split, what it kept together, then the split protocol and the dataset
 * fingerprint in mono.
 */
export function SplitPreview({ split }: { split: Split }) {
	const parts = Object.entries(split.counts);
	const warnings = splitWarnings(split);
	const units = unitsText(split.units);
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
			{warnings.map((w) => (
				<Callout key={w} tone="warning" title="Warning">
					{w}
				</Callout>
			))}
			{units && (
				<p className="text-xs text-quiet">
					Kept together:{" "}
					<span className="text-chalk tabular-nums">{units}</span>
				</p>
			)}
			<dl className="grid gap-1.5 text-xs">
				{split.protocol != null && split.protocol !== "" && (
					<div className="grid gap-0.5">
						<dt className="text-quiet">Protocol</dt>
						<dd className="font-mono text-xs leading-4 text-chalk">
							{typeof split.protocol === "string"
								? split.protocol
								: JSON.stringify(split.protocol)}
						</dd>
					</div>
				)}
				<div className="grid gap-0.5">
					<dt className="text-quiet">Dataset fingerprint</dt>
					<dd className="break-all font-mono text-xs leading-4 text-chalk">
						{split.dataset_fingerprint}
					</dd>
				</div>
			</dl>
		</div>
	);
}
