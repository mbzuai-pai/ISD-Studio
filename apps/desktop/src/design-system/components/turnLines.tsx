// The lines of a turn's summary (docs/design/workspace-interaction.md, section 6), from what the turn has on record. Every ending has
// them from here, Done as much as Stopped, Interrupted and Failed: a turn that was stopped has done what it did.
import type { ReactNode } from "react";
import { agentWords } from "./AgentText";

/** What earlier turns have told in full of what Studio cannot tell: this one says it in short, and in full where the person asks. */
export type ToldBefore = {
	/** That commands ran without the limits that the session has, or without any. */
	unlimited?: boolean;
	/** What each of these tools did. */
	tools?: readonly string[];
};

export type TurnRecord = {
	/**
	 * Each command that the agent ran or asked to run, each change, or anything else, that it asked for and did not get, and each
	 * question that it got no answer to.
	 */
	acts: readonly {
		what: "command" | "change" | "job" | "cancel" | "request" | "question";
		/** "unknown": the person allowed it, and nobody knows whether the agent got the answer, or whether Studio made the change. */
		became:
			| "done"
			| "failed"
			| "stopped"
			/** It went on when the turn had ended. */
			| "left"
			/** Nothing told its end. */
			| "lost"
			| "unknown"
			| "denied"
			| "cancelled";
		/** The session's limits did not hold it, whichever answer let it run. */
		unlimited?: boolean;
	}[];
	/** Of Studio's jobs, those that the person let it submit, and let it cancel. */
	jobs?: { submitted: number; cancelled: number };
	/** How many groups of what it did stand in the turn. With one, that one says all that is to be counted. */
	groups?: number;
	/** The turn ran under No limits: there were none to run without. */
	noLimits?: boolean;
	changed: readonly {
		name: string;
		/** The versions, of what Studio keeps versions of. */
		from?: string;
		to?: string;
		/** What was done to it, where no versions say it. */
		did?: "Created" | "Changed" | "Deleted" | "Moved";
	}[];
	/** More was changed than is named. */
	more?: number;
	/** What the person allowed every command of it, beyond the session's limits: "use the network", "write in /data/shared". */
	granted?: readonly string[];
	/** The folders that they opened for writing with a change: "/data/shared". */
	opened?: readonly string[];
	/** The addresses that they let it reach. */
	reached?: readonly string[];
	/** How many times they let it type into a command that ran. */
	typed?: number;
	/** How many requests they allowed whose effect Studio does not know. */
	unknown?: number;
	/** The tools that it used, whose doings nobody but they can tell. */
	tools?: readonly string[];
	/**
	 * Something ran that can change a file and need not tell, beside what has a line of its own: the tools, the commands without limits,
	 * and all commands where each of them was allowed more.
	 */
	mayWrite?: boolean;
	/** Studio did not look at the project folder, or not at all of it: what is known of changes is what the runtime reported. */
	reportedOnly?: boolean;
	/** What else Studio found changed in the folder when it looked after the turn. That the turn did it, only the time says. */
	found?: {
		looked: "all" | "part" | "none";
		files: readonly { name: string; isGone?: boolean; isNew?: boolean }[];
		more?: number;
		/** Of those that have no name here some can be deleted too. */
		isMoreGone?: boolean;
		/** Another session's turn ran in the folder meanwhile. */
		isShared?: boolean;
	};
	/** What runs the agent, by its name: "Codex". */
	runtime?: string;
	before?: ToldBefore;
	/** What it read, and where that went: "riboswitch-set.csv (412 records)", "OpenAI". */
	read: readonly string[];
	to: string;
	/** In seconds. Left out where it is not known: then nothing is said of it. */
	worked?: number;
	/** Of these, how long it waited for the person, beside what it worked. */
	waited?: number;
	/** It did not end as done: it failed, was stopped or was interrupted. */
	cutShort?: boolean;
};

