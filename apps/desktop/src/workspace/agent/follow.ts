// A session as its events tell it: one state, and one step for each event. Nothing here says how it looks.
//
// The service gives an event a number and sends every one after the number it is asked for. So the state after an event says the same
// however the stream was cut: a number that was seen already changes nothing, and what arrives in pieces is replaced by the whole
// when it ends. Only the order of two things that came in pieces at once can be another one (`withItem`). On `reset` the window
// starts again from `NOTHING`.
import { isKnownEvent } from "@/agent-bridge/events";
import type {
	ApprovalAnsweredData,
	ApprovalRequest,
	ApprovalResolvedData,
	BridgeEvent,
	CommandEndedData,
	CommandStartedData,
	ErrorData,
	FileChangedData,
	InputHeldData,
	InputSentData,
	InputWithdrawnData,
	MessageCompletedData,
	NoticeData,
	PlanUpdatedData,
	ReasoningCompletedData,
	SessionConfiguredData,
	SessionStateData,
	ToolEndedData,
	ToolStartedData,
	TurnEndedData,
	TurnStartedData,
	UsageData,
} from "@/agent-bridge/types";

/** With the time at which the service told it. */
type At<Data> = Data & { at: string };
type Thing<Kind extends string> = {
	kind: Kind;
	id: string;
	/** When it began, or when it was told where it came whole. */
	at: string;
};
/** Something that comes in pieces: earlier ones are gone, and the whole comes when it ends. */
type InPieces = { missing?: true };

/** What a turn is made of, in the order in which it came. */
export type Item =
	| (Thing<"message"> & InPieces & { text: string; end?: MessageCompletedData })
	| (Thing<"reasoning"> &
			InPieces & {
				summary: readonly string[];
				content: readonly string[];
				end?: ReasoningCompletedData;
			})
	| (Thing<"command"> &
			InPieces & {
				/** Left out where its start was never told. */
				start?: CommandStartedData;
				output: string;
				/** What was typed into it. */
				typed: string;
				/** The session broke off or was closed under it: nothing will tell its end. */
				lost?: true;
				end?: At<CommandEndedData>;
			})
	| (Thing<"tool"> & {
			start?: ToolStartedData;
			/** What it said last while it ran. */
			says?: string;
			end?: At<ToolEndedData>;
	  })
	| (Thing<"files"> & { data: FileChangedData })
	/** A message of the person's that went into the turn while it ran. */
	| (Thing<"sent"> & { data: InputSentData })
	/** Where a request was made: `id` is the request's. */
	| Thing<"request">
	| (Thing<"notice"> & { data: NoticeData })
	| (Thing<"error"> & { data: ErrorData });
export type ItemOf<Kind extends Item["kind"]> = Extract<Item, { kind: Kind }>;

export type FollowedTurn = {
	id: string;
	at: string;
	/** What it runs with. */
	runs: TurnStartedData;
	/** The message that began it. */
	sent?: InputSentData;
	items: readonly Item[];
	/** Its plan as it stands now. */
	plan?: PlanUpdatedData;
	/** All that it changed so far, as one text. */
	diff?: string;
	end?: At<TurnEndedData>;
	/** When the session was closed or broke off after it: with its runtime went what was opened in it until then. */
	past?: string;
};

export type FollowedRequest = {
	asked: ApprovalRequest;
	at: string;
	/** What the person or an earlier answer said to it: whoever asked may not have it yet. */
	answered?: At<ApprovalAnsweredData>;
	/** An answer that did not reach whoever asked, so that it waits again: whose that was. */
	notGiven?: ApprovalAnsweredData["source"];
	/** It is over. */
	over?: At<ApprovalResolvedData>;
	/** What was told of it beside: an answer that could not be given, or not be recorded. */
	notices: readonly NoticeData[];
};

/** What the person can choose for a session. */
export type Chosen = Omit<SessionConfiguredData, "status">;

