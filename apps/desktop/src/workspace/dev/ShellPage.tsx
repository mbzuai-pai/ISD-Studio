// The development page for the workspace shell's frame: `npm run dev`, then open /?shell. Not in the production build.
//
// Query: `project` (the project key; default alpha), `hosted` (the regions that have a view, comma separated, from sidebar,
// inspector, dock and agent; default all), `canvas=start` (a canvas with no viewer, as Start has), `buttons=none` (a window whose
// title bar the system draws above the page, as on Windows and Linux), `agent` (needs-you, working, finished, failed, stopped or
// idle: what the agent is doing; default needs-you), `requests` (2: two wait at once; then-question: a question behind a command; long: a long one; hiding: one that hides what it does; key, own-sign and maybe-key: one with the sign of a hidden part, by Studio, by the agent, or not known by whom; files, folder, rerun, part, input, address, permissions, tool, question, several (questions at once), secret (a question for one), choice and other: the kinds that are no command to start), `stop=slow` (the agent does not react to Stop),
// `sessions=1` (the project has started one session; two when left out), `jobs` (how many run; default 2), `limits=none` (a session uses No limits), `notice=service` (the service has stopped),
// `became` (what became of an answer or of a message, `BECAME` in agentStandIn: not-given and unrecorded with a session that waits, what may have been sent with agent=finished, the others with agent=failed),
// `says=report` (it says at the end what it found, with headings, a list, a table and code; with agent=working it is writing that; `links`, two of which name another place than they lead to, or `steps`),
// `service=steer|queue|none` (the agent panel is fed by a pretended service, as the window will be by the real one: its runtime
// takes a message while a turn runs, queues it, or does not take it; `serviceStandIn.ts` says what the messages do, and
// `window.shellDev.service` is that service; `agent` and what goes with it have no effect then),
// `service=sessions` (as that, with all the sessions of a project, which `sessionsStandIn.ts` keeps: `has` is how many there are at
// the start, and `offers` what is there to start one with: ready, api-key, signed-out, not-installed,
// other-version, asks-first (no limits of the project) or unreachable (the service does not say);
// `window.shellDev.sessions` is that service),
// `explorer=some|nothing|many` (Data, Results and Files list a made-up project, which `projectStandIn.ts` keeps, and
// `window.shellDev.files` changes it from outside),
// `theme=light|dark`. The project's menu changes the
// same things while the page runs. `window.shellDev` lets a test register and take away the views of a region.
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
	LooksUpContext,
	looksUpWith,
	type Mention,
	type MenuEntry,
	useAnnouncer,
} from "@/design-system/components";
import { setThemePreference } from "@/design-system/theme";
import { AgentStrip } from "../agent/AgentPanel";
import { newSessionIn, SessionsStrip } from "../agent/SessionViews";
import { CanvasTitleRow } from "../context";
import {
	ExplorerSections,
	type Opened,
	useExplorerSearch,
} from "../explorer/ExplorerViews";
import { Explorer } from "../explorer/explorer";
import { InspectorSection } from "../inspector/Inspector";
import { Inspections } from "../inspector/inspections";
import { inShort } from "../inspector/words";
import { Shell } from "../Shell";
import { createViewRegistry, type ViewRegion } from "../views";
import {
	type AgentState,
	type Asks,
	BECAME,
	type Became,
	leadsOut,
	type Says,
	type AgentStandInSession as Session,
	useAgentStandIn,
} from "./agentStandIn";
import { draws, lookFor, lookUp } from "./names";
import { type ProjectStandIn, projectStandIn, THINGS } from "./projectStandIn";
import type { ServiceStandIn } from "./serviceStandIn";
import { OFFERS, type SessionsStandIn } from "./sessionsStandIn";
import {
	CanvasStandIn,
	RESOURCES,
	registerStandIns,
	StandInState,
	useCanvasTabs,
	WindowButtons,
} from "./standIns";
import { useServiceStandIn } from "./useServiceStandIn";
import { useSessionsStandIn } from "./useSessionsStandIn";

const ALL: ViewRegion[] = ["sidebar", "inspector", "dock", "agent"];