export type TurnLine = {
	id: string;
	text: ReactNode;
	/** Nothing is known to have changed: there is nothing to go over. */
	isNothing?: boolean;
	/** It is as one would expect: whoever wants it opens the summary. */
	isQuiet?: boolean;
	/** The turn above tells it already, or it is too little to ask for: the summary has it only where it is copied. */
	isLeftOut?: boolean;
	/** The same in so few words that they stand beside how the turn ended. A turn with nothing else to tell needs no card. */
	short?: string;
	/** It says more than the short words, and opens with the rest where these stand. */
	saysMore?: boolean;
	/** Another line has the row to itself: there this one opens with the rest, and in a card it stands with the others. */
	givesWay?: boolean;
	/** It stands under that row, and makes no card of it. */
	isBeneath?: boolean;
	/** The line that this one belongs to, by its id. */
	within?: string;
	/** What stands behind it: `all` of them are there once it is pressed. */
	opens?: "all";
	isMore?: boolean;
};

/** More files than this are named once somebody asks. One more has the place of the line that would count it. */
const NAMED = 5;

type What = TurnRecord["acts"][number]["what"];
/** The same is said of each of them. */
const all = (said: string): Record<What, string> => ({
	command: said,
	change: said,
	job: said,
	cancel: said,
	request: said,
	question: said,
});
const several = (n: number, what: string) =>
	`${n} ${what === "cancel" ? "job" : what}${n === 1 ? "" : "s"}`;

function foundLines(
	{
		looked,
		files,
		more = 0,
		isMoreGone,
		isShared,
	}: NonNullable<TurnRecord["found"]>,
	isBeside: boolean,
): TurnLine[] {
	const named = files.length === NAMED + 1 ? NAMED + 1 : NAMED;
	const others = files.slice(named);
	const gone = others.filter(({ isGone }) => isGone).length;
	const isAllNew = !more && others.every(({ isNew }) => isNew);
	const lineOf = ({
		name,
		isGone,
		isNew,
	}: (typeof files)[number]): TurnLine => {
		const words = agentWords(name);
		const at = words.lastIndexOf("/") + 1;
		return {
			id: `found:${name}`,
			within: "found",
			text: (
				<>
					{words.slice(0, at)}
					<b className="font-medium text-chalk">{words.slice(at)}</b>
					{isGone
						? ", deleted"
						: isNew === undefined
							? ", new or changed"
							: isNew
								? ", new"
								: ", changed"}
				</>
			),
		};
	};
	const rest = `${files.length > 0 ? "and " : ""}${several(more, "more file")}`;
	return [
		{
			id: "found",
			isBeneath: true,
			text: `${isBeside ? "Also in" : "In"} the folder while this ${isShared ? "and another session" : "turn"} ran`,
		},
		...files.slice(0, named).map(lineOf),
		...others.map((one) => ({ ...lineOf(one), isMore: true })),
		...(more > 0
			? [
					{
						id: "found-rest",
						within: "found",
						isMore: others.length > 0,
						text: rest,
					},
				]
			: []),
		...(others.length > 0
			? [
					{
						id: "found-more",
						within: "found",
						opens: "all" as const,
						text: `and ${several(others.length + more, isAllNew ? "more new file" : "more file")}${gone > 0 ? `, ${isMoreGone ? "at least " : ""}${gone} deleted` : ""}`,
					},
				]
			: []),
		...(looked === "part"
			? [
					{
						id: "found-part",
						isBeneath: true,
						text: "There may be more: Studio could not look everywhere",
					},
				]
			: []),
	];
}

/**
 * "This turn changed nothing" is said only where no command ran, and nothing else that could write. What a command wrote nobody has seen
 * but in the project folder, and that is all that is said of it. Where Studio did not look there either the turn says that files may
 * have changed, at once and however it ended: "no change was reported" was read as "nothing happened". That is right only of a command
 * whose limits let it write nothing. It is no certainty there either, as the person's own settings of the runtime can let a command go
 * past them without a word to Studio. What has a line of its own, a tool or a command without limits, is told by that one alone: it
 * says nothing of the others.
 */
