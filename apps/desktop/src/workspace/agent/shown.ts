// The turns and requests that the panel draws, from a session as its events tell it (`follow.ts`). It is worked out anew from that
// alone, so it is the same whenever the window was opened. What no event tells is left out or said to be unknown, never filled in.
import type {
	FileChange,
	FileChangeDetail,
	SessionApproval,
} from "@/agent-bridge/types";
import {
	approvalsEnded,
	type LimitsId,
	type RequestAnswer,
	withinLimits,
} from "@/design-system/components";
import {
	type About,
	type Act,
	aboutOf,
	actOf,
	asName,
	callsOf,
	changesOf,
	hasCut,
	nameOfChange,
	reasonOf,
	signsAt,
	subjectOf,
} from "./about";
import { shortIn } from "./card";
import { written } from "./dates";
import {
	answeredIn,
	type Followed,
	type FollowedRequest,
	type FollowedTurn,
	type Item,
	type ItemOf,
	stateOf,
} from "./follow";
import { wordsOf } from "./references";
import type { Approval, Part, Request, Row, Turn } from "./session";
import {
	ALSO_REVOKED,
	ANSWERED,
	ANSWERED_IN_WORDS,
	ANSWERED_THIS,
	ASKED_AT_ONCE,
	answeredAs,
	BLOCKED,
	BREAKS_OFF,
	BY_APPROVAL,
	CUT_OFF,
	chosenAs,
	DENIED_AND_STOPPED,
	ENDED,
	ENDED_BY_ANSWER,
	isName,
	LIMITS,
	LIMITS_UNKNOWN,
	leftOut,
	limitsOf,
	MAY_STILL_RUN,
	maybeGiven,
	NO_BEGINNING,
	NOT_ARRIVED,
	NOT_ASKED,
	NOT_GIVEN,
	ONLY_REVOKED,
	PART_WITHOUT,
	REASON_LOST,
	REASON_UNSURE,
	REFUSED,
	REVOKED_BEFORE,
	RUNTIME_STOPPED,
	SERVICE_STOPPED,
	SESSION_CLOSED,
	UNASKED,
	UNRECORDED,
	WITHDRAWN,
	WITHIN_WIDER,
	WITHOUT_LIMITS,
} from "./words";

/**
 * How a row's act came to run. The limits that it had, where the session has others now, say more than that nobody was asked. `now` is
 * the name of those.
 */
export const howOf = (
	{ how }: Pick<Row, "how">,
	then: string | undefined,
	now: string,
) => (then && withinLimits(then, now)) || how;

/** What the window knows beside the events. */
export type Place = {
	/** The project's folder: a path in it is written from there. */
	folder: string;
	/** The approvals for the session that the service has listed since the window is open, those that ended since too. */
	approvals: readonly SessionApproval[];
};

/** A request that waits, with all that its card needs. */
export type Waiting = Request & {
	about: About;
	/** The answers that it takes, and no others. */
	answers: readonly RequestAnswer[];
};

/** The bridge's names of the answers (`ApprovalOption.id`). */
export const ANSWERS: Record<string, RequestAnswer> = {
	"allow-once": "once",
	"allow-session": "session",
	deny: "deny",
	"deny-and-stop": "stop",
};

/** `sending`: the ID of a message on its way, which can be the answer to a question. */
export function turnsOf(
	session: Followed,
	place: Place,
	sending?: string,
): Turn[] {
	const refused = new Set(
		Object.values(session.ended).flatMap(
			({ approval_id }) => approval_id ?? [],
		),
	);
	const inWords = new Set(
		answeredIn([
			...(sending === undefined ? [] : [{ message_id: sending }]),
			...session.turns.flatMap(({ sent }) => sent ?? []),
		]),
	);
	return session.turns.map((turn, i) => {
		const next = session.turns[i + 1]?.at;
		// What was told before anybody wrote anything stands with the first turn: there is nowhere else for it.
		const apart = session.apart.filter(
			({ at }) => (i === 0 || at >= turn.at) && (!next || at < next),
		);
		return turnOf(turn, i + 1, apart, {
			session,
			refused,
			inWords,
			place,
		});
	});
}
type Whole = {
	session: Followed;
	/** The requests whose refusal ended an approval too. */
	refused: ReadonlySet<string>;
	/** The questions that the person answered in the message box. */
	inWords: ReadonlySet<string>;
	place: Place;
};
/** The person ended the turn at this question with a message that answers it. */
const isInWords = (
	{ asked, answered }: FollowedRequest,
	{ inWords }: Pick<Whole, "inWords">,
) =>
	inWords.has(asked.approval_id) &&
	answered !== null &&
	answered !== undefined &&
	ANSWERS[answered.option] === "stop";

const turnFor = ({ asked }: FollowedRequest, session: Followed) =>
	session.turns.find(({ id }) => id === asked.turn_id);
/** Studio's own question, which holds nobody up: the agent works on, and it stays when the turn is over. */
const isOwn = ({ asked }: FollowedRequest) => asked.kind === "workspace";

export function waitingOf(session: Followed, place: Place): Waiting[] {
	return session.requests.flatMap((one, i): Waiting[] => {
		if (stateOf(one) !== "waiting") return [];
		const turn = turnFor(one, session);
		// The end of a turn can be told before the end of what it asked: nobody can answer that any more.
		if (turn?.end && !isOwn(one)) return [];
		const before = session.requests.slice(0, i);
		const what = wholeOf(one, session);
		const denied = before
			.filter((other) => other.over && wholeOf(other, session) === what)
			.at(-1);
		const last = before.at(-1);
		const record = recordOf(one, session, place);
		return [
			{
				...record,
				id: one.asked.approval_id,
				reason: reasonOf(one.asked) ?? "",
				answers: one.asked.options.flatMap(({ id }) => ANSWERS[id] ?? []),
				...(last?.over?.source === "person" &&
					last.asked.turn_id === one.asked.turn_id && {
						after:
							wholeOf(last, session) === what
								? ("again" as const)
								: ("next" as const),
					}),
				earlier: one.notices.some(({ code }) => code === "approval-not-given")
					? one.notGiven === "person"
						? NOT_ARRIVED
						: NOT_GIVEN
					: // Nobody denies a question: one that was skipped, or answered in words, was not refused.
						record.about?.kind === "question"
						? undefined
						: denied && denialOf(denied),
			},
		];
	});
}

