// A session as its events tell it (`src/workspace/agent/follow.ts`): whatever the stream does, the state after an event is the same.
import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { BridgeEvent, BridgeEventData } from "../src/agent-bridge/types";
import {
	type Followed,
	follow,
	type Item,
	NOTHING,
	stateOf,
} from "../src/workspace/agent/follow";

type Where = { turn?: string | null; item?: string | null };
/** Events with their numbers, a second apart. */
const numbered = (
	...told: [kind: string, data: object, where?: Where][]
): BridgeEvent[] =>
	told.map(
		([kind, data, { turn = "t1", item = null } = {}], i) =>
			({
				seq: i + 1,
				session_id: "s",
				turn_id: turn,
				item_id: item,
				at: `2026-01-01T00:00:${String(i).padStart(2, "0")}Z`,
				kind,
				data,
				provider: "codex",
				raw: [],
			}) as BridgeEvent,
	);
const all = (events: readonly BridgeEvent[], from: Followed = NOTHING) =>
	events.reduce(follow, from);
const items = (events: readonly BridgeEvent[]) =>
	all(events).turns.flatMap((turn) => turn.items);

const sent = (id: string, text: string, how = "new-turn") =>
	["input.sent", { message_id: id, how, text }] as const;
const asks = (id: string): BridgeEventData["approval.requested"] => ({
	approval_id: id,
	session_id: "s",
	turn_id: "t1",
	item_id: "c1",
	kind: "command",
	title: "Run a command",
	detail: { about: "start", command: "pip install umap-learn" },
	options: [{ id: "allow-once", label: "Allow once" }],
	raw: {},
});

/** One of everything, as a turn has it. */
const TURN = numbered(
	["session.state", { state: "running" }, { turn: null }],
	["turn.started", { model: "m", preset: "project" }],
	[...sent("m1", "Embed the loops")],
	["reasoning.delta", { text: "Look ", part: "summary" }, { item: "r1" }],
	["reasoning.delta", { text: "first", part: "summary" }, { item: "r1" }],
	["reasoning.completed", { summary: ["Look first"] }, { item: "r1" }],
	["message.delta", { text: "I read " }, { item: "a1" }],
	["message.delta", { text: "the table." }, { item: "a1" }],
	["message.completed", { text: "I read the table." }, { item: "a1" }],
	["command.started", { command: "pip install" }, { item: "c1" }],
	["approval.requested", asks("p1"), { item: "c1" }],
	[
		"approval.answered",
		{ approval_id: "p1", option: "allow-once", source: "person" },
		{ item: "c1" },
	],
	[
		"approval.resolved",
		{
			approval_id: "p1",
			option: "allow-once",
			source: "person",
			reason: "answered",
		},
		{ item: "c1" },
	],
	["command.output", { text: "Collecting\n" }, { item: "c1" }],
	["command.output", { text: "Installed\n" }, { item: "c1" }],
	[
		"command.ended",
		{ status: "completed", exit_code: 0, output: "Collecting\nInstalled\n" },
		{ item: "c1" },
	],
	["tool.started", { tool: "read", server: "isd" }, { item: "u1" }],
	["tool.updated", { text: "half" }, { item: "u1" }],
	["tool.ended", { tool: "read", status: "completed" }, { item: "u1" }],
	["file.changed", { changes: [{ path: "a.py" }] }, { item: "f1" }],
	["file.changed", { status: "completed" }, { item: "f1" }],
	["file.changed", { diff: "+1" }],
	["plan.updated", { steps: [{ step: "Read", status: "completed" }] }],
	["input.held", { message_id: "m2", text: "Then the stems" }],
	["usage", { tokens: { context_window: 9 } }],
	["usage", { rate_limits: [] }],
	["turn.ended", { status: "completed" }],
	["turn.started", { preset: "project" }, { turn: "t2" }],
	[...sent("m2", "Then the stems", "queue"), { turn: "t2" }],
	["turn.ended", { status: "failed", error: "No room" }, { turn: "t2" }],
	["session.state", { state: "idle" }, { turn: null }],
);
/** What the service keeps: the pieces of what has ended are gone. */
const PIECES = [
	"message.delta",
	"reasoning.delta",
	"command.output",
	"tool.updated",
];
const kept = (events: readonly BridgeEvent[]) =>
	events.filter(({ kind }) => !PIECES.includes(kind));

