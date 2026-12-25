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
	Settings,
	ShieldCheck,
	Wrench,
} from "lucide-react";
import { useState } from "react";
import { ConfirmDialog } from "@/design-system/components/ConfirmDialog";
import { cn } from "@/lib/utils";
import { useShell, ViewerBody } from "../context";
import { InspectorToggle } from "../InspectorToggle";
import type { RailAction } from "../Rail";
import type { StatusItem } from "../StatusBar";
import type { View, ViewRegion, ViewRegistry } from "../views";

/** A small control, 28 px high: the size a first row, a toolbar and a selection bar hold. */
const CONTROL =
	"min-h-(--control-min-height-sm) rounded-sm border border-line-2 bg-ink-3 px-2 text-xs text-chalk";

/** A row of a list, as `ListRow` draws it: a control as wide as the region, whose words keep the region's inset. */
const ROW =
	"focus-inside w-full px-(--region-inset) py-1 text-left text-sm hover:bg-ink-3";

const rows = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

function Lines({ name, count = 40 }: { name: string; count?: number }) {
	return (
		<div data-stand-in={name}>
			<p className="px-(--region-inset) py-1 text-sm text-quiet">
				Stand-in: {name}. It holds nothing; it is here to give the frame a view.
			</p>
			<ul>
				{rows(count).map((i) => (
					<li key={i} className="px-(--region-inset) py-1 text-sm">
						{name} row {i}
					</li>
				))}
			</ul>
		</div>
	);
}

/** A control that asks first, as Remove does: its dialog lies over the region it is in, which may be a sheet. */
function QuestionStandIn() {
	const [open, setOpen] = useState(false);
	const close = () => setOpen(false);
	return (
		<div className="px-(--region-inset) py-1">
			<button type="button" onClick={() => setOpen(true)} className={CONTROL}>
				Stand-in question
			</button>
			<ConfirmDialog
				open={open}
				onCancel={close}
				onConfirm={close}
				content={{
					title: "Stand-in: go on?",
					consequence: "Nothing happens. It is here to open a dialog.",
					safeConsequence: "Nothing changes.",
					undo: "There is nothing to undo.",
					undoable: true,
					confirmLabel: "Go on",
					cancelLabel: "Keep it",
				}}
			/>
		</div>
	);
}

/** Settings leaves a trace for the tests. */
export const RAIL_FOOT: RailAction[] = [
	{
		id: "settings",
		label: "Settings",
		icon: Settings,
		shortcut: "Mod+,",
		onSelect: () => {
			document.body.dataset.standInAction = "settings";
		},
	},
];

/** A tree with one folder and some resources: opening a resource closes a sheet, expanding the folder does not. */
function ExplorerStandIn() {
	const { resourceOpened } = useShell();
	const [open, setOpen] = useState(false);
	const [opened, setOpened] = useState<string | null>(null);
	return (
		<div data-stand-in="Explorer">
			<p className="px-(--region-inset) py-1 text-sm text-quiet">
				Stand-in: Explorer. A folder and some resources.
			</p>
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen((v) => !v)}
				className={cn(ROW, "flex items-center gap-1.5")}
			>
				<Folder aria-hidden className="size-4" /> A folder
			</button>
			{open && (
				<ul>
					{rows(3).map((i) => (
						<li key={i} className="py-1 pl-8 pr-(--region-inset) text-sm">
							In the folder {i}
						</li>
					))}
				</ul>
			)}
			<ul>
				{rows(40).map((i) => (
					<li key={i}>
						<button
							type="button"
							onClick={() => {
								setOpened(`Resource ${i}`);
								resourceOpened();
							}}
							className={ROW}
						>
							Resource {i}
						</button>
					</li>
				))}
			</ul>
			<p
				aria-live="polite"
				className="px-(--region-inset) py-1 text-xs text-quiet"
				data-opened
			>
				{opened ? `Opened: ${opened}` : "Nothing opened"}
			</p>
			<QuestionStandIn />
		</div>
	);
}

