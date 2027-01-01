// What the agent panel says of limits, approvals and ends, in one place: the panel and whatever keeps a session both say it.
import type { LimitsId, RequestAnswer } from "@/design-system/components";
import type { About } from "./about";
import type { Chip, Turn } from "./session";

/**
 * What an approval for the session covers, and until when, with shorter forms. Where tighter limits are chosen for the next turn it
 * ends with this one (ADR 0017).
 */
export const forThisSession = (
	{ what, free }: { what: string; free?: boolean },
	chosen: string,
): [string, ...string[]] => {
	/** What such a command runs can be another thing by then: the agent may change the files of the project. */
	const changed = free ? "even if a script that it runs has changed, " : "";
	const whole = `“For this session”: ${what}, ${free ? "each time without limits, " : ""}${changed}until`;
	const covers = `“For this session”: ${what}, ${free ? "without limits, " : ""}`;
	const short = `${covers}until`;
	return chosen
		? [
				`${whole} the next turn, as you chose ${chosen} for it.`,
				`${short} the next turn has ${chosen}.`,
			]
		: [
				`${whole} you close the session, quit Studio or revoke it in Permissions.`,
				// That it has no limits stays in every form: in a low window the buttons have no room to say it.
				`${covers}${changed}until you close the session, quit Studio or revoke it.`,
				...(free
					? [
							`${covers}even if its script changes, until the session closes or you revoke it.`,
						]
					: []),
				`${short} the session closes or you revoke it.`,
				// The smallest window: that it ends with the session its name says too.
				`${short} you revoke it.`,
			];
};
export const FOR_THIS_CHANGE = [
	"“Allow once” applies to this change only.",
] as const;
/** Everything else that an agent does ends with its turn. */
export const RUNS_ON = {
	name: "Runs",
	value: "until it is done, even if you stop the agent",
	isNow: true,
};
export const NOT_WITH_A_KEY = [
	"“Allow once”: this command, this one time, without limits.",
] as const;
/** What lifting the limits for one command means, where what it needs may have scrolled out of sight. */
export const ONCE_WITHOUT_LIMITS = [
	"Runs this once without limits: it can change any file and use the network.",
	"Runs this once without limits.",
] as const;
/** And of every answer that lets it run. */
export const WITHOUT_LIMITS_NOW = [
	"Runs this without limits: it can change any file and use the network.",
	"Runs this without limits.",
] as const;

/**
 * What a session may do without asking, from the strictest to none: the label, the short line of the menu, and the string that says
 * all of it for Codex, word for word (workspace interaction, section 4).
 */
export const LIMITS: readonly {
	id: LimitsId;
	label: string;
	line: string;
	/** What it does without asking, before the first message. That it reads elsewhere too is a part of it. */
	first: string;
	says: string;
}[] = [
	{
		id: "read-only",
		label: "Read only",
		line: "Runs commands and reads files. Changes none.",
		first:
			"Without asking, it runs commands and reads files, outside this project too. It changes nothing.",
		says: "The agent reads files and runs commands, which cannot change files but can read files outside the project folder. It asks nothing: what it may not do is refused.",
	},
	{
		id: "ask",
		label: "Ask first",
		line: "Runs commands. Asks before it changes a file.",
		first:
			"Without asking, it runs commands and reads files, outside this project too. It asks before it changes a file.",
		says: "The agent reads files and runs commands without asking; its commands cannot change files, but can read files outside the project folder. It asks before changing a file, and before running a command without this session's limits.",
	},
	{
		id: "project",
		label: "Work in this project",
		line: "Changes files here. Asks before it changes others.",
		first:
			"Without asking, it changes files and runs commands in this project, and reads files outside it too.",
		says: "The agent reads, writes and runs commands inside the project folder without asking; its commands can also read files outside it and write to this session's temporary folder. It asks before writing anywhere else, and before running a command without this session's limits.",
	},
	{
		id: "full",
		label: "No limits",
		line: "Nothing is confined, and no command asks.",
		first: "Nothing is confined, and no command asks.",
		says: "Nothing is confined: the agent's commands can do whatever your account can, and none of them asks. Studio's own tools still ask before they replace or remove something of yours, and before they write outside the project folder. A command can do all of that without asking.",
	},
];
export const limitsOf = (id: LimitsId) =>
	LIMITS.find((one) => one.id === id) as (typeof LIMITS)[number];
