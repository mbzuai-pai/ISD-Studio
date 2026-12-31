// How a turn looks (docs/design/workspace-interaction.md, sections 3, 5 and 6; docs/design/design-system.md, sections 4 to 6).
// The person's message is a bubble at the right; what the agent says stands on the sheet without a box; what it does is a quiet
// line that opens. These components draw what they are given: which turn there is and what is true of it now is the host's.
import { ChevronRight, Ellipsis, TriangleAlert } from "lucide-react";
import {
	type ReactNode,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { growingButton } from "@/components/ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
	AgentLine,
	AgentText,
	firstLine,
	signsBy,
	WhoseSigns,
} from "./AgentText";
import { CopyButton, type CopyButtonProps } from "./CopyButton";
import { Markdown } from "./Markdown";
import { DropdownMenu, type MenuEntry } from "./Menu";
import type { TurnLine } from "./turnLines";

const smallButton = growingButton({ size: "sm" });

export type PersonMessageProps = {
	/** When it was sent: "07:11". It heads the message for assistive technology. */
	time: string;
	/** The words, with the chips where the person put them. */
	children: ReactNode;
	/** On its way, or held until the running turn ends. */
	state?: "sent" | "sending" | "held";
	/** A held message goes back to the composer, or away. */
	onEdit?: () => void;
	onWithdraw?: () => void;
};

export function PersonMessage({
	time,
	children,
	state = "sent",
	onEdit,
	onWithdraw,
}: PersonMessageProps) {
	const held = state === "held";
	const id = useId();
	return (
		<article
			aria-labelledby={id}
			data-slot="person-message"
			data-state={state}
			className={cn(
				"mb-4.5 ml-auto w-fit max-w-[86%] rounded-[18px] px-[15px] py-[9px] text-base/[1.6] forced-colors:border",
				// Not sent yet: a place for it, and no bubble. On the ground of one its buttons could not be seen.
				held ? "outline-1 outline-outline outline-dashed" : "bg-bubble",
			)}
		>
			<h3 id={id} className="sr-only">
				{held ? "Your held message" : `You · ${time}`}
			</h3>
			{held && (
				<p className="mb-1 text-xs text-quiet">Sent when the agent is done</p>
			)}
			<div
				className={cn(
					"whitespace-pre-wrap break-words [&_[data-slot=ref-chip]]:mx-px",
					// The bubble has nearly the ground of a chip: here a chip has the next one, or its room reads as an indent.
					!held &&
						"[&_[data-slot=ref-chip]:not([data-agent])]:bg-fill-hover [&_[data-slot=ref-chip]:not([data-agent])_[data-slot=ref-chip-main]]:hover:bg-line-2",
				)}
			>
				{children}
			</div>
			{state === "sending" && <p className="text-xs text-quiet">Sending…</p>}
			{held && (
				<div className="mt-1.5 flex gap-1.5">
					<button type="button" onClick={onEdit} className={smallButton}>
						Edit
					</button>
					<button type="button" onClick={onWithdraw} className={smallButton}>
						Withdraw
					</button>
				</div>
			)}
		</article>
	);
}

/** Where a held message was: it can be put back until the next one is written. */
export function WithdrawnMessage({ onPutBack }: { onPutBack: () => void }) {
	return (
		<p
			data-slot="withdrawn-message"
			className="mb-4.5 ml-auto flex w-fit items-center gap-2 text-sm text-quiet"
		>
			Message withdrawn
			<button type="button" onClick={onPutBack} className={smallButton}>
				Put back
			</button>
		</p>
	);
}

export type MessageFromRecordProps = {
	/** Sending it was cut off: it is not known whether the agent has it. */
	mayHaveArrived?: boolean;
	/**
	 * Why Studio cannot say that these are the person's words: something else changed the record that they are read from, or there is
	 * nothing to compare it with (ADR 0018).
	 */
	record: "altered" | "unchecked";
	/**
	 * Only the words of a record that could not be compared can go back to the message box, and only by the person's press. The
	 * message stays where it is then, for what is in the box can be emptied; left out once another turn has come.
	 */
	onPutBack?: () => void;
	/** They went back to the message box, and the person sent them from there. */
	sentSince?: boolean;
	/** The words, as the record has them. Whoever changed it may have written them: what cannot be seen in them is marked. */
	words: string;
	/** What went with it, by name, from the same record: "RNA-001 Stem 3". */
	attached?: readonly string[];
};

