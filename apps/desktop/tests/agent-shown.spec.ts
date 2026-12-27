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
	expect(read(question)[0]).toBe("You answered this: Codex asks a question");
	const [permissions] = turns(recorded("permissions"));
	expect(read(permissions)[0]).toBe(
		"You allowed this once: Grant extra permissions",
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
	expect(command).not.toHaveProperty("where");
	// The difference is at the change itself, and the command at the one that ran.
	const [files] = waitingOf(asking("file-change"), PLACE);
	expect(files).toMatchObject({
		kind: "files",
		command: "notes.md",
		about: { changes: [{ kind: "add", difference: "+# Notes\n" }] },
	});
	const [host] = waitingOf(asking("network-request"), PLACE);
	expect(host).toMatchObject({
		command: "sleep",
		about: { how: "rerun", host: "example.invalid" },
	});
	const [tool] = waitingOf(asking("mcp-tool-approval"), PLACE);
	expect(tool).toMatchObject({
		kind: "tool",
		about: { server: "isd", input: { command: "models.predict" } },
	});
	// A question takes no yes: it has only the answers that it has.
	const [question] = waitingOf(asking("question"), PLACE);
	expect(question).toMatchObject({
		kind: "question",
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

test("a command whose end nobody told says so once its turn is over", () => {
	const [turn] = turns(
		events(...begin, runs("c1", "serve"), [
			"turn.ended",
			{ status: "completed" },
		]),
	);
	expect(read(turn)).toEqual([
		"Stopped 1 command > serve, stopped, not asked (Work in this project), How it ended is not known",
		"Done",
	]);
	// It may have changed files, and these limits let it.
	expect(summary(turn)[0]).toBe("No change to a file was reported");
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