/** The approvals for the session that the service lists now, each as its request had it. One that tighter limits ended stays among them. */
export const approvedIn = (
	session: Followed,
	place: Place,
	listed: ReadonlySet<string>,
): Approval[] =>
	place.approvals.flatMap((one) => {
		// What ended it is told, and the list may not have been read again since.
		const ended = session.ended[one.session_approval_id];
		if (
			!listed.has(one.session_approval_id) ||
			ended?.code === "approval-revoked"
		)
			return [];
		const by = one.suspended_by ?? (ended && session.applied.preset);
		const from = session.requests.find(
			({ asked }) => asked.approval_id === one.from_approval,
		);
		return [
			{
				id: one.session_approval_id,
				when: clock(one.given_at),
				since: LIMITS.find(({ id }) => id === by)?.id,
				...(from
					? recordOf(from, session, place)
					: { command: "What this session's record no longer tells" }),
			},
		];
	});

/** All that is asked, to tell whether it is the same: two that read the same in one line can ask for different things. */
function wholeOf(one: FollowedRequest, session: Followed) {
	const { kind, title, detail } = one.asked;
	const about = aboutOf(one, turnFor(one, session));
	return JSON.stringify([
		kind,
		title,
		about,
		about.kind === "question" || about.kind === "other" ? detail : null,
	]);
}

const denialOf = ({ answered, over, notices }: FollowedRequest) =>
	answered &&
	over?.reason === "answered" &&
	["deny", "stop"].includes(ANSWERS[answered.option])
		? `You denied this at ${clock(answered.at)}${answered.message ? `${DENIED_BUT[reasonDoubt(notices) ?? ""] ?? ""}: ${answered.message}` : ""}`
		: undefined;
const DENIED_BUT: Record<string, string> = {
	[REASON_LOST]: ", but your reason did not reach the agent",
	[REASON_UNSURE]:
		", and Studio does not know whether your reason reached the agent",
};
/** A "Deny and stop" whose stop did not come through, whatever became of the denial. */
const stopFailed = (notices: FollowedRequest["notices"]) =>
	notices.find(({ code }) => code === "stop-failed")?.message;
/** What is wrong with the reason for a denial, where the agent was to get it by itself. */
function reasonDoubt(notices: FollowedRequest["notices"]) {
	const lost = notices.find(({ code }) => code === "reason-not-delivered");
	return lost && (lost.may_have_arrived ? REASON_UNSURE : REASON_LOST);
}
/** What Studio wrote to the agent in the person's name. Their reason stands above it already. */
function inTheirName(notices: FollowedRequest["notices"], reason = "") {
	const { text } = notices.find(({ code }) => code === "reason-sent") ?? {};
	if (!text || !reason || !text.endsWith(reason)) return text ?? undefined;
	return `${text.slice(0, -reason.length).trimEnd()} …`;
}

/**
 * How many of the signs of a hidden part in what its card shows the agent wrote itself. It is not known of what was looked up
 * elsewhere, as the difference of a change is.
 */
function signsOf({ asked: { kind, title, detail } }: FollowedRequest) {
	const signs = detail.agent_signs;
	if (!signs) return undefined;
	const within = (...path: string[]) =>
		signs
			.filter(({ at }) => path.every((key, i) => at[i] === key))
			.reduce((n, { count }) => n + count, 0);
	switch (kind) {
		case "command":
			return detail.command == null ? undefined : within("command");
		case "permissions":
			return within("permissions");
		case "tool":
			// What it gets stands in its call then, and nobody counted there.
			return detail.arguments == null
				? undefined
				: within("tool") + within("server") + within("arguments");
		case "mcp-elicitation":
			return (detail.meta as { tool_params?: unknown } | null | undefined)
				?.tool_params == null
				? undefined
				: within("tool") + within("server") + within("meta", "tool_params");
		case "workspace":
			// Where the sentence over it has one nobody counted there, and not in what is left out of a list either.
			return title.includes("<secret>") || hasCut(detail.command)
				? undefined
				: within("command");
		default:
			return undefined;
	}
}

/** What the record of a request says that it was about. */
function recordOf(one: FollowedRequest, session: Followed, place: Place) {
	const { asked } = one;
	const turn = turnFor(one, session);
	const about = aboutOf(one, turn);
	return {
		about,
		says: asked.title,
		command: subjectOf(about, asked.title, short(place)),
		own: signsOf(one),
		reason: reasonOf(asked),
		// One that belongs to no turn has the limits that the session has.
		under: limitsIn(turn, session),
	};
}

