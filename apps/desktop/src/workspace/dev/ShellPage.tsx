// The development page for the workspace shell's frame: `npm run dev`, then open /?shell. Not in the production build.
//
// Query: `project` (the project key; default alpha), `hosted` (the regions that have a view, comma separated, from sidebar,
// inspector, dock and agent; default all), `canvas=start` (a canvas with no viewer, as Start has), `buttons=none` (a window whose
// title bar the system draws above the page, as on Windows and Linux), `agent` (needs-you, working, finished or idle: what the
// agent is doing; default needs-you), `requests` (2: two wait at once; long: a long one; hiding: one that hides what it does),
// `jobs` (how many run; default 2), `limits=none` (a session uses No limits), `notice=service` (the service has stopped),
// `theme=light|dark`. The project's menu changes the
// same things while the page runs. `window.shellDev` lets a test register and take away the views of a region.
import { useEffect, useMemo, useRef, useState } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { MenuEntry } from "@/design-system/components";
import { setThemePreference } from "@/design-system/theme";
import { CanvasTitleRow } from "../context";
import { Shell } from "../Shell";
import { createViewRegistry, type ViewRegion } from "../views";
import {
	type AgentState,
	type Asks,
	StripStandIn,
	useAgentStandIn,
} from "./agentStandIn";
import {
	CanvasStandIn,
	RESOURCES,
	registerStandIns,
	StandInState,
	useCanvasTabs,
	WindowButtons,
} from "./standIns";

const ALL: ViewRegion[] = ["sidebar", "inspector", "dock", "agent"];

declare global {
	interface Window {
		shellDev?: {
			hide: (region: ViewRegion) => void;
			show: (region: ViewRegion) => void;
			/** Another request comes while one waits. */
			ask: () => void;
		};
	}
}

/** The options of the page, and what each may be. What is not here is a mistake in a test or a link, and the page says so. */
const OPTIONS: Record<string, readonly string[] | null> = {
	shell: null,
	project: null,
	hosted: null,
	jobs: null,
	canvas: ["start"],
	buttons: ["none"],
	agent: ["needs-you", "working", "finished", "failed", "idle"],
	requests: ["1", "2", "long", "hiding"],
	limits: ["none"],
	notice: ["service"],
	theme: ["light", "dark"],
};

const AGENT_WORDS: Record<AgentState, string> = {
	"needs-you": "Agent needs you",
	working: "Agent working",
	finished: "Agent finished",
	failed: "Agent finished, the turn failed",
	idle: "Agent idle",
};

/** What a stand-in command does: it leaves a trace for the tests. */
const trace = (what: string) => () => {
	document.body.dataset.standInAction = what;
};

