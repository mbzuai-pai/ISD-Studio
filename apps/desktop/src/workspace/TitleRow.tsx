// The title row (docs/design/design-system.md, section 4). It is no region of its own to look at: it is the first row of the
// sidebar, the canvas and the agent panel, and what stands at its two ends lies over theirs. The sidebar's toggle follows the
// window's own buttons, and the controls at the right end stand still, whatever is open: both places never change, and what is
// beside them leaves exactly the room they take. Below 868 px it is a row on the floor, with the Canvas | Agent switch in it.
import { CircleX, ListChecks, Square, TriangleAlert } from "lucide-react";
import { type ReactNode, useId, useLayoutEffect, useRef } from "react";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";
import { platformKeys } from "@/design-system/components/Menu";
import { formatShortcut } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import { movesWindow, type ToggleRegion } from "./context";
import { REQUEST_KEY } from "./keys";
import {
	EDGE_COLUMN,
	type Main,
	type ShownLayout,
	TITLE_START,
} from "./layout";
import { keepFocus, ToggleButton, type ToggleState } from "./ToggleButton";

/**
 * What an agent is doing while its panel is closed: it asks for something, it is at work, or its turn has ended and has not been
 * seen. A turn that failed or was stopped has not finished, and says so.
 */
export type AgentStatus =
	| "needs-you"
	| "working"
	| "finished"
	| "failed"
	| "stopped";

export type TitleRowProps = {
	shown: ShownLayout;
	/** The system draws the window's own buttons over the row's start (macOS). */
	windowButtons: boolean;
	toggles: Record<ToggleRegion, ToggleState>;
	onToggle: (region: ToggleRegion) => void;
	/** The sidebar lies over the window: its toggle stays above it, at its place. */
	sidebarOver: boolean;
	onMain: (main: Main) => void;
	/** What waits in each half of the switch, in words: a dot is drawn and the name says it. */
	attention?: { canvas?: string; agent?: string };
	/** The session that runs with no limits, by the name a sentence gives it. */
	noLimits: { session: string } | null;
	onNoLimits: () => void;
	/** Told only while the agent panel is closed: with it open the panel says it. */
	agentStatus: AgentStatus | null;
	onAgentStatus: () => void;
	jobs: number;
	onJobs: () => void;
};

/** The width of the agent panel's header under which the running jobs are a glyph and a number. */
const JOBS_GIVE_WAY = 480;

const Dot = ({ className }: { className?: string }) => (
	<span
		aria-hidden
		className={cn(
			"size-1.75 shrink-0 rounded-full bg-agent forced-colors:bg-[Highlight]",
			className,
		)}
	/>
);

function SwitchPart({
	label,
	pressed,
	attention,
	onPress,
}: {
	label: string;
	pressed: boolean;
	attention?: string;
	onPress: () => void;
}) {
	return (
		<button
			type="button"
			aria-pressed={pressed}
			// The dot is a picture; the name says what it stands for.
			aria-label={attention ? `${label}, ${attention}` : undefined}
			onMouseDown={keepFocus}
			onClick={onPress}
			className={cn(
				"focus-inside inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-base font-medium",
				pressed
					? "bg-ink-2 text-chalk shadow-xs forced-colors:not-focus-visible:outline-2 forced-colors:not-focus-visible:-outline-offset-2 forced-colors:not-focus-visible:outline-[Highlight]"
					: "text-word-2 hover:text-chalk",
			)}
		>
			{label}
			{attention && (
				<span data-slot="attention-dot" className="inline-flex">
					<Dot />
				</span>
			)}
		</button>
	);
}

/** A word of the title row that leads somewhere: a pill of 28 px, bare until it is pointed at. */
function TitleWord({
	opens,
	says,
	shortcut,
	className,
	onPress,
	children,
	...props
}: {
	/** The region it opens. */
	opens: "agent" | "dock";
	/** Its tooltip, where the words in the row are not all there is to say. */
	says?: string;
	/** The key that leads there too. */
	shortcut?: string;
	className?: string;
	onPress: () => void;
	children: ReactNode;
	"aria-label"?: string;
	"aria-describedby"?: string;
	"data-slot": string;
}) {
	return (
		<Tooltip
			content={says}
			disabled={!says}
			shortcut={shortcut && <Kbd>{formatShortcut(shortcut)}</Kbd>}
			side="bottom"
			clearRight={EDGE_COLUMN}
		>
			<button
				type="button"
				data-opens={opens}
				aria-keyshortcuts={shortcut && platformKeys(shortcut)}
				onMouseDown={keepFocus}
				onClick={onPress}
				className={cn(
					"inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-sm hover:bg-fill",
					className,
				)}
				{...props}
			>
				{children}
			</button>
		</Tooltip>
	);
}

const agentWords: Record<AgentStatus, string> = {
	"needs-you": "Agent needs you",
	working: "Agent working",
	finished: "Agent finished",
	failed: "Agent failed",
	stopped: "Agent stopped",
};