export type Followed = {
	/** The number of the last event that counted: the stream goes on after it. */
	seq: number;
	state?: SessionStateData["state"];
	turns: readonly FollowedTurn[];
	/** What belongs to no turn. */
	apart: readonly Item[];
	/** The items whose first pieces were gone when this window was opened: that is told before anything else of them. */
	cut: readonly string[];
	requests: readonly FollowedRequest[];
	/** Messages that wait for a turn to end. */
	held: readonly At<InputHeldData>[];
	/** Messages that came back, or may have. `turn` is the last one that there was then. */
	returned: readonly (At<InputWithdrawnData> & { turn: string | null })[];
	/** What was chosen and is in force. */
	applied: Chosen;
	/** What was chosen and holds from the next turn on. */
	chosen: Chosen;
	/** The last event that said something of either. */
	configuredAt: number;
	/** Approvals for the session that ended, by their IDs. */
	ended: Readonly<Record<string, At<NoticeData>>>;
	/** The last event that can have changed those approvals: the window asks for their list again after it. */
	approvalsAt: number;
	usage: UsageData;
};

export const NOTHING: Followed = {
	seq: 0,
	turns: [],
	apart: [],
	cut: [],
	requests: [],
	held: [],
	returned: [],
	applied: {},
	chosen: {},
	configuredAt: 0,
	ended: {},
	approvalsAt: 0,
	usage: {},
};

/** The session after one more event. An event that this window does not know, or has had, changes nothing but the number. */
export function follow(was: Followed, event: BridgeEvent): Followed {
	if (event.seq <= was.seq) return was;
	const now = { ...was, seq: event.seq };
	return isKnownEvent(event) ? step(now, event) : now;
}

/** Where a request stands. `sending`: it has its answer, and whoever asked has not taken it yet. */
export const stateOf = ({ answered, over }: FollowedRequest) =>
	over ? "ended" : answered ? "sending" : "waiting";