function turnOf(
	turn: FollowedTurn,
	n: number,
	apart: readonly Item[],
	whole: Whole,
): Turn {
	const { session, place } = whole;
	const { end } = turn;
	const requests = session.requests.filter(
		({ asked }) => asked.turn_id === turn.id,
	);
	const waits = requests.filter(
		(one) => stateOf(one) === "waiting" && !isOwn(one),
	);
	const how = howEnded(turn);
	const byAnswer =
		how === "stopped" && requests.some((one) => isInWords(one, whole));
	const during = apart.filter(({ at }) => !end || at < end.at);
	const parts: Part[] = [];
	let rows: Row[] = [];
	const add = (...more: Part[]) => {
		if (more.length === 0) return;
		if (rows.length > 0) parts.push(groupOf(rows));
		rows = [];
		parts.push(...more);
	};
	const limits = limitsIn(turn, session);
	const row = (act: Act, by?: FollowedRequest) =>
		rowOf(act, {
			turn,
			limits,
			place,
			requests,
			by,
			isHeld: isHeld(act, turn, session),
		});

	for (const item of inOrder(turn.items, during))
		switch (item.kind) {
			case "message":
				if (item.text.trim()) add(...proseOf(item, turn));
				break;
			case "sent":
				add({
					id: item.id,
					kind: "sent",
					words: wordsOf(item.data),
					at: clock(item.at),
				});
				break;
			case "command":
			case "tool":
			case "files":
				if (standsAlone(item, requests, turn)) rows.push(row(item));
				break;
			case "request": {
				const one = session.requests.find(
					({ asked }) => asked.approval_id === item.id,
				);
				if (!one) break;
				add(...answerOf(one, item, whole));
				const act = actOf(one, turn);
				if (act && giverOf(act, requests, turn) === one)
					rows.push(row(act, one));
				break;
			}
			case "notice":
			case "error":
				add(...noteOf(item, turn, whole));
				break;
		}
	// What runs now is in the live line, and in a group once it is over.
	const now =
		!end && waits.length === 0
			? rows.filter(({ state }) => state === "running").at(-1)
			: undefined;
	rows = rows.filter((row) => row !== now);
	if (rows.length > 0) parts.push(groupOf(rows));

	const { worked, waited } = timesOf(turn, requests);
	/** It comes once Studio has looked. */
	const looked = turn.items
		.flatMap((item) =>
			item.kind === "notice" && item.data.code === "turn-files"
				? [item.data]
				: [],
		)
		.at(-1);
	const reached = requests.flatMap((one) => {
		const about = aboutOf(one, turn);
		return one.answered?.source === "session-approval" &&
			one.over &&
			arrived(one.over) &&
			about.kind === "command" &&
			about.how === "connection"
			? [about.host ?? about.command ?? one.asked.title]
			: [];
	});
	const began = Math.max(
		...(waits.length > 0
			? [Math.min(...waits.map(({ at }) => Date.parse(at)))]
			: [
					turn.at,
					...requests.map(({ answered, over }) => (answered ?? over)?.at ?? ""),
				]
					.map(Date.parse)
					.filter(Number.isFinite)),
	);
	const after = apart
		.filter((item) => !during.includes(item))
		.flatMap((item) => {
			if (item.kind !== "request") return noteOf(item, turn, whole);
			const one = session.requests.find(
				({ asked }) => asked.approval_id === item.id,
			);
			return one ? answerOf(one, item, whole) : [];
		});
	// Nobody waits for these, and they go on waiting when the turn is over.
	const asks = requests.flatMap((one) => {
		if (stateOf(one) !== "waiting") return [];
		const about = aboutOf(one, turn);
		return about.kind === "job" ? [about.does] : [];
	});
	return {
		n,
		at: clock(turn.at),
		asks: asks.length > 0 ? asks : undefined,
		words: turn.sent ? wordsOf(turn.sent) : { text: "", chips: [] },
		parts: once(parts),
		state: how ?? (waits.length > 0 ? "waiting" : "running"),
		action: now?.text,
		now,
		limits,
		past: turn.past !== undefined || undefined,
		since: end ? undefined : began,
		...(end && {
			ended: `${byAnswer ? ENDED_BY_ANSWER : how && how !== "done" ? ENDED[how].turn : "Done"} · ${clock(end.at)}`,
			byAnswer: byAnswer || undefined,
			because: becauseOf(turn, session),
			forced: end.forced_shutdown || undefined,
			reportedOnly: looked?.looked !== "all",
			folder: looked && {
				looked: looked.looked ?? "none",
				files: (looked.files ?? []).map(({ path, ref, new: isNew }) => ({
					path: asName(path),
					isGone: ref.endsWith("?v=absent"),
					isNew: isNew ?? undefined,
				})),
				more: looked.more_files ?? 0,
				isShared: looked.other_sessions === true,
			},
			unheard:
				isUnheard(
					turn,
					during.filter(({ at }) => at >= turn.at),
					requests,
				) || undefined,
			worked,
			waited,
		}),
		...(reached.length > 0 && { reached }),
		...(after.length > 0 && { after: once(after) }),
	};
}

/** Without a line that says what the line before it says: three approvals that ended at once are one thing to know. */
const once = (parts: readonly Part[]) =>
	parts.filter((part, i) => {
		const last = parts[i - 1];
		return !(
			part.kind === "note" &&
			last?.kind === "note" &&
			last.text === part.text
		);
	});

/** With what belongs to no turn where it was told. */
function inOrder(items: readonly Item[], apart: readonly Item[]) {
	const all = [...items];
	for (const one of apart) {
		const at = all.findIndex((item) => item.at > one.at);
		all.splice(at < 0 ? all.length : at, 0, one);
	}
	return all;
}

/** The agent's words, and what is known to be missing from them. */
function proseOf(
	{ id, text, end, missing }: ItemOf<"message">,
	turn: FollowedTurn,
): Part[] {
	const says = (what: string, text: string): Part => ({
		id: `${what}-${id}`,
		kind: "note",
		text,
	});
	return [
		...(missing ? [says("begins", `${NO_BEGINNING("this message")}.`)] : []),
		{ id, kind: "prose", text, live: !end && !turn.end },
		...(end?.left_out
			? [says("left-out", `${leftOut(end.left_out, "this message")}.`)]
			: []),
		...(end?.partial ? [says("breaks-off", BREAKS_OFF)] : []),
	];
}