export function turnLines({
	acts,
	jobs: { submitted, cancelled } = { submitted: 0, cancelled: 0 },
	groups,
	noLimits = false,
	changed,
	more = 0,
	granted = [],
	opened = [],
	reached = [],
	typed = 0,
	unknown = 0,
	tools = [],
	mayWrite = false,
	reportedOnly = false,
	found,
	runtime = "agent",
	before = {},
	read,
	to,
	worked,
	waited = 0,
	cutShort = false,
}: TurnRecord): TurnLine[] {
	const count = (what: string, became: string) =>
		acts.filter((act) => act.what === what && act.became === became).length;
	const failed = count("command", "failed");
	const ran = count("command", "done") + failed;
	const free = acts.filter(
		({ what, became, unlimited }) =>
			what === "command" &&
			unlimited &&
			["done", "failed", "stopped", "left", "lost"].includes(became),
	).length;
	const open = acts.filter(({ became }) => became === "unknown");
	const maybe = open.filter(({ what }) => what === "command");
	const maybeFree = maybe.filter(({ unlimited }) => unlimited).length;
	const without = `without ${noLimits ? "limits" : "this session's limits"}`;
	const words = {
		stopped: all("stopped"),
		left: all("left running"),
		// Whoever stopped it takes it for over: what may go on is told as that.
		lost: { ...all("whose end is not known"), command: "may still be running" },
		unknown: {
			command: "may have run",
			change: "may have been made",
			job: "may have been started",
			cancel: "may have been cancelled",
			request: "may have been granted",
			question: "may have been answered",
		},
		// The answer may be the person's next message.
		denied: { ...all("denied"), question: "not answered in this turn" },
		cancelled: {
			...all("cancelled"),
			// It is the question that was: "1 job cancelled" would be one that ran.
			job: "not started",
			cancel: "not cancelled",
			question: "not answered in this turn",
		},
	};
	const counts = [
		ran > 0 &&
			`Ran ${several(ran, "command")}${failed === 0 ? "" : ran === 1 ? ", which failed" : `, ${failed} failed`}`,
		submitted > 0 && `Submitted ${several(submitted, "job")}`,
		cancelled > 0 && `Cancelled ${several(cancelled, "job")}`,
		...(
			["stopped", "left", "lost", "unknown", "denied", "cancelled"] as const
		).flatMap((became) =>
			(
				["command", "change", "job", "cancel", "request", "question"] as const
			).map((what) => {
				const n = count(what, became);
				// Commands go on from those that ran: "1 more may have run".
				const more = what === "command" && ran > 0;
				return (
					n > 0 &&
					`${more ? n : several(n, what)}${more && became !== "denied" && became !== "cancelled" ? " more" : ""} ${words[became][what]}`
				);
			}),
		),
	].filter(Boolean);
	/** What may go on, or may have been done, is over for nobody. */
	const isOpen = acts.some(({ became }) =>
		["left", "lost", "unknown"].includes(became),
	);
	/** All that is to be counted ran without the limits, and the line that tells of that says how many they were. */
	const isCounted =
		free > 0 && free === ran && failed === 0 && counts.length === 1;
	const started = ["done", "failed", "stopped", "left", "lost"].reduce(
		(n, became) => n + count("command", became),
		0,
	);
	const hasRun = started > 0;
	/** What was written in the folder is seen where Studio looked at all of it. */
	const isSeen = found !== undefined && !reportedOnly;
	const cannotTell = isSeen
		? "read, reached or wrote elsewhere"
		: "read, wrote or reached";
	/** Nothing ran or was let go that could have changed something without a word of it here. */
	const isNothing =
		changed.length === 0 &&
		!mayWrite &&
		!hasRun &&
		granted.length +
			opened.length +
			reached.length +
			tools.length +
			typed +
			unknown +
			free +
			submitted +
			cancelled +
			open.filter(({ what }) => what !== "question").length ===
			0;
	/** Of a turn that could have written nothing it is somebody else's, and is not said. */
	const isFound =
		!isNothing &&
		found !== undefined &&
		found.files.length + (found.more ?? 0) > 0;
	/** One of the lines below says that Studio cannot tell what was written. */
	const isTold =
		free +
			maybeFree +
			granted.length +
			opened.length +
			typed +
			unknown +
			tools.length >
		0;
	const knowsFree = before.unlimited === true && free > 0;
	const knowsTools =
		tools.length > 0 && tools.every((one) => before.tools?.includes(one));
	/** Something could have changed files, beside those that were reported, and nobody would have told of it. */
	const mayBeMore =
		reportedOnly &&
		(mayWrite ||
			knowsTools ||
			open.some(
				({ what, unlimited }) =>
					what !== "question" && !(what === "command" && unlimited),
			));
	/** What was found says that itself. */
	const isUnseen = mayBeMore && !isFound;
	/** Its commands ran, and its limits let them write nothing. */
	const isHeld = reportedOnly && !isTold && !mayBeMore && hasRun;
	const [text, short] = isNothing
		? ["This turn changed nothing", "changed nothing"]
		: reportedOnly
			? ["No change was reported", "no change reported"]
			: ["No change seen in the project folder", "no change seen"];
	const none: TurnLine = {
		id: "none",
		text,
		short,
		isNothing: true,
		// Whoever sees that it was cut short asks this first.
		isQuiet: !cutShort,
		// Of a turn that did nothing it goes without saying.
		isLeftOut: !cutShort && acts.length + read.length + (groups ?? 0) === 0,
	};
	const others = changed.length > 0;
	const unseen: TurnLine = {
		id: "unseen",
		// "ran without limits" says as well that somebody has to look, and two such notes do not fit one row.
		givesWay: knowsFree,
		text: `${others ? "Other files" : "Files"} may have changed`,
		short: `${others ? "other files" : "files"} may have changed`,
	};
	return [
		...(changed.length > 0
			? [
					...changed.map(({ name, from, to, did }) => ({
						id: `changed-${name}`,
						// What has versions has a card of its own in the turn.
						isQuiet: to !== undefined,
						isLeftOut: to !== undefined,
						text: (
							<>
								{did ?? (from ? "Changed" : "Created")}{" "}
								<b className="font-medium text-chalk">
									{[agentWords(name), from ? `${from} → ${to}` : to]
										.filter(Boolean)
										.join(" ")}
								</b>
							</>
						),
					})),
					...(more > 0
						? [
								{
									id: "more",
									text: `and ${several(more, "more file")}`,
								},
							]
						: []),
				]
			: !isFound && (isNothing || isHeld || !reportedOnly)
				? [none]
				: []),
		...(isFound ? foundLines(found, changed.length > 0) : []),
		...(isUnseen ? [unseen] : []),
		...(counts.length > 0 && !isCounted
			? [
					{
						id: "ran",
						text: counts.join("; "),
						isQuiet: !isOpen,
						isLeftOut: !isOpen && groups !== undefined && groups < 2,
					},
				]
			: []),
		...(free > 0
			? [
					{
						id: "limits",
						text: `${several(free, "command")} ran ${without}. Studio cannot tell what ${free === 1 ? "it" : "they"} ${cannotTell}.`,
						short: knowsFree
							? `ran ${free < started ? "partly " : ""}without limits`
							: undefined,
						saysMore: true,
					},
				]
			: []),
		...(maybeFree > 0
			? [
					{
						id: "maybe",
						text: (
							// In the ink of what matters: nothing else of the turn is as open as this.
							<span className="text-chalk">
								{maybeFree < maybe.length
									? `${maybeFree} of the ${maybe.length} commands that`
									: "What"}{" "}
								may have run had{" "}
								{noLimits ? "no limits" : "none of this session's limits"}.
								Studio cannot tell what{" "}
								{maybeFree > 1 && maybeFree < maybe.length ? "they" : "it"} did.
							</span>
						),
					},
				]
			: []),
		...(granted.length > 0
			? [
					{
						id: "granted",
						text: `You let every command ${listOf(granted)}. Studio cannot tell what they ${cannotTell}.`,
					},
				]
			: []),
		...(opened.length > 0
			? [
					{
						id: "opened",
						text: `You let it write anywhere in ${listOf(opened)} until the session closes. Studio cannot tell what it writes there.`,
					},
				]
			: []),
		...(reached.length > 0
			? [
					{
						id: "reached",
						text: `You let it reach ${listOf(reached)}. Studio cannot tell what was sent there.`,
					},
				]
			: []),
		...(typed > 0
			? [
					{
						id: "typed",
						text: `You let it type into a running command${typed > 1 ? ` ${typed} times` : ""}. Studio cannot tell what that did.`,
					},
				]
			: []),
		...(unknown > 0
			? [
					{
						id: "unknown",
						text: `You allowed ${several(unknown, "request")} that Studio does not know. It cannot tell what ${unknown === 1 ? "that" : "those"} did.`,
					},
				]
			: []),
		...(tools.length > 0
			? [
					{
						id: "tools",
						text: `Used ${listOf(tools)}. Studio cannot tell what ${tools.length === 1 ? "that tool" : "those tools"} changed ${isSeen ? "elsewhere " : ""}or sent.`,
						isQuiet: knowsTools,
					},
				]
			: []),
		// For whoever asks why it says no more of the files, where no line above has said it.
		...((isUnseen && !isTold && found) || isHeld
			? [
					{
						id: "why",
						text: !isUnseen
							? `The limits let no command write, unless your own ${runtime} settings allow it`
							: found?.looked === "part"
								? "Studio could not look at the whole project folder"
								: "Studio could not look for changed files",
						isQuiet: true,
					},
				]
			: []),
		...(read.length > 0
			? [
					{
						id: "read",
						text: `Read ${several(read.length, "item")}: ${read.map(agentWords).join(", ")}. ${read.length === 1 ? "It" : "They"} went to ${to}.`,
						isQuiet: true,
					},
				]
			: []),
		...(worked === undefined
			? []
			: [
					{
						id: "time",
						text: turnTime(worked, waited),
						isQuiet: true,
						isLeftOut: worked + waited < SHORT,
					},
				]),
	];
}

/** So short, in seconds, a turn is that nobody asks how long it took. */
const SHORT = 10;

/** Those of so many that a line names. */
export const namedOf = (all: readonly string[]) =>
	all.length > 4 ? all.slice(0, 3) : all;
/** "a, b and c", and of more than four "a, b, c and 3 more". */
const listOf = (all: readonly string[]) => {
	// Names that the agent chose: a character in them that is not seen is told.
	const names = namedOf(all).map(agentWords);
	const more = all.length - names.length;
	const some = more > 0 ? [...names, `${more} more`] : names;
	return some.length > 1
		? `${some.slice(0, -1).join(", ")} and ${some.at(-1)}`
		: some[0];
};

const span = (seconds: number) => {
	const min = Math.floor(seconds / 60);
	return [
		min > 0 && `${min} min`,
		(seconds % 60 > 0 || min === 0) && `${seconds % 60} s`,
	]
		.filter(Boolean)
		.join(" ");
};
/** How long a turn took: all of it first, and what of that was waiting for the person, if any was. */
export const turnTime = (worked: number, waited: number) =>
	waited > 0
		? `${span(worked + waited)}: worked ${span(worked)}, waited for you ${span(waited)}`
		: `Worked ${span(worked)}`;