export const strictness = (id: LimitsId) =>
	LIMITS.findIndex((one) => one.id === id);
/** In the message field while the turn waits for an answer, and what is written waits for the turn. */
export const ANSWER_FIRST = "Answer first, or write for later";
/** Where it takes a message meanwhile, which answers nothing. */
export const ANSWER_ABOVE = "Answer the request, or write to the agent";
export const OWN_SETTINGS =
	"Your own Codex settings can let the agent do more without asking.";
/** What new sessions of this project start with, unless the one before had tighter ones. */
export const START: LimitsId = "project";
export const tighterOf = (one: LimitsId, other: LimitsId) =>
	strictness(one) < strictness(other) ? one : other;
export const nameOf = (chip: Chip) =>
	chip.range ? `${chip.label}:${chip.range}` : chip.label;
/** The same thing at the same version. */
export const same = (a: Chip, b: Chip) =>
	nameOf(a) === nameOf(b) && a.version === b.version;

/** Why such a command can be allowed only once: the bridge keeps no approval of one that has the sign in it. */
export const ONLY_ONCE = {
	studio: "Only once, as a part is hidden",
	agent: "Only once, as it says <secret>",
	unknown: "Only once, as a part may be hidden",
} as const;

/** Of the reason for a denial, where the runtime takes it only as words of its own. The denial itself has arrived. */
export const REASON_LOST = "Your reason did not reach the agent.";
export const REASON_UNSURE =
	"Studio does not know whether your reason reached the agent.";