export function ShellPage() {
	const query = useMemo(() => new URLSearchParams(location.search), []);
	useMemo(() => {
		for (const [key, value] of query) {
			const allowed = OPTIONS[key];
			if (allowed === undefined)
				console.error(`The shell page has no option "${key}"`);
			else if (allowed && !allowed.includes(value))
				console.error(`The shell page's "${key}" cannot be "${value}"`);
		}
	}, [query]);
	const theme = query.get("theme");
	useMemo(() => {
		if (theme === "light" || theme === "dark") setThemePreference(theme);
	}, [theme]);
	const [project, setProject] = useState(query.get("project") ?? "alpha");
	const [agent, setAgent] = useState<AgentState>(() => {
		const asked = query.get("agent") as AgentState | null;
		return asked && asked in AGENT_WORDS ? asked : "needs-you";
	});
	const [asks, setAsks] = useState<Asks>(
		(query.get("requests") as Asks | null) ?? "1",
	);
	const [jobs, setJobs] = useState(Number(query.get("jobs") ?? 2));
	const [noLimits, setNoLimits] = useState(query.get("limits") === "none");
	const [stopped, setStopped] = useState(query.get("notice") === "service");
	const registry = useMemo(() => createViewRegistry(), []);
	const [hosted] = useState(() => {
		const asked = query.get("hosted");
		return asked === null
			? ALL
			: (asked.split(",").filter(Boolean) as ViewRegion[]);
	});
	const askMore = useRef(() => {});
	useEffect(() => {
		const undo = new Map<ViewRegion, () => void>();
		const show = (region: ViewRegion) => {
			if (!undo.has(region))
				undo.set(region, registerStandIns(registry, [region]));
		};
		const hide = (region: ViewRegion) => {
			undo.get(region)?.();
			undo.delete(region);
		};
		for (const region of hosted) show(region);
		window.shellDev = { hide, show, ask: () => askMore.current() };
		return () => {
			for (const region of [...undo.keys()]) hide(region);
			delete window.shellDev;
		};
	}, [registry, hosted]);

	const tabs = useCanvasTabs();
	const names = tabs.tabs.map((tab) => tab.name);
	const session = useAgentStandIn({
		state: agent,
		onState: setAgent,
		noLimits,
		asks,
		tabs: names,
	});
	askMore.current = session.askMore;
	const projectMenu: MenuEntry[] = [
		{ type: "heading", id: "h-project", label: "Stand-in projects" },
		...["alpha", "beta"].map(
			(key): MenuEntry => ({
				type: "radio",
				id: key,
				label: `Project ${key}`,
				checked: project === key,
				onSelect: () => setProject(key),
			}),
		),
		{ type: "separator", id: "sep-1" },
		{ type: "heading", id: "h-window", label: "What the window tells" },
		...(Object.keys(AGENT_WORDS) as AgentState[]).map(
			(key): MenuEntry => ({
				type: "radio",
				id: key,
				label: AGENT_WORDS[key],
				checked: agent === key,
				onSelect: () => setAgent(key),
			}),
		),
		{ type: "separator", id: "sep-2" },
		{
			type: "check",
			id: "requests",
			label: "Two requests at once",
			checked: asks === "2",
			onCheckedChange: (on) => setAsks(on ? "2" : "1"),
		},
		{
			type: "check",
			id: "long",
			label: "A long request",
			checked: asks === "long",
			onCheckedChange: (on) => setAsks(on ? "long" : "1"),
		},
		{
			type: "check",
			id: "jobs",
			label: "Two jobs running",
			checked: jobs > 0,
			onCheckedChange: (on) => setJobs(on ? 2 : 0),
		},
		{
			type: "check",
			id: "limits",
			label: "No limits",
			checked: noLimits,
			onCheckedChange: setNoLimits,
		},
		{
			type: "check",
			id: "service",
			label: "Service stopped",
			checked: stopped,
			onCheckedChange: setStopped,
		},
	];

	const buttons = query.get("buttons") !== "none";
	return (
		<TooltipProvider delayDuration={300}>
			<StandInState value={{ agent, tabs, session }}>
				<Shell
					projectKey={project}
					registry={registry}
					project={{ name: `Stand-in ${project}`, menu: projectMenu }}
					onNewSession={trace("new session")}
					onSettings={trace("settings")}
					palette={RESOURCES.map((item) => ({
						id: item.id,
						group: "Data",
						label: item.name,
						icon: item.icon,
						value: item.value,
						onSelect: () => tabs.open(item.id, item.name),
					}))}
					canvas={
						query.get("canvas") === "start" ? (
							<>
								<CanvasTitleRow>{null}</CanvasTitleRow>
								<p className="px-(--region-inset) py-3 text-base text-quiet">
									Stand-in Start: no viewer
								</p>
							</>
						) : (
							<CanvasStandIn />
						)
					}
					composerStrip={<StripStandIn session={session} />}
					agentStatus={
						agent === "idle" ? null : agent === "failed" ? "finished" : agent
					}
					noLimits={
						noLimits ? { session: "Agent 1", onOpen: trace("no limits") } : null
					}
					runningJobs={jobs}
					notice={
						stopped
							? {
									text: "Studio's service stopped. You can read what is open; nothing can run or be saved.",
									action: {
										label: "Restart",
										onSelect: () => setStopped(false),
									},
								}
							: null
					}
					attention={
						agent === "needs-you"
							? { agent: "a request is waiting" }
							: agent === "finished" || agent === "failed"
								? { agent: "a turn has ended" }
								: undefined
					}
					windowButtons={buttons}
				/>
				{buttons && <WindowButtons />}
			</StandInState>
		</TooltipProvider>
	);
}