function howEnded({ end }: FollowedTurn) {
	if (!end) return undefined;
	// Whatever the runtime says of a turn that the person stopped, they stopped it.
	if (end.stopped_by === "person") return "stopped";
	switch (end.status) {
		case "completed":
			return "done";
		case "failed":
			return "failed";
		default:
			return "interrupted";
	}
}

function becauseOf(turn: FollowedTurn, { requests, returned }: Followed) {
	switch (howEnded(turn)) {
		case "failed":
			return turn.end?.error ?? undefined;
		case "interrupted": {
			// Said only where something shows it: the end itself does not tell what broke off.
			const reasons = [
				...requests
					.filter(({ asked }) => asked.turn_id === turn.id)
					.map(({ over }) => over?.reason),
				...returned
					.filter((one) => one.turn === turn.id)
					.map(({ reason }) => reason),
			];
			if (reasons.includes("service-restarted")) return SERVICE_STOPPED;
			if (reasons.includes("session-closed")) return SESSION_CLOSED;
			return turn.end?.error ?? undefined;
		}
		default:
			return undefined;
	}
}

/** The limits that a turn has, or the session where it is about no turn. Nothing where they are not known: that is not "No limits". */
const limitsIn = (
	turn: FollowedTurn | undefined,
	{ applied }: Followed,
): LimitsId | undefined =>
	LIMITS.find(({ id }) => id === (turn?.runs.preset ?? applied.preset))?.id;

/** The record of an answer, or of the end of a request without one. None while it waits, or where an approval for the session answered. */
function answerOf(one: FollowedRequest, item: Item, whole: Whole): Part[] {
	const { session, refused, place } = whole;
	const { asked, answered, over, notices } = one;
	if (stateOf(one) === "waiting") return [];
	const id = `record-${asked.approval_id}`;
	const of = recordOf(one, session, place);
	const revoked = refused.has(asked.approval_id);
	// An answer that never left Studio let nothing run, whatever it was.
	if (!answered || over?.source === "void")
		return [
			{
				id,
				kind: "record",
				said: `${closedAs(one, of.about)} · ${clock(over?.at ?? item.at)}`,
				of,
				// Another window can have said yes to what Studio asked.
				became:
					over?.reason === "withdrawn" && isOwn(one) ? "closed" : "cancelled",
				note: revoked
					? ONLY_REVOKED
					: [stopFailed(notices), reasonDoubt(notices)]
							.filter(Boolean)
							.join(" ") || undefined,
				ranAnyway: letRun(one, session) || undefined,
			},
		];
	const answer = ANSWERS[answered.option];
	const lost = over !== undefined && !arrived(over);
	if (answered.source === "session-approval" && !lost) return [];
	const denied = answer === "deny" || answer === "stop";
	if (isInWords(one, whole))
		return [
			{
				id,
				kind: "record",
				said: `${ANSWERED_IN_WORDS} · ${clock(answered.at)}`,
				of,
				became: "allowed",
			},
		];
	const turn = session.turns.find(({ id }) => id === asked.turn_id);
	const own = saidIn(one, of.about);
	const says =
		answer &&
		(own === undefined
			? answeredAs(answer, of.about)
			: isName(own)
				? chosenAs(own)
				: ANSWERED_THIS);
	const why = answered.message ?? undefined;
	const came = notices.find(({ code }) =>
		["command-not-applied", "nothing-to-cancel", "stop-failed"].includes(code),
	);
	const reasonIs = reasonDoubt(notices);
	return [
		{
			id,
			kind: "record",
			said: `${
				answered.source === "session-approval"
					? BY_APPROVAL
					: says === ANSWERED.stop &&
							answer === "stop" &&
							turn?.end &&
							answered.at <= turn.end.at &&
							!["stopped", "done"].includes(howEnded(turn) ?? "")
						? DENIED_AND_STOPPED
						: (says ?? `You answered “${optionOf(one)}”`)
			} · ${clock(answered.at)}`,
			of,
			became: denied
				? "denied"
				: lost
					? "unknown"
					: !came
						? "allowed"
						: came.code === "command-not-applied"
							? "cancelled"
							: "closed",
			answer: own !== undefined && !isName(own) ? own : undefined,
			// A turn that it stops cannot take the reason along.
			...(answer === "stop"
				? { whyNotSent: why }
				: {
						why,
						whyAs:
							reasonIs === REASON_LOST ? undefined : inTheirName(notices, why),
					}),
			doubt:
				lost && !denied
					? maybeGiven(
							over.reason === "service-restarted" ? "service" : "unknown",
							of.about,
						)
					: reasonIs,
			note: revoked
				? denied
					? ALSO_REVOKED
					: REVOKED_BEFORE
				: notices.some(({ code }) => code === "approval-unrecorded")
					? UNRECORDED
					: (came?.message ?? undefined),
			ranAnyway: (lost && !denied && letRun(one, session)) || undefined,
			approval: place.approvals.find(
				({ from_approval }) => from_approval === asked.approval_id,
			)?.session_approval_id,
		},
	];
}
/** What the person chose or wrote: it says more than that there was an answer. */
function saidIn({ answered }: FollowedRequest, about?: About) {
	const takes = about?.kind === "question" ? about.takes : undefined;
	const all = (takes ?? []).flatMap((id) => {
		const one = answered?.answers?.[id];
		return typeof one === "string" && one.trim() ? [one.trim()] : [];
	});
	// The same words answer all that was asked at once.
	return [...new Set(all)].join("\n") || undefined;
}
/** What it asked about has a row that says what came of it. */
const letRun = (one: FollowedRequest, { turns, requests }: Followed) => {
	const turn = turns.find(({ id }) => id === one.asked.turn_id);
	const act = turn && actOf(one, turn);
	return !!turn && !!act && giverOf(act, requests, turn) === one;
};
/** What the runtime said there was lost: it can have been the start of a command. */
const LOST = ["line-too-long", "unparseable-output", "adapter-stream-ended"];
/**
 * Something may have changed a file, and nothing in the turn tells of it: a change of Studio's own; anything that was allowed, or whose
 * question the runtime took back, and of which nothing more was heard; what was lost of the runtime's output; or a text of changes that
 * names no file.
 */