function step(now: Followed, event: BridgeEvent): Followed {
	const { at } = event;
	const id = event.item_id ?? `event-${event.seq}`;
	const here = (change: (items: readonly Item[]) => readonly Item[]) =>
		withItems(now, event, change);
	const cut = now.cut.includes(id) && { missing: true as const };
	switch (event.kind) {
		case "session.state":
			if (event.data.state === "closed") return closed(now, at);
			return {
				...now,
				state: event.data.state,
				turns:
					event.data.state === "failed"
						? now.turns.map((turn) => broken(turn, at))
						: now.turns,
			};
		case "session.configured":
			return configured(now, event.data);
		case "usage":
			return { ...now, usage: { ...now.usage, ...told(event.data) } };

		case "turn.started":
			return withTurn(now, event, (turn) => ({ ...turn, runs: event.data }));
		case "turn.ended":
			return withTurn(now, event, (turn) => ({
				...turn,
				end: { ...event.data, at },
			}));
		case "plan.updated":
			return withTurn(now, event, (turn) => ({ ...turn, plan: event.data }));

		case "input.held":
			// With what was added to it, the message comes again as a whole.
			return {
				...now,
				held: put(now.held, { ...event.data, at }, sameMessage(event.data)),
			};
		case "input.withdrawn":
			return {
				...now,
				held: now.held.filter((one) => !sameMessage(event.data)(one)),
				returned: [
					...now.returned,
					{
						...event.data,
						at,
						turn: event.turn_id ?? now.turns.at(-1)?.id ?? null,
					},
				],
			};
		case "input.sent": {
			const { data } = event;
			const free = {
				...now,
				held: now.held.filter((one) => !sameMessage(data)(one)),
			};
			return withTurn(free, event, (turn) =>
				data.how === "steer" || turn.sent
					? {
							...turn,
							items: [
								...turn.items,
								{ kind: "sent", id: data.message_id, at, data },
							],
						}
					: { ...turn, sent: data },
			);
		}

		case "message.delta":
			return here((items) =>
				withItem(items, "message", id, (was) =>
					was?.end
						? was
						: {
								...(was ?? { kind: "message", id, at, ...cut }),
								text: (was?.text ?? "") + event.data.text,
							},
				),
			);
		case "message.completed":
			return here((items) =>
				withItem(items, "message", id, () => ({
					kind: "message",
					id,
					at,
					text: event.data.text,
					end: event.data,
				})),
			);
		case "reasoning.delta": {
			const { text, part, index } = event.data;
			const which = part === "content" ? "content" : "summary";
			return here((items) =>
				withItem(items, "reasoning", id, (was) =>
					was?.end
						? was
						: {
								kind: "reasoning",
								id,
								at,
								summary: [],
								content: [],
								...cut,
								...was,
								[which]: longer(was?.[which] ?? [], index ?? 0, text),
							},
				),
			);
		}
		case "reasoning.completed":
			return here((items) =>
				withItem(items, "reasoning", id, () => ({
					kind: "reasoning",
					id,
					at,
					summary: event.data.summary ?? [],
					content: event.data.content ?? [],
					end: event.data,
				})),
			);

		case "command.started":
			return here((items) =>
				withItem(items, "command", id, (was) => ({
					...(was ?? { kind: "command", id, at, output: "", typed: "" }),
					start: event.data,
				})),
			);
		case "command.output": {
			const { text, terminal } = event.data;
			return here((items) =>
				withItem(items, "command", id, (was) => {
					const one = was ?? {
						kind: "command",
						id,
						at,
						output: "",
						typed: "",
						...cut,
					};
					if (one.end) return one;
					return terminal
						? { ...one, typed: one.typed + text }
						: { ...one, output: one.output + text };
				}),
			);
		}
		case "command.ended":
			return here((items) =>
				withItem(items, "command", id, (was) => ({
					kind: "command",
					id,
					at: was?.at ?? at,
					start: was?.start,
					output: event.data.output ?? "",
					typed: "",
					end: { ...event.data, at },
				})),
			);

		case "tool.started":
			return here((items) =>
				withItem(items, "tool", id, (was) => ({
					...(was ?? { kind: "tool", id, at }),
					start: event.data,
				})),
			);
		case "tool.updated":
			return here((items) =>
				// The runtime tells the progress of a file change by this too: that is no tool of its own.
				items.some((item) => item.id === id && item.kind !== "tool")
					? items
					: withItem(items, "tool", id, (was) =>
							was?.end
								? was
								: {
										...(was ?? { kind: "tool", id, at }),
										says: event.data.text ?? was?.says,
									},
						),
			);
		case "tool.ended":
			return here((items) =>
				withItem(items, "tool", id, (was) => ({
					kind: "tool",
					id,
					at: was?.at ?? at,
					start: was?.start,
					end: { ...event.data, at },
				})),
			);

		case "file.changed": {
			const { data } = event;
			// The whole turn's changes as one text are of the turn, and of no item.
			if (event.item_id === null && data.diff != null && !data.changes)
				return withTurn(now, event, (turn) => ({
					...turn,
					diff: data.diff ?? undefined,
				}));
			return here((items) =>
				withItem(items, "files", id, (was) => ({
					...(was ?? { kind: "files", id, at }),
					data: { ...was?.data, ...told(data) },
				})),
			);
		}

		case "approval.requested": {
			const asked = event.data;
			const request = { asked, at, notices: [] };
			return withItems(
				{ ...now, requests: [...now.requests, request] },
				event,
				(items) => [...items, { kind: "request", id: asked.approval_id, at }],
			);
		}
		case "approval.answered":
			return {
				...withRequest(now, event.data.approval_id, (request) => ({
					...request,
					answered: { ...event.data, at },
					notGiven: undefined,
				})),
				approvalsAt: event.seq,
			};
		case "approval.resolved":
			return {
				...withRequest(now, event.data.approval_id, (request) => ({
					...request,
					over: { ...event.data, at },
				})),
				approvalsAt: event.seq,
			};

		case "notice":
			return noticed(now, event, event.data);
		case "error":
			return here((items) => [
				...items,
				{ kind: "error", id: `event-${event.seq}`, at, data: event.data },
			]);
		default:
			// What only the runtime understands (`provider`) is in the record, and changes nothing here.
			return now;
	}
}

