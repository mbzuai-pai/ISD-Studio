// The turns and requests that the panel draws, from a session as its events tell it (`follow.ts`). It is worked out anew from that
// alone, so it is the same whenever the window was opened. What no event tells is left out or said to be unknown, never filled in.
import type { FileChange, SessionApproval } from "@/agent-bridge/types";
import {
	approvalsEnded,
	type LimitsId,
	type RequestAnswer,
} from "@/design-system/components";
import {
	type About,
	type Act,
	aboutOf,
	actOf,
	changesOf,
	reasonOf,
	signsAt,
	subjectOf,
} from "./about";
import { shortIn } from "./card";
import {
	type Followed,
	type FollowedRequest,
	type FollowedTurn,
	type Item,
	stateOf,
} from "./follow";
import type { Part, Request, Row, Turn } from "./session";
import {
	ALSO_REVOKED,
	ANSWERED,
	answeredAs,
	BY_APPROVAL,
	CUT_OFF,
	ENDED,
	LIMITS,
	limitsOf,
	maybeGiven,
	NOT_GIVEN,
	RUNTIME_STOPPED,
	SERVICE_STOPPED,
	UNRECORDED,
	WITHDRAWN,
	WITHOUT_LIMITS,
} from "./words";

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

export function turnsOf(session: Followed, place: Place): Turn[] {
	const refused = new Set(
		Object.values(session.ended).flatMap(
			({ approval_id }) => approval_id ?? [],
		),
	);
	return session.turns.map((turn, i) => {
		const until = session.turns[i + 1]?.at;
		const apart = session.apart.filter(
			({ at }) => at >= turn.at && (!until || at < until),
		);
		return turnOf(turn, i + 1, session.requests, apart, refused, place);
	});
}

export function waitingOf(session: Followed, place: Place): Waiting[] {
	return session.requests.flatMap((one, i): Waiting[] => {
		if (stateOf(one) !== "waiting") return [];
		const turn = session.turns.find(({ id }) => id === one.asked.turn_id);
		// The end of a turn can be told before the end of what it asked: nobody can answer that any more.
		if (turn?.end) return [];
		const about = aboutOf(one, turn);
		const before = session.requests.slice(0, i);
		const said = (other: FollowedRequest) =>
			subjectOf(aboutOf(other, turn), other.asked.title, short(place));
		const subject = said(one);
		const denied = before
			.filter((other) => said(other) === subject && other.over)
			.at(-1);
		const last = before.at(-1);
		return [
			{
				...recordOf(one, turn, place),
				id: one.asked.approval_id,
				reason: reasonOf(one.asked) ?? "",
				answers: one.asked.options.flatMap(({ id }) => ANSWERS[id] ?? []),
				...(last?.over?.source === "person" &&
					last.asked.turn_id === one.asked.turn_id && {
						after:
							said(last) === subject ? ("again" as const) : ("next" as const),
					}),
				earlier: one.notices.some(({ code }) => code === "approval-not-given")
					? NOT_GIVEN
					: denied && denialOf(denied),
			},
		];
	});
}

const denialOf = ({ answered, over }: FollowedRequest) =>
	answered && over && ["deny", "stop"].includes(ANSWERS[answered.option])
		? `You denied this at ${clock(answered.at)}${answered.message ? `: ${answered.message}` : ""}`
		: undefined;

/**
 * How many of the signs of a hidden part in what its card shows the agent wrote itself. It is not known of what was looked up
 * elsewhere, as the difference of a change is.
 */
function signsOf({ asked: { kind, detail } }: FollowedRequest) {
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
			return within("tool") + within("server") + within("arguments");
		case "mcp-elicitation":
			return within("tool") + within("server") + within("meta", "tool_params");
		default:
			return undefined;
	}
}

/** What the record of a request says that it was about. */
function recordOf(
	one: FollowedRequest,
	turn: FollowedTurn | undefined,
	place: Place,
) {
	const { asked } = one;
	const about = aboutOf(one, turn);
	return {
		about,
		says: asked.title,
		command: subjectOf(about, asked.title, short(place)),
		own: signsOf(one),
		reason: reasonOf(asked),
		under: limitsIn(turn),
	};
}