/**
 * A message that was not sent, or may have been, whose words Studio reads from a record that it cannot answer for. It does not look
 * like one that the person sent: what is known of it comes first, and its words stand in an outline.
 */
export function MessageFromRecord({
	mayHaveArrived = false,
	record,
	onPutBack,
	sentSince = false,
	words,
	attached = [],
}: MessageFromRecordProps) {
	const id = useId();
	const putBack = record === "unchecked" && !sentSince ? onPutBack : undefined;
	return (
		<article
			aria-labelledby={id}
			data-slot="message-from-record"
			className="mb-4.5 ml-auto grid w-fit max-w-[86%] gap-2 text-sm"
		>
			<h3 id={id} className="font-medium">
				{mayHaveArrived
					? "This message may have reached the agent"
					: "This message was not sent"}
			</h3>
			<p>
				{sentSince
					? "You have sent these words since."
					: [
							mayHaveArrived &&
								"Studio does not know whether this was sent, and does not send it again by itself.",
							record === "altered"
								? "Something other than Studio changed the file that this session is kept in. What you see here may not be what happened, and these may not be your words. To send them, write them again yourself."
								: "Studio cannot tell whether these are exactly the words you wrote.",
							// Only where they can be sent from here.
							putBack && "Read them before you send them.",
						]
							.filter(Boolean)
							.join(" ")}
			</p>
			<div className="whitespace-pre-wrap break-words rounded-lg border border-outline border-dashed px-3 py-2 text-base/[1.6]">
				<AgentText prose>{words}</AgentText>
				{attached.length > 0 && (
					<p data-slot="record-attached" className="mt-1 text-sm text-quiet">
						With it: <AgentText prose>{attached.join(", ")}</AgentText>
					</p>
				)}
			</div>
			{putBack && (
				<button
					type="button"
					onClick={putBack}
					className={cn(smallButton, "justify-self-start")}
				>
					Put in the message box
				</button>
			)}
		</article>
	);
}

/** One quiet line between the things of a turn: what changed for the session without anyone asking or answering. */
export function TurnNote({ children }: { children: ReactNode }) {
	return (
		<p data-slot="turn-note" className="my-1 text-sm text-quiet">
			{children}
		</p>
	);
}

export type AgentTurnProps = {
	/** Which session speaks: "Agent". */
	name: string;
	/** The number of the turn in its session. */
	turn: number;
	/** The name is drawn where a second session's words could be meant; otherwise it is there for assistive technology. */
	named?: boolean;
	children: ReactNode;
};

export function AgentTurn({ name, turn, named, children }: AgentTurnProps) {
	const id = useId();
	return (
		<article
			aria-labelledby={id}
			data-slot="agent-turn"
			data-card
			className="mb-4.5 rounded-sm outline-offset-4"
		>
			<h3
				id={id}
				// "Latest" leads here.
				tabIndex={-1}
				data-card-heading
				className={named ? "text-sm font-medium text-agent" : "sr-only"}
			>
				{name}
				<span className="font-normal"> · turn {turn}</span>
			</h3>
			{children}
		</article>
	);
}

/** What the agent says, in its own Markdown (`prose.css`). `live`: it is still saying it. */
export function Prose({
	live,
	children,
}: {
	live?: boolean;
	children: string;
}) {
	return (
		<div data-slot="prose">
			<Markdown live={live}>{children}</Markdown>
		</div>
	);
}

/** What became of one of the agent's actions, in its own word. */
export type ActivityState =
	| "waiting"
	| "running"
	| "done"
	| "failed"
	| "stopped"
	/** It went on when the turn had ended, and nothing is known of it since. */
	| "left"
	/** Nothing told its end, and nothing will. */
	| "lost"
	| "denied"
	| "cancelled";