const isUnheard = (
	turn: FollowedTurn,
	/** What was told while it ran and belongs to no turn. */
	during: readonly Item[],
	requests: readonly FollowedRequest[],
) =>
	(!!turn.diff?.trim() && !turn.items.some(({ kind }) => kind === "files")) ||
	[...turn.items, ...during].some(
		(item) => item.kind === "error" && LOST.includes(item.data.code ?? ""),
	) ||
	requests.some((one) => {
		const { answered, over } = one;
		// A rule of its own may have allowed what the runtime does not ask about any more.
		if (!allows(one) && over?.reason !== "withdrawn") return false;
		const about = aboutOf(one, turn);
		// An answer changes nothing, and an address is reached by a command that has a row.
		if (
			about.kind === "question" ||
			(about.kind === "command" && about.how === "connection")
		)
			return false;
		// More for every command is nothing where none ran.
		if (
			about.kind === "permissions" &&
			!turn.items.some(({ kind }) => kind === "command")
		)
			return false;
		// What was allowed has its own line in the summary where the agent may not have the answer, or no row could tell of it.
		if (
			allows(one) &&
			((over && !arrived(over)) ||
				(answered?.source !== "session-approval" &&
					(about.kind === "permissions" ||
						about.kind === "other" ||
						about.kind === "job" ||
						(about.kind === "command" && about.how === "input"))))
		)
			return false;
		const acts = [actOf(one, turn) ?? callsOf(one, turn)].flat();
		return (
			acts.length === 0 ||
			acts.some(
				(act) =>
					statusOf(act) !== "declined" &&
					!standsAlone(act, requests, turn) &&
					!giverOf(act, requests, turn),
			)
		);
	});
/**
 * The limits of its turn let a command write nothing. That is so only where the turn told them, and told where the command began: one
 * that has run since an earlier turn has what it was given there. A folder that was opened for writing is open until the session closes.
 */
const isHeld = (act: Act, turn: FollowedTurn, { turns, requests }: Followed) =>
	(turn.runs.preset === "ask" || turn.runs.preset === "read-only") &&
	act.kind === "command" &&
	act.start !== undefined &&
	!requests.some((one) => {
		// Nearly every request is about something else, and this is asked for every command of a session.
		if (
			one.asked.kind !== "file-change" ||
			(one.asked.detail as FileChangeDetail).grant_root == null ||
			!one.answered ||
			!allows(one)
		)
			return false;
		const its = turns.find(({ id }) => id === one.asked.turn_id);
		const about = aboutOf(one, its);
		return (
			about.kind === "files" &&
			about.folder !== undefined &&
			one.answered.at <= (turn.end?.at ?? one.answered.at) &&
			// What was opened before the session closed is not open after it, also once it has closed again.
			its?.past === turn.past
		);
	});
/** Whoever asked has the answer. */
const arrived = ({ reason }: NonNullable<FollowedRequest["over"]>) =>
	reason === "answered" || reason === "covered";

const optionOf = ({ asked, answered }: FollowedRequest) =>
	asked.options.find(({ id }) => id === answered?.option)?.label ??
	answered?.option;

function closedAs(one: FollowedRequest, about?: About) {
	switch (one.over?.reason) {
		case "stopped":
			// The turn waited for nothing else: whoever stopped it did so at the question.
			return about?.kind === "question"
				? answeredAs("stop", about)
				: ENDED.stopped.request;
		case "turn-ended":
			return ENDED.failed.request;
		case "service-restarted":
			return CUT_OFF;
		case "session-closed":
			return `Cancelled: ${SESSION_CLOSED.toLowerCase()}`;
		case "withdrawn":
			// Studio asked it, and not the agent.
			return isOwn(one)
				? "Closed: it no longer waits for an answer"
				: WITHDRAWN;
		default:
			return "Closed without your answer";
	}
}

/** The requests that could let this happen at all. What is typed into a command that runs, or what it starts, is asked for beside it. */
const startersOf = (
	act: Act,
	requests: readonly FollowedRequest[],
	turn: FollowedTurn,
) =>
	requests.filter((one) => {
		if (actOf(one, turn) !== act) return false;
		const about = aboutOf(one, turn);
		return act.kind === "command"
			? about.kind === "command" &&
					(about.how === "start" || about.how === "rerun")
			: about.kind === act.kind;
	});

/** The request that let it happen, or that it did not wait for: its row stands under that one's answer. */
const giverOf = (
	act: Act,
	requests: readonly FollowedRequest[],
	turn: FollowedTurn,
) =>
	startersOf(act, requests, turn)
		.filter((one) => {
			const { over } = one;
			const again = isRerun(one, turn);
			// The runtime took its question back: the service has it that such a command runs from then on. One that was declined did not,
			// unless it asked to run again after that: then it was that which was declined.
			if (over?.reason === "withdrawn" && act.kind === "command")
				return (
					statusOf(act) !== "declined" ||
					(!again && askedAgain(act, requests, turn))
				);
			if (allows(one)) {
				if (over && arrived(over)) return true;
				// It may not have arrived, or not yet: what came of it tells, and what a command did before it asked to run again does not.
				return again
					? statusOf(act) === "completed"
					: wentAnyway(act) || (ended(act) && statusOf(act) === "failed");
			}
			// A yes that nobody gave, or a no: the runtime went on all the same.
			return over !== undefined && !again && wentAnyway(act);
		})
		.at(-1);