declare global {
	interface Window {
		shellDev?: {
			hide: (region: ViewRegion) => void;
			show: (region: ViewRegion) => void;
			/** Another request comes while one waits. */
			ask: () => void;
			/** The request that waits asks for another command under the same id, or for the same one in another folder. */
			askInstead: (as?: string | { own: number }) => void;
			/** The turn that runs ends, and not as Done. */
			end: (how: "failed" | "interrupted") => void;
			/** The runtime takes back the request that is shown, and another one waits. */
			withdraw: () => void;
			/** What the last message refers to: the one that is held, or the last that was sent. */
			referred: () => readonly Mention[] | undefined;
			/** The project has another figure by now. */
			draws: (name: string) => void;
			/** The pretended service that feeds the panel, with `service=…`. */
			service: ServiceStandIn;
			/** The one with several sessions, with `service=sessions`. */
			sessions: SessionsStandIn;
			/** The project that the explorer lists, with `explorer=…`. */
			files?: ProjectStandIn;
			/** Something of that project that no list has: a record, an experiment, a job. */
			opens: (kind: "record" | "experiment" | "job") => void;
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
	agent: ["needs-you", "working", "finished", "failed", "stopped", "idle"],
	requests: [
		"1",
		"2",
		"long",
		"hiding",
		"hiding-folder",
		"four-choices",
		"key",
		"own-sign",
		"maybe-key",
		"files",
		"folder",
		"rerun",
		"part",
		"input",
		"address",
		"permissions",
		"tool",
		"question",
		"several",
		"secret",
		"choice",
		"other",
	],
	sessions: ["1", "2"],
	limits: ["none"],
	stop: ["slow"],
	became: BECAME,
	says: ["report", "links", "steps", "cites"],
	notice: ["service"],
	service: ["steer", "queue", "none", "sessions"],
	offers: [...Object.keys(OFFERS), "unreachable"],
	has: null,
	explorer: ["some", "nothing", "many"],
	theme: ["light", "dark"],
};

const AGENT_WORDS: Record<AgentState, string> = {
	"needs-you": "Agent needs you",
	working: "Agent working",
	finished: "Agent finished",
	failed: "Agent failed",
	stopped: "Agent stopped",
	idle: "Agent idle",
};

/** What a stand-in command does where the frame does the rest: it leaves a trace for the tests. */
const trace = (what: string) => () => {
	document.body.dataset.standInAction = what;
};
/** What is waiting in the agent's half of the switch. */
const ATTENTION: Partial<Record<AgentState, string>> = {
	"needs-you": "a request is waiting",
	finished: "a turn has ended",
	failed: "a turn has failed",
};

const LOOKS_UP = looksUpWith(lookUp);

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
	const [started, setStarted] = useState(Number(query.get("sessions") ?? 2));
	const [jobs, setJobs] = useState(Number(query.get("jobs") ?? 2));
	const [stopped, setStopped] = useState(query.get("notice") === "service");
	const registry = useMemo(() => createViewRegistry(), []);
	const [hosted] = useState(() => {
		const asked = query.get("hosted");
		return asked === null
			? ALL
			: (asked.split(",").filter(Boolean) as ViewRegion[]);
	});
	const [announcer, say] = useAnnouncer();
	const dev =
		useRef<
			Pick<
				Session,
				"askMore" | "askInstead" | "end" | "withdrawFirst" | "turns" | "held"
			>
		>(null);
	const serving = useRef<ServiceStandIn>(null);
	const opener = useRef<(kind: "record" | "experiment" | "job") => void>(null);
	const serves = useRef<SessionsStandIn>(null);
	const [listed] = useState(() => {
		const has = query.get("explorer") as "some" | null;
		if (!has) return undefined;
		const files = projectStandIn(has);
		const explorer = new Explorer(files.routes, 1);
		return {
			files,
			explorer,
			inspections: new Inspections(files.routes, 1, explorer),
		};
	});
	useEffect(() => {
		const undo = new Map<ViewRegion, () => void>();
		const show = (region: ViewRegion) => {
			if (!undo.has(region))
				undo.set(
					region,
					registerStandIns(
						registry,
						[region],
						listed ? ["data", "artifacts", "files", "inspector"] : [],
					),
				);
		};
		const hide = (region: ViewRegion) => {
			undo.get(region)?.();
			undo.delete(region);
		};
		for (const region of hosted) show(region);
		window.shellDev = {
			hide,
			show,
			ask: () => dev.current?.askMore(),
			askInstead: (as) => dev.current?.askInstead(as),
			end: (how) => dev.current?.end(how),
			withdraw: () => dev.current?.withdrawFirst(),
			referred: () =>
				(dev.current?.held ?? dev.current?.turns.at(-1)?.words)?.mentions,
			draws,
			files: listed?.files,
			opens: (kind) => opener.current?.(kind),
			get service() {
				return serving.current as ServiceStandIn;
			},
			get sessions() {
				return serves.current as SessionsStandIn;
			},
		};
		return () => {
			for (const region of [...undo.keys()]) hide(region);
			delete window.shellDev;
		};
	}, [registry, hosted, listed]);

	const tabs = useCanvasTabs();
	opener.current = (kind) =>
		tabs.open(THINGS[kind], kind === "record" ? "UTR00012" : kind);
	const names = tabs.tabs.map((tab) => tab.name);
	const host = useMemo(
		() => ({
			front: tabs.front ?? undefined,
			root: "/projects/utr-study",
			say,
			onOpen: ({ ref, name, at }: Opened) =>
				tabs.open(ref, at ? `${name} · ${inShort(at)}` : name),
		}),
		[tabs, say],
	);
	const session = useAgentStandIn({
		state: agent,
		onState: setAgent,
		limits: query.get("limits") === "none" ? "full" : "project",
		asks,
		slowStop: query.get("stop") === "slow",
		became: (query.get("became") as Became | null) ?? undefined,
		says: (query.get("says") as Says | null) ?? undefined,
		started,
		tabs: names,
		say,
	});
	const { noLimits } = session;
	dev.current = session;
	const served = query.get("service");
	// A pretended service takes references along only where it is asked to.
	const looks = query.has("refers") ? lookFor : undefined;
	const several = useSessionsStandIn(
		served === "sessions"
			? {
					project: project === "beta" ? 2 : 1,
					offers: query.get("offers"),
					has: Number(query.get("has") ?? 0),
				}
			: null,
		say,
		looks,
	);
	const takes = (served === "sessions" ? null : served) as Parameters<
		typeof useServiceStandIn
	>[0];
	const followed = useServiceStandIn(takes, say, looks);
	serving.current = followed.service;
	// What is no part of the panel stays as it is: how many sessions there are, and the trace of the canvas.
	const shown = {
		...session,
		...(served && { refers: undefined }),
		...(takes && followed.session),
	};
	serves.current = several.service;
	const attention =
		ATTENTION[several.sessions ? (several.status ?? "idle") : agent];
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
			id: "sessions",
			label: "Two sessions",
			checked: started > 1,
			// What the project has started it has started: a number once shown stays.
			unavailable: started > 1 ? "The first keeps its number" : undefined,
			onCheckedChange: () => setStarted(2),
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
			onCheckedChange: session.setNoLimits,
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
	const search = useExplorerSearch(listed?.explorer, host);
	const inFront = useMemo(() => {
		const tab = tabs.tabs.find(({ id }) => id === tabs.front);
		return tab?.id.startsWith("isd:")
			? { ref: tab.id, name: tab.name }
			: undefined;
	}, [tabs]);
	const inside = (shell: ReactNode) =>
		listed ? (
			<ExplorerSections
				registry={registry}
				explorer={listed.explorer}
				host={host}
			>
				<InspectorSection
					registry={registry}
					inspections={listed.inspections}
					front={inFront}
					host={host}
				>
					{shell}
				</InspectorSection>
			</ExplorerSections>
		) : (
			shell
		);
	return (
		<TooltipProvider delayDuration={300}>
			<StandInState
				value={{ agent, tabs, session: shown, sessions: several.sessions }}
			>
				{several.hosts}
				<LooksUpContext value={LOOKS_UP}>
					{inside(
						<Shell
							projectKey={project}
							registry={registry}
							project={{ name: `Stand-in ${project}`, menu: projectMenu }}
							onNewSession={
								several.sessions
									? newSessionIn(several.sessions)
									: leadsOut("New session", "a new session opens here")
							}
							onSettings={leadsOut("Settings", "Settings open here")}
							palette={[
								...several.entries,
								...(listed
									? search.palette
									: RESOURCES.map((item) => ({
											id: item.id,
											group: "Data",
											label: item.name,
											icon: item.icon,
											value: item.value,
											onSelect: () => tabs.open(item.id, item.name),
										}))),
							]}
							onFind={search.onFind}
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
							composerStrip={
								several.sessions ? (
									<SessionsStrip sessions={several.sessions} />
								) : (
									<AgentStrip session={shown} />
								)
							}
							agentStatus={
								several.sessions
									? several.status
									: agent === "idle"
										? null
										: agent
							}
							onAgentStatus={() => {
								const waits = several.sessions?.waitsElsewhere();
								if (waits) flushSync(() => several.sessions?.showOpened(waits));
							}}
							noLimits={
								noLimits
									? { session: session.name, onOpen: trace("no limits") }
									: null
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
							attention={attention ? { agent: attention } : undefined}
							windowButtons={buttons}
						/>,
					)}
				</LooksUpContext>
				{buttons && <WindowButtons />}
				{announcer}
				{/* Under the title row, over the canvas: away from the composer and from the answers of a request. */}
				<Toaster
					position="top-center"
					offset={{ top: 56 }}
					mobileOffset={{ top: 56 }}
					visibleToasts={1}
					duration={2500}
				/>
			</StandInState>
		</TooltipProvider>
	);
}