function turnOf(
	turn: FollowedTurn,
	n: number,
	all: readonly FollowedRequest[],
	apart: readonly Item[],
	refused: ReadonlySet<string>,
	place: Place,
): Turn {
	const { end } = turn;
	const requests = all.filter(({ asked }) => asked.turn_id === turn.id);
	const waits = requests.filter((one) => stateOf(one) === "waiting");
	const how = howEnded(turn);
	const during = apart.filter(({ at }) => !end || at < end.at);
	const parts: Part[] = [];
	let rows: Row[] = [];
	const add = (...more: Part[]) => {
		if (rows.length > 0) parts.push(groupOf(rows));
		rows = [];
		parts.push(...more);
	};
	const askedOf = (act: Act) =>
		requests.filter((one) => actOf(one, turn) === act);

	for (const item of inOrder(turn.items, during))
		switch (item.kind) {
			case "message":
				if (item.text.trim())
					add({ id: item.id, kind: "prose", text: item.text });
				break;
			case "command":
			case "tool":
			case "files":
				// What was asked about stands where the answer to it does.
				if (askedOf(item).length === 0) rows.push(rowOf(item, turn, place));
				break;
			case "request": {
				const one = requests.find(({ asked }) => asked.approval_id === item.id);
				if (!one || stateOf(one) === "waiting") break;
				const record = answerOf(one, turn, refused, place);
				if (record) add(record);
				const of = actOf(one, turn);
				if (of && askedOf(of).at(-1) === one && went(of, one))
					rows.push(rowOf(of, turn, place, one));
				break;
			}
			case "notice":
			case "error": {
				const said = noteOf(item, turn, session(all, place));
				if (said) add(said);
				break;
			}
		}
	// What runs now is in the live line, and in a group once it is over.
	const now =
		!end && waits.length === 0
			? rows.filter(({ state }) => state === "running").at(-1)
			: undefined;
	rows = rows.filter((row) => row !== now);
	add();

	const { worked, waited } = timesOf(turn, requests);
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
		.flatMap((item) => noteOf(item, turn, session(all, place)) ?? []);
	return {
		n,
		at: clock(turn.at),
		words: { text: turn.sent?.text ?? "", chips: [] },
		parts,
		state: how ?? (waits.length > 0 ? "waiting" : "running"),
		action: now?.text,
		now,
		limits: limitsIn(turn),
		since: end ? undefined : began,
		...(end && {
			ended: `${how && how !== "done" ? ENDED[how].turn : "Done"} · ${clock(end.at)}`,
			because: becauseOf(turn, requests),
			forced: end.forced_shutdown || undefined,
			reportedOnly: true,
			worked,
			waited,
		}),
		...(after.length > 0 && { after }),
	};
}

