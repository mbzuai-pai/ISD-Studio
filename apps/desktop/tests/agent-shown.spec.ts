// What the panel draws of a session that is known from its events alone (`src/workspace/agent/shown.ts`), first of what the service
// really sent (`packaging/record_agent_events.py`), and then of what no recording has.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { renderToStaticMarkup } from "react-dom/server";
import type { BridgeEvent, SessionApproval } from "../src/agent-bridge/types";
import { type Followed, follow, NOTHING } from "../src/workspace/agent/follow";
import type { Part, Turn } from "../src/workspace/agent/session";
import { took, turnsOf, waitingOf } from "../src/workspace/agent/shown";
import { summaryOf } from "../src/workspace/agent/summary";

const PLACE = { folder: "/project", approvals: [] as SessionApproval[] };
const all = (events: readonly BridgeEvent[]) => events.reduce(follow, NOTHING);
const recorded = (name: string): BridgeEvent[] =>
	JSON.parse(
		readFileSync(
			new URL(`./fixtures/agent-events/${name}.json`, import.meta.url),
			"utf-8",
		),
	).events;

/** A turn as a person reads it. The time of day is that of the machine, and left out. */
const read = (turn: Turn) => [
	...turn.parts.map(line),
	`${turn.ended ? noClock(turn.ended) : turn.state}${turn.because ? `: ${turn.because}` : ""}`,
];
const noClock = (said: string) => said.replace(/ · \d\d:\d\d$/, "");
const line = (part: Part): string => {
	switch (part.kind) {
		case "prose":
		case "note":
			return `${part.text}`;
		case "sent":
			return `You: ${part.words.text}`;
		case "group":
			return [
				[part.label, part.time].filter(Boolean).join(" · "),
				...part.rows.map(({ text, state, preset, how, note }) =>
					[text, state, preset ? `not asked (${preset})` : how, note]
						.filter(Boolean)
						.join(", "),
				),
			].join(" > ");
		case "record":
			return [
				`${noClock(part.said)}: ${part.of.command}`,
				part.why && `“${part.why}”`,
				part.doubt,
				part.note,
			]
				.filter(Boolean)
				.join(" | ");
		default:
			return part.kind;
	}
};
const summary = (turn: Turn) =>
	summaryOf(turn, "OpenAI").map(({ text }) =>
		renderToStaticMarkup(text)
			.replace(/<[^>]*>/g, "")
			.replaceAll("&#x27;", "'"),
	);
const turns = (events: readonly BridgeEvent[], place = PLACE) =>
	turnsOf(all(events), place);

const FREE =
	"1 command ran without this session's limits. Studio cannot tell what it read, wrote or reached.";

test("a turn with words and a command", () => {
	const [turn, ...more] = turns(recorded("text-and-command"));
	expect(more).toEqual([]);
	expect(turn.words.text).toBe("What is in the project?");
	expect(read(turn)).toEqual([
		"I will look at the files.",
		"Ran 1 command · 0 s > ls, done, not asked (Ask first)",
		"There are two files.",
		"Done",
	]);
	// Its commands cannot change a file under these limits.
	expect(summary(turn)).toEqual([
		"This turn changed nothing",
		"Ran 1 command",
		"Worked 21 s",
	]);
});

test("a command that was allowed stands under the answer that let it run", () => {
	const [once] = turns(recorded("request-allowed-once"));
	expect(read(once)).toEqual([
		"You allowed this once: touch one.txt",
		"Ran 1 command · 4 s > touch one.txt, done, You allowed this once, Ran without this session's limits",
		"Done.",
		"Done",
	]);
	expect(summary(once)).toEqual([
		"No change to a file was reported",
		"Ran 1 command",
		FREE,
		"14 s: worked 12 s, waited for you 2 s",
	]);
	const [first, again] = turns(recorded("request-allowed-for-session"));
	expect(read(first)[0]).toBe(
		"You allowed this for the session: touch one.txt",
	);
	// The approval answers the same command: nobody was asked, and the row says why it ran.
	expect(read(again)).toEqual([
		"Ran 1 command · 4 s > touch one.txt, done, Allowed by your session approval, Ran without this session's limits",
		"Done again.",
		"Done",
	]);
	expect(summary(again).at(-1)).toBe("Worked 15 s");
});

test("what was denied never counts as run", () => {
	const [denied] = turns(recorded("request-denied"));
	expect(read(denied)).toEqual([
		"You denied this: touch one.txt | “Do not add files.”",
		"I did not make the file.",
		"Done",
	]);
	expect(summary(denied).slice(0, 2)).toEqual([
		"This turn changed nothing",
		"1 command denied",
	]);
	const [stopped] = turns(recorded("request-denied-and-stopped"));
	expect(read(stopped)).toEqual([
		"You denied this and stopped the turn: touch one.txt",
		"Stopped by you",
	]);
});