test("a turn comes out with all its parts in their order", () => {
	const { turns, requests, held, usage, state, seq } = all(TURN);
	expect(
		turns.map(({ id, sent, end }) => [id, sent?.text, end?.status]),
	).toEqual([
		["t1", "Embed the loops", "completed"],
		["t2", "Then the stems", "failed"],
	]);
	expect(turns[0].items.map(({ kind, id }) => `${kind} ${id}`)).toEqual([
		"reasoning r1",
		"message a1",
		"command c1",
		"request p1",
		"tool u1",
		"files f1",
	]);
	expect(turns[0]).toMatchObject({
		runs: { model: "m", preset: "project" },
		diff: "+1",
		plan: { steps: [{ step: "Read" }] },
	});
	expect(turns[0].items[5]).toMatchObject({
		data: { changes: [{ path: "a.py" }], status: "completed" },
	});
	expect(requests.map(stateOf)).toEqual(["ended"]);
	expect(held).toEqual([]);
	expect(usage).toEqual({ tokens: { context_window: 9 }, rate_limits: [] });
	expect([state, seq]).toEqual(["idle", TURN.length]);
});

test("the state is the same however the stream was cut, and whatever came twice", () => {
	const whole = all(TURN);
	for (let cut = 0; cut <= TURN.length; cut++) {
		const before = all(TURN.slice(0, cut));
		// Connected again, the window gets what is kept after its number, some of what it had, or all of it.
		expect(all(kept(TURN.slice(cut)), before)).toEqual(whole);
		expect(all(TURN.slice(Math.max(0, cut - 5)), before)).toEqual(whole);
		expect(all(TURN, before)).toEqual(whole);
	}
	// A window that is opened later has only what is kept.
	const { turns } = all(kept(TURN));
	expect(turns.map((turn) => turn.items.map(textOf))).toEqual(
		whole.turns.map((turn) => turn.items.map(textOf)),
	);
});
const textOf = (item: Item) => ({
	kind: item.kind,
	id: item.id,
	text: item.kind === "message" ? item.text : undefined,
	output: item.kind === "command" ? item.output : undefined,
	end: "end" in item ? item.end : undefined,
});

test("an event that this window does not know changes nothing but the number", () => {
	const before = all(TURN);
	const [odd] = numbered(["agent.dreamt", { of: "sheep" }]);
	const after = follow(before, { ...odd, seq: before.seq + 1 } as BridgeEvent);
	expect(after).toEqual({ ...before, seq: before.seq + 1 });
	// A notice with an unknown code is kept as it is, for whoever can say something of it.
	expect(
		items(numbered(["notice", { code: "new", message: "Something" }])),
	).toEqual([
		expect.objectContaining({
			kind: "notice",
			data: { code: "new", message: "Something" },
		}),
	]);
});

test("no state is changed in place", () => {
	const frozen = (value: unknown): unknown => {
		if (typeof value !== "object" || value === null) return value;
		for (const one of Object.values(value)) frozen(one);
		return Object.freeze(value);
	};
	let now = frozen(NOTHING) as Followed;
	for (const event of TURN) now = frozen(follow(now, event)) as Followed;
	expect(now).toEqual(all(TURN));
});

test("what has not ended says that its first pieces are gone, until it ends", () => {
	const events = numbered(
		["command.started", { command: "train" }, { item: "c1" }],
		["notice", { code: "events-left-out" }, { item: "c1" }],
		["command.output", { text: "epoch 9\n" }, { item: "c1" }],
		["command.output", { text: "y", terminal: true }, { item: "c1" }],
	);
	expect(items(events)).toEqual([
		expect.objectContaining({ missing: true, output: "epoch 9\n", typed: "y" }),
	]);
	const [end] = numbered([
		"command.ended",
		{ status: "completed", output: "epoch 1\nepoch 9\n" },
		{ item: "c1" },
	]);
	const [ended] = items([...events, { ...end, seq: 5 }]);
	expect(ended).toMatchObject({ output: "epoch 1\nepoch 9\n" });
	expect(ended).not.toHaveProperty("missing");
});

