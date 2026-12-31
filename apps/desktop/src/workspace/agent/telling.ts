// What a session says to the person outside its turns: at the message box, and to assistive technology.
import type { Capabilities } from "@/agent-bridge/types";
import {
	approvalsEnd,
	type ComposerLine,
	firstLine,
	hiddenIn,
	type LimitsId,
	signsOfRequest,
	type ToldBefore,
} from "@/design-system/components";
import { spokenShortcut } from "@/design-system/shortcuts";
import { REQUEST_KEY } from "../keys";
import {
	type Again,
	type Draft,
	type SaidOfWords,
	said,
} from "../returnedWords";
import { type Asker, wordsOf } from "./card";
import type { Ask, Choice, Turn } from "./session";
import { foundBeside, isMoreGone, rowsOf, summaryOf } from "./summary";
import {
	becauseOf,
	ENDED,
	ENDED_BY_ANSWER,
	limitsOf,
	SERVICE_STOPPED,
	strictness,
} from "./words";

export type Doubt = "service" | "runtime" | "unknown";
/** What cut it off, and what sending it again can do. */
export const maybeSent = (why: Doubt, countsOnce = false) =>
	`The agent may have this message already: ${
		{
			service: `${SERVICE_STOPPED} before it knew whether this was sent`,
			runtime: "sending it failed, and Studio does not know how far it got",
			unknown: "Studio got no answer when it was sent",
		}[why]
	}. ${
		countsOnce
			? "Send it again unchanged: the agent gets it once."
			: "If you send it again, the agent may do the work twice."
	}`;
/** Why a message did not go this time, where it may have gone before that. */
const notAgain = (why = "") => (why ? `Not sent again: ${sentence(why)} ` : "");
/** Of words that the agent has or may have. */
export const mayHave = (maybe: string, not?: string): SaidOfWords => ({
	line: `${notAgain(not)}${maybe}`,
	caution: true,
	wrong: true,
	maybe,
});
/**
 * Of a message that may have gone (ADR 0018). `not`: why it did not go again. `again`: it goes under its ID the next time too.
 */
export const inDoubt = (
	why: Doubt,
	not?: string,
	again?: Omit<Again, "line">,
): SaidOfWords => ({
	...mayHave(maybeSent(why), not),
	again: again && {
		...again,
		line: `${notAgain(not)}${maybeSent(why, true)}`,
	},
});
/** Of such a message, once it is known that it has gone. The words in the box may be others by then. */
export const ALREADY_SENT =
	"The agent has this message already, as you sent it. If you send it again, the agent may do the work twice.";
/** Of such a message, where Studio has it and waits with it. */
export const HELD_ALREADY =
	"Studio holds this message already, as you sent it. If you send it again, the agent gets it twice.";
/** Of words from a record that Studio could not compare with anything. */
export const UNCHECKED =
	"Studio cannot tell whether these are exactly the words you wrote. Read them before you send them.";

export const sentence = (words: string) =>
	/[.…]$/.test(words) ? words : `${words}.`;

/** Who asks for what, with the first line of a command; and the way there, unless the person is there already. */
export function askedIn(
	what: Ask & { under?: LimitsId },
	by: Asker,
	isThere = false,
) {
	// Told wherever the person is: which session it is, and not only what runs it.
	const words = wordsOf(what, { ...by, runtime: { name: by.name } });
	const { any, by: whose } = signsOfRequest(words);
	const part =
		any && whose !== "agent"
			? ` A part of it ${whose === "studio" ? "is" : "may be"} hidden.`
			: "";
	const open = document
		.querySelector('[data-region="agent"]')
		?.checkVisibility();
	const starts =
		!what.about ||
		(what.about.kind === "command" && what.about.how === "start");
	return `${starts ? `${by.name} asks to run ${sentence(firstLine(what.command))}` : `${words.title}.`}${part}${isThere ? "" : open ? ` Press ${spokenShortcut(REQUEST_KEY)} to go to it.` : " It waits in the agent panel."}`;
}

export const untested = (runtime: string) => `Not yet tested with ${runtime}`;
/** The limits that a session of this runtime cannot be given here, and why. Until the runtime is known nothing is out of reach but the last. */
export const cannotHave = (
	can: Pick<Capabilities, "project_preset" | "full_preset"> | undefined,
	runtime: string,
	fullAllowed: boolean,
): Partial<Record<LimitsId, string>> => ({
	project:
		can?.project_preset === false ? "Not yet tested on this system" : undefined,
	full: !can?.full_preset
		? untested(runtime)
		: fullAllowed
			? undefined
			: "This project does not allow it",
});