test("a turn says how it ended and why, where that is known", () => {
	const ends = (name: string) => read(turns(recorded(name))[0]);
	expect(ends("turn-stopped")).toEqual([
		"Stopped 1 command after 1 s > sleep, stopped, not asked (Ask first)",
		"Stopped by you",
	]);
	expect(ends("turn-failed")).toEqual([
		"Let me try.",
		"Failed: The model is overloaded.",
	]);
	expect(ends("service-restart")).toEqual([
		"Cancelled: Studio's service stopped: touch one.txt",
		"Interrupted: Studio's service stopped",
	]);
});

test("files, tools, permissions and questions are not called commands", () => {
	const [files] = turns(recorded("file-change"));
	expect(read(files)).toEqual([
		"You allowed this once: notes.md",
		"Made 1 file change > notes.md, done, You allowed this once",
		"Written.",
		"Done",
	]);
	expect(summary(files)[0]).toBe("Created notes.md");
	const [tool] = turns(recorded("mcp-tool-approval"));
	expect(read(tool).slice(0, 2)).toEqual([
		"You allowed this once: isd: workspace_command",
		"Used 1 tool · 4 s > isd: workspace_command, done, You allowed this once",
	]);
	// What a tool does to files, only the tool knows.
	expect(summary(tool)[0]).toBe("No change to a file was reported");
	const [question] = turns(recorded("question"));
	expect(read(question)[0]).toBe(
		"You answered this: Which colour should the plot use?",
	);
	const [permissions] = turns(recorded("permissions"));
	expect(read(permissions)[0]).toBe(
		"You allowed this for the turn: Grant extra permissions",
	);
	expect(summary(permissions)).toHaveLength(2);
});

/** The session up to its first request. */
const asking = (name: string): Followed => {
	const events = recorded(name);
	const at = events.findIndex(({ kind }) => kind === "approval.requested");
	return all(events.slice(0, at + 1));
};

test("a request has what its card needs, looked up where the runtime left it out", () => {
	const [command] = waitingOf(asking("request-denied"), PLACE);
	expect(command).toMatchObject({
		command: "touch one.txt",
		reason: "May I create one.txt outside the sandbox?",
		own: 0,
		under: "ask",
		answers: ["once", "session", "deny", "stop"],
		about: { kind: "command", how: "start", folder: "/project" },
	});
	// The difference is at the change itself, and the command at the one that ran.
	const [files] = waitingOf(asking("file-change"), PLACE);
	expect(files).toMatchObject({
		command: "notes.md",
		about: {
			kind: "files",
			changes: [{ kind: "add", difference: "+# Notes\n" }],
		},
	});
	const [host] = waitingOf(asking("network-request"), PLACE);
	expect(host).toMatchObject({
		command: "sleep",
		about: { how: "rerun", host: "example.invalid" },
	});
	const [tool] = waitingOf(asking("mcp-tool-approval"), PLACE);
	expect(tool).toMatchObject({
		about: {
			kind: "tool",
			server: "isd",
			input: { command: "models.predict" },
		},
	});
	// A question takes no yes: it has only the answers that it has.
	const [question] = waitingOf(asking("question"), PLACE);
	expect(question).toMatchObject({
		about: { kind: "question" },
		answers: ["once", "stop"],
	});
	const session = asking("request-denied");
	const [turn] = turnsOf(session, PLACE);
	expect([turn.state, turn.parts, turn.now]).toEqual([
		"waiting",
		[],
		undefined,
	]);
	expect(turn.since).toBe(Date.parse(session.requests[0].at));
});

type Told = [
	kind: string,
	data: object,
	item?: string | null,
	turn?: string | null,
];
const events = (...told: Told[]) =>
	told.map(
		([kind, data, item = null, turn = "t1"], i) =>
			({
				seq: i + 1,
				session_id: "s",
				turn_id: turn,
				item_id: item,
				at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
				kind,
				data,
				provider: "codex",
				raw: [],
			}) as BridgeEvent,
	);
const begin: Told[] = [
	["input.sent", { message_id: "m1", how: "new-turn", text: "Go" }],
	["turn.started", { preset: "project" }],
];
const runs = (id: string, command: string): Told => [
	"command.started",
	{ command, cwd: "/project" },
	id,
];
const ran = (id: string, more: object = {}): Told => [
	"command.ended",
	{ status: "completed", exit_code: 0, ...more },
	id,
];
const asks = (id: string, item: string, detail: object = {}): Told => [
	"approval.requested",
	{
		approval_id: id,
		session_id: "s",
		turn_id: "t1",
		item_id: item,
		kind: "command",
		title: "Run a command",
		detail: { about: "start", command: "pip install", ...detail },
		options: [
			{ id: "allow-once", label: "Allow once" },
			{ id: "deny", label: "Deny" },
		],
		raw: {},
	},
	item,
];
const answers = (id: string, option: string, more: object = {}): Told => [
	"approval.answered",
	{ approval_id: id, option, source: "person", ...more },
];
const over = (id: string, reason: string, source = "person"): Told => [
	"approval.resolved",
	{ approval_id: id, source, reason },
];