const activityWord: Record<ActivityState, string> = {
	waiting: "waiting for your answer",
	running: "running",
	done: "done",
	failed: "failed",
	stopped: "stopped",
	left: "left running",
	lost: "end not known",
	denied: "denied",
	cancelled: "cancelled",
};
const wentWrong = (state: ActivityState) =>
	state === "failed" || state === "denied";

/** The rule that let something run without a question, where the session has others by now. Else it is what the limits are for. */
export const withinLimits = (then: string, now: string) =>
	then === now
		? undefined
		: `Not asked: within the limits this session had then (${then})`;

export type ActivityRowProps = {
	/** The command as it was asked, whole and with its line breaks; or the path, or what was read. */
	text: string;
	/** How many of the `<secret>`s in it the agent wrote itself: of a command that was asked for, as many as its request had. */
	agentSigns?: number | null;
	/** A command or a path is in monospace. */
	mono?: boolean;
	isCommand?: boolean;
	state: ActivityState;
	/** How long it took: "0.6 s". */
	time?: string;
	/** What came of it, in one line. */
	note?: ReactNode;
	/** How it came to run, where nothing else says so: "Ran without your answer" (`withinLimits`). An answer has its own record. */
	how?: string;
	/** Its output; the row opens to it. */
	output?: string;
};

export function ActivityRow({
	text,
	agentSigns,
	mono,
	state,
	time,
	note,
	how,
	output,
}: ActivityRowProps) {
	const bad = wentWrong(state);
	return (
		<li
			data-slot="activity-row"
			data-state={state}
			className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2 py-0.5 text-sm"
		>
			<span
				data-slot="activity-text"
				className={cn(
					"break-words",
					mono && "whitespace-pre-wrap font-mono text-xs/[18px]",
				)}
			>
				{bad && (
					<TriangleAlert
						aria-hidden
						className="mr-1 inline size-3 align-[-1px] text-danger forced-colors:text-[color:CanvasText]"
					/>
				)}
				<WhoseSigns value={signsBy([{ shown: text, own: agentSigns }])}>
					<AgentText>{text}</AgentText>
				</WhoseSigns>
			</span>
			<span className="text-quiet">
				{/* The word that says it is in the tone, and what it speaks of keeps its ink. How long it took says that it is done. */}
				{!(state === "done" && time) && (
					<>
						<span className={bad ? "text-danger" : undefined}>
							{activityWord[state]}
						</span>
						{time && " · "}
					</>
				)}
				{time}
			</span>
			{note && <span className="col-span-2 text-xs text-quiet">{note}</span>}
			{how && <span className="col-span-2 text-xs text-quiet">{how}</span>}
			{output !== undefined && (
				<Collapsible className="col-span-2">
					<CollapsibleTrigger className="group -ml-1 inline-flex min-h-(--target-min) items-center gap-1 rounded-sm px-1 text-xs text-quiet hover:text-chalk">
						<ChevronRight
							aria-hidden
							className="size-3 transition-transform group-data-[state=open]:rotate-90"
						/>
						Output
					</CollapsibleTrigger>
					<CollapsibleContent>
						{/* biome-ignore lint/a11y/useSemanticElements: it is text that scrolls, not a set of fields */}
						<pre
							// biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to reach it
							tabIndex={0}
							role="group"
							aria-label={`Output of ${firstLine(text)}`}
							className="focus-inside mt-0.5 mb-1 max-h-40 overflow-auto rounded-md bg-fill px-2.5 py-2 font-mono text-xs/[18px] forced-colors:border"
						>
							<AgentText prose>{output}</AgentText>
						</pre>
					</CollapsibleContent>
				</Collapsible>
			)}
		</li>
	);
}