/** The answer is a yes that left Studio. */
const allows = ({ answered, over }: FollowedRequest) =>
	answered !== undefined &&
	over?.source !== "void" &&
	["once", "session"].includes(ANSWERS[answered.option]);
/** It ran within the limits, which stopped it, and asked to run again. */
const isRerun = (one: FollowedRequest, turn: FollowedTurn) => {
	const about = aboutOf(one, turn);
	return about.kind === "command" && about.how === "rerun";
};
/** It ran before that: whatever is said of its end, it is no command that never ran. */
const askedAgain = (
	act: Act,
	requests: readonly FollowedRequest[],
	turn: FollowedTurn,
) => startersOf(act, requests, turn).some((one) => isRerun(one, turn));
const wentAnyway = (act: Act) =>
	act.kind === "command"
		? act.output !== "" ||
			act.end?.exit_code != null ||
			statusOf(act) === "completed"
		: ended(act) &&
			statusOf(act) !== "failed" &&
			statusOf(act) !== "declined" &&
			!(act.kind === "tool" && toolFailed(act));

/** Whether its row stands where it began: nobody was asked, or it had run before it asked to run again. Until its end is told such a one does not run. */
function standsAlone(
	act: Act,
	requests: readonly FollowedRequest[],
	turn: FollowedTurn,
) {
	const starters = startersOf(act, requests, turn);
	return (
		starters.length === 0 ||
		(giverOf(act, requests, turn) === undefined &&
			starters.every(
				(one) => isRerun(one, turn) && (ended(act) || turn.end !== undefined),
			))
	);
}

const statusOf = (of: Act) =>
	of.kind === "files" ? of.data.status : of.end?.status;
const ended = (of: Act) =>
	of.kind === "files"
		? of.data.status != null && of.data.status !== "in-progress"
		: // What the core wrote down of one that did not end is no end.
			of.end !== undefined && !of.end.partial;
const toolFailed = ({ end }: ItemOf<"tool">) =>
	end?.success === false || end?.error != null;

/** The person allowed the turn more than the session's limits before this began. Such a grant ends with its turn. */
const widened = (act: Act, requests: readonly FollowedRequest[]) =>
	requests.some(
		(one) =>
			one.asked.kind === "permissions" &&
			allows(one) &&
			one.answered !== undefined &&
			one.answered.at <= act.at,
	);

/**
 * It would pass for what the record above it speaks of: another tool or change that was allowed, or the same again of anything that was
 * asked about, as if a denial had not counted. A command that was allowed says itself that it had no limits.
 */
const passesForAsked = (
	act: Act,
	requests: readonly FollowedRequest[],
	turn: FollowedTurn,
) =>
	requests.some((one) => {
		if (!one.answered || one.at > act.at) return false;
		const about = aboutOf(one, turn);
		if (act.kind === "command")
			return about.kind === "command" && about.command === act.start?.command;
		if (act.kind === "tool")
			return (
				about.kind === "tool" &&
				(allows(one) || about.tool === (act.start ?? act.end)?.tool)
			);
		const paths = act.data.changes?.map(({ path }) => path) ?? [];
		return (
			about.kind === "files" &&
			(allows(one) || about.changes.some(({ path }) => paths.includes(path)))
		);
	});