/** What the notes need of the whole session. */
const session = (requests: readonly FollowedRequest[], place: Place) => ({
	requests,
	place,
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

function becauseOf(turn: FollowedTurn, requests: readonly FollowedRequest[]) {
	switch (howEnded(turn)) {
		case "failed":
			return turn.end?.error ?? undefined;
		case "interrupted":
			// Said only where something shows it: the end itself does not tell what broke off.
			if (requests.some(({ over }) => over?.reason === "service-restarted"))
				return SERVICE_STOPPED;
			return turn.items.some(
				(item) =>
					item.kind === "notice" &&
					["process-ended", "adapter-stream-ended"].includes(item.data.code),
			)
				? RUNTIME_STOPPED
				: (turn.end?.error ?? undefined);
		default:
			return undefined;
	}
}

/** The limits that a turn has. Where they are not known it is not said that there are any. */
const limitsIn = (turn: FollowedTurn | undefined): LimitsId =>
	LIMITS.find(({ id }) => id === turn?.runs.preset)?.id ?? "full";

/** The record of an answer, or of the end of a request without one. None where an approval for the session answered it. */
function answerOf(
	one: FollowedRequest,
	turn: FollowedTurn,
	refused: ReadonlySet<string>,
	place: Place,
): Part | undefined {
	const { asked, answered, over, notices } = one;
	const answer = answered && ANSWERS[answered.option];
	const lost = over && answered && over.reason !== "answered";
	if (answered?.source === "session-approval" && !lost) return undefined;
	const denied = answer === "deny" || answer === "stop";
	const id = `record-${asked.approval_id}`;
	const of = recordOf(one, turn, place);
	if (!answered)
		return {
			id,
			kind: "record",
			said: `${closedAs(one)} · ${clock(over?.at ?? turn.at)}`,
			of,
			became: "cancelled",
		};
	return {
		id,
		kind: "record",
		said: `${
			answered.source === "session-approval"
				? BY_APPROVAL
				: answer
					? answeredAs(answer, of.about.kind)
					: `You answered “${optionOf(one)}”`
		} · ${clock(answered.at)}`,
		of,
		became: denied ? "denied" : lost ? "unknown" : "allowed",
		why: answered.message ?? undefined,
		doubt:
			lost && !denied
				? maybeGiven(
						over.reason === "service-restarted" ? "service" : "unknown",
						of.about.kind,
					)
				: undefined,
		note: refused.has(asked.approval_id)
			? ALSO_REVOKED
			: notices.some(({ code }) => code === "approval-unrecorded")
				? UNRECORDED
				: undefined,
		approval: place.approvals.find(
			({ from_approval }) => from_approval === asked.approval_id,
		)?.session_approval_id,
	};
}

const optionOf = ({ asked, answered }: FollowedRequest) =>
	asked.options.find(({ id }) => id === answered?.option)?.label ??
	answered?.option;

function closedAs({ over }: FollowedRequest) {
	switch (over?.reason) {
		case "stopped":
			return ENDED.stopped.request;
		case "turn-ended":
			return ENDED.failed.request;
		case "service-restarted":
			return CUT_OFF;
		case "session-closed":
			return "Cancelled: the session was closed";
		case "withdrawn":
			return WITHDRAWN;
		default:
			return "Closed without your answer";
	}
}

/** Whether something came of what was asked: its row stands under the answer then. */
function went(of: Act, { answered, over }: FollowedRequest) {
	if (answered && ["once", "session"].includes(ANSWERS[answered.option]))
		return !over || over.reason === "answered" || ended(of);
	return ended(of) && !["declined", "stopped"].includes(statusOf(of) ?? "");
}
const statusOf = (of: Act) =>
	of.kind === "files" ? of.data.status : of.end?.status;
const ended = (of: Act) =>
	of.kind === "files"
		? of.data.status != null && of.data.status !== "in-progress"
		: of.end !== undefined;

function rowOf(
	item: Act,
	turn: FollowedTurn,
	place: Place,
	asked?: FollowedRequest,
): Row {
	const answer = asked?.answered && ANSWERS[asked.answered.option];
	const allowed = answer === "once" || answer === "session";
	const how = !allowed
		? undefined
		: asked?.answered?.source === "session-approval"
			? BY_APPROVAL
			: ANSWERED[answer];
	const limits = limitsIn(turn);
	const state = stateIn(item, turn);
	const open = !ended(item) && turn.end !== undefined;
	const began = asked?.answered?.at ?? item.at;
	const row = {
		id: item.id,
		state,
		how,
		...(!asked && { preset: limitsOf(limits).label }),
	};
	switch (item.kind) {
		case "command": {
			const { end } = item;
			const without = allowed || limits === "full";
			return {
				...row,
				text: item.start?.command ?? "A command",
				agentSigns: asked && signsAt(asked.asked.detail.agent_signs, "command"),
				mono: item.start?.command != null,
				time: end && took(end.duration_ms ?? between(began, end.at)),
				note:
					[
						end?.exit_code && `Exit code ${end.exit_code}`,
						open && "How it ended is not known",
						allowed && WITHOUT_LIMITS,
					]
						.filter(Boolean)
						.join(" · ") || undefined,
				ran: without ? "without" : "within",
				mayWrite: without || limits === "project",
				output: item.output || undefined,
			};
		}
		case "files":
			return {
				...row,
				text: filesOf(item.data.changes ?? [], place),
				mono: true,
				files:
					state === "done" ? didOf(item.data.changes ?? [], place) : undefined,
				output:
					item.data.changes
						?.flatMap(({ diff }) => diff ?? [])
						.join("\n")
						.trimEnd() || undefined,
			};
		case "tool": {
			const told = item.start ?? item.end;
			const query = item.start?.query;
			return {
				...row,
				text: query
					? `Searched for “${query}”`
					: told?.server
						? `${told.server}: ${told.tool}`
						: (told?.tool ?? "A tool"),
				// What a tool does to files, only the tool knows. A search does nothing to them.
				mayWrite: !query,
				time:
					item.end && took(item.end.duration_ms ?? between(began, item.end.at)),
				note:
					textOf(item.end?.error) ||
					(open && "How it ended is not known") ||
					undefined,
				output:
					textOf(item.end?.result) ||
					item.end?.output ||
					item.says ||
					undefined,
			};
		}
	}
}

function stateIn(item: Act, turn: FollowedTurn): Row["state"] {
	if (!ended(item)) return turn.end ? "stopped" : "running";
	switch (statusOf(item)) {
		case "failed":
			return "failed";
		case "declined":
			return "denied";
		case "stopped":
			return "stopped";
		default:
			return (item.kind === "command" && item.end?.exit_code) ||
				(item.kind === "tool" &&
					(item.end?.success === false || item.end?.error != null))
				? "failed"
				: "done";
	}
}

const didOf = (changes: readonly FileChange[], place: Place) =>
	changesOf(changes).map(({ path, kind, to }) => ({
		path: short(place)(to ?? path),
		did: to
			? ("Moved" as const)
			: kind === "add"
				? ("Created" as const)
				: kind === "delete"
					? ("Deleted" as const)
					: ("Changed" as const),
	}));

const filesOf = (changes: readonly FileChange[], place: Place) =>
	changesOf(changes)
		.map(({ path, to }) =>
			to ? `${short(place)(path)} → ${short(place)(to)}` : short(place)(path),
		)
		.join("\n") || "Files";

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

/** "Ran 2 commands; changed 1 file", and "Stopped 1 command after 12 s" where that is all there is. */
function groupOf(rows: Row[]): Part {
	const kinds = [
		{
			of: (row: Row) => row.ran !== undefined,
			one: "command",
			did: "ran",
			does: "running",
		},
		{
			of: (row: Row) => row.ran === undefined && !!row.mono,
			one: "file change",
			did: "made",
			does: "making",
		},
		{
			of: (row: Row) => row.ran === undefined && !row.mono,
			one: "tool",
			did: "used",
			does: "using",
		},
	];
	const all = kinds.flatMap(({ of, one, did, does }) => {
		const mine = rows.filter(of);
		const count = (some: Row[], what: string) =>
			some.length === 0
				? []
				: [`${what} ${some.length} ${one}${some.length === 1 ? "" : "s"}`];
		return [
			...count(
				mine.filter(({ state }) => state === "running"),
				does,
			),
			...count(
				mine.filter(({ state }) => state === "stopped"),
				"stopped",
			),
			...count(
				mine.filter(({ state }) => state !== "running" && state !== "stopped"),
				did,
			),
		];
	});
	const label = all.join("; ");
	const time = rows.length === 1 ? rows[0].time : undefined;
	const after = rows[0].state === "stopped" && time;
	return {
		id: `group-${rows[0].id}`,
		kind: "group",
		label: `${label.charAt(0).toUpperCase()}${label.slice(1)}${after ? ` after ${time}` : ""}`,
		time: after ? undefined : time,
		rows,
	};
}

/** What stands between the parts of a turn that nobody did in it. */
function noteOf(
	item: Item,
	turn: FollowedTurn,
	{ requests, place }: ReturnType<typeof session>,
): Part | undefined {
	if (item.kind === "error")
		return item.data.message && item.data.message !== turn.end?.error
			? {
					id: item.id,
					kind: "note",
					text: `The runtime says: ${item.data.message}`,
				}
			: undefined;
	if (item.kind !== "notice") return undefined;
	const { code, message, session_approval_id, approval_id } = item.data;
	switch (code) {
		case "approval-suspended":
			return {
				id: item.id,
				kind: "note",
				text: approvalsEnded(limitsOf(limitsIn(turn)).label).line,
			};
		case "approval-revoked": {
			// One that a refusal ended is told at that answer.
			if (approval_id) return undefined;
			const given = place.approvals.find(
				(one) => one.session_approval_id === session_approval_id,
			);
			const from = requests.find(
				({ asked }) => asked.approval_id === given?.from_approval,
			);
			return from
				? {
						id: item.id,
						kind: "record",
						said: "You took back your approval of",
						saidAfter: `· ${clock(item.at)}`,
						of: recordOf(from, turn, place),
						became: "revoked",
					}
				: {
						id: item.id,
						kind: "note",
						text: `You took back an approval for the session · ${clock(item.at)}`,
					};
		}
		// These say why something else is as it is, which says it itself, or are for the settings.
		case "runtime-config":
		case "process-ended":
		case "adapter-stream-ended":
			return undefined;
		default:
			return message ? { id: item.id, kind: "note", text: message } : undefined;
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
		if (one.answered?.source === "session-approval") continue;
		const from = Math.max(Date.parse(one.at), until);
		const to = Date.parse((one.answered ?? one.over ?? end).at);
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
export const clock = (at: string) =>
	new Date(at).toLocaleTimeString("en-GB", {
		hour: "2-digit",
		minute: "2-digit",
	});

/** A path from the project's folder on, where it lies in it. */
const short = ({ folder }: Place) => shortIn(folder);