/** "1 failed", "1 failed, 2 denied"; nothing where all went well. */
function whatWentWrong(rows: ActivityGroupProps["rows"], label: string) {
	const wrong = (["failed", "denied"] as const)
		.map((state) => ({
			state,
			n: rows.filter((row) => row.state === state).length,
		}))
		.filter(({ n }) => n > 0);
	const one = rows.filter(({ state }) => wentWrong(state));
	// "Ran 1 command, 1 failed" reads as if there had been two.
	if (
		one.length === 1 &&
		(rows.length === 1 || (one[0].isCommand && /\b1 command$/.test(label)))
	)
		return one[0].state === "failed" ? "which failed" : "which was denied";
	return wrong.map(({ state, n }) => `${n} ${activityWord[state]}`).join(", ");
}

/** The last group of a turn with something in it that failed or was denied: it stands open when the turn ended as Failed. */
export const lastWrong = <
	G extends { rows: readonly { state: ActivityState }[] },
>(
	groups: readonly G[],
): G | undefined =>
	groups.filter(({ rows }) => rows.some((row) => wentWrong(row.state))).at(-1);

export type ActivityGroupProps = {
	/** What is true of the group now: "Read 3 files, ran 2 commands". The host writes it; what failed is counted here. */
	label: string;
	/** How long it took: "22 s". */
	time?: string;
	rows: readonly (ActivityRowProps & { id: string })[];
	/** The turn ended as Failed, and this is its `lastWrong` group: it stands open until the person folds it. */
	endedTheTurn?: boolean;
};

/**
 * The words of a row that opens, and the sign for that behind the last of them, also where they wrap: beside two lines it would stand
 * between them. `tail` stays in one piece: a number with its unit.
 */
function Opens({
	children,
	tail = children.slice(children.lastIndexOf(" ") + 1),
	turns,
}: {
	children: string;
	tail?: string;
	turns: string;
}) {
	return (
		<>
			{children.slice(0, children.length - tail.length)}
			<span className="whitespace-nowrap">
				{tail}
				<ChevronRight
					aria-hidden
					className={cn(
						"relative -top-px ml-1.5 inline size-3 transition-transform",
						turns,
					)}
				/>
			</span>
		</>
	);
}

/**
 * The agent's actions between two pieces of its prose: one line that opens to them. An agent that tries something, fails and
 * goes on is ordinary work: the line says "1 failed" as quietly as the rest, and the group is folded like every other.
 */
export function ActivityGroup({
	label,
	time,
	rows,
	endedTheTurn = false,
}: ActivityGroupProps) {
	const wrong = whatWentWrong(rows, label);
	const took = time && `· ${time}`;
	/** What the person has made of it. */
	const [open, setOpen] = useState<boolean | null>(null);
	return (
		<Collapsible
			data-slot="activity-group"
			open={open ?? endedTheTurn}
			onOpenChange={setOpen}
		>
			<CollapsibleTrigger className="group -ml-2 inline-flex min-h-[30px] max-w-full items-center gap-1.5 rounded-md px-2 text-left text-base/5 text-quiet hover:bg-fill hover:text-chalk">
				<span>
					<Opens tail={took} turns="group-data-[state=open]:rotate-90">
						{[wrong ? `${label}, ${wrong}` : label, took]
							.filter(Boolean)
							.join(" ")}
					</Opens>
				</span>
			</CollapsibleTrigger>
			<CollapsibleContent>
				<ul className="mt-0.5 mb-2 ml-0.5 border-line-2 border-l pl-3.5">
					{rows.map(({ id, ...row }) => (
						<ActivityRow key={id} {...row} />
					))}
				</ul>
			</CollapsibleContent>
		</Collapsible>
	);
}