function rowOf(
	item: Act,
	{
		turn,
		limits,
		place,
		requests,
		by,
		isHeld,
	}: {
		turn: FollowedTurn;
		limits: LimitsId | undefined;
		place: Place;
		requests: readonly FollowedRequest[];
		/** The request that let it happen (`giverOf`). */
		by?: FollowedRequest;
		/** The limits of the turn let it write nothing. */
		isHeld: boolean;
	},
): Row {
	// A yes that the runtime did not wait for is not what let it run.
	const answer =
		by && allows(by) && by.over?.reason !== "withdrawn" && by.answered;
	const wider = widened(item, requests);
	const reruns = startersOf(item, requests, turn).length > 0 && !by;
	// Asked about one of several calls that ran at once: nobody can tell about which.
	const unclear = requests.some((one) => {
		const calls = callsOf(one, turn);
		return calls.length > 1 && calls.includes(item);
	});
	const passes = !by && passesForAsked(item, requests, turn);
	const state = stateIn(item, turn, reruns, askedAgain(item, requests, turn));
	// One that began in an earlier turn has the limits of that one, and here nothing tells which.
	const under = item.kind === "command" && !item.start ? undefined : limits;
	const row = {
		id: item.id,
		state,
		unasked: (by && !answer) || undefined,
		how: answer
			? // An answer that was given has its record above. An approval that answers by itself leaves none.
				answer.source === "session-approval"
				? BY_APPROVAL
				: undefined
			: by
				? UNASKED
				: unclear
					? ASKED_AT_ONCE
					: state === "denied"
						? REFUSED
						: wider
							? WITHIN_WIDER
							: passes
								? NOT_ASKED
								: undefined,
		...(!by &&
			!unclear &&
			state !== "denied" &&
			!wider &&
			under && { preset: limitsOf(under).label }),
	};
	const began = (answer ? answer.at : by?.over?.at) ?? item.at;
	const notes = (...some: (string | false | undefined)[]) =>
		some.filter(Boolean).join(" · ") || undefined;
	switch (item.kind) {
		case "command": {
			const { end } = item;
			// Of one that did not wait for the answer nobody knows what held it.
			const without = by !== undefined || under === "full";
			const partly =
				!without &&
				requests.some((one) => {
					const about = aboutOf(one, turn);
					return (
						about.kind === "command" &&
						about.how === "sub-command" &&
						actOf(one, turn) === item &&
						allows(one)
					);
				});
			return {
				...row,
				text: item.start?.command ?? "A command",
				agentSigns: by && signsAt(by.asked.detail.agent_signs, "command"),
				mono: item.start?.command != null,
				time:
					end && ended(item) && state !== "denied"
						? took(end.duration_ms ?? between(began, end.at))
						: undefined,
				note: notes(
					state === "lost" && MAY_STILL_RUN,
					// 1 says no more than that it failed.
					!!end?.exit_code &&
						!(state === "failed" && end.exit_code === 1) &&
						`Exit code ${end.exit_code}`,
					reruns && state === "failed" && BLOCKED,
					answer && WITHOUT_LIMITS,
					((by && !answer) ||
						(!by && !under && state !== "denied" && !unclear && !wider)) &&
						LIMITS_UNKNOWN,
					partly && PART_WITHOUT,
					end?.left_out
						? leftOut(end.left_out, "its output")
						: item.missing && NO_BEGINNING("its output"),
				),
				ran: without || partly ? "without" : "within",
				mayWrite: state !== "denied" && (without || partly || wider || !isHeld),
				output: item.output || undefined,
			};
		}
		case "files": {
			const changes = item.data.changes ?? [];
			const files = state === "done" ? didOf(changes, place) : [];
			return {
				...row,
				doing: "Changing",
				text: filesOf(changes, place),
				mono: true,
				files: files.length > 0 ? files : undefined,
				// One that failed or broke off may have changed a part, and one without names has changed something.
				mayWrite: state !== "denied" && files.length === 0,
				output:
					changes
						.flatMap(({ diff }) => diff ?? [])
						.join("\n")
						.trimEnd() || undefined,
			};
		}
		case "tool": {
			const told = item.start ?? item.end;
			const type = told?.item_type;
			// The end of a search has what it searched for as its tool.
			const query =
				item.start?.query ||
				(type === "webSearch" && item.end?.tool !== type && item.end?.tool);
			const looks = type === "imageView" && told?.tool;
			return {
				...row,
				doing: query ? "Searching for" : looks ? "Looking at" : "Using",
				text: query
					? `${state === "running" ? "" : "Searched for "}“${query}”`
					: looks
						? `${state === "running" ? "" : "Looked at "}${nameOfChange({ path: looks }, short(place))}`
						: told?.server
							? `${told.server}: ${told.tool}`
							: (told?.tool ?? "A tool"),
				// What a tool does to files, only the tool knows. These do nothing to them.
				mayWrite:
					!query &&
					!["webSearch", "imageView", "sleep"].includes(type ?? "") &&
					state !== "denied",
				time:
					item.end && ended(item)
						? took(item.end.duration_ms ?? between(began, item.end.at))
						: undefined,
				note: notes(
					textOf(item.end?.error),
					!!item.end?.left_out && leftOut(item.end.left_out, "its result"),
				),
				output:
					textOf(item.end?.result) ||
					item.end?.output ||
					item.says ||
					undefined,
			};
		}
	}
}

/** What became of it. `ranBefore`: it ran and asked to run again. `noMore`: that is all there was, for nothing let it run again. */
function stateIn(
	item: Act,
	turn: FollowedTurn,
	noMore: boolean,
	ranBefore: boolean,
): Row["state"] {
	if (!ended(item)) {
		if (!turn.end) return "running";
		// A command goes on after its turn, unless something ended the turn that ends its commands too, or the session ended after it.
		return item.kind === "command" &&
			!item.lost &&
			!item.end &&
			!noMore &&
			["done", "failed"].includes(howEnded(turn) ?? "")
			? "left"
			: "lost";
	}
	switch (statusOf(item)) {
		case "failed":
			return "failed";
		case "declined":
			return ranBefore ? "failed" : "denied";
		case "stopped":
			return "stopped";
		default:
			return (item.kind === "command" && item.end?.exit_code) ||
				(item.kind === "tool" && toolFailed(item))
				? "failed"
				: "done";
	}
}

const didOf = (changes: readonly FileChange[], place: Place) =>
	changesOf(changes).map(({ path, kind, to }) => ({
		path: nameOfChange({ path: to ?? path }, short(place)),
		was: to && nameOfChange({ path }, short(place)),
		did: to
			? ("Moved" as const)
			: kind === "add"
				? ("Created" as const)
				: kind === "delete"
					? ("Deleted" as const)
					: ("Changed" as const),
	}));

/** Of a change whose files nobody named. */
const FILES = "Files";
const filesOf = (changes: readonly FileChange[], place: Place) =>
	changesOf(changes)
		.map((one) => nameOfChange(one, short(place)))
		.join("\n") || FILES;

/** What a tool gave back, as text: a text by itself, the texts of an MCP result, or else all of it. */
function textOf(value: unknown): string {
	if (value == null) return "";
	if (typeof value === "string") return value;
	const { content, message } = value as {
		content?: unknown;
		message?: unknown;
	};
	if (typeof message === "string") return message;
	if (Array.isArray(content)) {
		const texts = content.flatMap((one) =>
			typeof one?.text === "string" ? [one.text] : [],
		);
		if (texts.length > 0) return texts.join("\n");
	}
	return JSON.stringify(value, null, 2);
}