function noticed(now: Followed, event: BridgeEvent, data: NoticeData) {
	const { at, item_id } = event;
	const stands = (state: Followed) =>
		withItems(state, event, (items) => [
			...items,
			{ kind: "notice", id: `event-${event.seq}`, at, data },
		]);
	switch (data.code) {
		case "events-left-out":
			// Of one thing that has not ended: its first pieces are gone. Without one, it is about the record.
			return item_id === null
				? stands(now)
				: withItems({ ...now, cut: [...now.cut, item_id] }, event, (items) =>
						items.map((item) =>
							item.id === item_id &&
							(item.kind === "message" ||
								item.kind === "reasoning" ||
								item.kind === "command") &&
							!item.end
								? { ...item, missing: true as const }
								: item,
						),
					);
		case "command-output":
			// A command that goes on after its turn: this is all of its output so far.
			return item_id === null
				? stands(now)
				: withItems(now, event, (items) =>
						withItem(items, "command", item_id, (was) => {
							const one = was ?? {
								kind: "command",
								id: item_id,
								at,
								output: "",
								typed: "",
							};
							return one.end ? one : { ...one, output: data.output ?? "" };
						}),
					);
		case "approval-not-given":
			// The answer is taken back: it never left Studio, and the request waits as before.
			return withRequest(now, data.approval_id ?? "", (request) => ({
				...request,
				answered: undefined,
				notGiven: request.answered?.source,
				notices: [...request.notices, data],
			}));
		// What came of an answer to what Studio itself asked.
		case "command-not-applied":
		case "nothing-to-cancel":
		case "stop-failed":
			return data.approval_id
				? withRequest(now, data.approval_id, (request) => ({
						...request,
						notices: [...request.notices, data],
					}))
				: stands(now);
		// What became of the reason for a denial, where the runtime's answer has no place for it.
		case "reason-sent":
		case "reason-not-delivered":
		case "approval-unrecorded":
			return withRequest(now, data.approval_id ?? "", (request) => ({
				...request,
				notices: [...request.notices, data],
			}));
		case "approval-revoked":
		case "approval-suspended": {
			const ended = data.session_approval_id;
			const next = { ...now, approvalsAt: event.seq };
			return stands(
				ended
					? { ...next, ended: { ...now.ended, [ended]: { ...data, at } } }
					: next,
			);
		}
		default:
			return stands(now);
	}
}

/** A turn when the session broke off or was closed: one that has no end by then gets none, and nothing tells the end of its commands. */
const broken = (turn: FollowedTurn, at: string): FollowedTurn => ({
	...turn,
	past: turn.past ?? at,
	end: turn.end ?? { status: "interrupted", at },
	items: turn.items.map((item) =>
		item.kind === "command" && !item.end
			? { ...item, lost: true as const }
			: item,
	),
});

/** What still waits when the session is over: nobody can answer it any more. */
const cancelled = (one: FollowedRequest, at: string): FollowedRequest =>
	one.over
		? one
		: {
				...one,
				over: {
					approval_id: one.asked.approval_id,
					source: "void",
					reason: "session-closed",
					at,
				},
			};
/** The session is over, whoever tells it: nothing in it works or waits any more, and what it held goes nowhere. */
export const closed = (now: Followed, at: string): Followed => ({
	...now,
	state: "closed",
	turns: now.turns.map((turn) => broken(turn, at)),
	requests: now.requests.map((one) => cancelled(one, at)),
	held: [],
	returned: [
		...now.returned,
		...now.held.map((one) => ({
			...one,
			reason: "session-closed" as const,
			at,
			turn: now.turns.at(-1)?.id ?? null,
		})),
	],
});