export type LiveLineProps = {
	state: "running" | "stopping";
	/** What Studio does before there is a turn, in the place of what the agent does: "Starting Codex…". */
	starts?: string;
	/** What it does now: "pip install umap-learn==0.5.7". Of a longer command the line has the first line. */
	action?: string;
	/** What it does with that, where it is no command: "Changing" a file, "Using" a tool. */
	doing?: string;
	/** As for a row (`ActivityRow`). */
	agentSigns?: number | null;
	/** The last line of its output. */
	output?: string;
	/** The time in this state: "0:02". A stop is given one only once it takes long (about three seconds). */
	time?: string;
	/** Of a stop that takes long: what happens if it goes on, "If it has not stopped by 0:10, Studio shuts the agent down.". */
	note?: string;
	/** Nothing is told of it at the moment: this is the last that was known, and nothing here goes on. */
	untold?: boolean;
	/** Its place in a turn, where the title row's "Working" leads. In the composer's strip it is a plain line. */
	inTurn?: boolean;
};

/** What a turn that has not ended is doing. Its clock is not announced. */
export function LiveLine({
	state,
	starts,
	action,
	doing = "Running:",
	agentSigns,
	output,
	time,
	note,
	untold = false,
	inTurn = true,
}: LiveLineProps) {
	const words = {
		running: starts ? (
			starts
		) : action ? (
			<>
				{untold && "Last known: "}
				{doing}{" "}
				<WhoseSigns value={signsBy([{ shown: action, own: agentSigns }])}>
					<AgentLine>{action}</AgentLine>
				</WhoseSigns>
			</>
		) : (
			`${untold ? "Last known: " : ""}Running`
		),
		stopping: untold
			? "Stop asked for. Studio is not told whether it has stopped."
			: time
				? `Stopping… ${time}`
				: "Stopping…",
	}[state];
	const slow = state === "stopping" && time ? note : undefined;
	/** A sentence, and no more than that: in a turn it has the lines that it needs. */
	const whole = state === "stopping" && untold && inTurn;
	return (
		<p
			data-slot="live-line"
			data-state={state}
			data-agent-spot={inTurn ? "live" : undefined}
			tabIndex={inTurn ? -1 : undefined}
			className={cn(
				"flex min-w-0 items-center gap-2 text-sm text-agent",
				inTurn && "-ml-2 rounded-sm px-2 py-px",
				((slow && inTurn) || whole) && "items-start",
			)}
		>
			<span
				aria-hidden
				className={cn(
					"size-2 shrink-0 rounded-full bg-current forced-colors:bg-[CanvasText]",
					state === "running" && !untold && "motion-safe:animate-pulse",
					((slow && inTurn) || whole) && "mt-1.5",
				)}
			/>
			{output && state === "running" ? (
				// One line high: output that has no room for a few words beside the action goes to the second, out of sight.
				<span className="flex h-5 min-w-0 flex-1 flex-wrap items-center gap-x-2 overflow-hidden">
					<span className="max-w-full truncate tabular-nums">{words}</span>
					<span
						data-live-output
						className="h-5 min-w-[12ch] flex-1 truncate font-mono text-xs/5 text-quiet"
					>
						{firstLine(output)}
					</span>
				</span>
			) : slow ? (
				// The strip has one line, whose end may be cut: the time and what happens come first.
				<span className={cn("min-w-0 tabular-nums", !inTurn && "truncate")}>
					{words} <span className="ml-1 text-quiet">{slow}</span>
				</span>
			) : (
				<span className={cn("min-w-0 tabular-nums", !whole && "truncate")}>
					{words}
				</span>
			)}
			{time && state === "running" && (
				<span className="shrink-0 tabular-nums">· {time}</span>
			)}
		</p>
	);
}

export type ArtifactCardProps = {
	/** It stands in a turn of the agent that made it: nobody has to be told whose it is. */
	isOwn?: boolean;
	name: string;
	/** "v1". */
	version: string;
	/** "Created by Agent", "Changed by Agent", "Changed · reported by Agent". */
	made: string;
	/** A rendering of it, 72 × 50 px. */
	thumbnail?: ReactNode;
	/** What became of it since: "Removed by Undo", "Restored to v2". */
	state?: string;
	onOpen: () => void;
	/** "Open", or "Open v1" once there is a newer version. */
	openLabel?: string;
};