/** A field: typing in it is searching, and it does not close a sheet. */
function SearchStandIn() {
	const [query, setQuery] = useState("");
	return (
		<div data-stand-in="Search">
			<p className="px-(--region-inset) py-1 text-sm text-quiet">
				Stand-in: Search.
			</p>
			<div className="px-(--region-inset) py-1">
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
						<li key={i} className="px-(--region-inset) py-1 text-sm">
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
			<div className="focus-room min-h-0 flex-1 overflow-y-auto px-0">
				<p className="px-(--region-inset) py-1 text-sm text-quiet">
					Stand-in: Agent panel, {shown.agent.short ? "short" : "tall"} (
					{Math.round(shown.agent.height)} px high).
				</p>
				<ul>
					{rows(40).map((i) => (
						<li key={i} className="px-(--region-inset) py-1 text-sm">
							Message {i}
						</li>
					))}
				</ul>
			</div>
			<div className="shrink-0 border-t border-line px-(--region-inset) py-2">
				<textarea
					aria-label="Stand-in composer"
					data-initial-focus
					rows={shown.agent.short ? 1 : 3}
					className="block w-full resize-none rounded-sm border border-line-2 bg-ink-3 px-2 py-1 text-sm"
				/>
			</div>
		</div>
	);
}

function InspectorStandIn() {
	return (
		<div data-stand-in="Inspector">
			<p className="px-(--region-inset) py-1 text-sm text-quiet">
				Stand-in: Inspector.
			</p>
			<div className="px-(--region-inset) py-1">
				<button
					type="button"
					data-initial-focus
					className="rounded-sm border border-line-2 bg-ink-3 px-2 py-1 text-sm"
				>
					Stand-in inspector control
				</button>
			</div>
			<QuestionStandIn />
			<ul>
				{rows(40).map((i) => (
					<li key={i} className="px-(--region-inset) py-1 text-sm">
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
			<div className="frame-text flex min-h-(--tab-min-height) shrink-0 items-center gap-2 border-b border-line px-(--region-inset) text-sm">
				<span className="font-medium">Stand-in viewer</span>
				<button type="button" data-initial-focus className={CONTROL}>
					Stand-in tool
				</button>
				{/* The command field of piece C calls the same function. */}
				<button type="button" onClick={resetLayout} className={CONTROL}>
					Reset layout
				</button>
				{/* A view that binds keys of its own marks the part that does, and names them, as an editor does: Mod+B and Mod+I are
				    bold and italic in a document. The mark is on a wrapper and focus is inside it, as in a real editor. */}
				<span data-key-scope="editor" data-key-binds="Mod+B Mod+I">
					<input
						aria-label="Stand-in editor"
						placeholder="Stand-in editor"
						className="h-7 w-24 rounded-sm border border-line-2 bg-ink-3 px-1 text-xs"
					/>
				</span>
				{/* Every viewer's toolbar has the inspector's toggle, at its end. */}
				<span className="ml-auto flex items-center">
					<InspectorToggle />
				</span>
			</div>
			<ViewerBody>
				<div
					data-viewer-scroll
					className="focus-room h-full overflow-auto px-0"
				>
					{/* A control at the viewer's right edge, where the inspector's divider meets it. */}
					<div className="px-(--region-inset) flex justify-end py-1">
						<button type="button" className={CONTROL}>
							Stand-in viewer control
						</button>
					</div>
					<p className="px-(--region-inset) py-1 text-sm text-quiet">
						Stand-in: the viewer's body, {Math.round(shown.viewerWidth)} px wide
						{shown.canvas.short ? ", short" : ""}.
					</p>
					<ul>
						{rows(60).map((i) => (
							<li key={i} className="px-(--region-inset) py-1 text-sm">
								Viewer row {i}
							</li>
						))}
					</ul>
				</div>
			</ViewerBody>
			<div className="frame-text flex min-h-(--tab-min-height) shrink-0 items-center justify-between gap-2 border-t border-line px-(--region-inset) py-(--divider-room) text-xs text-quiet">
				<span>Stand-in selection bar</span>
				<button type="button" className={CONTROL}>
					Stand-in selection control
				</button>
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
		startsInField: true,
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
				<QuestionStandIn />
				<div className="px-(--region-inset) py-1.5">
					<input
						data-key-scope="terminal"
						data-initial-focus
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
