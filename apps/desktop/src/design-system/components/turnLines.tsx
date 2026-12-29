// The lines of a turn's summary (docs/design/workspace-interaction.md, section 6), from what the turn has on record. Every ending has
// them from here, Done as much as Stopped, Interrupted and Failed: a turn that was stopped has done what it did.
import type { ReactNode } from "react";
import { agentWords } from "./AgentText";

export type TurnRecord = {
	/**
	 * Each command that the agent ran or asked to run, each change, or anything else, that it asked for and did not get, and each
	 * question that it got no answer to.
	 */
	acts: readonly {
		what: "command" | "change" | "request" | "question";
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
	/** Something ran that can change a file and need not tell: "nothing changed" would say more than anyone knows. */
	mayWrite?: boolean;
	/** Studio did not look at the project folder: what is known of changes is what the runtime reported. */
	reportedOnly?: boolean;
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
	/** It says that the turn changed nothing: there is nothing to go over. */
	isNothing?: boolean;
	/** The turns above tell it already, or it is as one would expect: whoever wants it opens the summary. */
	isQuiet?: boolean;
	/** It is told at rest, in words as quiet as the rest of the row: it makes no card of it. */
	isPlain?: boolean;
};

type What = TurnRecord["acts"][number]["what"];
/** The same is said of each of them. */
const all = (said: string): Record<What, string> => ({
	command: said,
	change: said,
	request: said,
	question: said,
});
const several = (n: number, what: string) =>
	`${n} ${what}${n === 1 ? "" : "s"}`;

/**
 * "This turn changed nothing" is said only where no command was stopped halfway, and none ran without limits, or may have. What such a command wrote, and where, nobody has
 * seen but in the project folder, and that is all that is said of it.
 */
export function turnLines({
	acts,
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
			request: "may have been granted",
			question: "may have been answered",
		},
		// The answer may be the person's next message.
		denied: { ...all("denied"), question: "not answered in this turn" },
		cancelled: { ...all("cancelled"), question: "not answered in this turn" },
	};
	const counts = [
		ran > 0 &&
			`Ran ${several(ran, "command")}${failed === 0 ? "" : ran === 1 ? ", which failed" : `, ${failed} failed`}`,
		...(
			["stopped", "left", "lost", "unknown", "denied", "cancelled"] as const
		).flatMap((became) =>
			(["command", "change", "request", "question"] as const).map((what) => {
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
	/** Nothing ran or was let go that could have changed something without a word of it here. */
	const isNothing =
		changed.length === 0 &&
		!mayWrite &&
		granted.length +
			opened.length +
			reached.length +
			tools.length +
			typed +
			unknown +
			free +
			open.length +
			count("command", "stopped") +
			count("command", "left") +
			count("command", "lost") ===
			0;
	return [
		...(changed.length > 0
			? [
					...changed.map(({ name, from, to, did }) => ({
						id: `changed-${name}`,
						// What has versions has a card of its own in the turn.
						isQuiet: to !== undefined,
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
			: [
					{
						id: "none",
						text: isNothing
							? "This turn changed nothing"
							: reportedOnly
								? "No change to a file was reported"
								: "No change seen in the project folder",
						isNothing,
						// Whoever sees that it was cut short asks this first; and where only the runtime could have told of a change, that is said.
						isQuiet: !cutShort && (isNothing || !reportedOnly),
						isPlain: !cutShort,
					},
				]),
		...(counts.length > 0
			? [
					{
						id: "ran",
						text: counts.join("; "),
						// What may go on, or may have been done, is over for nobody.
						isQuiet: !acts.some(({ became }) =>
							["left", "lost", "unknown"].includes(became),
						),
					},
				]
			: []),
		...(free > 0
			? [
					{
						id: "limits",
						text: `${several(free, "command")} ran ${without}. Studio cannot tell what ${free === 1 ? "it" : "they"} read, wrote or reached.`,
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
						text: `You let every command ${listOf(granted)}. Studio cannot tell what they read, wrote or reached.`,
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
						text: `Used ${listOf(tools)}. Studio cannot tell what ${tools.length === 1 ? "that tool" : "those tools"} changed or sent.`,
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
			: [{ id: "time", text: turnTime(worked, waited), isQuiet: true }]),
	];
}

/** "a, b and c", and of more than four "a, b, c and 3 more". */
const listOf = (all: readonly string[]) => {
	// Names that the agent chose: a character in them that is not seen is told.
	const names = all.map(agentWords);
	const some =
		names.length > 4
			? [...names.slice(0, 3), `${names.length - 3} more`]
			: names;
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