test("a command that goes on after its turn has the output that the record gives it", () => {
	const events = numbered(
		["command.started", { command: "serve" }, { item: "c1" }],
		["command.output", { text: "one\n" }, { item: "c1" }],
		["turn.ended", { status: "completed" }],
		[
			"notice",
			{ code: "command-output", output: "one\ntwo\n" },
			{ item: "c1" },
		],
		["command.output", { text: "three\n" }, { item: "c1" }],
	);
	expect(items(events)).toEqual([
		expect.objectContaining({ kind: "command", output: "one\ntwo\nthree\n" }),
	]);
	expect(items(kept(events))).toEqual([
		expect.objectContaining({ kind: "command", output: "one\ntwo\n" }),
	]);
});

test("a session that is closed leaves nothing that works, waits or is held", () => {
	const { turns, requests, held, returned } = all(
		numbered(
			[...sent("m1", "Go")],
			["command.started", { command: "make" }, { item: "c1" }],
			[
				"approval.requested",
				{ approval_id: "a1", kind: "command", title: "Run", options: [] },
			],
			["input.held", { message_id: "m2", text: "Then the stems" }],
			["session.state", { state: "closed" }, { turn: null }],
		),
	);
	expect(turns[0].end?.status).toBe("interrupted");
	expect(requests.map(({ over }) => over)).toEqual([
		expect.objectContaining({ source: "void", reason: "session-closed" }),
	]);
	expect(held).toEqual([]);
	expect(returned).toEqual([
		expect.objectContaining({
			text: "Then the stems",
			reason: "session-closed",
			turn: "t1",
		}),
	]);
});

test("a held message grows, goes, or comes back with why and what it waited for", () => {
	const events = numbered(
		["input.held", { message_id: "m2", text: "One" }],
		["input.held", { message_id: "m2", text: "One\n\nTwo", added: ["m3"] }],
		[
			"input.withdrawn",
			{ message_id: "m2", reason: "turn-interrupted", text: "One\n\nTwo" },
		],
	);
	expect(all(events.slice(0, 2)).held).toEqual([
		expect.objectContaining({ text: "One\n\nTwo", added: ["m3"] }),
	]);
	const { held, returned } = all(events);
	expect(held).toEqual([]);
	expect(returned).toEqual([
		expect.objectContaining({ reason: "turn-interrupted", turn: "t1" }),
	]);
	// One that went into the running turn stands where it went in.
	expect(
		items(
			numbered(
				[...sent("m1", "Go")],
				["message.completed", { text: "Yes" }, { item: "a1" }],
				[...sent("m4", "And the stems", "steer")],
			),
		).map(({ kind }) => kind),
	).toEqual(["message", "sent"]);
});

test("a message that comes back names the last turn, where nobody says which it waited for", () => {
	const back = (turn: string | null) =>
		all(
			numbered(
				["turn.started", { preset: "ask" }],
				[
					"input.withdrawn",
					{ message_id: "m2", reason: "session-closed", text: "Next" },
					{ turn },
				],
			),
		).returned[0].turn;
	expect([back(null), back("t0")]).toEqual(["t1", "t0"]);
});

test("a window that was opened in the middle of something says that its beginning is gone", () => {
	// In this order the service tells it: the first thing that is heard of the item is that a part of it is gone.
	const gone = (id: string) =>
		["notice", { code: "events-left-out" }, { item: id }] as const;
	const events = numbered(
		[...gone("a1")],
		["message.delta", { text: "the end." }, { item: "a1" }],
		[...gone("r1")],
		["reasoning.delta", { text: "so", part: "content" }, { item: "r1" }],
		[...gone("c1")],
		["command.output", { text: "epoch 9" }, { item: "c1" }],
		["message.delta", { text: "Whole." }, { item: "a2" }],
	);
	expect(
		items(events).map((item) => [item.id, "missing" in item && item.missing]),
	).toEqual([
		["a1", true],
		["r1", true],
		["c1", true],
		["a2", false],
	]);
	const [end] = numbered(["message.completed", { text: "All of it." }]);
	const [whole] = items([...events, { ...end, seq: 8, item_id: "a1" }]);
	expect(whole).toMatchObject({ text: "All of it." });
	expect(whole).not.toHaveProperty("missing");
});