/** "Ran 2 commands; changed 1 file", and "Stopped 1 command after 12 s" where that is all there is. What went wrong is counted beside it. */
export function labelOf(rows: readonly Row[]) {
	const several = (n: number, one: string) =>
		`${n} ${one}${n === 1 ? "" : "s"}`;
	const commands = rows.filter(({ ran }) => ran !== undefined);
	const others = rows.filter(({ ran }) => ran === undefined);
	const files = others.filter(({ mono }) => mono);
	const tools = others.filter(({ mono }) => !mono);
	const count = (
		of: readonly Row[],
		n: (rows: readonly Row[]) => string,
		says: readonly [string, readonly Row["state"][], string?][],
	) => {
		const some = says.flatMap(([what, states, more = ""]) => {
			const those = of.filter(({ state }) => states.includes(state));
			return those.length > 0 ? [`${what} ${n(those)}${more}`] : [];
		});
		// What was only asked for is told where nothing else was done of its kind.
		const denied = of.filter(({ state }) => state === "denied");
		return some.length > 0 || denied.length === 0
			? some
			: [`asked for ${n(denied)}`];
	};
	const label = [
		...count(commands, (these) => several(these.length, "command"), [
			["running", ["running"]],
			["stopped", ["stopped"]],
			["left", ["left"], " running"],
			["lost track of", ["lost"]],
			["ran", ["done", "failed"]],
		]),
		// One change can be to many files, and two to the same one.
		...count(
			files,
			(these) => {
				const names = new Set(these.flatMap(({ text }) => text.split("\n")));
				return names.has(FILES) ? "files" : several(names.size, "file");
			},
			[
				["changing", ["running"]],
				["stopped changing", ["stopped"]],
				["may have changed", ["lost"]],
				["changed", ["done"]],
				["tried to change", ["failed"]],
			],
		),
		...count(tools, (these) => several(these.length, "tool"), [
			["using", ["running"]],
			["stopped", ["stopped"]],
			["lost track of", ["lost"]],
			["used", ["done", "failed"]],
		]),
	].join("; ");
	return `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
}

function groupOf(rows: Row[]): Part {
	const time = rows.length === 1 ? rows[0].time : undefined;
	const after = rows[0].state === "stopped" && time;
	return {
		id: `group-${rows[0].id}`,
		kind: "group",
		label: `${labelOf(rows)}${after ? ` after ${time}` : ""}`,
		time: after ? undefined : time,
		rows,
	};
}

/** What stands between the parts of a turn that nobody did in it. */
function noteOf(
	item: Item,
	turn: FollowedTurn,
	{ session, place }: Whole,
): Part[] {
	const note = (text: string): Part[] => [{ id: item.id, kind: "note", text }];
	if (item.kind === "error") {
		const { code, message } = item.data;
		if (code === "process-ended")
			// The turn that it ended says so itself, and the message that came after it has started it again.
			return item.at < turn.at ||
				(turn.end?.status === "failed" && between(turn.end.at, item.at) < 1000)
				? []
				: note(`${RUNTIME_STOPPED}. Your next message starts it again.`);
		if (!message || message === turn.end?.error) return [];
		// An error with a code is Studio's own, and any other the runtime's.
		return note(code ? message : `The runtime says: ${message}`);
	}
	if (item.kind !== "notice") return [];
	const { code, message, session_approval_id, approval_id, status } = item.data;
	const limits = limitsIn(turn, session);
	switch (code) {
		case "approval-suspended":
			return note(
				approvalsEnded(
					limits ? limitsOf(limits).label : "limits that Studio does not know",
				).line,
			);
		case "approval-revoked": {
			// One that a refusal ended is told at that answer.
			if (approval_id) return [];
			const given = place.approvals.find(
				(one) => one.session_approval_id === session_approval_id,
			);
			const from = session.requests.find(
				({ asked }) => asked.approval_id === given?.from_approval,
			);
			return from
				? [
						{
							id: item.id,
							kind: "record",
							said: "You revoked your approval of",
							saidAfter: `· ${clock(item.at)}`,
							of: recordOf(from, session, place),
							became: "revoked",
						},
					]
				: note(`You revoked an approval for the session · ${clock(item.at)}`);
		}
		// It is for the settings.
		case "runtime-config":
			return [];
		// That it starts is no news: that it did not is.
		case "mcpServer/startupStatus/updated":
			return message && status !== "starting" && status !== "ready"
				? note(message)
				: [];
		case "thread-started-again":
			return item.data.nothing_lost
				? []
				: note("The agent has nothing of what was said here before.");
		case "warning":
		case "configWarning":
		case "deprecationNotice":
		case "guardianWarning":
			return message ? note(`The runtime says: ${message}`) : [];
		default:
			return message ? note(message) : [];
	}
}

/** How long a turn worked and how long it waited for the person, in seconds. Two requests that waited at once waited once. */
function timesOf(
	{ at, end }: FollowedTurn,
	requests: readonly FollowedRequest[],
) {
	if (!end) return {};
	let waited = 0;
	let until = 0;
	for (const one of requests) {
		if (one.answered?.source === "session-approval" || isOwn(one)) continue;
		const from = Math.max(Date.parse(one.at), until);
		const to = Math.min(
			Date.parse((one.answered ?? one.over ?? end).at),
			Date.parse(end.at),
		);
		if (to > from) waited += to - from;
		until = Math.max(until, to);
	}
	const whole = Math.round(between(at, end.at) / 1000);
	const waitedFor = Math.min(whole, Math.round(waited / 1000));
	return { worked: whole - waitedFor, waited: waitedFor };
}

const between = (from: string, to: string) =>
	Math.max(0, Date.parse(to) - Date.parse(from));

/** "0.6 s", "12 s", "1 min 4 s". */
export function took(ms: number) {
	if (ms < 9950) return `${(ms / 1000).toFixed(1).replace(/\.0$/, "")} s`;
	const seconds = Math.round(ms / 1000);
	return seconds < 60
		? `${seconds} s`
		: `${Math.floor(seconds / 60)} min${seconds % 60 ? ` ${seconds % 60} s` : ""}`;
}

/** "07:12", where the person is. */
export const clock = (at: string) => written("time", at);

/** A path from the project's folder on, where it lies in it. */
const short = ({ folder }: Place) => shortIn(folder);
