// Stand-in views for the development page at /?shell. They are plainly stand-ins: a name, a line of text, and enough rows to
// scroll. They give the frame something to host until pieces B to D and the later batches register the real views, and they
// are not in the production build (the page that imports them is loaded under import.meta.env.DEV).
import {
	CircleAlert,
	CircleCheck,
	Cpu,
	Folder,
	Globe,
	ListChecks,
	Search,
	ShieldCheck,
	Wrench,
} from "lucide-react";
import { useState } from "react";
import { clearBottom, clearX } from "../clearance";
import { useShell, ViewerBody } from "../context";
import { InspectorToggle } from "../InspectorToggle";
import type { StatusItem } from "../StatusBar";
import type { View, ViewRegion, ViewRegistry } from "../views";

const rows = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

function Lines({ name, count = 40 }: { name: string; count?: number }) {
	return (
		<div data-stand-in={name}>
			<p className="py-1 text-sm text-quiet" style={clearX(6)}>
				Stand-in: {name}. It holds nothing; it is here to give the frame a view.
			</p>
			<ul>
				{rows(count).map((i) => (
					<li key={i} className="py-1 text-sm" style={clearX(6)}>
						{name} row {i}
					</li>
				))}
			</ul>
		</div>
	);
}

/** A tree with one folder and some resources: opening a resource closes a sheet, expanding the folder does not. */
function ExplorerStandIn() {
	const { resourceOpened } = useShell();
	const [open, setOpen] = useState(false);
	const [opened, setOpened] = useState<string | null>(null);
	return (
		<div data-stand-in="Explorer">
			<p className="py-1 text-sm text-quiet" style={clearX(6)}>
				Stand-in: Explorer. A folder and some resources.
			</p>
			<div style={clearX(0)}>
				<button
					type="button"
					aria-expanded={open}
					onClick={() => setOpen((v) => !v)}
					className="flex w-full items-center gap-1.5 rounded-sm px-1.5 py-1 text-left text-sm hover:bg-ink-3"
				>
					<Folder aria-hidden className="size-4" /> A folder
				</button>
			</div>
			{open && (
				<ul>
					{rows(3).map((i) => (
						<li key={i} className="py-1 text-sm" style={clearX(22)}>
							In the folder {i}
						</li>
					))}
				</ul>
			)}
			<ul>
				{rows(40).map((i) => (
					<li key={i} style={clearX(0)}>
						<button
							type="button"
							onClick={() => {
								setOpened(`Resource ${i}`);
								resourceOpened();
							}}
							className="w-full rounded-sm px-1.5 py-1 text-left text-sm hover:bg-ink-3"
						>
							Resource {i}
						</button>
					</li>
				))}
			</ul>
			<p
				aria-live="polite"
				className="py-1 text-xs text-quiet"
				style={clearX(6)}
				data-opened
			>
				{opened ? `Opened: ${opened}` : "Nothing opened"}
			</p>
		</div>
	);
}

/** A field: typing in it is searching, and it does not close a sheet. */
function SearchStandIn() {
	const [query, setQuery] = useState("");
	return (
		<div data-stand-in="Search">
			<p className="py-1 text-sm text-quiet" style={clearX(6)}>
				Stand-in: Search.
			</p>
			<div className="py-1" style={clearX(6)}>
				<input
					aria-label="Search the project"
					data-initial-focus
					value={query}
					onChange={(e) => setQuery(e.target.value)}
					className="h-7 w-full rounded-sm border border-line-2 bg-ink-3 px-2 text-sm"
				/>
			</div>
			<ul>
				{rows(40)
					.filter((i) => `Match ${i}`.includes(query))
					.map((i) => (
						<li key={i} className="py-1 text-sm" style={clearX(6)}>
							Match {i}
						</li>
					))}
			</ul>
		</div>
	);
}