test("nothing that comes late is added to what has ended", () => {
	const [message, reasoning, tool] = items(
		numbered(
			["message.completed", { text: "One." }, { item: "a1" }],
			["message.delta", { text: "One." }, { item: "a1" }],
			["reasoning.completed", { summary: ["So"] }, { item: "r1" }],
			["reasoning.delta", { text: "So", part: "summary" }, { item: "r1" }],
			["tool.ended", { tool: "read", output: "a" }, { item: "u1" }],
			["tool.updated", { text: "half" }, { item: "u1" }],
		),
	);
	expect(message).toMatchObject({ text: "One." });
	expect(reasoning).toMatchObject({ summary: ["So"] });
	expect(tool).not.toHaveProperty("says");
});

test("each part of the reasoning grows where it belongs", () => {
	const part = (text: string, index: number, part = "summary") =>
		["reasoning.delta", { text, part, index }, { item: "r1" }] as const;
	const [reasoning] = items(
		numbered(
			[...part("Look ", 0)],
			[...part("Then ", 1)],
			[...part("first", 0)],
			[...part("raw", 0, "content")],
			[...part("count", 1)],
		),
	);
	expect(reasoning).toMatchObject({
		summary: ["Look first", "Then count"],
		content: ["raw"],
	});
});

test("the progress of a file change is no tool", () => {
	const events = numbered(
		["file.changed", { status: "in-progress" }, { item: "f1" }],
		["tool.updated", { text: "patching" }, { item: "f1" }],
		["file.changed", { status: "completed" }, { item: "f1" }],
		["tool.updated", { text: "half" }, { item: "u1" }],
	);
	expect(items(events).map(({ kind }) => kind)).toEqual(["files", "tool"]);
});

test("nothing that comes late is added to a command that has ended", () => {
	const [command] = items(
		numbered(
			["command.started", { command: "ls" }, { item: "c1" }],
			["command.ended", { status: "completed", output: "a" }, { item: "c1" }],
			["command.output", { text: "a" }, { item: "c1" }],
			["notice", { code: "command-output", output: "x" }, { item: "c1" }],
		),
	);
	expect(command).toMatchObject({ output: "a", typed: "" });
});

test("a turn that the session broke off under has its end there, and keeps it when the session goes on", () => {
	const events = numbered(
		["turn.started", { preset: "ask" }],
		["command.started", { command: "serve" }, { item: "c0" }],
		["turn.ended", { status: "completed" }],
		["turn.started", { preset: "ask" }, { turn: "t2" }],
		["command.started", { command: "make" }, { turn: "t2", item: "c1" }],
		["session.state", { state: "failed" }, { turn: null }],
		["session.state", { state: "closed" }, { turn: null }],
		["session.state", { state: "idle" }, { turn: null }],
		["turn.started", { preset: "ask" }, { turn: "t3" }],
		["command.started", { command: "ls" }, { turn: "t3", item: "c2" }],
	);
	const ends = (session: Followed) =>
		session.turns.map(({ end }) => end && [end.status, end.at]);
	expect(ends(all(events))).toEqual([
		["completed", events[2].at],
		["interrupted", events[5].at],
		undefined,
	]);
	// Nothing tells the end of a command that ran then, of whichever turn.
	const lost = (session: Followed) =>
		session.turns.map(({ items }) => "lost" in items[0]);
	expect(lost(all(events))).toEqual([true, true, false]);
	// What was opened until then ended with the runtime, when it broke off and not when it was closed after that.
	expect(all(events).turns.map(({ past }) => past)).toEqual([
		events[5].at,
		events[5].at,
		undefined,
	]);
	// What the runtime says of an end after all is the end.
	const [late] = numbered(["turn.ended", { status: "failed" }, { turn: "t2" }]);
	expect(ends(all([...events, { ...late, seq: 11 }]))[1]?.[0]).toBe("failed");
	expect(ends(all(events.slice(0, 5)))[1]).toBeUndefined();
	// So it is with a session that was closed.
	const [closed] = numbered([
		"session.state",
		{ state: "closed" },
		{ turn: null },
	]);
	expect(
		ends(all([...events.slice(0, 5), { ...closed, seq: 6 }]))[1]?.[0],
	).toBe("interrupted");
});