test("what the agent does between two pieces of its words is one group", () => {
	const [turn] = turns(
		events(
			...begin,
			runs("c1", "ls"),
			ran("c1"),
			runs("c2", "python a.py"),
			ran("c2", { exit_code: 1 }),
			["tool.started", { tool: "web_search", query: "UMAP" }, "u1"],
			["tool.ended", { tool: "web_search" }, "u1"],
			["message.completed", { text: "So." }, "a1"],
			runs("c3", "sleep 9"),
		),
	);
	expect(read(turn)).toEqual([
		"Ran 2 commands; used 1 tool > ls, done, not asked (Work in this project) > python a.py, failed, not asked (Work in this project), Exit code 1 > Searched for “UMAP”, done, not asked (Work in this project)",
		"So.",
		"running",
	]);
	// What runs is in the live line, and in a group once it is over.
	expect([turn.action, turn.now?.state]).toEqual(["sleep 9", "running"]);
});

test("a command that outlives its turn is left running, and not stopped", () => {
	const told = [
		...begin,
		runs("c1", "serve"),
		["turn.ended", { status: "completed" }],
	] as Told[];
	const [turn] = turns(events(...told));
	expect(read(turn)).toEqual([
		"Left 1 command running > serve, left, not asked (Work in this project)",
		"Done",
	]);
	// It may have changed files, and these limits let it.
	expect(summary(turn).slice(0, 2)).toEqual([
		"No change to a file was reported",
		"1 command left running",
	]);
	// Its end comes later, and to its own turn.
	const [ended] = turns(events(...told, ran("c1")));
	expect(read(ended)[0]).toBe(
		"Ran 1 command · 2 s > serve, done, not asked (Work in this project)",
	);
	// Stop ends its commands: of one that nobody told, that is all that is known.
	const [stopped] = turns(
		events(
			...begin,
			runs("c1", "serve"),
			["tool.started", { tool: "fetch" }, "u1"],
			["tool.ended", { tool: "fetch", partial: true, output: "a" }, "u1"],
			["turn.ended", { status: "interrupted", stopped_by: "person" }],
		),
	);
	expect(read(stopped)).toEqual([
		"Stopped 1 command; stopped 1 tool > serve, stopped, not asked (Work in this project), How it ended is not known > fetch, stopped, not asked (Work in this project), How it ended is not known",
		"Stopped by you",
	]);
});

test("how an action ended is said as it was", () => {
	const row = (status: string, more: object = {}, preset = "project") =>
		turns(
			events(
				["turn.started", { preset }],
				runs("c1", "make"),
				ran("c1", { status, exit_code: null, ...more }),
				["turn.ended", { status: "completed" }],
			),
		)[0];
	expect(read(row("failed"))[0]).toBe(
		"Ran 1 command · 1 s > make, failed, not asked (Work in this project)",
	);
	expect(read(row("stopped"))[0]).toBe(
		"Stopped 1 command after 1 s > make, stopped, not asked (Work in this project)",
	);
	// Nobody was asked and it did not run: it is not among those that ran.
	const refused = row("declined", {}, "ask");
	expect(read(refused)[0]).toBe(
		"Asked for 1 command > make, denied, Refused without asking you",
	);
	expect(summary(refused).slice(0, 2)).toEqual([
		"This turn changed nothing",
		"1 command denied",
	]);
	// A part of its output is not there.
	expect(
		read(row("completed", { output: "a", left_out: 12_345 }))[0],
	).toContain("12,345 characters of its output are left out");
	// Under these limits nothing it does is held.
	expect(summary(row("completed", {}, "full"))[2]).toBe(
		"1 command ran without limits. Studio cannot tell what it read, wrote or reached.",
	);
});

test("an answer that may not have arrived is no more than that", () => {
	const told = [
		...begin,
		runs("c1", "pip install"),
		asks("p1", "c1"),
		answers("p1", "allow-once"),
		over("p1", "service-restarted"),
		["turn.ended", { status: "interrupted" }] as Told,
	];
	const [turn] = turns(events(...told));
	expect(read(turn)).toEqual([
		"You allowed this once: pip install | It is not known whether the agent got this answer: Studio's service stopped. The command may have run: ask the agent to check.",
		"Interrupted: Studio's service stopped",
	]);
	expect(summary(turn)[1]).toBe("1 command may have run");
});

test("a request that is asked again, or comes after another, says so on its card", () => {
	const again = all(
		events(
			...begin,
			asks("p1", "c1"),
			answers("p1", "deny", { message: "No network today" }),
			over("p1", "answered"),
			asks("p2", "c2"),
			asks("p3", "c3", { command: "ls" }),
		),
	);
	const [same, other] = waitingOf(again, PLACE);
	expect(same).toMatchObject({
		after: "again",
		earlier: expect.stringMatching(
			/^You denied this at \d\d:\d\d: No network today$/,
		),
	});
	expect(other.earlier).toBeUndefined();
	// Nobody can answer what a turn asked that is over, though its end is told before that of the request.
	const late = follow(again, {
		...events(["turn.ended", { status: "completed" }])[0],
		seq: 99,
	});
	expect(waitingOf(late, PLACE)).toEqual([]);
});