/** "0:02": how long something has gone on. */
export const clockOf = (ms: number) =>
	`${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

/** Under "Stopped by you", where it took force. */
export const SHUT_DOWN =
	"The agent did not stop by itself, so Studio shut it down. Your next message starts it again, with this conversation.";
/** Why a turn ended as it did, in the runtime's own words; and what Studio did, where that took force. */
export const becauseOf = ({
	forced,
	because,
}: Pick<Turn, "forced" | "because">) =>
	forced && because
		? `${/[.…!?]$/.test(because) ? because : `${because}.`} ${SHUT_DOWN}`
		: forced
			? SHUT_DOWN
			: because;

/** What is said of a turn that does not end as done: in the turn, in the record of a request that waited, and at the draft. */
export const ENDED = {
	stopped: {
		turn: "Stopped by you",
		request: "Cancelled",
		message: "Not sent: the turn was stopped",
	},
	failed: {
		turn: "Failed",
		request: "Not answered",
		message: "Not sent: the turn failed",
	},
	interrupted: {
		turn: "Interrupted",
		request: "Not answered",
		message: "Not sent: the turn was interrupted",
	},
} as const;
/** Of a turn that the person ended by answering its question in the message box: nobody stopped that. */
export const ENDED_BY_ANSWER = "Ended with your answer";
/** The record of that question. The answer stands under it: it begins the next turn. */
export const ANSWERED_IN_WORDS = "You answered with your next message";
export const RUNTIME_STOPPED = "The runtime stopped";
export const SERVICE_STOPPED = "Studio's service stopped";
export const SESSION_CLOSED = "The session was closed";

/** An answer, in its record and in the row of what it let run. */
export const ANSWERED: Record<RequestAnswer, string> = {
	once: "You allowed this once",
	session: "You allowed this for the session",
	deny: "You denied this",
	// That the turn was stopped its summary says, where it does (`DENIED_AND_STOPPED`).
	stop: "You denied this",
};
/** Where the turn broke off by itself before it could be stopped. */
export const DENIED_AND_STOPPED = "You denied this and stopped the turn";
export const BY_APPROVAL = "Allowed by your session approval";
export const WITHOUT_LIMITS = "Ran without this session's limits";
/** The end of a request that nobody answered, where its turn's end does not say it. */
export const WITHDRAWN = "Withdrawn: the agent no longer needs an answer";
export const CUT_OFF = `Cancelled: ${SERVICE_STOPPED}`;

/** An approval for the session was there, and the request still waits for the person. */
export const NOT_GIVEN =
	"You allowed this for the session, but that answer did not reach the agent. Please answer here. If you deny it, what you allowed for the session ends too.";
export const UNRECORDED =
	"The agent got this answer before Studio could write it into this session's record.";
export const ALSO_REVOKED = "This also revoked your approval for the session.";
/** They allowed it after all, when the denial had not arrived. */
export const REVOKED_BEFORE =
	"Your denial before this did not reach the agent, but it revoked your approval for the session.";
/** The denial itself went the way of the turn, and what it revoked stays revoked. */
export const ONLY_REVOKED =
	"Your denial did not reach the agent before that, but it revoked your approval for the session.";
const STARTS: About = { kind: "command", how: "start" };
/** Of an answer that may not have arrived: what cut it off, where that is known, and what may have come of it. */
export const maybeGiven = (why: "service" | "unknown", about: About = STARTS) =>
	`It is not known whether ${about.kind === "job" ? "this answer counted" : "the agent got this answer"}${why === "service" ? `: ${SERVICE_STOPPED}` : ""}. ${
		about.kind === "job"
			? `The job may have been ${about.does === "run" ? "started" : "cancelled"}`
			: about.kind === "command" && about.how === "start"
				? "The command may have run"
				: about.kind === "files"
					? "The change may have been made"
					: about.kind === "tool"
						? "The tool may have been used"
						: "It may have gone on with it"
	}: ask the agent to check.`;
/** Of a question: a name, or a few words, stand in the line itself. */
export const chosenAs = (answer: string) => `You answered “${answer}”`;
export const isName = (answer: string) =>
	answer.length <= 60 && !answer.includes("\n");
export const ANSWERED_THIS = "You answered this";
/** The way out of a question that need not be answered. "Skip" was taken for the answer that the agent recommends. */
export const WITHOUT_ANSWER = "Go on without an answer";
/** An answer to what is no single act is called something else. */
export const answeredAs = (
	answer: RequestAnswer,
	about?: Pick<About, "kind"> & { folder?: string },
): string => {
	const { kind, folder } = about ?? {};
	return (
		(kind === "question" &&
			{
				once: ANSWERED_THIS,
				deny: "You gave no answer",
				session: "",
				// The answer may be the message that follows: the turn's own events do not tell.
				stop: "Not answered in this turn",
			}[answer]) ||
		(kind === "permissions" &&
			answer === "once" &&
			"You allowed this for the turn") ||
		(kind === "other" && answer === "once" && "You allowed this") ||
		(kind === "files" &&
			folder !== undefined &&
			answer === "once" &&
			"You allowed this and any change in the folder") ||
		ANSWERED[answer]
	);
};
/** An answer of the person's that did not get there. */
export const NOT_ARRIVED =
	"Your answer did not reach the agent. Please answer again.";
/** What a row says of its limits, where the session's own did not hold all of it, or held it off. */
export const PART_WITHOUT = "A part of it ran without this session's limits";
export const WITHIN_WIDER =
	"Not asked: within the wider limits that you allowed for this turn";
export const BLOCKED = "This session's limits stopped it";
export const REFUSED = "Refused without asking you";
/** Of a tool or a change where another one of the turn was asked about: under the record of that it would pass for allowed. */
export const NOT_ASKED = "Not asked";
/** The runtime went on without the answer that it had asked for. */
export const UNASKED = "Ran without your answer";
export const LIMITS_UNKNOWN = "Which limits it had is not known";
/** Of a command whose end nothing tells any more. */
export const MAY_STILL_RUN = "It may still be running";
export const ASKED_AT_ONCE =
	"Several calls ran at once, and the runtime did not say which one you were asked about";
/** Of what is not here whole. */
export const NO_BEGINNING = (what: string) =>
	`The beginning of ${what} is not here`;
export const BREAKS_OFF = "This message broke off here.";
export const leftOut = (n: number, of: string) =>
	`${n.toLocaleString("en")} characters of ${of} are left out`;