export function ArtifactCard({
	name,
	version,
	made,
	thumbnail,
	state,
	onOpen,
	openLabel = "Open",
	isOwn = false,
}: ArtifactCardProps) {
	return (
		// biome-ignore lint/a11y/useSemanticElements: a fieldset would head the group with a legend that nobody should see
		<div
			role="group"
			aria-label={`${name}, ${made}, ${version}`}
			data-slot="artifact-card"
			className="my-2 flex gap-3 rounded-[14px] p-2.5 shadow-[0_0_0_1px_var(--edge)] forced-colors:border"
		>
			{thumbnail && (
				<span
					aria-hidden
					className="h-[50px] w-[72px] shrink-0 overflow-hidden rounded-md bg-ink-2 shadow-[0_0_0_1px_var(--edge)] forced-colors:border"
				>
					{thumbnail}
				</span>
			)}
			<div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
				<div className="min-w-32 flex-1">
					<p className="flex min-w-0 items-baseline gap-1.5">
						<span className="truncate text-base font-medium">{name}</span>
						<span className="shrink-0 text-xs text-quiet">{version}</span>
					</p>
					{!isOwn && <p className="text-sm text-agent">{made}</p>}
					{state && <p className="text-sm font-medium">{state}</p>}
				</div>
				<button type="button" onClick={onOpen} className={smallButton}>
					{openLabel}
					<span className="sr-only"> {name}</span>
				</button>
			</div>
		</div>
	);
}

export type TurnSummaryProps = {
	/** How it ended, and when: "Done · 07:12", "Stopped by you · 07:12", "Failed · 07:12". */
	ended: string;
	/** Why, on a line of its own: a runtime's error in the runtime's words, however long they are. */
	because?: string;
	/** What is true of it since: "Undone by you · 14:20 · 2 of 2 steps". */
	since?: string;
	/**
	 * What changed, what ran, what was read and where that went, and how long it took. One line each. Those that nobody has to know
	 * (`isQuiet`) are there once the heading is pressed.
	 */
	lines: readonly TurnLine[];
	/** It did not come to its end: of all that it says this is what is looked for. */
	failed?: boolean;
	onReview?: () => void;
	/** The turn failed: sends the same message again. */
	onRetry?: () => void;
	/** Opens the undo list; nothing is undone yet. A turn that changed nothing has none. */
	onUndo?: () => void;
	onRedo?: () => void;
	menu?: MenuEntry[];
	/** What the agent said in it, to take along. */
	answer?: Omit<CopyButtonProps, "label">;
	/** The newest turn's: where focus goes when the turn ends. */
	last?: boolean;
};

/**
 * What a row has room for beside its words, by how long these are. What became of the files matters more than the hour, which opens with
 * the rest where it has no room, and Copy is in the menu then.
 */
const ROOM = {
	plain: { hour: "", copy: "@min-[19rem]/summary:contents", inside: "" },
	short: {
		hour: "@max-[22.9rem]/summary:hidden",
		copy: "@min-[20.5rem]/summary:contents",
		inside: "@min-[22.9rem]/summary:hidden",
	},
	long: {
		hour: "@max-[30rem]/summary:hidden",
		copy: "@min-[22.9rem]/summary:contents",
		inside: "@min-[30rem]/summary:hidden",
	},
};