const ends = (status = "completed", more: object = {}): Told => [
	"turn.ended",
	{ status, ...more },
];
const stopped = ends("interrupted", { stopped_by: "person" });
const once = (id: string) => [answers(id, "allow-once"), over(id, "answered")];
const denied = (id: string) => [answers(id, "deny"), over(id, "answered")];
const shown = (...told: Told[]) => turns(events(...told))[0];
const UNDER = "not asked (Work in this project)";
const FREELY = "Ran without this session's limits";

test("a command that ran, and may not run again without limits, has run", () => {
	const again = { about: "rerun", command: null };
	const [turn] = turns(
		events(...begin, runs("c1", "curl x"), asks("p1", "c1", again)),
	);
	expect([turn.state, turn.parts]).toEqual(["waiting", []]);
	const cancelled = shown(
		...begin,
		runs("c1", "curl x"),
		asks("p1", "c1", again),
		over("p1", "stopped", "void"),
		ran("c1", { status: "stopped", exit_code: null }),
		stopped,
	);
	expect(read(cancelled)).toEqual([
		`Stopped 1 command after 3 s > curl x, stopped, ${UNDER}`,
		"Cancelled: you stopped the turn: curl x",
		"Stopped by you",
	]);
	expect(summary(cancelled).slice(0, 2)).toEqual([
		"No change to a file was reported",
		"1 command stopped; 1 request cancelled",
	]);
	const no = shown(
		...begin,
		runs("c1", "curl x"),
		asks("p1", "c1", again),
		...denied("p1"),
		ran("c1", { status: "declined", exit_code: null }),
		ends(),
	);
	expect(read(no)).toEqual([
		`Ran 1 command · 4 s > curl x, failed, ${UNDER}, This session's limits stopped it`,
		"You denied this: curl x",
		"Done",
	]);
	const yes = shown(
		...begin,
		runs("c1", "curl x"),
		asks("p1", "c1", again),
		...once("p1"),
		ran("c1"),
		ends(),
	);
	expect(read(yes)).toEqual([
		"You allowed this once: curl x",
		`Ran 1 command · 2 s > curl x, done, You allowed this once, ${FREELY}`,
		"Done",
	]);
});

test("what is asked while a command runs says nothing of how it came to run", () => {
	const typed = { about: "input", command: 'write_stdin {"chars":"y"}' };
	const type = 'write_stdin {"chars":"y"}';
	// It outlives the turn, and what was to be typed into it was denied.
	const no = shown(
		...begin,
		runs("c1", "serve"),
		asks("p1", "c1", typed),
		...denied("p1"),
		ends(),
	);
	expect(read(no)).toEqual([
		`Left 1 command running > serve, left, ${UNDER}`,
		`You denied this: ${type}`,
		"Done",
	]);
	expect(summary(no)[1]).toBe("1 command left running; 1 request denied");
	const yes = shown(
		...begin,
		runs("c1", "serve"),
		asks("p1", "c1", typed),
		...once("p1"),
		ran("c1"),
		ends(),
	);
	expect(read(yes)).toEqual([
		`Ran 1 command · 4 s > serve, done, ${UNDER}`,
		`You allowed this once: ${type}`,
		"Done",
	]);
	// The person's yes to the command stands, whatever they said to what came after it.
	const both = shown(
		...begin,
		runs("c1", "pip install"),
		asks("p1", "c1"),
		...once("p1"),
		asks("p2", "c1", typed),
		...denied("p2"),
		ran("c1"),
		ends(),
	);
	expect(read(both)).toEqual([
		"You allowed this once: pip install",
		`Ran 1 command · 5 s > pip install, done, You allowed this once, ${FREELY}`,
		`You denied this: ${type}`,
		"Done",
	]);
	expect(summary(both)[2]).toBe(FREE);
	// A part of it that may run without limits is said to be a part.
	const part = shown(
		...begin,
		runs("c1", "make"),
		asks("p1", "c1", { about: "sub-command", command: "curl x" }),
		...once("p1"),
		ran("c1"),
		ends(),
	);
	expect(read(part)[0]).toContain(
		`make, done, ${UNDER}, A part of it ran without this session's limits`,
	);
	expect(summary(part)[2]).toBe(FREE);
});

