// What the agent panel says of limits, approvals and ends, in one place: the panel and whatever keeps a session both say it.
import {
	type LimitsId,
	type RequestAnswer,
	type RequestCardProps,
	signsOfRequest,
} from "@/design-system/components";
import type { Chip, Request, Turn } from "./session";

export const FOR_THIS_SESSION = [
	"“For this session”: exactly this command, each time without limits, until you close the session, quit Studio or revoke it.",
	"“For this session”: exactly this command, without limits, until you close it, quit Studio or revoke it.",
	"“For this session”: exactly this command, without limits, until it closes or you revoke it.",
] as const;
/** Where tighter limits are chosen for the next turn, an approval given now ends with this one (ADR 0017). */
export const FOR_THIS_TURN = (chosen: string): [string, ...string[]] => [
	`“For this session”: exactly this command, each time without limits, until the next turn, as you chose ${chosen} for it.`,
	`“For this session”: exactly this command, without limits, until the next turn has ${chosen}.`,
];
export const FOR_THIS_CHANGE = [
	"“Allow once” applies to this change only.",
] as const;
export const NOT_WITH_A_KEY = [
	"“Allow once”: this command, this one time, without limits.",
] as const;
/** What lifting the limits for one command means, where what it needs may have scrolled out of sight. */
export const ONCE_WITHOUT_LIMITS =
	"Runs this once without limits: it can change any file and use the network.";

/**
 * What a session may do without asking, from the strictest to none: the label, the short line of the menu, and the string that says
 * all of it for Codex, word for word (workspace interaction, section 4).
 */
export const LIMITS: readonly {
	id: LimitsId;
	label: string;
	line: string;
	says: string;
}[] = [
	{
		id: "read-only",
		label: "Read only",
		line: "Changes nothing and asks nothing: what it may not do is refused.",
		says: "The agent reads files and runs commands, which cannot change files but can read files outside the project folder. It asks nothing: what it may not do is refused.",
	},
	{
		id: "ask",
		label: "Ask first",
		line: "Runs commands that cannot change files. Asks before it changes one.",
		says: "The agent reads files and runs commands without asking; its commands cannot change files, but can read files outside the project folder. It asks before changing a file, and before running a command without this session's limits.",
	},
	{
		id: "project",
		label: "Work in this project",
		line: "Changes files and runs commands in the project folder without asking. Asks before it writes elsewhere.",
		says: "The agent reads, writes and runs commands inside the project folder without asking; its commands can also read files outside it and write to this session's temporary folder. It asks before writing anywhere else, and before running a command without this session's limits.",
	},
	{
		id: "full",
		label: "No limits",
		line: "Nothing is confined, and no command asks. Only Studio's own tools ask before they replace or remove your work.",
		says: "Nothing is confined: the agent's commands can do whatever your account can, and none of them asks. Studio's own tools still ask before they replace or remove something of yours, and before they write outside the project folder. A command can do all of that without asking.",
	},
];
export const limitsOf = (id: LimitsId) =>
	LIMITS.find((one) => one.id === id) as (typeof LIMITS)[number];
export const strictness = (id: LimitsId) =>
	LIMITS.findIndex((one) => one.id === id);
/** What holds for all of them with Codex, under the list: two facts, and each has its own line. */
export const FOR_ALL = [
	"Commands can read files outside the project.",
	"Your own Codex settings can let the agent do more without asking.",
];
/** What new sessions of this project start with. */
export const START: LimitsId = "project";
/** What an approval for the session covers, where the card is not there to say the folder. */
export const COVERS =
	"Exactly this command, started in the project folder, each time without this session's limits";
export const COVERED =
	"It covered exactly this command, started in the project folder.";

export const nameOf = (chip: Chip) =>
	chip.range ? `${chip.label}:${chip.range}` : chip.label;
/** The same thing at the same version. */
export const same = (a: Chip, b: Chip) =>
	nameOf(a) === nameOf(b) && a.version === b.version;

/** The signs of a hidden part in a request, as its card shows it with these facts. */
export const signsIn = (
	request: Pick<Request, "command" | "own">,
	facts: RequestCardProps["facts"],
) =>
	signsOfRequest({
		subject: request.command,
		facts,
		agentSigns: { subject: request.own },
	});
/** Why such a command can be allowed only once: the bridge keeps no approval of one that has the sign in it. */
export const ONLY_ONCE = {
	studio: "Only once, as a part is hidden",
	agent: "Only once, as it says <secret>",
	unknown: "Only once, as a part may be hidden",
} as const;

/** "0:02": how long something has gone on. */
export const clockOf = (ms: number) =>
	`${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

/** Under "Stopped by you", where it took force. */
export const SHUT_DOWN =
	"The agent did not stop by itself, so Studio shut it down. Your next message starts it again, with this conversation.";
/** Why a turn ended as it did: Studio's words where it took force, and else the runtime's own. */
export const becauseOf = ({ forced, because }: Turn) =>
	forced ? SHUT_DOWN : because;

/** What is said of a turn that does not end as done: in the turn, in the record of a request that waited, and at the draft. */
export const ENDED = {
	stopped: {
		turn: "Stopped by you",
		request: "Cancelled: you stopped the turn",
		message: "Not sent: the turn was stopped",
	},
	failed: {
		turn: "Failed",
		request: "Closed: the turn ended before you answered",
		message: "Not sent: the turn failed",
	},
	interrupted: {
		turn: "Interrupted",
		request: "Closed: the turn ended before you answered",
		message: "Not sent: the turn was interrupted",
	},
} as const;
export const RUNTIME_STOPPED = "The runtime stopped";
export const SERVICE_STOPPED = "Studio's service stopped";

/** An answer, in its record and in the row of what it let run. */
export const ANSWERED: Record<RequestAnswer, string> = {
	once: "You allowed this once",
	session: "You allowed this for the session",
	deny: "You denied this",
	stop: "You denied this and stopped the turn",
};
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
export const ALSO_REVOKED =
	"This also took back your approval for the session.";
/** They allowed it after all, when the denial had not arrived. */
export const REVOKED_BEFORE =
	"Your denial before this did not reach the agent, but it took back your approval for the session.";
/** The denial itself went the way of the turn, and what it took back stays taken back. */
export const ONLY_REVOKED =
	"Your denial did not reach the agent before that, but it took back your approval for the session.";
/** Of an answer that may not have arrived: what cut it off, where that is known, and what may have come of it. */
export const maybeGiven = (
	why: "service" | "unknown",
	{ kind, runs }: Pick<Request, "kind" | "runs">,
) =>
	`It is not known whether the agent got this answer${why === "service" ? `: ${SERVICE_STOPPED}` : ""}. ${
		kind === undefined && !runs
			? "The command may have run"
			: kind === "files"
				? "The change may have been made"
				: kind === "tool"
					? "The tool may have been used"
					: "It may have gone on with it"
	}: ask the agent to check.`;
/** To a question the answers are other ones. */
export const TO_QUESTION: Partial<Record<RequestAnswer, string>> = {
	once: "You answered this",
	deny: "You skipped this",
	stop: "You stopped the turn instead of answering",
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