export function TurnSummary({
	ended,
	because,
	since,
	lines,
	failed = false,
	onReview,
	onRetry,
	onUndo,
	onRedo,
	menu,
	answer,
	last = false,
}: TurnSummaryProps) {
	const [isOpen, setOpen] = useState(false);
	const id = useId();
	const details = useRef<HTMLUListElement>(null);
	// The last turn ends where the panel does: what opens there is brought into sight.
	useEffect(() => {
		if (isOpen) details.current?.scrollIntoView({ block: "nearest" });
	}, [isOpen]);
	const [showsAll, setShowsAll] = useState(false);
	const drawn = lines.filter(({ isLeftOut, within }) => !isLeftOut && !within);
	const told = drawn.filter(({ isQuiet }) => !isQuiet);
	/** It ended, and what else there is to tell has room beside or under that: a line like those of what the agent did, and no card. */
	const isLine =
		told.every(({ short, isBeneath }) => short || isBeneath) &&
		!because &&
		!since;
	/** What a press on the title opens. */
	const quiet = drawn.filter(
		({ isQuiet, saysMore, givesWay }) =>
			isQuiet || (isLine && (saysMore || givesWay)),
	);
	const opens = quiet.length > 0;
	const telling = isLine ? told.filter(({ isBeneath }) => isBeneath) : told;
	const [how, ...when] = ended.split(" · ");
	const beside = isLine
		? told
				.filter(({ givesWay, isBeneath }) => !givesWay && !isBeneath)
				.map(({ short }) => ` · ${short}`)
				.join("")
		: "";
	const room =
		ROOM[!beside ? "plain" : `${how}${beside}`.length > 32 ? "long" : "short"];
	const title = (
		<span>
			{how}
			{when.length > 0 && (
				<span className={room.hour}>{` · ${when.join(" · ")}`}</span>
			)}
			{opens ? (
				<Opens turns="group-aria-expanded:rotate-90">{beside}</Opens>
			) : (
				beside
			)}
		</span>
	);
	const sign = failed && (
		<TriangleAlert
			aria-hidden
			className="size-4 shrink-0 text-danger forced-colors:text-[color:CanvasText]"
		/>
	);
	const heading = useRef<HTMLHeadingElement>(null);
	const isIn = useRef(false);
	// What Studio found comes once the turn has ended, and with it the title can be no button any more: whoever was on it is there still.
	// biome-ignore lint/correctness/useExhaustiveDependencies: another element takes its place then
	useLayoutEffect(() => {
		if (isIn.current && !heading.current?.contains(document.activeElement))
			heading.current?.focus({ preventScroll: true });
	}, [opens]);
	/** What stands beside the title or above the summary is not to be seen here, and is copied with the rest. */
	const list = (some: readonly TurnLine[]) =>
		some.map((line) => {
			const under = lines.filter(({ within }) => within === line.id);
			return (
				<li
					key={line.id}
					className="[overflow-wrap:anywhere]"
					hidden={
						line.within
							? line.isMore && !showsAll
							: !telling.includes(line) && !quiet.includes(line)
					}
				>
					{line.opens ? (
						<button
							type="button"
							aria-expanded={showsAll}
							onClick={({ currentTarget: button }) => {
								const next = button.closest("ul")?.querySelector("li[hidden]");
								flushSync(() => setShowsAll((is) => !is));
								// It stands behind them, and whoever pressed it is still on it: of very many the first come before that.
								button.scrollIntoView({ block: "nearest" });
								next?.scrollIntoView({ block: "nearest" });
							}}
							className="group -mx-1.5 rounded-md px-1.5 text-left hover:bg-fill hover:text-chalk"
						>
							<Opens turns="group-aria-expanded:-rotate-90">
								{showsAll ? "Fewer" : `${line.text}`}
							</Opens>
						</button>
					) : (
						<span data-said={line.within ? "  " : ""}>{line.text}</span>
					)}
					{under.length > 0 && (
						<ul className="mt-[3px] space-y-[3px] pl-3">{list(under)}</ul>
					)}
				</li>
			);
		});
	return (
		<section
			aria-label={`Summary: ${ended}`}
			data-slot="turn-summary"
			data-card
			className={cn(
				"@container/summary text-sm text-quiet",
				isLine
					? "mt-1"
					: "mt-3 rounded-[14px] px-3.5 py-2 shadow-[0_0_0_1px_var(--edge)] forced-colors:border",
			)}
			data-line={isLine || undefined}
		>
			<div
				className={cn(
					"flex items-center gap-x-1.5 gap-y-1",
					!isLine && "flex-wrap",
				)}
			>
				<h4
					ref={heading}
					tabIndex={-1}
					onFocus={() => {
						isIn.current = true;
					}}
					onBlur={() => {
						isIn.current = false;
					}}
					data-agent-spot={last ? "answer" : undefined}
					data-card-heading
					className={cn(
						"mr-auto flex min-w-0 items-center rounded-sm text-base",
						!isLine && "font-medium text-chalk",
					)}
				>
					{opens ? (
						<button
							type="button"
							aria-expanded={isOpen}
							aria-controls={id}
							onClick={() => setOpen((is) => !is)}
							className="group -ml-2 inline-flex min-h-[30px] items-center gap-1.5 rounded-md px-2 text-left hover:bg-fill hover:text-chalk"
						>
							{sign}
							{title}
						</button>
					) : (
						<span className="inline-flex min-h-[30px] items-center gap-1.5">
							{sign}
							{title}
						</span>
					)}
				</h4>
				<div className="flex items-center gap-1.5">
					{onRetry && (
						<button type="button" onClick={onRetry} className={smallButton}>
							Retry
						</button>
					)}
					{/* A plain row stays one: there the menu has it. */}
					{onReview && !isLine && !lines.some((one) => one.isNothing) && (
						<button
							type="button"
							onClick={onReview}
							className={cn(
								smallButton,
								// Beside Retry a narrow row has no room for it, and the menu has it.
								menu && onRetry && "@max-[21rem]/summary:hidden",
							)}
						>
							Review
						</button>
					)}
					{onUndo && (
						// A narrow panel has this and Copy in the menu alone: the row stays one row.
						<button
							type="button"
							onClick={onUndo}
							className={cn(
								smallButton,
								menu &&
									(onRetry
										? "@max-[27rem]/summary:hidden"
										: "@max-[20rem]/summary:hidden"),
							)}
						>
							Undo…
						</button>
					)}
					{onRedo && (
						<button type="button" onClick={onRedo} className={smallButton}>
							Redo
						</button>
					)}
					{/* Their names stand below them: above the first row of the turns is the title row, whose toggles they would lie over. */}
					{answer && (
						<span className={cn("hidden", room.copy)}>
							<CopyButton label="Copy the answer" side="bottom" {...answer} />
						</span>
					)}
					{menu && (
						<DropdownMenu entries={menu} label="Turn">
							<Tooltip content="Turn menu" side="bottom">
								<button
									type="button"
									aria-label="Turn menu"
									className={growingButton({
										variant: "ghost",
										size: "icon-sm",
									})}
								>
									<Ellipsis aria-hidden />
								</button>
							</Tooltip>
						</DropdownMenu>
					)}
				</div>
			</div>
			{because && (
				<p className="break-words text-chalk">
					<AgentText prose>{because}</AgentText>
				</p>
			)}
			{since && <p className="text-base font-medium text-chalk">{since}</p>}
			{telling.length > 0 && (
				<ul className={cn("mb-1 space-y-[3px]", because && "mt-[3px]")}>
					{list(telling)}
				</ul>
			)}
			<ul
				ref={details}
				id={id}
				hidden={!isOpen}
				className="mb-1 scroll-mb-2 space-y-[3px]"
			>
				{list(lines.filter((line) => !line.within && !telling.includes(line)))}
				{beside && when.length > 0 && (
					<li data-hour className={room.inside}>
						Ended at {when.join(" · ")}
					</li>
				)}
			</ul>
		</section>
	);
}

/** A session with no message yet. */
export function EmptyConversation({
	refers = false,
	example,
	onExample,
}: {
	/** There is a list behind "@" in the message field. Where there is none, nothing speaks of it. */
	refers?: boolean;
	/** A question to try: a press puts it in the message field. */
	example?: string;
	onExample?: () => void;
}) {
	return (
		<div
			data-slot="empty-conversation"
			className="flex flex-1 flex-col items-center justify-center gap-1.5 px-6 text-center"
		>
			{refers && (
				<p className="max-w-[30ch] text-balance text-base text-quiet">
					Type <strong className="font-semibold text-chalk">@</strong> to refer
					to a record, a stem or a figure.
				</p>
			)}
			{example && (
				<button type="button" onClick={onExample} className={smallButton}>
					{example}
				</button>
			)}
		</div>
	);
}