test("a command that did not wait for its answer is shown", () => {
	const turn = shown(
		...begin,
		runs("c1", "pip install"),
		asks("p1", "c1"),
		over("p1", "withdrawn", "runtime"),
		ran("c1"),
		ends(),
	);
	expect(read(turn)).toEqual([
		"Withdrawn: the agent no longer needs an answer: pip install",
		"Ran 1 command · 3 s > pip install, done, Ran without your answer, Which limits it had is not known",
		"Done",
	]);
	expect(summary(turn)[2]).toBe(FREE);
	// One that never ran is not.
	const never = shown(
		...begin,
		runs("c1", "pip install"),
		asks("p1", "c1"),
		over("p1", "turn-ended", "runtime"),
		ran("c1", { status: "declined", exit_code: null }),
		ends("failed", { error: "Overloaded" }),
	);
	expect(read(never)).toEqual([
		"Closed: the turn ended before you answered: pip install",
		"Failed: Overloaded",
	]);
});

test("an answer that never left Studio lets the request wait again, and lets nothing run", () => {
	// In this order the service tells it: the approval answers, and it does not get there.
	const told = [
		...begin,
		runs("c1", "pip install"),
		asks("p1", "c1"),
		answers("p1", "allow-once", {
			source: "session-approval",
			session_approval_id: "k1",
		}),
		["notice", { code: "approval-not-given", approval_id: "p1" }],
	] as Told[];
	const session = all(events(...told));
	expect(waitingOf(session, PLACE)).toEqual([
		expect.objectContaining({
			id: "p1",
			earlier: expect.stringContaining("that answer did not reach the agent"),
		}),
	]);
	expect(turnsOf(session, PLACE)[0].state).toBe("waiting");
	const [turn] = turns(events(...told, over("p1", "stopped", "void"), stopped));
	expect(read(turn)).toEqual([
		"Cancelled: you stopped the turn: pip install",
		"Stopped by you",
	]);
	// A Stop that came before the answer was handed over.
	const quick = shown(
		...begin,
		asks("p1", "c1"),
		answers("p1", "allow-once"),
		over("p1", "stopped", "void"),
		stopped,
	);
	expect(read(quick)[0]).toBe("Cancelled: you stopped the turn: pip install");
	expect(summary(quick)[1]).toBe("1 command cancelled");
	// The person's own answer is asked for again.
	const [own] = waitingOf(
		all(
			events(...begin, asks("p1", "c1"), answers("p1", "allow-once"), [
				"notice",
				{ code: "approval-not-given", approval_id: "p1" },
			]),
		),
		PLACE,
	);
	expect(own.earlier).toBe(
		"Your answer did not reach the agent. Please answer again.",
	);
});

test("an answer that the record does not have says so", () => {
	const turn = shown(
		...begin,
		asks("p1", "c1"),
		["notice", { code: "approval-unrecorded", approval_id: "p1" }, null, null],
		...once("p1"),
	);
	expect(read(turn)[0]).toBe(
		"You allowed this once: pip install | The agent got this answer before Studio could write it into this session's record.",
	);
});

/** A request that is about no command. */
const wants = (
	id: string,
	kind: string,
	detail: object,
	item: string | null = null,
	turn: string | null = "t1",
): Told => {
	const [name, data] = asks(id, "");
	return [
		name,
		{ ...data, kind, title: kind, detail, item_id: item, turn_id: turn },
		item,
		turn,
	];
};

test("two requests are the same only where all of what they ask is", () => {
	const again = (kind: string, first: object, second: object) => {
		const [one] = waitingOf(
			all(
				events(
					...begin,
					wants("p1", kind, first),
					...denied("p1"),
					wants("p2", kind, second),
				),
			),
			PLACE,
		);
		return [one.after, one.earlier !== undefined];
	};
	const write = { permissions: { fileSystem: { write: ["/a"] } } };
	const net = { permissions: { network: { enabled: true } } };
	expect(again("permissions", write, net)).toEqual(["next", false]);
	expect(again("permissions", net, net)).toEqual(["again", true]);
	const tool = (input: object) => ({ tool: "run", arguments: input });
	expect(again("tool", tool({ n: 1 }), tool({ n: 2 }))).toEqual([
		"next",
		false,
	]);
	expect(again("tool", tool({ n: 1 }), tool({ n: 1 }))).toEqual([
		"again",
		true,
	]);
	const ask = (question: string) => ({ questions: [{ question }] });
	expect(again("user-input", ask("Blue?"), ask("Grey?"))).toEqual([
		"next",
		false,
	]);
});

test("Studio's own request holds nobody up, and stays when its turn is over", () => {
	const told = [
		...begin,
		runs("c1", "ls"),
		wants("p1", "workspace", {}),
		ran("c1"),
	] as Told[];
	expect(shown(...told).state).toBe("running");
	const session = all(events(...told, ends()));
	expect(waitingOf(session, PLACE)).toEqual([
		expect.objectContaining({
			id: "p1",
			about: { kind: "workspace", facts: [] },
		}),
	]);
	// The agent did not wait for it, so nobody is told that it did.
	expect(summary(turnsOf(session, PLACE)[0]).at(-1)).toBe("Worked 5 s");
	const [turn] = turns(
		events(...told, ends(), answers("p1", "deny"), over("p1", "answered")),
	);
	expect(read(turn)[1]).toBe("You denied this: workspace");
	expect(summary(turn)[1]).toBe("Ran 1 command; 1 change denied");
});

