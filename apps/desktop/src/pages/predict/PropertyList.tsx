import { Fragment, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { workflowNames } from "@/science";

export type Property = {
	label: string;
	value: ReactNode;
	/** Monospace value: revisions, paths, hashes. */
	mono?: boolean;
};

/** Label–value pairs in two aligned columns, for provenance and resource details. */
export function PropertyList({
	items,
	className,
}: {
	items: Property[];
	className?: string;
}) {
	return (
		<dl
			className={cn(
				"m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-2 text-sm",
				className,
			)}
		>
			{items.map((item) => (
				<Fragment key={item.label}>
					<dt className="text-quiet">{item.label}</dt>
					<dd
						className={cn(
							"m-0 min-w-0 break-words text-chalk",
							item.mono && "font-mono text-xs leading-5",
						)}
					>
						{item.value}
					</dd>
				</Fragment>
			))}
		</dl>
	);
}

/** Turns a job result's metadata (everything but its records) into properties, in a stable, readable order. */
export function resultProperties(meta: Record<string, unknown>): Property[] {
	const names: Record<string, string> = {
		model: "Model",
		model_revision: "Model revision",
		workflow: "Workflow",
		task: "Task",
		head: "Head",
		head_revision: "Head revision",
		artifact_id: "Trained head",
		seed: "Seed",
		depth: "Depth",
		fixed_depth: "Fixed depth",
		runtime_revision: "Runtime revision",
		device: "Device",
	};
	const order = Object.keys(names);
	return Object.entries(meta)
		.filter(([, v]) => v != null && v !== "" && typeof v !== "object")
		.sort(
			([a], [b]) =>
				(order.indexOf(a) + 1 || order.length + 1) -
				(order.indexOf(b) + 1 || order.length + 1),
		)
		.map(([key, value]) => ({
			label:
				names[key] ??
				key.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase()),
			value:
				key === "workflow"
					? (workflowNames[String(value)] ?? String(value))
					: key === "artifact_id"
						? `#${value}`
						: String(value),
			mono: /revision|head|path|hash|fingerprint/.test(key),
		}));
}
