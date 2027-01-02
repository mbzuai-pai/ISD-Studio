// Stand-in views for the development page at /?shell. They are plainly stand-ins: a name, a line of text, and enough rows to
// scroll. They give the frame something to host until pieces B to D and the later batches register the real views, and they
// are not in the production build (the page that imports them is loaded under import.meta.env.DEV).
import {
	Box,
	Dna,
	File,
	Folder,
	FolderOpen,
	Shapes,
	Sparkles,
	Table2,
	Wrench,
} from "lucide-react";
import { createContext, useContext, useMemo, useState } from "react";
import { growingButton } from "@/components/ui/button";
import {
	agentName,
	type ShownSession,
	TabStrip,
} from "@/design-system/components";
import { ConfirmDialog } from "@/design-system/components/ConfirmDialog";
import { cn } from "@/lib/utils";
import { AgentPanel } from "../agent/AgentPanel";
import {
	SessionsList,
	SessionsMenu,
	SessionsPanel,
} from "../agent/SessionViews";
import type { AgentSession } from "../agent/session";
import type { Sessions } from "../agent/sessions";
import { CanvasTitleRow, useShell, ViewerBody } from "../context";
import { InspectorToggle } from "../InspectorToggle";
import { type SidebarItem, SidebarList } from "../SidebarList";
import type { View, ViewRegion, ViewRegistry } from "../views";
import {
	type AgentStandInSession,
	type AgentState,
	leadsOut,
} from "./agentStandIn";

/** A small control, 28 px high: the size a viewer's bar and a selection bar hold. */
const CONTROL = growingButton({ size: "sm" });
const FIELD =
	"rounded-md border border-outline bg-transparent px-2 text-sm placeholder:text-quiet";

const rows = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

type Tab = { id: string; name: string };
type CanvasTabs = {
	tabs: Tab[];
	front: string | null;
	open: (id: string, name: string) => void;
	select: (id: string) => void;
	close: (ids: string[]) => void;
};

/** The tabs of the canvas, kept by the page: what is opened from the sidebar or the palette comes in front. */
export function useCanvasTabs(): CanvasTabs {
	const [state, setState] = useState<{ tabs: Tab[]; front: string | null }>({
		tabs: [
			{ id: "viewer", name: "Stand-in viewer" },
			{ id: "second", name: "Stand-in figure" },
		],
		front: "viewer",
	});
	return useMemo(
		() => ({
			...state,
			open: (id, name) =>
				setState(({ tabs }) => ({
					tabs: tabs.some((tab) => tab.id === id)
						? tabs
						: [...tabs, { id, name }],
					front: id,
				})),
			select: (front) => setState((before) => ({ ...before, front })),
			close: (ids) =>
				setState(({ tabs, front }) => {
					const left = tabs.filter((tab) => !ids.includes(tab.id));
					const at = tabs.findIndex((tab) => tab.id === front);
					return {
						tabs: left,
						front:
							front && !ids.includes(front)
								? front
								: (left[Math.min(at, left.length - 1)]?.id ?? null),
					};
				}),
		}),
		[state],
	);
}

type State = {
	agent: AgentState;
	tabs: CanvasTabs;
	/** The panel's part of it can come from a pretended service. */
	session: Omit<AgentStandInSession, keyof AgentSession> & AgentSession;
	/** Its sessions come from a pretended service too. */
	sessions?: Sessions | null;
};
const StandIns = createContext<State | null>(null);
export const StandInState = StandIns.Provider;
function useStandIns(): State {
	const state = useContext(StandIns);
	if (!state) throw new Error("A stand-in outside the shell page");
	return state;
}

/** The window's own buttons, which the system draws in the app. */
export const WindowButtons = () => (
	<div
		aria-hidden
		data-stand-in-buttons
		className="pointer-events-none fixed top-4 left-4 z-60 flex gap-2"
	>
		{["#ff5f57", "#febc2e", "#28c840"].map((colour) => (
			<span
				key={colour}
				className="size-3 rounded-full"
				style={{ backgroundColor: colour }}
			/>
		))}
	</div>
);