function AgentStandIn() {
	const { shown } = useShell();
	return (
		<div
			data-stand-in="Agent panel"
			data-short={shown.agent.short || undefined}
			className="flex h-full min-h-0 flex-col"
		>
			<div className="focus-room min-h-0 flex-1 overflow-y-auto">
				<p className="py-1 text-sm text-quiet" style={clearX(6)}>
					Stand-in: Agent panel, {shown.agent.short ? "short" : "tall"} (
					{Math.round(shown.agent.height)} px high).
				</p>
				<ul>
					{rows(40).map((i) => (
						<li key={i} className="py-1 text-sm" style={clearX(6)}>
							Message {i}
						</li>
					))}
				</ul>
			</div>
			<div className="shrink-0 border-t border-line py-1.5" style={clearX(6)}>
				<textarea
					aria-label="Stand-in composer"
					rows={shown.agent.short ? 1 : 3}
					className="w-full resize-none rounded-sm border border-line-2 bg-ink-3 px-2 py-1 text-sm"
				/>
			</div>
		</div>
	);
}

function InspectorStandIn() {
	return (
		<div data-stand-in="Inspector">
			<p className="py-1 text-sm text-quiet" style={clearX(6)}>
				Stand-in: Inspector.
			</p>
			<div className="py-1" style={clearX(6)}>
				<button
					type="button"
					data-initial-focus
					className="rounded-sm border border-line-2 bg-ink-3 px-2 py-1 text-sm"
				>
					Stand-in inspector control
				</button>
			</div>
			<ul>
				{rows(40).map((i) => (
					<li key={i} className="py-1 text-sm" style={clearX(6)}>
						Property {i}
					</li>
				))}
			</ul>
		</div>
	);
}

/** The canvas, as one stand-in viewer: a toolbar, a body that holds the inspector, and a selection bar. */
export function ViewerStandIn() {
	const { shown, resetLayout } = useShell();
	return (
		<div
			data-stand-in="Viewer"
			// The tab group the inspector's toggle in the toolbar belongs to.
			data-tab-group
			data-canvas-short={shown.canvas.short || undefined}
			className="flex min-h-0 flex-1 flex-col"
		>
			<div
				className="flex h-8 shrink-0 items-center gap-2 border-b border-line text-sm"
				style={clearX(8)}
			>
				<span className="font-medium">Stand-in viewer</span>
				<button
					type="button"
					data-initial-focus
					className="rounded-sm border border-line-2 bg-ink-3 px-2 py-0.5 text-xs"
				>
					Stand-in tool
				</button>
				{/* The command field of piece C calls the same function. */}
				<button
					type="button"
					onClick={resetLayout}
					className="rounded-sm border border-line-2 bg-ink-3 px-2 py-0.5 text-xs"
				>
					Reset layout
				</button>
				{/* A view that binds keys of its own marks the part that does, and names them, as an editor does: Mod+B and Mod+I are
				    bold and italic in a document. The mark is on a wrapper and focus is inside it, as in a real editor. */}
				<span data-key-scope="editor" data-key-binds="Mod+B Mod+I">
					<input
						aria-label="Stand-in editor"
						placeholder="Stand-in editor"
						className="h-6 w-24 rounded-sm border border-line-2 bg-ink-3 px-1 text-xs"
					/>
				</span>
				{/* Every viewer's toolbar has the inspector's toggle, at its end. */}
				<span className="ml-auto flex items-center">
					<InspectorToggle />
				</span>
			</div>
			<ViewerBody>
				<div data-viewer-scroll className="focus-room h-full overflow-auto">
					{/* A control at the viewer's right edge, where the inspector's divider meets it when the inspector pushes. */}
					<div className="flex justify-end py-1" style={clearX(6)}>
						<button
							type="button"
							className="rounded-sm border border-line-2 bg-ink-3 px-2 py-0.5 text-xs"
						>
							Stand-in viewer control
						</button>
					</div>
					<p className="py-1 text-sm text-quiet" style={clearX(6)}>
						Stand-in: the viewer's body, {Math.round(shown.canvas.width)} px
						wide
						{shown.canvas.short ? ", short" : ""}.
					</p>
					<ul>
						{rows(60).map((i) => (
							<li key={i} className="py-1 text-sm" style={clearX(6)}>
								Viewer row {i}
							</li>
						))}
					</ul>
				</div>
			</ViewerBody>
			<div
				className="flex min-h-7 shrink-0 items-center border-t border-line text-xs text-quiet"
				style={{ ...clearX(8), ...clearBottom(0) }}
			>
				Stand-in selection bar
			</div>
		</div>
	);
}