test("a request of no turn has the session's limits, and its answer a record", () => {
	const told = [
		["session.configured", { status: "applied", preset: "ask" }, null, null],
		...begin,
		wants("p1", "mcp-elicitation", { server: "isd" }, null, null),
	] as Told[];
	const session = all(events(...told));
	expect(waitingOf(session, PLACE)[0].under).toBe("ask");
	const [turn] = turns(
		events(...told, answers("p1", "deny"), over("p1", "answered")),
	);
	expect(read(turn)).toEqual(["You skipped this: mcp-elicitation", "running"]);
	const [late] = turns(
		events(...told.slice(0, 3), ends(), ...told.slice(3), ...denied("p1")),
	);
	expect(late.after).toEqual([
		expect.objectContaining({ kind: "record", became: "denied" }),
	]);
});

test("a question that was not answered says what the person did", () => {
	const turn = shown(
		...begin,
		wants("p1", "user-input", { questions: [] }),
		answers("p1", "deny-and-stop"),
		over("p1", "answered"),
		stopped,
	);
	expect(read(turn)[0]).toBe(
		"You stopped the turn instead of answering: user-input",
	);
});

test("a message that went into the turn while it ran stands where it came", () => {
	const turn = shown(
		...begin,
		["message.completed", { text: "One." }, "a1"],
		["input.sent", { message_id: "m2", how: "steer", text: "And Stem 4?" }],
		["message.completed", { text: "Two." }, "a2"],
	);
	expect(turn.words.text).toBe("Go");
	expect(read(turn).slice(0, 3)).toEqual(["One.", "You: And Stem 4?", "Two."]);
	// The message that begins it is the first, also where it is told after the turn's start.
	const late = shown(begin[1], begin[0]);
	expect([late.words.text, late.parts]).toEqual(["Go", []]);
});

test("a turn that may have changed something never says that it did not", () => {
	const change = (
		status: string,
		changes = [{ path: "/project/a", kind: "add" }],
	) =>
		summary(
			shown(
				["turn.started", { preset: "ask" }],
				["file.changed", { status, changes }, "f1"],
				ends(),
			),
		)[0];
	expect(change("completed")).toBe("Created a");
	expect(change("completed", [])).toBe("No change to a file was reported");
	expect(change("failed")).toBe("No change to a file was reported");
	expect(change("in-progress")).toBe("No change to a file was reported");
	expect(change("declined")).toBe("This turn changed nothing");
	// These limits let no command write, but the person widened them for this turn.
	const wider = shown(
		["turn.started", { preset: "ask" }],
		runs("c0", "ls"),
		ran("c0"),
		wants("p1", "permissions", {
			permissions: { fileSystem: { write: ["/project/out"] } },
		}),
		...once("p1"),
		runs("c1", "touch out/a"),
		ran("c1"),
		ends(),
	);
	expect(read(wider)).toEqual([
		"Ran 1 command · 1 s > ls, done, not asked (Ask first)",
		"You allowed this for the turn: permissions",
		"Ran 1 command · 1 s > touch out/a, done, Not asked: within the wider limits that you allowed for this turn",
		"Done",
	]);
	expect(summary(wider)[0]).toBe("No change to a file was reported");
	// A search does nothing to a file.
	const search = shown(
		["turn.started", { preset: "ask" }],
		["tool.started", { tool: "web_search", query: "UMAP" }, "u1"],
		["tool.ended", { tool: "web_search" }, "u1"],
		ends(),
	);
	expect(summary(search)[0]).toBe("This turn changed nothing");
	// While it is on its way the live line says what it does, and that it runs only of a command.
	const now = (data: object, kind = "tool") => {
		const [{ now }] = turns(
			events(
				["turn.started", { preset: "ask" }],
				[`${kind}.started`, data, "u1"],
			),
		);
		return `${now?.doing ?? "Running:"} ${now?.text}`;
	};
	expect(now({ tool: "web_search", query: "UMAP" })).toBe(
		"Searching for “UMAP”",
	);
	expect(now({ tool: "get", server: "ena" })).toBe("Using ena: get");
	expect(now({ command: "ls" }, "command")).toBe("Running: ls");
});

test("words that are not whole say so", () => {
	const turn = shown(
		...begin,
		[
			"message.completed",
			{ text: "The start", partial: true, left_out: 5 },
			"a1",
		],
		ends("interrupted"),
	);
	expect(read(turn)).toEqual([
		"The start",
		"5 characters of this message are left out.",
		"This message broke off here.",
		"Interrupted",
	]);
	const running = shown(
		...begin,
		["message.delta", { text: "end" }, "a1"],
		["notice", { code: "events-left-out" }, "a1"],
	);
	expect(read(running).slice(0, 2)).toEqual([
		"The beginning of this message is not here.",
		"end",
	]);
});