function Lines({ name, count = 40 }: { name: string; count?: number }) {
	return (
		<div data-stand-in={name}>
			<p className="px-(--region-inset) py-1 text-sm text-quiet">
				Stand-in: {name}. It holds nothing; it is here to give the frame a view.
			</p>
			<ul>
				{rows(count).map((i) => (
					<li key={i} className="px-(--region-inset) py-1 text-base">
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

/** What the Data section lists, and the palette too. */
export const RESOURCES = rows(40).map((i) => ({
	id: `resource-${i}`,
	name: `Resource ${i}`,
	icon: i % 7 === 1 ? Table2 : i % 7 === 3 ? Box : Dna,
	value:
		i % 7 === 1
			? `${100 + 13 * i} records`
			: i % 7 === 3
				? "3D"
				: `${24 + i} nt`,
}));

const rowMenu = (what: string): SidebarItem["menu"] => [
	{
		id: "act",
		label: "Stand-in action",
		onSelect: () => {
			document.body.dataset.standInAction = what;
		},
	},
];

/** Rows that open in the canvas: opening a resource closes a slide-over. */
function useOpening() {
	const { resourceOpened } = useShell();
	const { tabs } = useStandIns();
	return (item: Omit<SidebarItem, "onSelect">): SidebarItem => ({
		...item,
		menu: item.menu ?? rowMenu(item.name),
		current: tabs.front === item.id ? "in view" : undefined,
		onSelect: () => {
			tabs.open(item.id, item.name);
			document.body.dataset.opened = item.name;
			resourceOpened();
		},
	});
}

/** A session's own name, with what it is called before it where the project has more than one. */
const sessionTitle = (session: ShownSession, name: string) =>
	session.started > 1 ? `${agentName(session)} · ${name}` : name;

function SessionsStandIn() {
	const { sessions } = useStandIns();
	return sessions ? <SessionsList sessions={sessions} /> : <TwoSessions />;
}
function TwoSessions() {
	const { agent, session } = useStandIns();
	const { openAgentAt } = useShell();
	const { started } = session;
	return (
		<SidebarList
			label="Sessions"
			items={[
				{
					id: "session-1",
					name: sessionTitle({ number: 1, started }, "Stand-in session"),
					icon: Sparkles,
					current: "in the panel",
					state:
						agent === "needs-you"
							? "needs you"
							: agent === "working"
								? "working"
								: undefined,
					onSelect: () => {
						// It is in the panel already: the panel comes, with the person at what waits for them, or else at the message box.
						document.body.dataset.standInAction = "session";
						openAgentAt(agent === "needs-you" ? "request" : "composer");
					},
				},
				...(started > 1
					? [
							{
								id: "session-2",
								name: sessionTitle(
									{ number: 2, started },
									"Another session with a long name",
								),
								icon: Sparkles,
								value: "1 d",
								description: "Last used on 24 December 2026",
								menu: rowMenu("session"),
								onSelect: leadsOut("Session", "the other session opens here"),
							},
						]
					: []),
			]}
		/>
	);
}

/** A folder and some resources: opening a resource closes a slide-over, opening the folder does not. */
function DataStandIn() {
	const opening = useOpening();
	const [open, setOpen] = useState(false);
	return (
		<SidebarList
			label="Data"
			items={[
				{
					id: "folder",
					name: "A folder",
					icon: open ? FolderOpen : Folder,
					expanded: open,
					onSelect: () => setOpen((v) => !v),
				},
				...(open
					? rows(3).map((i) =>
							opening({
								id: `inside-${i}`,
								name: `In the folder ${i}`,
								icon: Dna,
								level: 1,
							}),
						)
					: []),
				// The first tab's resource: what is in view is the state the sidebar is in for most of the day.
				opening({
					id: "viewer",
					name: "Stand-in viewer",
					icon: Dna,
					value: "72 nt",
				}),
				...RESOURCES.map(opening),
			]}
		/>
	);
}

function ArtifactsStandIn() {
	const opening = useOpening();
	return (
		<SidebarList
			label="Artifacts"
			items={[
				opening({
					id: "second",
					name: "Stand-in figure",
					icon: Shapes,
					value: "v2",
				}),
				opening({
					id: "table",
					name: "Stand-in table.csv",
					icon: Table2,
					value: "v1",
				}),
			]}
		/>
	);
}

/** A row, and a field: a person who types in the sidebar keeps their place when the window changes. */
function FilesStandIn() {
	const opening = useOpening();
	return (
		<>
			<SidebarList
				label="Files"
				items={[
					opening({ id: "script", name: "stand_in.py", icon: File }),
					opening({ id: "notes", name: "stand-in.md", icon: File }),
				]}
			/>
			<input
				aria-label="Stand-in sidebar field"
				placeholder="Stand-in field"
				className={cn(FIELD, "mx-2 mt-1 h-7 w-[calc(100%-16px)]")}
			/>
			<QuestionStandIn />
		</>
	);
}

function ToolsStandIn() {
	const opening = useOpening();
	return (
		<SidebarList
			label="Tools"
			items={["Single sequence", "Predict", "Train", "Compare", "Atlas"].map(
				(name) => opening({ id: name, name, icon: Wrench, menu: [] }),
			)}
		/>
	);
}

/** The session's name, which opens the list of sessions. */
function SessionHead() {
	const { sessions, session } = useStandIns();
	const { started } = session;
	if (sessions) return <SessionsMenu sessions={sessions} />;
	return (
		<button
			type="button"
			onClick={leadsOut("Sessions", "the list of sessions opens here")}
			className="focus-inside flex min-h-8 min-w-0 items-center rounded-md px-2 text-base font-medium hover:bg-fill"
		>
			<span className="truncate">
				{sessionTitle({ number: 1, started }, "Stand-in session")}
			</span>
		</button>
	);
}

function AgentStandIn() {
	const { shown } = useShell();
	const { agent, session, sessions } = useStandIns();
	if (sessions) return <SessionsPanel sessions={sessions} />;
	return (
		<div
			data-agent={agent}
			data-short={shown.agent.short || undefined}
			className="h-full"
		>
			<AgentPanel session={session} />
		</div>
	);
}

function InspectorStandIn() {
	return (
		<div data-stand-in="Inspector">
			{/* It comes in where the toggle was, under the pointer that opened the sheet. */}
			<div className="flex justify-end px-(--region-inset) py-1">
				<button type="button" data-initial-focus className={CONTROL}>
					Stand-in inspector control
				</button>
			</div>
			<QuestionStandIn />
			<p className="px-(--region-inset) py-1 text-sm text-quiet">
				Stand-in: Inspector.
			</p>
			<ul>
				{rows(40).map((i) => (
					<li key={i} className="px-(--region-inset) py-1 text-base">
						Property {i}
					</li>
				))}
			</ul>
		</div>
	);
}

/** The canvas: its tabs, and one stand-in viewer for whichever is in front; with no tab, Start. */
export function CanvasStandIn() {
	const { tabs } = useStandIns();
	const front = tabs.tabs.find((tab) => tab.id === tabs.front);
	return (
		// The tab group the inspector's toggle in the bar belongs to.
		<div data-tab-group className="flex min-h-0 flex-1 flex-col">
			<CanvasTitleRow>
				<TabStrip
					label="Canvas tabs"
					className="min-w-0 flex-1"
					tabs={tabs.tabs.map((tab) => ({ ...tab, kind: "record" }))}
					selectedId={tabs.front}
					onSelect={tabs.select}
					onClose={({ tabs: gone }) => tabs.close(gone.map((tab) => tab.id))}
					panelId={() => VIEWER}
				/>
			</CanvasTitleRow>
			{front ? (
				<ViewerStandIn name={front.name} />
			) : (
				<p className="px-(--region-inset) py-3 text-base text-quiet">
					Stand-in Start: no viewer
				</p>
			)}
		</div>
	);
}

/** What the canvas's tabs control: one viewer, for the tab in front. */
const VIEWER = "stand-in-viewer";

/** One stand-in viewer: a bar, a body that holds the inspector, and a selection bar. */
function ViewerStandIn({ name }: { name: string }) {
	const { shown, resetLayout } = useShell();
	const { session } = useStandIns();
	return (
		<div
			id={VIEWER}
			role="tabpanel"
			aria-label={name}
			data-stand-in="Viewer"
			data-canvas-short={shown.canvas.short || undefined}
			className="flex min-h-0 flex-1 flex-col"
		>
			<div className="frame-text flex min-h-(--title-row-height) shrink-0 items-center gap-2 overflow-hidden pr-3 pl-(--region-inset)">
				<span className="min-w-0 shrink truncate text-[15px] font-semibold">
					{name}
				</span>
				<button type="button" data-initial-focus className={CONTROL}>
					Stand-in tool
				</button>
				{/* The palette has the same command. */}
				<button type="button" onClick={resetLayout} className={CONTROL}>
					Reset layout
				</button>
				{/* A view that binds keys of its own marks the part that does, and names them, as an editor does: Mod+B and Mod+I are
				    bold and italic in a document. The mark is on a wrapper and focus is inside it, as in a real editor. */}
				<span
					data-key-scope="editor"
					data-key-binds="Mod+B Mod+I"
					className="min-w-0"
				>
					<input
						aria-label="Stand-in editor"
						placeholder="Stand-in editor"
						className={cn(FIELD, "h-7 w-28 max-w-full")}
					/>
				</span>
				{/* Every viewer's bar has the inspector's toggle, at its end. */}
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
					<div className="flex justify-end px-(--region-inset) py-1">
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
							<li key={i} className="px-(--region-inset) py-1 text-base">
								Viewer row {i}
							</li>
						))}
					</ul>
				</div>
			</ViewerBody>
			<div className="frame-text flex min-h-(--title-row-height) shrink-0 items-center justify-between gap-2 px-(--region-inset) py-(--divider-room) text-sm text-quiet">
				<span>Stand-in selection bar</span>
				{/* It selects the next thing: the composer takes it, or offers it. */}
				<button type="button" onClick={session.select} className={CONTROL}>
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

/** What a hosted view adds to its region's one menu, or a section to its own: a stand-in item that leaves a trace for the tests. */
const action = (what: string): View["menu"] => [
	{
		id: `stand-in-${what}-action`,
		label: "Stand-in action",
		onSelect: () => {
			document.body.dataset.standInAction = what;
		},
	},
];

const standIns: View[] = [
	{
		id: "sessions",
		region: "sidebar",
		title: "Sessions",
		order: 0,
		render: () => <SessionsStandIn />,
	},
	{
		id: "data",
		region: "sidebar",
		title: "Data",
		order: 1,
		menu: action("data"),
		render: () => <DataStandIn />,
	},
	{
		id: "artifacts",
		region: "sidebar",
		title: "Artifacts",
		order: 2,
		render: () => <ArtifactsStandIn />,
	},
	{
		id: "files",
		region: "sidebar",
		title: "Files",
		order: 3,
		render: () => <FilesStandIn />,
	},
	{
		id: "tools",
		region: "sidebar",
		title: "Tools",
		order: 4,
		startsFolded: true,
		render: () => <ToolsStandIn />,
	},
	{
		id: "inspector",
		region: "inspector",
		title: "Inspector",
		menu: action("inspector"),
		render: () => <InspectorStandIn />,
	},
	{
		id: "history",
		region: "dock",
		title: "History",
		order: 0,
		render: () => <Lines name="History" count={30} />,
	},
	{
		id: "jobs",
		region: "dock",
		title: "Jobs",
		order: 1,
		menu: action("dock"),
		render: () => <Lines name="Jobs" count={30} />,
	},
	{
		id: "terminal",
		region: "dock",
		title: "Terminal",
		order: 2,
		render: () => (
			<div>
				<QuestionStandIn />
				<div className="px-(--region-inset) py-1.5">
					<input
						data-key-scope="terminal"
						data-initial-focus
						aria-label="Stand-in terminal"
						placeholder="Stand-in terminal"
						className={cn(FIELD, "h-7 w-40")}
					/>
				</div>
				<Lines name="Terminal" count={30} />
			</div>
		),
	},
	{
		id: "agent",
		region: "agent",
		title: "Agent panel",
		menu: action("agent"),
		head: () => <SessionHead />,
		render: () => <AgentStandIn />,
	},
];

/** Register the stand-ins of the regions that are asked for; returns the function that takes them away. */
export function registerStandIns(
	registry: ViewRegistry,
	regions: readonly ViewRegion[],
	/** Those of which the page has the real ones. */
	but: readonly string[] = [],
) {
	const undo = standIns
		.filter((view) => regions.includes(view.region) && !but.includes(view.id))
		.map((view) => registry.register(view));
	return () => {
		for (const f of undo) f();
	};
}