export const STAND_IN_REGIONS = [
	"sidebar",
	"inspector",
	"dock",
	"agent",
] as const;

/** What a hosted view adds to its region's one menu: here a single stand-in item that leaves a trace for the tests. */
const action = (region: ViewRegion): View["menu"] => [
	{
		id: `stand-in-${region}-action`,
		label: "Stand-in action",
		onSelect: () => {
			document.body.dataset.standInAction = region;
		},
	},
];

const standIns: View[] = [
	{
		id: "explorer",
		region: "sidebar",
		title: "Explorer",
		icon: Folder,
		order: 0,
		menu: action("sidebar"),
		render: () => <ExplorerStandIn />,
	},
	{
		id: "tools",
		region: "sidebar",
		title: "Tools",
		icon: Wrench,
		order: 1,
		render: () => <Lines name="Tools" />,
	},
	{
		id: "search",
		region: "sidebar",
		title: "Search",
		icon: Search,
		order: 2,
		render: () => <SearchStandIn />,
	},
	{
		id: "inspector",
		region: "inspector",
		title: "Inspector",
		menu: action("inspector"),
		render: () => <InspectorStandIn />,
	},
	{
		id: "jobs",
		region: "dock",
		title: "Jobs",
		order: 0,
		menu: action("dock"),
		render: () => <Lines name="Jobs" count={30} />,
	},
	{
		id: "output",
		region: "dock",
		title: "Stand-in tab",
		order: 1,
		render: () => (
			<div>
				<div className="py-1.5" style={clearX(6)}>
					<input
						data-key-scope="terminal"
						aria-label="Stand-in terminal"
						placeholder="Stand-in terminal"
						className="h-6 w-40 rounded-sm border border-line-2 bg-ink-3 px-1 text-xs"
					/>
				</div>
				<Lines name="Stand-in tab" count={30} />
			</div>
		),
	},
	{
		id: "agent",
		region: "agent",
		title: "Agent panel",
		menu: action("agent"),
		render: () => <AgentStandIn />,
	},
];

/** Register the stand-ins of the regions that are asked for; returns the function that takes them away. */
export function registerStandIns(
	registry: ViewRegistry,
	regions: readonly ViewRegion[],
) {
	const undo = standIns
		.filter((view) => regions.includes(view.region))
		.map((view) => registry.register(view));
	return () => {
		for (const f of undo) f();
	};
}

/** The status items of the design: service, jobs, requests, runtime, permissions and network, in that order. */
export function standInStatus(): StatusItem[] {
	return [
		{
			id: "service",
			order: 0,
			icon: CircleCheck,
			label: "Service",
			count: "ready",
		},
		{ id: "jobs", order: 1, icon: ListChecks, label: "Jobs", count: 2 },
		{
			id: "requests",
			order: 2,
			icon: CircleAlert,
			label: "Requests",
			count: 1,
		},
		{ id: "runtime", order: 3, icon: Cpu, label: "Runtime", count: "Codex" },
		{
			id: "permissions",
			order: 4,
			icon: ShieldCheck,
			label: "Permissions",
			count: "Ask",
		},
		{ id: "network", order: 5, icon: Globe, label: "Network", count: "Off" },
	];
}