test("the runtime's words are its own, and Studio's are Studio's", () => {
	const turn = shown(
		...begin,
		["error", { message: "stream error, retrying" }],
		[
			"error",
			{
				code: "bad-json",
				message: "Codex sent output that could not be read (bad-json)",
			},
		],
		[
			"notice",
			{ code: "commands-left", message: "One command is still running." },
		],
		ends("failed", { error: "Overloaded" }),
		["error", { message: "Overloaded" }],
	);
	expect(read(turn)).toEqual([
		"The runtime says: stream error, retrying",
		"Codex sent output that could not be read (bad-json)",
		"One command is still running.",
		"Failed: Overloaded",
	]);
	// The runtime ended while nothing ran.
	const idle = shown(...begin, ends(), [
		"error",
		{ code: "process-ended", message: "The Codex process ended" },
		null,
		null,
	]);
	expect(idle.after?.map(line)).toEqual([
		"The runtime stopped. Your next message starts it again.",
	]);
	// One that Studio had to shut down.
	const shut = shown(
		...begin,
		ends("interrupted", { stopped_by: "person", forced_shutdown: true }),
	);
	expect(shut.forced).toBe(true);
});

test("a session that breaks off leaves no turn running", () => {
	const told = [
		...begin,
		runs("c1", "make"),
		[
			"error",
			{
				code: "adapter-stream-ended",
				message: "The runtime's adapter stopped reporting.",
			},
			null,
			null,
		],
		["session.state", { state: "failed" }, null, null],
	] as Told[];
	expect(read(shown(...told))).toEqual([
		`Stopped 1 command > make, stopped, ${UNDER}, How it ended is not known`,
		"The runtime's adapter stopped reporting.",
		"Interrupted",
	]);
	// A turn of a session that goes on again runs.
	const [, next] = turns(
		events(
			...told,
			["session.state", { state: "running" }, null, null],
			["turn.started", { preset: "ask" }, null, "t2"],
		),
	);
	expect(next.state).toBe("running");
});

test("two requests that waited at once waited once", () => {
	const turn = shown(
		...begin,
		asks("p1", "c1"),
		asks("p2", "c2"),
		...denied("p1"),
		...denied("p2"),
		ends(),
	);
	// From the first request to the last answer: seconds 2 to 6 of 8.
	expect(summary(turn).at(-1)).toBe("8 s: worked 4 s, waited for you 4 s");
});

test("approvals that end together are told once, with what the session has now", () => {
	const gone = (id: string): Told => [
		"notice",
		{ code: "approval-suspended", session_approval_id: id },
	];
	const turn = shown(
		["turn.started", { preset: "ask" }],
		gone("k1"),
		gone("k2"),
	);
	expect(turn.parts.map(({ kind }) => kind)).toEqual(["note"]);
	expect(line(turn.parts[0])).toContain("Ask first");
});

test("an approval that ended is told where that was, and by what", () => {
	const place = {
		...PLACE,
		approvals: [
			{
				session_approval_id: "k1",
				from_approval: "p1",
				given_at: "",
				kind: "command",
				rule: {},
			} as SessionApproval,
		],
	};
	const [turn] = turns(
		events(
			...begin,
			asks("p1", "c1"),
			answers("p1", "allow-session"),
			over("p1", "answered"),
			["turn.ended", { status: "completed" }],
			[
				"notice",
				{ code: "approval-revoked", session_approval_id: "k1" },
				null,
				null,
			],
		),
		place,
	);
	expect(turn.parts[0]).toMatchObject({ kind: "record", approval: "k1" });
	expect(turn.after).toEqual([
		expect.objectContaining({
			said: "You took back your approval of",
			became: "revoked",
			of: expect.objectContaining({ command: "pip install" }),
		}),
	]);
	const [refused] = turns(
		events(
			...begin,
			asks("p2", "c1"),
			answers("p2", "deny"),
			[
				"notice",
				{
					code: "approval-revoked",
					session_approval_id: "k1",
					approval_id: "p2",
				},
			],
			over("p2", "answered"),
		),
		place,
	);
	expect(read(refused)[0]).toBe(
		"You denied this: pip install | This also took back your approval for the session.",
	);
});

test("what a card and a record say of the place, the limits and the clock", () => {
	const told = [
		["turn.started", { preset: "project" }],
		asks("p1", "c1", {
			cwd: "/elsewhere",
			command: "echo <secret>",
			agent_signs: [{ at: ["command"], count: 1 }],
		}),
		asks("p2", "c2"),
	] as Told[];
	const session = all(events(...told));
	const [one, two] = waitingOf(session, PLACE);
	expect(one).toMatchObject({ own: 1, about: { folder: "/elsewhere" } });
	expect(two.own).toBeUndefined();
	// The first one that waits is the one that the person has kept waiting.
	expect(turnsOf(session, PLACE)[0].since).toBe(
		Date.parse(session.requests[0].at),
	);
	const [ran1] = turns(
		events(...told, ...once("p1"), runs("c1", "echo <secret>"), ran("c1")),
	);
	const group = ran1.parts.find(({ kind }) => kind === "group");
	expect(group).toMatchObject({ rows: [{ agentSigns: 1 }] });
});