test("a request is waiting, then on its way, then over; and an approval for the session ends by its name", () => {
	const events = numbered(
		["approval.requested", asks("p1"), { item: "c1" }],
		[
			"approval.answered",
			{ approval_id: "p1", option: "allow-once", source: "session-approval" },
		],
		["notice", { code: "approval-not-given", approval_id: "p1" }],
		[
			"approval.answered",
			{ approval_id: "p1", option: "allow-session", source: "person" },
		],
		[
			"approval.resolved",
			{ approval_id: "p1", source: "person", reason: "answered" },
		],
		["notice", { code: "approval-revoked", session_approval_id: "k1" }],
	);
	const states = events.map(
		(_, i) => all(events.slice(0, i + 1)).requests.map(stateOf)[0],
	);
	expect(states).toEqual([
		"waiting",
		"sending",
		"waiting",
		"sending",
		"ended",
		"ended",
	]);
	// Whose answer it was that did not get there, until there is another.
	expect(
		[3, 4].map((n) => all(events.slice(0, n)).requests[0].notGiven),
	).toEqual(["session-approval", undefined]);
	const { requests, ended, approvalsAt } = all(events);
	expect(requests[0].notices).toEqual([
		expect.objectContaining({ code: "approval-not-given" }),
	]);
	expect(Object.keys(ended)).toEqual(["k1"]);
	expect(approvalsAt).toBe(6);
});

test("a choice holds from the next turn on, and then it is in force", () => {
	const chose = (status: string, data: object): [string, object, Where] => [
		"session.configured",
		{ status, ...data },
		{ turn: null },
	];
	const events = numbered(
		chose("applied", { model: "a", preset: "project" }),
		chose("pending", { preset: "ask", model: null }),
		chose("pending", { model: "b" }),
		chose("applied", { preset: "ask" }),
	);
	expect(all(events.slice(0, 3))).toMatchObject({
		applied: { model: "a", preset: "project" },
		chosen: { model: "b", preset: "ask" },
	});
	const { applied, chosen } = all(events);
	expect(applied).toEqual({ model: "a", preset: "ask" });
	expect(chosen).toEqual({ model: "b" });
});

/** What the service really sent, from a stand-in for Codex (`packaging/record_agent_events.py`). */
const PIECED = ["message", "reasoning", "command", "tool"];
const FOLDER = new URL("./fixtures/agent-events/", import.meta.url);
for (const file of readdirSync(FOLDER))
	test(`a recorded session is the same however it was cut: ${file}`, () => {
		const { events } = JSON.parse(
			readFileSync(new URL(file, FOLDER), "utf-8"),
		) as { events: BridgeEvent[] };
		const whole = all(events);
		for (let cut = 0; cut <= events.length; cut++) {
			const before = all(events.slice(0, cut));
			expect(all(kept(events.slice(cut)), before)).toEqual(whole);
			expect(all(events, before)).toEqual(whole);
		}
		// Nothing is left open in a session whose last turn has ended.
		expect(whole.turns.every(({ end }) => end)).toBe(true);
		expect(whole.requests.map(stateOf)).toEqual(
			whole.requests.map(() => "ended"),
		);
		expect(whole.held).toEqual([]);
		for (const { items, sent } of whole.turns) {
			expect(sent).toBeDefined();
			// After a restart nobody knows what became of a command that ran: no end of it is told.
			const open = file === "service-restart.json" ? ["command"] : [];
			expect(
				items
					.filter(({ kind }) => PIECED.includes(kind))
					.filter((item) => !("end" in item))
					.map(({ kind }) => kind),
			).toEqual(open);
		}
	});