/** How a turn ended, once. */
export function endedAs(turn: Turn, before?: ToldBefore) {
	if (
		turn.state !== "done" &&
		turn.state !== "stopped" &&
		turn.state !== "failed" &&
		turn.state !== "interrupted"
	)
		return undefined;
	const how =
		turn.state === "done"
			? "Done"
			: turn.byAnswer
				? ENDED_BY_ANSWER
				: ENDED[turn.state].turn;
	const because = becauseOf(turn);
	const lost = turn.parts
		.flatMap((part) => (part.kind === "group" ? part.rows : []))
		.filter(({ ran, state }) => ran && state === "lost").length;
	const told = summaryOf(turn, "", { folder: "" }, before).filter(
		({ isQuiet, isLeftOut }) => !isQuiet && !isLeftOut,
	);
	return [
		because ? `${how}${turn.state === "stopped" ? ". " : ": "}${because}` : how,
		// What stands beside that: whoever does not see the row is told it too, and not what the row leaves for whoever opens it.
		...told.flatMap(({ text, short }) =>
			short && typeof text === "string" ? [text.split(". ")[0]] : [],
		),
		lost > 0 &&
			`${lost === 1 ? "1 command" : `${lost} commands`} may still be running`,
		// Of what needs a card they are told that there is one.
		told.some(({ id, short }) => !short && !(id === "ran" && lost > 0)) &&
			"The summary says more",
	]
		.filter(Boolean)
		.join(". ");
}

/** What Studio found in the folder once the turn had been told of. */
export function foundAs(turn: Turn, before?: ToldBefore) {
	const has = (id: string, of = turn) =>
		summaryOf(of, "", { folder: "" }, before).some((line) => line.id === id);
	if (has("found")) {
		const found = foundBeside(turn);
		const n = found.length + (turn.folder?.more ?? 0);
		const gone = found.filter(({ isGone }) => isGone).length;
		const some =
			gone === n ? "" : `${isMoreGone(turn) ? "at least " : ""}${gone} `;
		return `${n} ${n === 1 ? "file" : "files"} changed in the folder while it ran${gone > 0 ? `, ${some}deleted` : ""}`;
	}
	// Whoever heard that files may have changed hears that none has.
	const wasUnseen = has("unseen", {
		...turn,
		reportedOnly: true,
		folder: undefined,
	});
	if (!wasUnseen || turn.folder?.looked !== "all") return undefined;
	const other = rowsOf(turn).some(({ files }) => files?.length) ? "other " : "";
	return `No ${other}change seen in the project folder`;
}

/** What is chosen for the turn after this one, in the composer and to assistive technology. Nothing where nothing is. */
export const fromNextTurn = ({ limits, model }: Partial<Choice>) => {
	const all = [limits && limitsOf(limits).label, model].filter(Boolean);
	return all.length > 0 ? `From the next turn: ${all.join(", ")}` : "";
};

/** What the next turn ends if it has these limits: the approvals that count were given under those that the last one had. */
export const endingWith = (
	coming: LimitsId,
	had: LimitsId | undefined,
	anyInForce: boolean,
) =>
	anyInForce && had && strictness(coming) < strictness(had)
		? approvalsEnd(limitsOf(coming).label, limitsOf(had).label)
		: undefined;

/** What stands under the message field: what is known of words in it, and what comes with the next turn. */
export const linesFor = ({
	writing,
	chosen,
	joins,
	ending,
	applyNow,
}: {
	writing: Draft;
	chosen: Partial<Choice>;
	/** What is sent now still goes into the turn that runs, which has these limits. */
	joins?: string;
	ending?: string;
	/** Tighter limits are chosen, and the turn can be stopped for them. */
	applyNow?: () => void;
}): ComposerLine[] => [
	...said(writing).map(({ line, unchecked, wrong, caution, words }) => {
		// The outline marks them, and a message box cannot.
		const hidden = unchecked ? hiddenIn(words, true) : 0;
		return {
			id: line,
			wrong: wrong || caution,
			text:
				hidden > 0
					? `${line} ${hidden} ${hidden === 1 ? "character" : "characters"} in them cannot be seen here.`
					: line,
		};
	}),
	...(chosen.limits || chosen.model
		? [
				{
					id: "next",
					text: [
						fromNextTurn(chosen),
						joins &&
							`What you send now still goes into this turn, with ${joins}.`,
					]
						.filter(Boolean)
						.join(". "),
					action: applyNow && {
						label: "Stop the turn and apply now",
						onSelect: applyNow,
					},
				},
			]
		: []),
	...(ending ? [{ id: "ending", text: ending }] : []),
];