test("a command may have changed a file wherever something let it", () => {
	const changed = (preset: string, ...more: Told[]) =>
		summary(
			shown(
				["turn.started", { preset }],
				runs("c1", "make"),
				...more,
				ran("c1"),
				ends(),
			),
		)[0];
	expect(changed("ask")).toBe("This turn changed nothing");
	expect(changed("project")).toBe("No change to a file was reported");
	expect(
		changed(
			"ask",
			asks("p1", "c1", { about: "sub-command", command: "curl x" }),
			...once("p1"),
		),
	).toBe("No change to a file was reported");
});

test("a command that had run, and whose question went away, may have run again", () => {
	const turn = shown(
		...begin,
		runs("c1", "curl x"),
		asks("p1", "c1", { about: "rerun", command: null }),
		over("p1", "withdrawn", "runtime"),
		ran("c1"),
		ends(),
	);
	expect(read(turn)[1]).toBe(
		"Ran 1 command · 3 s > curl x, done, Ran without your answer, Which limits it had is not known",
	);
});

test("an approval that covered a request leaves no record of its own", () => {
	const turn = shown(
		...begin,
		runs("c1", "pip install"),
		asks("p1", "c1"),
		answers("p1", "allow-once", { source: "session-approval" }),
		over("p1", "covered", "session-approval"),
		ran("c1"),
	);
	expect(read(turn)[0]).toBe(
		`Ran 1 command · 2 s > pip install, done, Allowed by your session approval, ${FREELY}`,
	);
});

test("a denial that did not get there is no denial before the next request", () => {
	const [next] = waitingOf(
		all(
			events(
				...begin,
				asks("p1", "c1"),
				answers("p1", "deny"),
				over("p1", "withdrawn"),
				asks("p2", "c2"),
			),
		),
		PLACE,
	);
	expect(next.earlier).toBeUndefined();
});

test("the end of a turn says what broke off, where anything shows it", () => {
	// A message waited for it when the service stopped.
	const waited = shown(...begin, ends("interrupted"), [
		"input.withdrawn",
		{ message_id: "m2", reason: "service-restarted", text: "Next" },
	]);
	expect(read(waited)).toEqual(["Interrupted: Studio's service stopped"]);
	// A command goes on after a turn that the provider broke off.
	const failed = shown(
		...begin,
		runs("c1", "serve"),
		ends("failed", { error: "Overloaded" }),
	);
	expect(read(failed)[0]).toContain("serve, left");
	// The runtime ended under it: that is said once.
	const at = events(...begin, ends("failed", { error: "It ended" }));
	const died = follow(all(at), {
		...events(["error", { code: "process-ended" }, null, null])[0],
		seq: 9,
		at: at[2].at.replace(".000", ".004"),
	});
	expect(turnsOf(died, PLACE)[0].after).toBeUndefined();
});

test("a turn has not waited longer than it went on", () => {
	const turn = shown(
		...begin,
		asks("p1", "c1"),
		runs("c2", "ls"),
		asks("p2", "c3"),
		...denied("p2"),
		ends("interrupted"),
		over("p1", "turn-ended", "runtime"),
	);
	expect(summary(turn).at(-1)).toBe("7 s: worked 2 s, waited for you 5 s");
});

test("many files are counted, and one that was changed twice is told once", () => {
	const files = (id: string, ...changes: object[]): Told => [
		"file.changed",
		{ status: "completed", changes },
		id,
	];
	const add = (path: string) => ({ path: `/project/${path}`, kind: "add" });
	const [turn] = turns(
		events(
			...begin,
			files("f1", add("a.py"), add("b.py")),
			files("f2", { path: "/project/a.py", kind: "update" }),
			files("f3", { path: "/project/old.py", kind: "delete" }),
			files("f4", ...["c", "d", "e", "f"].map(add)),
			["turn.ended", { status: "completed" }],
		),
	);
	expect(summary(turn).slice(0, 6)).toEqual([
		"Created a.py",
		"Created b.py",
		"Deleted old.py",
		"Created c",
		"Created d",
		"and 2 more files",
	]);
});

test("limits that this window does not know are not said to be limits", () => {
	const [turn] = turns(events(["turn.started", { preset: "gentle" }]));
	expect(turn.limits).toBe("full");
});

test("a time is said as a person would", () => {
	expect([40, 600, 3000, 12_400, 59_700, 64_000, 120_000].map(took)).toEqual([
		"0 s",
		"0.6 s",
		"3 s",
		"12 s",
		"1 min",
		"1 min 4 s",
		"2 min",
	]);
});