function configured(now: Followed, { status, ...data }: SessionConfiguredData) {
	const what = told(data);
	const configuredAt = now.seq;
	if (status === "pending")
		return { ...now, configuredAt, chosen: { ...now.chosen, ...what } };
	const chosen = Object.fromEntries(
		Object.entries(now.chosen).filter(([name]) => !(name in what)),
	);
	return {
		...now,
		configuredAt,
		applied: { ...now.applied, ...what },
		chosen,
	};
}

/** The fields that say something. */
export const told = <Data extends object>(data: Data) =>
	Object.fromEntries(
		Object.entries(data).filter(([, value]) => value != null),
	) as Partial<Data>;

/**
 * The ID of a message that answers a question. It has that question's in it: so every window knows what the message was, and still
 * does after a restart, for a message keeps its ID in the record (ADR 0018).
 */
export function idOfAnswer(approval: string) {
	const own = crypto.randomUUID();
	// No slash: an ID stands in an address too.
	const id = `answer:${approval}:${own}`;
	// The service takes no longer one.
	return id.length > 200 ? own : id;
}
/** The questions that these messages answered. */
export const answeredIn = (messages: readonly { message_id: string }[]) =>
	messages.flatMap(
		({ message_id }) => /^answer:(.+):[^:]+$/.exec(message_id)?.[1] ?? [],
	);

const sameMessage =
	(a: { message_id: string }) =>
	(b: { message_id: string }): boolean =>
		a.message_id === b.message_id;

/** With `one` in the place of the one that it follows, or at the end. */
function put<One>(
	list: readonly One[],
	one: One,
	same: (other: One) => boolean,
) {
	const at = list.findIndex(same);
	return at < 0 ? [...list, one] : list.map((was, i) => (i === at ? one : was));
}

/** `texts` with `text` at the end of one of them. */
const longer = (texts: readonly string[], index: number, text: string) =>
	Array.from(
		{ length: Math.max(texts.length, index + 1) },
		(_, i) => (texts[i] ?? "") + (i === index ? text : ""),
	);

function withTurn(
	now: Followed,
	{ turn_id, at }: BridgeEvent,
	change: (turn: FollowedTurn) => FollowedTurn,
): Followed {
	if (turn_id === null) return now;
	const known = now.turns.find((turn) => turn.id === turn_id);
	const turn = change(known ?? { id: turn_id, at, runs: {}, items: [] });
	return { ...now, turns: put(now.turns, turn, (one) => one === known) };
}

function withItems(
	now: Followed,
	event: BridgeEvent,
	change: (items: readonly Item[]) => readonly Item[],
): Followed {
	return event.turn_id === null
		? { ...now, apart: change(now.apart) }
		: withTurn(now, event, (turn) => ({ ...turn, items: change(turn.items) }));
}

/**
 * With one item changed, or put at the end where it is new. One that came in pieces keeps the place that it has on the screen: read
 * from the record it stands where it ended, which is another place only where something else began meanwhile.
 */
function withItem<Kind extends Item["kind"]>(
	items: readonly Item[],
	kind: Kind,
	id: string,
	change: (was: ItemOf<Kind> | undefined) => ItemOf<Kind>,
): readonly Item[] {
	const known = items.find(
		(item): item is ItemOf<Kind> => item.kind === kind && item.id === id,
	);
	return put<Item>(items, change(known), (one) => one === known);
}

function withRequest(
	now: Followed,
	id: string,
	change: (request: FollowedRequest) => FollowedRequest,
): Followed {
	return {
		...now,
		requests: now.requests.map((one) =>
			one.asked.approval_id === id ? change(one) : one,
		),
	};
}