/** The agent's state, while its panel is closed. Pressing it opens the panel and goes to the request, the live line or the answer. */
export function AgentState({
	status,
	onPress,
}: {
	status: AgentStatus;
	onPress: () => void;
}) {
	return (
		<TitleWord
			data-slot="agent-state"
			opens="agent"
			{...(status === "needs-you" && {
				says: "Go to the request",
				shortcut: REQUEST_KEY,
			})}
			onPress={onPress}
			className={cn(
				"font-medium",
				status === "failed"
					? "text-danger"
					: status === "stopped"
						? "text-word-2"
						: "text-agent",
			)}
		>
			{status === "failed" ? (
				<CircleX aria-hidden className="size-3.5 shrink-0" />
			) : status === "stopped" ? (
				<Square aria-hidden className="size-3 shrink-0 fill-current" />
			) : (
				<Dot
					className={
						status === "working" ? "motion-safe:animate-pulse-dot" : undefined
					}
				/>
			)}
			{agentWords[status]}
		</TitleWord>
	);
}

export function TitleRow({
	shown,
	windowButtons,
	toggles,
	onToggle,
	sidebarOver,
	onMain,
	attention,
	noLimits,
	onNoLimits,
	agentStatus,
	onAgentStatus,
	jobs,
	onJobs,
}: TitleRowProps) {
	const { own, words, controls } = shown.titleRow;
	const at = TITLE_START[windowButtons ? "buttons" : "none"].toggle;
	const end = useRef<HTMLDivElement>(null);
	const limitsId = useId();
	const running = `${jobs} ${jobs === 1 ? "job" : "jobs"} running`;
	const limits =
		noLimits && `Commands in ${noLimits.session} run without limits`;
	// The jobs give way before the session's name does: beside a header that is not wide they are their number.
	const jobWords =
		words &&
		!(shown.agent.placement === "docked" && shown.agent.width < JOBS_GIVE_WAY);
	// What lies left of the controls at the right end leaves the width they take: it is measured, and the rows read it.
	useLayoutEffect(() => {
		const el = end.current;
		const shell = el?.closest<HTMLElement>("[data-shell]");
		if (!el || !shell) return;
		const tell = () =>
			shell.style.setProperty("--title-end", `${el.offsetWidth + 22}px`);
		tell();
		const observer = new ResizeObserver(tell);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);
	// One press per control, and the controls lie over the rows under them: nothing between them takes the pointer, and a press
	// there is the row's, which moves the window.
	return (
		<section
			data-region="titlerow"
			aria-label="Window"
			{...(own ? movesWindow(windowButtons) : undefined)}
			className={cn(
				"focus-inside frame-text flex h-(--title-row-height) items-center",
				own
					? "relative min-w-0 [--fill:var(--ink-4)]"
					: "pointer-events-none absolute inset-x-0 top-0 *:pointer-events-auto",
			)}
			style={{ paddingLeft: at }}
		>
			{toggles.sidebar.offered && (
				<div
					className={cn(
						"relative [--fill:var(--ink-4)]",
						sidebarOver ? "z-45" : "z-26",
					)}
				>
					<ToggleButton
						region="sidebar"
						state={toggles.sidebar}
						onToggle={onToggle}
					/>
				</div>
			)}
			{shown.titleRow.switch && (
				<fieldset
					data-slot="main-switch"
					className="mx-auto flex shrink-0 items-center gap-0.5 rounded-[10px] border-0 bg-ink-4 p-0.5 forced-colors:border"
				>
					<legend className="sr-only">Canvas or agent</legend>
					<SwitchPart
						label="Canvas"
						pressed={shown.main === "canvas"}
						attention={attention?.canvas}
						onPress={() => onMain("canvas")}
					/>
					<SwitchPart
						label="Agent"
						pressed={shown.main === "agent"}
						attention={attention?.agent}
						onPress={() => onMain("agent")}
					/>
				</fieldset>
			)}
			<div
				ref={end}
				data-slot="title-end"
				className={cn(
					"z-26 flex items-center gap-0.5",
					own ? "relative mr-2.5" : "absolute right-2.5",
					own && !shown.titleRow.switch && "ml-auto",
				)}
			>
				{limits && (
					<>
						<TitleWord
							data-slot="no-limits"
							opens="agent"
							says={limits}
							onPress={onNoLimits}
							aria-describedby={limitsId}
							className="px-1.5 font-medium text-warning"
						>
							<TriangleAlert aria-hidden className="size-4" />
							<span className={words ? undefined : "sr-only"}>No limits</span>
						</TitleWord>
						<span id={limitsId} className="sr-only">
							{limits}
						</span>
					</>
				)}
				{agentStatus && (
					<AgentState status={agentStatus} onPress={onAgentStatus} />
				)}
				{jobs > 0 && controls && (
					<TitleWord
						data-slot="running-jobs"
						opens="dock"
						onPress={onJobs}
						says={running}
						aria-label={running}
						className="text-quiet hover:text-chalk"
					>
						<ListChecks aria-hidden className="size-4" />
						{jobWords ? `${jobs} ${jobs === 1 ? "job" : "jobs"}` : jobs}
					</TitleWord>
				)}
				{(["dock", "agent"] as const)
					// Below 868 px the agent panel is the switch's second half, not a toggle.
					.filter(
						(region) =>
							toggles[region].offered &&
							(region === "agent" ? !shown.titleRow.switch : controls),
					)
					.map((region) => (
						<ToggleButton
							key={region}
							region={region}
							state={toggles[region]}
							onToggle={onToggle}
						/>
					))}
			</div>
		</section>
	);
}
