// What the panel draws of a session that is known from its events alone (`src/workspace/agent/shown.ts`), first of what the service
// really sent (`packaging/record_agent_events.py`), and then of what no recording has.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
	BridgeEvent,
	NoticeData,
	SessionApproval,
} from "../src/agent-bridge/types";
import { cardOf, foldersOpened } from "../src/workspace/agent/card";
import {
	answeredIn,
	type Followed,
	follow,
	idOfAnswer,
	NOTHING,
} from "../src/workspace/agent/follow";
import type { Part, Turn } from "../src/workspace/agent/session";
import { howOf, took, turnsOf, waitingOf } from "../src/workspace/agent/shown";
import { summaryOf, toldBefore } from "../src/workspace/agent/summary";
import { endedAs, foundAs } from "../src/workspace/agent/telling";
import { becauseOf } from "../src/workspace/agent/words";

const PLACE = { folder: "/project", approvals: [] as SessionApproval[] };
const CODEX = { ...PLACE, runtime: { name: "Codex" } };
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
					[text, state, how, preset && `not asked (${preset})`, note]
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
	summaryOf(turn, "OpenAI", CODEX).map(({ text }) =>
		renderToStaticMarkup(text)
			.replace(/<[^>]*>/g, "")
			.replaceAll("&#x27;", "'"),
	);
const turns = (events: readonly BridgeEvent[], place = PLACE) =>
	turnsOf(all(events), place);

const UNCHANGED = "This turn changed nothing";
const UNSEEN = "Files may have changed";
/** Of a command whose limits let it write nothing. */
const UNREPORTED = "No change was reported";
const HELD =
	"The limits let no command write, unless your own Codex settings allow it";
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
		UNREPORTED,
		"Ran 1 command",
		HELD,
		"Worked 21 s",
	]);
});

test("a command that was allowed stands under the answer that let it run", () => {
	const [once] = turns(recorded("request-allowed-once"));
	expect(read(once)).toEqual([
		"You allowed this once: touch one.txt",
		"Ran 1 command · 4 s > touch one.txt, done, Ran without this session's limits",
		"Done.",
		"Done",
	]);
	// That nobody has reported a change is left out: it reads as if there were none, and the line after it says that nobody can tell.
	// Nor is it counted twice.
	expect(summary(once)).toEqual([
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

test("what a session says before the first message stands with the first turn", () => {
	const early = (code: string, message: string): Told => [
		"notice",
		{ code, message },
		null,
		null,
	];
	const [first, second] = turns(
		events(
			early("runtime-config", "Your own servers are on."),
			early("skills-not-loaded", "No skills."),
			...begin,
			ran("c1"),
			ends(),
			early("commands-left", "One is left."),
			["input.sent", { message_id: "m2", text: "More" }, null, "t2"],
			["turn.started", { preset: "project" }, null, "t2"],
			early("commands-left", "Two are there."),
		),
	);
	// What the person's own runtime brings along is for the settings.
	expect(read(first)[0]).toBe("No skills.");
	expect(JSON.stringify(first)).not.toContain("Two are there.");
	expect(JSON.stringify(second)).toContain("Two are there.");
	expect(JSON.stringify(first)).toContain("One is left.");
	expect(JSON.stringify(second)).not.toMatch(/skills|left/);
});

test("of what a session says before the first message only what a person can use is told", () => {
	const early = (kind: "notice" | "error", data: object): Told => [
		kind,
		data as NoticeData,
		null,
		null,
	];
	const starts = (server: string, status: string, why = "") =>
		early("notice", {
			code: "mcpServer/startupStatus/updated",
			message: `MCP server ${server}: ${status}${why}`,
			server,
			status,
		});
	const again = (nothing_lost: boolean) =>
		early("notice", {
			code: "thread-started-again",
			message: "Codex holds no record of this session's thread.",
			nothing_lost,
		});
	const [turn] = turns(
		events(
			starts("isd", "starting"),
			starts("blast", "starting"),
			starts("isd", "ready"),
			starts("blast", "failed", " (No such file)"),
			early("error", { code: "unparseable-output", message: "Lost." }),
			early("error", { code: "process-ended", message: "It ended." }),
			again(true),
			early("notice", { code: "warning", message: "Unknown model." }),
			...begin,
			ends(),
		),
	);
	expect(turn.parts.map(line)).toEqual([
		"MCP server blast: failed (No such file)",
		"Lost.",
		"The runtime says: Unknown model.",
	]);
	// What was lost before the turn has nothing to do with what the turn changed.
	expect(turn.unheard).toBeUndefined();
	const [anew] = turns(events(again(false), ...begin, ends()));
	expect(anew.parts.map(line)).toEqual([
		"The agent has nothing of what was said here before.",
	]);
});

test("what was denied never counts as run", () => {
	const [denied] = turns(recorded("request-denied"));
	expect(read(denied)).toEqual([
		"You denied this: touch one.txt | “Do not add files.”",
		"I did not make the file.",
		"Done",
	]);
	expect(summary(denied).slice(0, 2)).toEqual([UNCHANGED, "1 command denied"]);
	const [stopped] = turns(recorded("request-denied-and-stopped"));
	expect(read(stopped)).toEqual([
		"You denied this: touch one.txt",
		"Stopped by you",
	]);
});

test("what became of the reason for a denial stands at its record, and nowhere else", () => {
	const events = recorded("request-denied");
	const at = events.findIndex(
		({ kind, data }) => kind === "notice" && data.code === "reason-sent",
	);
	const sent = events[at];
	if (sent?.kind !== "notice") throw new Error("no reason was sent");
	const first = sent.data.approval_id;
	/** The same is asked again in the turn, and waits. */
	const again = events.flatMap((event): BridgeEvent[] =>
		event.kind === "approval.requested"
			? [{ ...event, data: { ...event.data, approval_id: "again" } }]
			: [],
	);
	const session = (notice?: object) => {
		const then = notice && {
			...sent,
			data: { approval_id: first, ...notice },
		};
		return all(
			[
				...events.slice(0, at + 1),
				...(then ? [then as BridgeEvent] : []),
				...again,
				...events
					.slice(at + 1)
					.filter(({ kind }) => !/^(turn|session)\./.test(kind)),
			].map((event, i) => ({ ...event, seq: i + 1 }) as BridgeEvent),
		);
	};
	const record = (notice?: object) => {
		const [turn] = turnsOf(session(notice), PLACE);
		const [part, ...others] = turn.parts.filter(
			({ kind }) => kind === "record",
		);
		expect(others).toEqual([]);
		return part.kind === "record" ? part : undefined;
	};
	const askedAgain = (notice?: object) =>
		waitingOf(session(notice), PLACE).map(({ id, earlier }) => ({
			id,
			earlier: earlier?.replace(/\d\d:\d\d/, "00:00"),
		}));
	const denied = "You denied this at 00:00";
	const why = "Do not add files.";
	const whyAs = "I said no to your request to run a command. My reason: …";
	expect(record()).toMatchObject({ why, whyAs, doubt: undefined });
	expect(askedAgain()).toEqual([{ id: "again", earlier: `${denied}: ${why}` }]);

	const lost = { code: "reason-not-delivered", message: "It is lost." };
	const doubt = "Your reason did not reach the agent.";
	expect(record(lost)).toMatchObject({ why, whyAs: undefined, doubt });
	expect(askedAgain(lost)).toEqual([
		{
			id: "again",
			earlier: `${denied}, but your reason did not reach the agent: ${why}`,
		},
	]);

	const maybe = { code: "reason-not-delivered", may_have_arrived: true };
	const unsure = "Studio does not know whether your reason reached the agent.";
	expect(record(maybe)).toMatchObject({ why, whyAs, doubt: unsure });
	expect(askedAgain(maybe)).toEqual([
		{
			id: "again",
			earlier: `${denied}, and Studio does not know whether your reason reached the agent: ${why}`,
		},
	]);

	// Of another request it says nothing here.
	expect(record({ ...lost, approval_id: "again" })).toMatchObject({
		why,
		whyAs,
		doubt: undefined,
	});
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
		"Changed 1 file > notes.md, done",
		"Written.",
		"Done",
	]);
	expect(summary(files)[0]).toBe("Created notes.md");
	const [tool] = turns(recorded("mcp-tool-approval"));
	expect(read(tool).slice(0, 2)).toEqual([
		"You allowed this once: isd: workspace_command",
		"Used 1 tool · 4 s > isd: workspace_command, done",
	]);
	// Studio's own one only reads. What another server's tool does to files, only the tool knows.
	expect(summary(tool)[0]).toBe(UNCHANGED);
	const [lab] = turns(
		recorded("mcp-tool-approval").map((event) =>
			JSON.parse(JSON.stringify(event).replaceAll('"isd"', '"lab"')),
		),
	);
	expect(summary(lab)).toContainEqual(
		expect.stringMatching(
			/^Used .*Studio cannot tell what that tool changed or sent\.$/,
		),
	);
	expect(summary(lab)).not.toContain(UNCHANGED);
	const [question] = turns(recorded("question"));
	// With what there was to choose from.
	expect(read(question)[0]).toBe(
		"You answered “Blue”: Which colour should the plot use?\n• Blue: As in the last figure\n• Grey: For print",
	);
	const [permissions] = turns(recorded("permissions"));
	expect(read(permissions)[0]).toBe(
		"You allowed this for the turn: Grant extra permissions",
	);
	expect(summary(permissions)).toHaveLength(2);
	// What a grant let happen nobody has seen: the summary says that there was one.
	expect(summary(permissions)[0]).toBe(
		"You let every command use the network and write anywhere in out, in the project folder. Studio cannot tell what they read, wrote or reached.",
	);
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
			changes: [{ kind: "add", difference: "# Notes\n" }],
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
		"Ran 2 commands; used 1 tool > ls, done, not asked (Work in this project) > python a.py, failed, not asked (Work in this project) > Searched for “UMAP”, done, not asked (Work in this project)",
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
	expect(summary(turn).slice(0, 2)).toEqual([UNSEEN, "1 command left running"]);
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
		"Lost track of 1 command; lost track of 1 tool > serve, lost, not asked (Work in this project), It may still be running > fetch, lost, not asked (Work in this project)",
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
	expect(summary(refused).slice(0, 2)).toEqual([UNCHANGED, "1 command denied"]);
	// A part of its output is not there.
	expect(
		read(row("completed", { output: "a", left_out: 12_345 }))[0],
	).toContain("12,345 characters of its output are left out");
	// Under these limits nothing it does is held.
	expect(summary(row("completed", {}, "full"))[0]).toBe(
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
	expect(summary(turn)[0]).toBe("1 command may have run");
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
const BLOCKED = "This session's limits stopped it";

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
		"Cancelled: curl x",
		"Stopped by you",
	]);
	expect(summary(cancelled).slice(0, 2)).toEqual([
		UNSEEN,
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
		`Ran 1 command · 2 s > curl x, done, ${FREELY}`,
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
		`Ran 1 command · 5 s > pip install, done, ${FREELY}`,
		`You denied this: ${type}`,
		"Done",
	]);
	expect(summary(both)[1]).toBe(FREE);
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
	expect(summary(part)[0]).toBe(FREE);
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
		"Ran 1 command · 1 s > pip install, done, Ran without your answer, Which limits it had is not known",
		"Done",
	]);
	expect(summary(turn)[0]).toBe(FREE);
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
		"Not answered: pip install",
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
	expect(read(turn)).toEqual(["Cancelled: pip install", "Stopped by you"]);
	// A Stop that came before the answer was handed over.
	const quick = shown(
		...begin,
		asks("p1", "c1"),
		answers("p1", "allow-once"),
		over("p1", "stopped", "void"),
		stopped,
	);
	expect(read(quick)[0]).toBe("Cancelled: pip install");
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

test("nothing that a request says is lost on the way to its card", () => {
	const about = (...told: Told[]) =>
		waitingOf(all(events(...begin, ...told)), PLACE)[0];
	const of = (kind: string, detail: object, item: string | null = null) =>
		about(wants("p", kind, detail, item));
	expect(
		of("command", {
			about: "start",
			command: "make",
			cwd: "/project",
			environment: "remote-gpu-7",
			permissions: { network: { enabled: true } },
			network: { host: "rfam.org", protocol: "socks5" },
		}).about,
	).toMatchObject({
		command: "make",
		folder: "/project",
		environment: "remote-gpu-7",
		wants: { network: { enabled: true } },
		host: "rfam.org",
		protocol: "socks5",
	});
	// What is typed goes with the command that gets it, and with what that printed last.
	expect(
		about(
			runs("c", "conda install x"),
			["command.output", { text: "Total: 28 MB\n\nProceed ([y]/n)? " }, "c"],
			wants("p", "command", { about: "input", command: "write_stdin y" }, "c"),
		).about,
	).toMatchObject({
		how: "input",
		within: "conda install x",
		said: "Total: 28 MB\nProceed ([y]/n)? ",
	});
	expect(
		of("file-change", {
			grant_root: "/data",
			changes: [
				{ path: "a", kind: "add", diff: "+# A\n+- one\n+\n++ two\n" },
				{ path: "d", kind: "delete", diff: "-# A\n-+ one" },
				// Without the bridge's marks, these are the file's own.
				{ path: "e", kind: "add", diff: "+ one\ntwo\n" },
				{ path: "f", kind: "add", diff: "" },
				{ path: "g", kind: "add", diff: "+ one\ntwo" },
				{ path: "h", kind: "update", diff: "+ one\n+ two\n" },
				{ path: null, kind: "delete" },
				{ path: "", kind: "delete" },
				{
					path: "b",
					kind: "update",
					move_to: "c",
					diff: "@@ -1 +1 @@\n-x\n+y\n\nMoved to: c",
				},
			],
		}).about,
	).toEqual({
		kind: "files",
		folder: "/data",
		changes: [
			{ path: "a", kind: "add", difference: "# A\n- one\n\n+ two\n" },
			{ path: "d", kind: "delete", difference: "# A\n+ one" },
			{ path: "e", kind: "add", difference: "+ one\ntwo\n" },
			{ path: "f", kind: "add", difference: "" },
			{ path: "g", kind: "add", difference: "+ one\ntwo" },
			{ path: "h", kind: "update", difference: "+ one\n+ two\n" },
			{ kind: "delete" },
			{ kind: "delete" },
			{ path: "b", kind: "update", to: "c", difference: "@@ -1 +1 @@\n-x\n+y" },
		],
	});
	// A tool that the service could not name is still one: a yes answers it, and what it gets is shown.
	const unnamed = of("mcp-elicitation", {
		server: "ena",
		message: "Allow ena to run a tool?",
		meta: { codex_approval_kind: "mcp_tool_call", tool_params: { id: "X1" } },
	});
	expect(unnamed.about).toEqual({
		kind: "tool",
		server: "ena",
		input: { id: "X1" },
		says: "Allow ena to run a tool?",
	});
	expect(unnamed.command).toBe("ena: a tool that was not named");
	// A form and an address, with what they ask for.
	expect(
		of("mcp-elicitation", {
			server: "ena",
			message: "Who asks?",
			url: "https://example.org/sign",
			requested_schema: {
				properties: {
					mail: { title: "E-mail", description: "for the receipt" },
					kind: { enum: ["person", "group"] },
					rest: {
						oneOf: [
							{ const: "keep", title: "Keep all" },
							{ const: "drop", title: "Delete all" },
							{ const: "ask" },
						],
					},
					where: { type: "array", items: { enum: ["here", "there"] } },
					who: { items: { anyOf: [{ const: 1, title: "A" }] } },
				},
			},
		}).about,
	).toEqual({
		kind: "question",
		asks: [
			"Who asks?",
			"https://example.org/sign",
			"It asks for:\n• E-mail: for the receipt\n• kind: one of person, group\n• rest: one of Keep all, Delete all, ask\n• where: any of here, there\n• who: any of A",
		],
	});
	expect(
		of("user-input", {
			questions: [
				{
					question: "Which?",
					options: [{ label: "Blue\n• Red" }, "Grey", { x: 1 }],
					multiSelect: true,
				},
				{ header: "Key", isSecret: true },
				{ ask: "in another form" },
				"as a text",
			],
		}).about,
	).toEqual({
		kind: "question",
		secret: true,
		asks: [
			// No choice can pass for two.
			'Which?\n• Blue • Red\n• Grey\n• { "x": 1 }\nMore than one can be chosen.',
			"Key",
			"ask: in another form",
			"as a text",
		],
	});
	// Its choices are answers of their own only where one of them answers all of it, and nothing in them needs a sign.
	const BLUE = { label: "Blue", description: "As before" };
	const choiceOf = (more: object, ...others: object[]) => {
		const it = {
			id: "it",
			question: "Which?",
			options: [BLUE, { label: "Red" }],
		};
		const { about } = of("user-input", {
			questions: [{ ...it, ...more }, ...others],
		});
		return about?.kind === "question" ? about.choice : "no question";
	};
	expect(choiceOf({ header: "Colour", isOther: true })).toEqual({
		question: "Which?",
		of: [{ label: "Blue", says: "As before" }, { label: "Red" }],
	});
	// A space that keeps words together is no hidden character.
	expect(choiceOf({ options: [BLUE, { label: "104\u00a0nt" }] })).toMatchObject(
		{ of: [BLUE.label, "104\u00a0nt"].map((label) => ({ label })) },
	);
	// What Studio does not know of a choice stands in the text, for then nothing is pressed.
	const { about: withMore } = of("user-input", {
		questions: [
			{
				id: "it",
				question: "Which?",
				options: [BLUE, { label: "Red", preview: "a\nb" }],
			},
		],
	});
	expect(withMore).toMatchObject({
		asks: ['Which?\n• Blue: As before\n• Red (preview: "a\\nb")'],
	});
	for (const [more, ...others] of [
		[{ multiSelect: true }],
		[{ isSecret: true }],
		[{ id: undefined }],
		[{ question: undefined }],
		[{ question: "", header: "Colour" }],
		[{ options: [] }],
		[{ options: null }],
		[{ options: [BLUE, BLUE] }],
		[{ options: [BLUE, "Red"] }],
		[{ options: [BLUE, { label: " " }] }],
		[{ options: [BLUE, { label: "Red", preview: "a" }] }],
		[{ options: [BLUE, { label: "Red", description: 1 }] }],
		[{ options: [BLUE, { label: "R\u202eed" }] }],
		[{ options: [BLUE, { label: "Red", description: "<secret>" }] }],
		[{}, { id: "b", question: "And?" }],
	] as [object, ...object[]][])
		expect(choiceOf(more, ...others), JSON.stringify(more)).toBeUndefined();
	// What its title says already is not said again, and anything else is.
	const own = (title: string, command: unknown, targets: unknown[]) => {
		const [name, data, ...at] = wants("p", "workspace", { command, targets });
		const { about: is } = about([name, { ...data, title }, ...at] as Told);
		return is?.kind === "workspace"
			? is.facts.map(({ name, value }) => `${name} ${value}`)
			: undefined;
	};
	const FIGURE = "Delete Figure-2";
	expect(own(FIGURE, { name: "delete" }, ["Figure-2"])).toEqual([]);
	expect(own(FIGURE, { name: "replace" }, ["Figure-2", "Figure-3"])).toEqual([
		"Command name: replace",
		"Changes - Figure-2\n- Figure-3",
	]);
	expect(own(FIGURE, { name: "delete", versions: 3 }, [])).toEqual([
		"Command name: delete\nversions: 3",
	]);
	// Each has a place of its own in the title: the name of one is not said by a longer one, nor by another of its name.
	const LOOP = "Delete Stem loop";
	for (const [title, ...targets] of [
		[LOOP, "Stem", "Stem loop"],
		[LOOP, "Stem"],
		[LOOP, "loop"],
		[LOOP, "Stem", "loop"],
		[FIGURE, "Figure-2", "Figure-2"],
	])
		expect(own(title, { name: "delete" }, targets), title).toHaveLength(1);
	expect(own(LOOP, undefined, ["Stem loop"])).toEqual([]);
	// What is done is its first word, and not a part of a name.
	expect(
		own("Delete Restore point", { name: "restore" }, ["Restore point"]),
	).toEqual(["Command name: restore"]);
	// To take something away is no mere change.
	const before = (command: unknown) => {
		const { about } = of("workspace", { command, targets: [] });
		return about?.kind === "workspace" ? about.before : "no such request";
	};
	expect(before({ name: "delete" })).toBe("deletes something of yours");
	expect(before({ op: "artifacts.remove" })).toBe("removes something of yours");
	expect(before({ op: "artifacts.register" })).toBeUndefined();
	expect(before(undefined)).toBeUndefined();
	for (const like of ["Figure", "2", "Figure-20", { name: "Figure-2" }])
		expect(own(FIGURE, undefined, [like])).toHaveLength(1);
	// Where the service counted them and found none in what is asked, the agent wrote none; where it did not count, nobody knows.
	const run = { about: "start", command: "make" };
	expect(of("command", { ...run, agent_signs: [] }).own).toBe(0);
	expect(of("command", run).own).toBeUndefined();
	// The signs of a hidden part are counted wherever the card shows them.
	const signs = (at: string[]) => [{ at, count: 2 }];
	expect(
		of("permissions", {
			permissions: {},
			agent_signs: signs(["permissions", "fileSystem"]),
		}).own,
	).toBe(2);
	expect(
		of("tool", {
			tool: "t",
			arguments: { id: 1 },
			agent_signs: signs(["arguments", "id"]),
		}).own,
	).toBe(2);
	// What it gets was looked up in its call then, where nobody counted for the request.
	expect(of("tool", { tool: "t", agent_signs: [] }).own).toBeUndefined();
	expect(
		of("mcp-elicitation", { tool: "t", meta: {}, agent_signs: [] }).own,
	).toBeUndefined();
	expect(
		of("mcp-elicitation", {
			tool: "t",
			meta: { tool_params: { id: 1 } },
			agent_signs: signs(["meta", "tool_params", "id"]),
		}).own,
	).toBe(2);
	const job = (title: string, parameters?: object) => {
		const [name, data, ...at] = wants("p", "workspace", {
			command: { op: "jobs.submit", parameters },
			agent_signs: signs(["command", "parameters"]),
		});
		return about([name, { ...data, title }, ...at] as Told).own;
	};
	expect(job("Run a job.")).toBe(2);
	// Its sentence is Studio's, in which nobody counted.
	expect(job("Predict with <secret>.")).toBeUndefined();
	// Nor did anybody count in what is left out of a list.
	expect(job("Run.", { records: ["a", "… 9 more …"] })).toBeUndefined();
});

test("what the person let it type, and what nobody knows, is counted in the turn", () => {
	const yes = (id: string, kind: string, detail: object): Told[] => [
		wants(id, kind, detail),
		answers(id, "allow-once"),
		over(id, "answered"),
	];
	const turn = shown(
		...begin,
		...yes("p", "command", { about: "input", command: "write_stdin y" }),
		...yes("q", "spell", { word: "a" }),
		ends(),
	);
	const lines = summary(turn);
	expect(lines).toContain(
		"You let it type into a running command. Studio cannot tell what that did.",
	);
	expect(lines).toContain(
		"You allowed 1 request that Studio does not know. It cannot tell what that did.",
	);
});

test("an address that an approval for the session let it reach is told in the turn that reached it", () => {
	const turn = shown(
		...begin,
		wants("p", "command", {
			about: "connection",
			network: { host: "rfam.org" },
		}),
		answers("p", "allow-session", {
			source: "session-approval",
			session_approval_id: "s1",
		}),
		over("p", "covered", "session-approval"),
		ends(),
	);
	expect(turn.reached).toEqual(["rfam.org"]);
	expect(summary(turn).slice(0, 1)).toEqual([
		"You let it reach rfam.org. Studio cannot tell what was sent there.",
	]);
});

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
	// The same command with more access, or in another place, is another request.
	const make = { about: "start", command: "make" };
	for (const more of [
		{ permissions: { network: { enabled: true } } },
		{ environment: "remote-gpu-7" },
		{ network: { host: "rfam.org" } },
	]) {
		expect(again("command", make, { ...make, ...more })).toEqual([
			"next",
			false,
		]);
		expect(
			again("command", { ...make, ...more }, { ...make, ...more }),
		).toEqual(["again", true]);
	}
	// One of a kind that the window does not know goes by all that it says.
	expect(again("spell", { word: "a" }, { word: "b" })).toEqual(["next", false]);
	expect(again("spell", { word: "a" }, { word: "a" })).toEqual(["again", true]);
	const ask = (question: string) => ({ questions: [{ question }] });
	expect(again("user-input", ask("Blue?"), ask("Grey?"))).toEqual([
		"next",
		false,
	]);
});

/** Each with the sentence that the service has for it (`workspace/words.py`). */
test("a job's card has all that the job gets, and nothing twice", () => {
	const PROJECT = "isd://3f6c1a52-0d6b-4b53-9a5e-1c2f7d3b8a90";
	const given = (
		title: string,
		command: object,
		targets: readonly unknown[] = [],
	) => {
		const [name, data, ...at] = wants("p", "workspace", { command, targets });
		const [one] = waitingOf(
			all(events(...begin, [name, { ...data, title }, ...at] as Told)),
			PLACE,
		);
		if (one.about?.kind !== "job") throw new Error("no job");
		return [one.about.does, ...(one.about.given?.split("\n") ?? [])];
	};
	const submits = (operation: string, parameters: object, device = "cpu") => ({
		op: "jobs.submit",
		operation,
		parameters,
		device,
	});
	const records = [
		{ id: "r1", sequence: "GGGAAACCC" },
		{ id: "r 2: x", sequence: "ACGU" },
	];
	const PREDICT =
		"Predict 2 sequences with 10M-Alpha (revision 1f0c2d94), on this computer's CPU.";
	const predict = { model: "10M-Alpha", workflow: "rna_class", records };
	expect(given(PREDICT, submits("models.predict", predict))).toEqual([
		"run",
		"workflow: rna_class",
		"r1: GGGAAACCC",
		'"r 2: x": ACGU',
	]);
	// Another device or model than the sentence has is told.
	expect(
		given(PREDICT, submits("models.predict", { model: "10M" }, "cuda")),
	).toEqual(["run", "model: 10M", "device: cuda"]);
	expect(given(PREDICT, submits("models.predict", { device: "mps" }))).toEqual([
		"run",
		"device: mps",
	]);
	expect(given(PREDICT.replace("CPU", "GPU"), submits("", {}, "mps"))).toEqual([
		"run",
	]);
	expect(
		given(PREDICT.replace("CPU", "GPU (cuda:1)"), submits("", {}, "cuda:1")),
	).toEqual(["run"]);
	// Of a long list the service gives the first and the last, and between them how many more there are. Three of them stand for it,
	// and those that the service did give are counted too.
	const some = (n: number) =>
		Array.from({ length: n }, (_, i) => ({ id: `s${i}`, sequence: "ACGU" }));
	const list = (...records: unknown[]) =>
		given(PREDICT, submits("models.predict", { records }));
	expect(list(...some(17), "… 461 more …", ...some(2))).toEqual([
		"run",
		"s0: ACGU",
		"s1: ACGU",
		"s2: ACGU",
		"… 477 more, not shown here …",
	]);
	expect(list(...some(1), "… 9 more …")).toEqual([
		"run",
		"s0: ACGU",
		"… 9 more, not shown here …",
	]);
	// One that is whole is shown whole.
	expect(list(...some(19))).toHaveLength(20);
	// Any other word among them is shown as it came.
	expect(list(...some(1), "and more").join()).toContain("and more");
	// A record with more than its sequence is shown whole.
	expect(
		given(
			PREDICT,
			submits("models.predict", { records: [{ ...records[0], group: "a" }] }),
		).join("\n"),
	).toContain("group: a");
	const TRAIN =
		"Train a probe on dataset 7 (120 records) with 10M-Alpha (revision 1f0c2d94), on this computer's CPU.";
	const train = {
		dataset_id: 7,
		model: "10M-Alpha",
		epochs: 50,
		split: { strategy: "random", seed: 42 },
	};
	const DATASET = `${PROJECT}/dataset/7?v=12-0011223344`;
	expect(
		given(TRAIN, submits("probes.train", train), [DATASET]).join("\n"),
	).toBe("run\nepochs: 50\nsplit:\n  strategy: random\n  seed: 42");
	// What it reads besides is told, with the version that it is pinned at.
	expect(
		given(TRAIN, submits("probes.train", train), [
			DATASET,
			`${PROJECT}/dataset/70`,
			`${PROJECT}/artifact/7`,
		]).slice(-3),
	).toEqual([
		"uses:",
		`  - ${PROJECT}/dataset/70`,
		`  - ${PROJECT}/artifact/7`,
	]);
	const COMPARE =
		"Compare the held-out results of jobs 3, 12, 40, on this computer's CPU.";
	const jobs = [3, 12, 40].map((id) => `${PROJECT}/job/${id}`);
	expect(
		given(COMPARE, submits("bench.compare", { job_ids: [3, 12, 40] }), jobs),
	).toEqual(["run"]);
	expect(
		given(COMPARE, submits("bench.compare", { job_ids: [3, 12] }), [
			...jobs,
			`${PROJECT}/job/4`,
		]),
	).toEqual(["run", "job_ids: 3, 12", "uses:", `  - ${PROJECT}/job/4`]);
	const CANCEL =
		"Cancel job 12, which another agent session submitted: train a probe on dataset 7 (120 records) with 10M-Alpha.";
	expect(given(CANCEL, { op: "jobs.cancel" }, [jobs[1]])).toEqual(["cancel"]);
	expect(given(CANCEL, { op: "jobs.cancel" }, [jobs[0]])).toEqual([
		"cancel",
		`uses:`,
		`  - ${jobs[0]}`,
	]);
	// Of many jobs the sentence says how many, and the block which, as far as the service gives them.
	const many = Array.from({ length: 200 }, (_, i) => i + 1);
	const LONG =
		"Compare the held-out results of 200 jobs, on this computer's CPU.";
	const cut = (list: readonly unknown[]) => [
		...list.slice(0, 17),
		"… 181 more …",
		...list.slice(-2),
	];
	const these = cut(many.map((id) => `${PROJECT}/job/${id}`));
	const compares = (job_ids: unknown, title = LONG) =>
		given(title, submits("bench.compare", { job_ids }, "auto"), these);
	expect(compares(cut(many))).toEqual([
		"run",
		"job_ids: 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, … 181 more …, 199, 200",
	]);
	expect(compares(cut(many.map((id) => ({ id })))).join()).toContain("id: 17");
	// The sentence counts each of them once.
	expect(compares([7, 8, 7, 7]).slice(0, 3)).toEqual([
		"run",
		"job_ids: 7, 8",
		"uses:",
	]);
	// Where they stand nowhere else, what the job reads has them.
	const OTHER = "Run a job, on this computer's CPU.";
	expect(compares(undefined, OTHER).slice(0, 3)).toEqual([
		"run",
		"uses:",
		`  - ${PROJECT}/job/1`,
	]);
	expect(compares(undefined, OTHER)).toContain("  - … 181 more …");
	// Whatever else there is stands there too, under any name.
	expect(
		given(CANCEL, {
			op: "jobs.cancel",
			name: "other",
			state: "odd",
			started_at: "then",
			constructor: "a",
		}),
	).toEqual([
		"cancel",
		"name: other",
		"constructor: a",
		"state: odd",
		"started_at: then",
	]);
	expect(given(CANCEL, { op: "jobs.cancel" }, null as never)).toEqual([
		"cancel",
	]);
	// How far it is the card says, and not as a thing that it is given.
	const started_at = "2026-07-04T09:30:00Z";
	const [is] = waitingOf(
		all(
			events(
				...begin,
				wants("p", "workspace", {
					command: { op: "jobs.cancel", state: "running", started_at },
				}),
			),
		),
		PLACE,
	);
	expect(is.about).toEqual({
		kind: "job",
		does: "cancel",
		state: "running",
		started: Date.parse(started_at),
	});
});

test("a job that was asked for and never ran is counted as that", () => {
	const told = (op: string, ...then: Told[]) => {
		const [turn] = turns(
			events(
				...begin,
				wants("p1", "workspace", { command: { op } }, "turn-1"),
				...then,
				ends(),
			),
		);
		return turn;
	};
	const denied = told(
		"jobs.submit",
		answers("p1", "deny"),
		over("p1", "answered"),
	);
	expect(summary(denied).join()).toContain("1 job denied");
	// Of a job that the person did not let it cancel nothing has changed.
	const kept = told(
		"jobs.cancel",
		answers("p1", "deny"),
		over("p1", "answered"),
	);
	expect(summary(kept).join()).toContain("1 request denied");
	expect(
		summary(told("jobs.submit", over("p1", "stopped", "void"))).join(),
	).toContain("1 job not started");
	// Another window can have said yes: nothing is claimed of it.
	for (const op of ["jobs.submit", "jobs.cancel"]) {
		const gone = told(op, over("p1", "withdrawn", "studio"));
		expect(read(gone)[0]).toBe(
			"Closed: it no longer waits for an answer: workspace",
		);
		expect(summary(gone).join()).not.toMatch(/job|request|changed nothing/);
	}
});

test("Studio's own tools for jobs are named where no record says what came of them", () => {
	const uses = (tool: string, id = tool, server = "isd"): Told[] => [
		["tool.started", { tool, server }, id],
		["tool.ended", { tool, server, status: "completed" }, id],
	];
	const told = (...then: Told[]) =>
		summary(shown(...begin, ...then, ends())).join();
	const asks = (op: string, id = "p1") => [
		wants(id, "workspace", { command: { op } }),
		...once(id),
	];
	// Each asked, and the record has it.
	expect(told(...uses("jobs_submit"), ...asks("jobs.submit"))).not.toContain(
		"isd",
	);
	expect(told(...uses("jobs_cancel"), ...asks("jobs.cancel"))).not.toContain(
		"isd",
	);
	// With a grant a session submits without a question, and its own job it cancels without one. That is not nothing.
	for (const tool of ["jobs_submit", "jobs_cancel"]) {
		const unasked = told(...uses(tool));
		expect(unasked).toContain(`Used isd: ${tool}.`);
		expect(unasked).not.toContain(UNCHANGED);
	}
	// One of two was asked about; and what was asked about one of them says nothing of the other.
	expect(
		told(
			...uses("jobs_submit"),
			...asks("jobs.submit"),
			...uses("jobs_submit", "u2"),
		),
	).toContain("Used isd: jobs_submit.");
	expect(told(...uses("jobs_submit"), ...asks("jobs.cancel"))).toContain(
		"Used isd: jobs_submit.",
	);
	// Those that only read have changed nothing, and another server's of the same name could have done anything.
	for (const tool of ["jobs_status", "jobs_result", "jobs_logs", "jobs_list"]) {
		expect(told(...uses(tool))).not.toContain("Used isd");
		expect(told(...uses(tool, tool, "lab"))).toContain(`Used lab: ${tool}.`);
	}
	expect(told(...uses("jobs_erase"))).toContain("Used isd: jobs_erase.");
	// What an agent reads before it submits a job, and after it.
	for (const tool of [
		"describe",
		"command",
		"changes",
		"state",
		"get",
		"list",
		"resolve",
	])
		expect(told(...uses(`workspace_${tool}`))).not.toContain("Used isd");
	// A question that still waits when the turn is over is on its card, and speaks for its own job alone.
	const waiting = (op: string) => wants("p1", "workspace", { command: { op } });
	expect(told(...uses("jobs_submit"), waiting("jobs.submit"))).not.toContain(
		"isd",
	);
	expect(told(...uses("jobs_cancel"), waiting("jobs.submit"))).toContain(
		"Used isd: jobs_cancel.",
	);
});

test("a job that was allowed is counted, unless it could not be done", () => {
	const told = (op: string, ...then: Told[]) =>
		shown(
			...begin,
			wants("p1", "workspace", { command: { op } }),
			...once("p1"),
			...then,
			ends(),
		);
	const notes = (code: string, more: object = {}): Told => [
		"notice",
		{ code, message: "The dataset is gone.", approval_id: "p1", ...more },
	];
	const record = (turn: Turn) =>
		turn.parts.find((part) => part.kind === "record");
	const submitted = told("jobs.submit");
	expect(summary(submitted)).toContain("Submitted 1 job");
	expect(summary(submitted)).not.toContain(UNCHANGED);
	expect(summary(told("jobs.cancel"))).toContain("Cancelled 1 job");
	// Nor has a turn changed nothing that could write no file, and started or ended a job.
	for (const op of ["jobs.submit", "jobs.cancel"]) {
		const only = shown(
			begin[0],
			["turn.started", { preset: "read-only" }],
			wants("p1", "workspace", { command: { op } }),
			...[...once("p1"), ends()],
		);
		expect(summary(only)[0]).toMatch(/^(Submitted|Cancelled) 1 job$/);
		expect(summary(only)).not.toContain(UNSEEN);
	}
	// The record says why, and no line of its own says it again.
	const not = told("jobs.submit", notes("command-not-applied"));
	expect(record(not)).toMatchObject({ note: "The dataset is gone." });
	expect(not.parts.filter(({ kind }) => kind === "note")).toEqual([]);
	expect(summary(not).join()).toContain("1 job not started");
	expect(summary(not).join()).not.toContain("Submitted");
	// That a job goes on is not "1 request cancelled": that would pass for the job.
	const kept = told("jobs.cancel", notes("command-not-applied"));
	expect(summary(kept).join()).toContain("1 job not cancelled");
	const ended = told("jobs.cancel", notes("nothing-to-cancel"));
	expect(record(ended)).toMatchObject({ note: "The dataset is gone." });
	expect(summary(ended).join()).not.toMatch(/ancelled/);
	// A Stop that did not reach the turn is told at the answer that asked for it.
	const goesOn = shown(
		...begin,
		wants("p1", "workspace", { command: { op: "jobs.submit" } }),
		...[answers("p1", "deny-and-stop"), over("p1", "answered")],
		notes("stop-failed", { message: "Press Stop again." }),
		ends(),
	);
	expect(record(goesOn)).toMatchObject({
		note: "Press Stop again.",
		became: "denied",
	});
	// Also where the "no" could not be kept, and beside what became of the reason.
	const neither = (...more: Told[]) =>
		shown(
			...begin,
			wants("p1", "workspace", { command: { op: "jobs.submit" } }),
			...[answers("p1", "deny-and-stop"), over("p1", "stopped", "void")],
			notes("stop-failed", { message: "Press Stop again." }),
			...more,
			ends(),
		);
	expect(record(neither())).toMatchObject({ note: "Press Stop again." });
	expect(record(neither(notes("reason-not-delivered")))).toMatchObject({
		note: "Press Stop again. Your reason did not reach the agent.",
	});
	// So is a reason that went to nobody, where another window was first.
	const late = shown(
		...begin,
		wants("p1", "workspace", { command: { op: "jobs.submit" } }),
		over("p1", "withdrawn", "studio"),
		notes("reason-not-delivered"),
		ends(),
	);
	expect(record(late)).toMatchObject({
		note: "Your reason did not reach the agent.",
	});
	// One that does not say what it is about stands by itself.
	const loose = told(
		"jobs.submit",
		notes("command-not-applied", { approval_id: undefined }),
	);
	expect(loose.parts.filter(({ kind }) => kind === "note")).toHaveLength(1);
});

test("of a yes that may not have counted it is said what can have come of it", () => {
	const told = (op: string) =>
		shown(
			...begin,
			wants("p1", "workspace", { command: { op } }),
			answers("p1", "allow-once"),
			over("p1", "service-restarted"),
			ends("interrupted"),
		).parts.find((part) => part.kind === "record");
	expect(told("jobs.submit")).toMatchObject({
		doubt:
			"It is not known whether this answer counted: Studio's service stopped. The job may have been started: ask the agent to check.",
	});
	expect(told("jobs.cancel")).toMatchObject({
		doubt: expect.stringContaining("The job may have been cancelled"),
	});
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
	expect(read(turn)).toEqual([
		"You gave no answer: mcp-elicitation",
		"running",
	]);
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
	expect(read(turn)[0]).toBe("Not answered in this turn: user-input");
});

test("a question that a message answers is told as answered, by the message on its way and by its ID for good", () => {
	const asked: Told[] = [
		...begin,
		wants("p1", "user-input", { questions: [] }),
		answers("p1", "deny-and-stop"),
		over("p1", "answered"),
	];
	const answered = [
		"You answered with your next message: user-input",
		"Ended with your answer",
	];
	const before = all(events(...asked, stopped));
	const whileGoing = (id: string) => read(turnsOf(before, PLACE, id)[0]);
	expect(whileGoing(idOfAnswer("p1"))).toEqual(answered);
	expect(whileGoing("m2")[1]).toBe("Stopped by you");
	// What the next turn begins with has the question's ID in its own.
	const next = (message_id: string) =>
		turns(
			events(
				...asked,
				stopped,
				["input.sent", { message_id, how: "new-turn", text: "Blue" }],
				["turn.started", {}],
			).map((event, i, { length }) =>
				i < length - 2 ? event : { ...event, turn_id: "t2" },
			),
		)[0];
	const turn = next(idOfAnswer("p1"));
	expect(read(turn)).toEqual(answered);
	expect(endedAs(turn)).toBe("Ended with your answer");
	const lines = summaryOf(turn, "OpenAI", PLACE);
	expect(lines.map(({ id }) => id)).not.toContain("ran");
	expect(lines.find(({ id }) => id === "none")?.isQuiet).toBe(true);
	// Any other message comes after a turn that was stopped.
	for (const other of ["m2", idOfAnswer("p2")])
		expect(read(next(other))).toEqual([
			"Not answered in this turn: user-input",
			"Stopped by you",
		]);
	// One that was left without has no answer, whatever was said next.
	const skipped = all(
		events(
			...begin,
			wants("p1", "user-input", { questions: [] }),
			answers("p1", "deny"),
			over("p1", "answered"),
			ends("completed"),
		),
	);
	expect(read(turnsOf(skipped, PLACE, idOfAnswer("p1"))[0])[0]).not.toContain(
		"answered with your next message",
	);
	// Where something else ended it that is what it says.
	const failed = all(events(...asked, ends("failed")));
	expect(read(turnsOf(failed, PLACE, idOfAnswer("p1"))[0])[1]).toBe("Failed");
	// The service takes no ID of more than 200 characters.
	expect(idOfAnswer("p".repeat(200)).length).toBeLessThanOrEqual(200);
	expect(answeredIn([{ message_id: idOfAnswer("a:b") }])).toEqual(["a:b"]);
});

test("a turn before the session was closed is known as one: what was opened in it is not open any more", () => {
	const past = (...told: Told[]) => turns(events(...begin, ...told))[0].past;
	expect(past(ends("completed"))).toBeUndefined();
	expect(past(ends("completed"), ["session.state", { state: "closed" }])).toBe(
		true,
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
	expect(change("completed", [])).toBe(UNSEEN);
	expect(change("failed")).toBe(UNSEEN);
	expect(change("in-progress")).toBe(UNSEEN);
	expect(change("declined")).toBe(UNCHANGED);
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
	expect(summary(wider).slice(0, 2)).toEqual([
		"Ran 2 commands",
		"You let every command write anywhere in out, in the project folder. Studio cannot tell what they read, wrote or reached.",
	]);
	// A search does nothing to a file.
	const search = shown(
		["turn.started", { preset: "ask" }],
		["tool.started", { tool: "web_search", query: "UMAP" }, "u1"],
		["tool.ended", { tool: "web_search" }, "u1"],
		ends(),
	);
	expect(summary(search)[0]).toBe(UNCHANGED);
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

test("a question that is asked again was not denied, however it was answered", () => {
	const which = { questions: [{ id: "it", question: "Which?" }] };
	const again = (kind: string, detail: object, option: string) =>
		waitingOf(
			events(
				...begin,
				wants("p1", kind, detail),
				answers("p1", option),
				over("p1", "answered"),
				wants("p2", kind, detail),
			).reduce(follow, NOTHING),
			PLACE,
		).map(({ after, earlier }) => [after, earlier !== undefined]);
	for (const option of ["deny", "deny-and-stop"]) {
		expect(again("user-input", which, option)).toEqual([["again", false]]);
		expect(again("tool", { tool: "run" }, option)).toEqual([["again", true]]);
	}
});

test("an allowed change that opened a folder is told as that, and a turn that was interrupted says at once what it changed", () => {
	const change = {
		grant_root: "/data",
		changes: [{ path: "/data/a", kind: "add", diff: "+a\n" }],
	};
	const [turn] = turns(
		events(...begin, wants("p1", "file-change", change), ...once("p1"), ends()),
	);
	expect(read(turn)[0]).toMatch(
		/^You allowed this and any change in the folder: /,
	);
	// Also where the runtime left out which folder: nobody forgets that there was one.
	const unnamed = turns(
		events(
			...begin,
			wants("p1", "file-change", { ...change, grant_root: "" }),
			...once("p1"),
			ends(),
		),
	);
	expect(read(unnamed[0])[0]).toMatch(
		/^You allowed this and any change in the folder: /,
	);
	expect(foldersOpened(unnamed, PLACE)).toHaveLength(1);
	expect(foldersOpened([turn], PLACE)).toEqual(["/data"]);
	const nothing = (how: string) =>
		summaryOf(shown(...begin, ends(how)), "OpenAI", PLACE).find(
			({ id }) => id === "none",
		);
	expect(nothing("completed")?.isQuiet).toBe(true);
	for (const how of ["interrupted", "failed"])
		expect(nothing(how)?.isQuiet, how).toBe(false);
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
	expect(becauseOf(shut)).toMatch(/^The agent did not stop by itself/);
	// One that failed and had to be shut down as well: why it failed comes first.
	expect(
		becauseOf(
			shown(
				...begin,
				ends("failed", { error: "Overloaded", forced_shutdown: true }),
			),
		),
	).toMatch(
		/^Overloaded\. The agent did not stop by itself, so Studio shut it down\./,
	);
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
		`Lost track of 1 command > make, lost, ${UNDER}, It may still be running`,
		"The runtime's adapter stopped reporting.",
		"Interrupted",
	]);
	expect(summary(shown(...told)).slice(0, 2)).toEqual([
		UNSEEN,
		"1 command may still be running",
	]);
	// The turn of a session that goes on again runs, and the one that broke off does not run again.
	const [first, next] = turns(
		events(
			...told,
			["session.state", { state: "running" }, null, null],
			["turn.started", { preset: "ask" }, null, "t2"],
		),
	);
	expect([first.state, first.now, next.state]).toEqual([
		"interrupted",
		undefined,
		"running",
	]);
});

test("a command that was left running is lost when the runtime ends", () => {
	const died = [
		[
			"error",
			{ code: "process-ended", message: "The Codex process ended" },
			null,
			null,
		],
		["session.state", { state: "failed" }, null, null],
	] as Told[];
	const told = [...begin, runs("c1", "serve")];
	expect(read(shown(...told, ends()))[0]).toBe(
		`Left 1 command running > serve, left, ${UNDER}`,
	);
	for (const end of [ends(), ends("failed", { error: "It ended" })])
		expect(read(shown(...told, end, ...died))[0]).toBe(
			`Lost track of 1 command > serve, lost, ${UNDER}, It may still be running`,
		);
	// What the service wrote down of it when it stopped itself is no end either.
	expect(
		read(
			shown(
				...told,
				ends(),
				ran("c1", { status: null, exit_code: null, partial: true }),
			),
		)[0],
	).toContain("Lost track of 1 command");
});

test("a command that Codex stopped asking about runs from then on, whatever comes of it", () => {
	const told = [...begin, runs("c1", "sleep 9"), asks("p1", "c1")];
	const withdrawn = over("p1", "withdrawn", "runtime");
	const without = "Ran without your answer, Which limits it had is not known";
	const now = shown(...told, withdrawn);
	expect(now.now).toMatchObject({ text: "sleep 9", state: "running" });
	const row = (...more: Told[]) => read(shown(...told, withdrawn, ...more))[1];
	// It says nothing, and Stop ends it.
	const quiet = { status: "stopped", exit_code: null, ended_by: "studio" };
	expect(row(ran("c1", quiet), stopped)).toBe(
		`Stopped 1 command after 1 s > sleep 9, stopped, ${without}`,
	);
	expect(row(ends())).toBe(
		`Left 1 command running > sleep 9, left, ${without}`,
	);
	expect(row(ran("c1", { status: "failed", exit_code: null }), ends())).toBe(
		`Ran 1 command · 1 s > sleep 9, failed, ${without}`,
	);
	const all4 = shown(...told, withdrawn, ran("c1", quiet), stopped);
	expect(summary(all4).slice(0, 2)).toEqual(["1 command stopped", FREE]);
	// The service says "declined" of what never ran.
	const never = ran("c1", { status: "declined", exit_code: null });
	expect(read(shown(...told, withdrawn, never, ends()))).toEqual([
		"Withdrawn: the agent no longer needs an answer: pip install",
		"Done",
	]);
	// So does one that had run and asked to run again.
	const again = shown(
		...begin,
		runs("c1", "curl x"),
		asks("p1", "c1", { about: "rerun", command: null }),
		withdrawn,
		ran("c1", { status: "failed", exit_code: 7 }),
		ends(),
	);
	expect(read(again)[1]).toBe(
		"Ran 1 command · 1 s > curl x, failed, Ran without your answer, Exit code 7 · Which limits it had is not known",
	);
	// An answer that came too late did not let it run.
	const late = shown(
		...told,
		answers("p1", "allow-once"),
		over("p1", "withdrawn"),
		ran("c1"),
		ends(),
	);
	expect(read(late)).toEqual([
		"You allowed this once: pip install | It is not known whether the agent got this answer. The command may have run: ask the agent to check.",
		`Ran 1 command · 1 s > sleep 9, done, ${without}`,
		"Done",
	]);
});

test("a command that ran, and was then refused a second run, is never said not to have run", () => {
	const declined = ran("c1", { status: "declined", exit_code: null });
	const again = asks("p2", "c1", { about: "rerun", command: null });
	const start = [
		...begin,
		runs("c1", "curl x"),
		asks("p1", "c1", { command: "curl x" }),
	];
	const allowed = shown(
		...start,
		...once("p1"),
		again,
		...denied("p2"),
		declined,
		ends(),
	);
	expect(read(allowed)).toEqual([
		"You allowed this once: curl x",
		`Ran 1 command · 5 s > curl x, failed, ${FREELY}`,
		"You denied this: curl x",
		"Done",
	]);
	expect(summary(allowed).slice(0, 1)).toEqual([
		"Ran 1 command, which failed; 1 request denied",
	]);
	// The same where the runtime took its first question back.
	const withdrawn = shown(
		...start,
		over("p1", "withdrawn"),
		again,
		...denied("p2"),
		declined,
		ends(),
	);
	expect(read(withdrawn)[1]).toBe(
		"Ran 1 command · 4 s > curl x, failed, Ran without your answer, Which limits it had is not known",
	);
	// It is counted by its row, and not by its question too.
	expect(summary(withdrawn)[0]).toBe(
		"Ran 1 command, which failed; 1 request denied",
	);
	// What was taken back is the second question: the first run is all there was, and the limits held that one.
	const second = shown(
		...begin,
		runs("c1", "curl x"),
		again,
		over("p2", "withdrawn"),
		declined,
		ends(),
	);
	expect(read(second)[0]).toBe(
		`Ran 1 command · 3 s > curl x, failed, ${UNDER}, This session's limits stopped it`,
	);
});

test("nothing is said to run while its answer is on its way", () => {
	const start = [...begin, runs("c1", "pip install"), asks("p1", "c1")];
	const sending = shown(...start, answers("p1", "allow-once"));
	expect([sending.state, sending.now, sending.action]).toEqual([
		"running",
		undefined,
		undefined,
	]);
	expect(read(sending)).toEqual([
		"You allowed this once: pip install",
		"running",
	]);
	expect(shown(...start, ...once("p1")).now?.text).toBe("pip install");
	// What it does shows that it has it, whatever else is told late.
	const output: Told = ["command.output", { text: "Collecting" }, "c1"];
	expect(shown(...start, answers("p1", "allow-once"), output).now?.text).toBe(
		"pip install",
	);
	// One that had run, and waits to run again, does not run either, and what it printed was before.
	const again = [
		...begin,
		runs("c1", "curl x"),
		output,
		asks("p1", "c1", { about: "rerun", command: null }),
		answers("p1", "allow-once"),
	] as Told[];
	expect(read(shown(...again))).toEqual([
		"You allowed this once: curl x",
		"running",
	]);
	expect(shown(...again).now).toBeUndefined();
	const refused = ran("c1", { status: "declined", exit_code: null });
	expect(read(shown(...again, refused))[0]).toContain("curl x, failed");
	// Nor does it after a no, before its end is told; and without one nobody left it running.
	const no = [...again.slice(0, -1), ...denied("p1")];
	expect(shown(...no).now).toBeUndefined();
	expect(read(shown(...no))).toEqual(["You denied this: curl x", "running"]);
	expect(read(shown(...no, ends()))[0]).toContain("curl x, lost");
});

test("an answer that may not have arrived is not said to have let anything run, but by what came of it", () => {
	const lost = (option: string, end: Told, detail: object = {}) =>
		read(
			shown(
				...begin,
				runs("c1", "pip install"),
				asks("p1", "c1", detail),
				answers("p1", option),
				over("p1", "service-restarted", "service"),
				end,
				ends("interrupted"),
			),
		);
	const DOUBT =
		"You allowed this once: pip install | It is not known whether the agent got this answer: Studio's service stopped. The command may have run: ask the agent to check.";
	const none = { status: "stopped", exit_code: null };
	expect(lost("allow-once", ran("c1", none))[0]).toBe(DOUBT);
	expect(lost("allow-once", ran("c1", none))).toHaveLength(2);
	expect(lost("allow-once", ran("c1"))[1]).toBe(
		`Ran 1 command · 2 s > pip install, done, ${FREELY}`,
	);
	expect(
		lost("allow-once", ran("c1", { status: "failed", exit_code: null }))[1],
	).toContain("pip install, failed");
	expect(
		lost("allow-once", ran("c1", { ...none, output: "Collecting" }))[1],
	).toContain("pip install, stopped");
	// Of a no there is no doubt: whether it arrived or not, nothing ran.
	expect(lost("deny", ran("c1", none))[0]).toBe("You denied this: pip install");
	// One that asked to run again, and failed, may have failed before it asked.
	const again = { about: "rerun", command: null };
	const failed = ran("c1", { status: "failed", exit_code: 7 });
	expect(lost("allow-once", failed, again)[0]).toContain(BLOCKED);
	expect(lost("allow-once", failed, again)[1]).toContain("It is not known");
	expect(lost("allow-once", ran("c1"), again)[1]).toContain("done");
	// The answer of an approval leaves a record where nobody knows whether it arrived.
	const covered = shown(
		...begin,
		runs("c1", "pip install"),
		asks("p1", "c1"),
		answers("p1", "allow-once", { source: "session-approval" }),
		over("p1", "service-restarted", "service"),
		ends("interrupted"),
	);
	expect(read(covered)[0]).toContain(
		"Allowed by your session approval: pip install | It is not known",
	);
});

test("a command that was refused a second run, and is told as completed, ran once and within the limits", () => {
	const turn = shown(
		...begin,
		runs("c1", "curl x"),
		asks("p1", "c1", { about: "rerun", command: null }),
		...denied("p1"),
		ran("c1", { exit_code: 6 }),
		ends(),
	);
	expect(read(turn)).toEqual([
		`Ran 1 command · 4 s > curl x, failed, ${UNDER}, Exit code 6 · ${BLOCKED}`,
		"You denied this: curl x",
		"Done",
	]);
});

test("a file change or a tool that did not wait for its answer is shown, and one that did not come to be is not", () => {
	const files = (status: string): Told => [
		"file.changed",
		{ status, changes: [{ path: "/project/a", kind: "add" }] },
		"f1",
	];
	const change = (...more: Told[]) =>
		read(
			shown(
				...begin,
				files("in-progress"),
				wants("p1", "file-change", {}, "f1"),
				over("p1", "withdrawn", "runtime"),
				...more,
				ends(),
			),
		);
	expect(change(files("completed"))[1]).toBe(
		"Changed 1 file > a, done, Ran without your answer",
	);
	expect(change(files("declined"))).toHaveLength(2);
	// Of a command its end says that it ran.
	const command = shown(
		...begin,
		runs("c1", "ls"),
		asks("p1", "c1"),
		over("p1", "turn-ended", "runtime"),
		ran("c1", { status: "failed", exit_code: 2 }),
		ends("failed"),
	);
	expect(read(command)[1]).toContain("ls, failed, Ran without your answer");
	expect(change(files("failed"))).toHaveLength(2);
	const tool = (more: object) =>
		read(
			shown(
				...begin,
				["tool.started", { tool: "run", server: "isd" }, "u1"],
				wants("p1", "tool", { tool: "run", server: "isd" }, "u1"),
				over("p1", "withdrawn", "runtime"),
				["tool.ended", { tool: "run", server: "isd", ...more }, "u1"],
				ends(),
			),
		);
	expect(tool({ status: "completed" })[1]).toBe(
		"Used 1 tool · 1 s > isd: run, done, Ran without your answer",
	);
	expect(tool({ status: "completed", success: false })).toHaveLength(2);
	expect(tool({ status: "completed", error: "No" })).toHaveLength(2);
});

test("a question about one of several calls says nothing of which", () => {
	const call = (id: string, tool = "run"): Told => [
		"tool.started",
		{ tool, server: "isd" },
		id,
	];
	const done = (id: string, tool = "run"): Told => [
		"tool.ended",
		{ tool, server: "isd", status: "completed" },
		id,
	];
	const turn = shown(
		...begin,
		call("u1"),
		call("u2"),
		call("u3", "list"),
		wants("p1", "mcp-elicitation", { tool: "run", server: "isd" }),
		...denied("p1"),
		done("u1"),
		done("u2"),
		done("u3", "list"),
		ends(),
	);
	const ONE =
		"Several calls ran at once, and the runtime did not say which one you were asked about";
	expect(read(turn)).toEqual([
		`Used 3 tools > isd: run, done, ${ONE} > isd: run, done, ${ONE} > isd: list, done, ${UNDER}`,
		"You denied this: isd: run",
		"Done",
	]);
});

test("a question about a call is about the one that was under way", () => {
	const call = (id: string): Told => [
		"tool.started",
		{ tool: "run", server: "isd" },
		id,
	];
	const done = (id: string): Told => [
		"tool.ended",
		{ tool: "run", server: "isd", status: "completed" },
		id,
	];
	const ask = (item: string | null) =>
		wants("p1", "mcp-elicitation", { tool: "run", server: "isd" }, item);
	const one = shown(
		...begin,
		call("u1"),
		done("u1"),
		call("u2"),
		ask(null),
		...once("p1"),
		call("u3"),
		done("u2"),
		done("u3"),
	);
	const RUN = "isd: run, done";
	expect(read(one).slice(0, 3)).toEqual([
		`Used 1 tool · 1 s > ${RUN}, ${UNDER}`,
		"You allowed this once: isd: run",
		// Under the record of an answer one that nobody was asked about would pass for allowed: it says so.
		`Used 2 tools > ${RUN} > ${RUN}, Not asked, ${UNDER}`,
	]);
	// One that names its call leaves no question.
	const named = shown(
		...begin,
		call("u1"),
		call("u2"),
		ask("u2"),
		...once("p1"),
		done("u1"),
		done("u2"),
	);
	expect(read(named).slice(0, 3)).toEqual([
		`Used 1 tool · 5 s > ${RUN}, ${UNDER}`,
		"You allowed this once: isd: run",
		`Used 1 tool · 3 s > ${RUN}`,
	]);
});

test("a change that nobody was asked about says so after one that was allowed, and not after a denial", () => {
	const change = (id: string): Told => [
		"file.changed",
		{ status: "completed", changes: [{ path: `/p/${id}`, kind: "add" }] },
		id,
	];
	const after = (...answer: Told[]) =>
		read(
			shown(
				...begin,
				wants("p1", "file-change", {
					changes: [{ path: "/p/a", kind: "add" }],
				}),
				...answer,
				change("b"),
				ends(),
			),
		).at(-2);
	expect(after(...once("p1"))).toMatch(
		/done, Not asked, not asked \(Work in this project\)$/,
	);
	expect(after(...denied("p1"))).toMatch(/done, not asked \(.*project\)$/);
	// The same again would say that the denial did not count.
	const same = (...answer: Told[]) =>
		read(
			shown(
				...begin,
				wants("p1", "file-change", {
					changes: [{ path: "/p/b", kind: "add" }],
				}),
				...answer,
				change("b"),
				ends(),
			),
		).at(-2);
	expect(same(...denied("p1"))).toContain("done, Not asked, ");
	// What was allowed was a command: nobody takes that for a yes to a change.
	const turn = shown(
		...begin,
		runs("c1", "curl x"),
		asks("p1", "c1"),
		...once("p1"),
		ran("c1"),
		change("b"),
		ends(),
	);
	expect(read(turn).at(-2)).not.toContain("Not asked");
});

test("what the person denied and the agent then does without asking says that nobody was asked", () => {
	const again = (command: string) =>
		read(
			shown(
				...begin,
				asks("p1", "c1", { command: "make clean" }),
				...denied("p1"),
				runs("c2", command),
				ran("c2"),
				ends(),
			),
		).at(-2);
	expect(again("make clean")).toBe(
		`Ran 1 command · 1 s > make clean, done, Not asked, ${UNDER}`,
	);
	expect(again("ls")).toBe(`Ran 1 command · 1 s > ls, done, ${UNDER}`);
	// The limits that it had say more, once the session has others.
	const how = "Not asked";
	expect(howOf({ how }, "Read only", "Read only")).toBe(how);
	expect(howOf({ how }, "Read only", "No limits")).toBe(
		"Not asked: within the limits this session had then (Read only)",
	);
	expect(howOf({ how }, undefined, "No limits")).toBe(how);
	expect(howOf({}, "Read only", "Read only")).toBeUndefined();
	const tool = (name: string) =>
		read(
			shown(
				...begin,
				wants("p1", "tool", { tool: "run", server: "isd" }),
				...denied("p1"),
				["tool.started", { tool: name, server: "isd" }, "u2"],
				["tool.ended", { tool: name, status: "completed" }, "u2"],
				ends(),
			),
		).at(-2);
	expect(tool("run")).toContain("done, Not asked, ");
	expect(tool("list")).toMatch(/done, not asked \(.*project\)$/);
});

test("one that begins while another waits for its answer was not asked about either", () => {
	const call = (id: string): Told => [
		"tool.started",
		{ tool: "run", server: "isd" },
		id,
	];
	const done = (id: string): Told => [
		"tool.ended",
		{ tool: "run", server: "isd", status: "completed" },
		id,
	];
	expect(
		read(
			shown(
				...begin,
				call("u1"),
				wants("p1", "tool", { tool: "run", server: "isd" }, "u1"),
				call("u2"),
				...once("p1"),
				done("u1"),
				done("u2"),
				ends(),
			),
		)[1],
	).toMatch(/^Used 2 tools.* > isd: run, done > isd: run, done, Not asked, /);
});

test("a command whose limits nobody told says so", () => {
	const turn = shown(
		begin[0],
		["turn.started", {}],
		runs("c1", "ls"),
		ran("c1"),
		ends(),
	);
	expect(read(turn)[0]).toMatch(/Which limits it had is not known$/);
});

test("a denial that was to stop a turn says so where the turn's end does not", () => {
	const after = (...end: Told[]) =>
		read(
			shown(
				...begin,
				runs("c1", "curl x"),
				asks("p1", "c1"),
				answers("p1", "deny-and-stop"),
				over("p1", "answered"),
				...end,
			),
		)[0];
	expect(after()).toBe("You denied this: pip install");
	expect(after(stopped)).toBe("You denied this: pip install");
	// It was done before the stop reached it: nothing was stopped.
	expect(after(ends())).toBe("You denied this: pip install");
	expect(after(ends("interrupted"))).toBe(
		"You denied this and stopped the turn: pip install",
	);
	expect(after(ends("failed"))).toBe(
		"You denied this and stopped the turn: pip install",
	);
	// One of Studio's own can wait beyond its turn, and stops none then.
	expect(
		read(
			shown(
				...begin,
				asks("p1", "c1"),
				ends(),
				answers("p1", "deny-and-stop"),
				over("p1", "answered"),
			),
		)[0],
	).toBe("You denied this: pip install");
});

test("a tool that failed is said to have, whichever way it says it", () => {
	const tool = (more: object) =>
		shown(
			...begin,
			["tool.started", { tool: "run" }, "u1"],
			["tool.ended", { tool: "run", status: "completed", ...more }, "u1"],
			ends(),
		).parts[0];
	const state = (more: object) => tool(more).kind === "group" && tool(more);
	expect(state({})).toMatchObject({ rows: [{ state: "done" }] });
	expect(state({ success: false })).toMatchObject({
		rows: [{ state: "failed" }],
	});
	expect(state({ error: { message: "No access" } })).toMatchObject({
		rows: [{ state: "failed", note: "No access" }],
	});
});

test("a no widens no limits, and lets no part of a command run without them", () => {
	const permissions = wants("p1", "permissions", {
		permissions: { network: { enabled: true } },
	});
	const turn = shown(
		...begin,
		permissions,
		...denied("p1"),
		runs("c1", "curl x"),
		ran("c1"),
		ends(),
	);
	expect(read(turn)[1]).toBe(`Ran 1 command · 1 s > curl x, done, ${UNDER}`);
	// Nor does a yes that never left Studio, or a yes to something else.
	const other = shown(
		...begin,
		permissions,
		answers("p1", "allow-once"),
		over("p1", "stopped", "void"),
		runs("c1", "pip install"),
		asks("p2", "c1"),
		...once("p2"),
		ran("c1"),
		runs("c2", "make"),
		asks("p3", "c2", { about: "sub-command", command: "curl x" }),
		...once("p3"),
		ran("c2"),
		runs("c3", "ls"),
		ran("c3"),
		ends(),
	);
	expect(read(other).at(-2)).toContain(`ls, done, ${UNDER}`);
	expect(read(other).at(-2)).not.toContain(`ls, done, ${UNDER},`);
	const part = shown(
		...begin,
		runs("c1", "make"),
		asks("p1", "c1", { about: "sub-command", command: "curl x" }),
		...denied("p1"),
		ran("c1"),
		ends(),
	);
	expect(read(part)[0]).toBe(`Ran 1 command · 4 s > make, done, ${UNDER}`);
	expect(summary(part)).toHaveLength(3);
});

test("a denial that ended an approval says so, also where it did not arrive itself", () => {
	const turn = shown(
		...begin,
		runs("c1", "pip install"),
		asks("p1", "c1"),
		answers("p1", "deny"),
		[
			"notice",
			{
				code: "approval-revoked",
				session_approval_id: "k1",
				approval_id: "p1",
			},
		],
		["notice", { code: "approval-not-given", approval_id: "p1" }],
		over("p1", "stopped", "void"),
		stopped,
	);
	expect(read(turn)[0]).toBe(
		"Cancelled: pip install | Your denial did not reach the agent before that, but it revoked your approval for the session.",
	);
});

test("the summary counts what was denied by what it was, and says of what may have run that nothing held it", () => {
	const turn = shown(
		...begin,
		wants("p1", "file-change", { changes: [{ path: "/project/a" }] }, "f1"),
		...denied("p1"),
		wants("p2", "tool", { tool: "run" }, "u1"),
		...denied("p2"),
		asks("p3", "c1"),
		answers("p3", "allow-once"),
		over("p3", "service-restarted", "service"),
		ends("interrupted"),
	);
	expect(summary(turn).slice(0, 2)).toEqual([
		"1 command may have run; 1 change denied; 1 request denied",
		"What may have run had none of this session's limits. Studio cannot tell what it did.",
	]);
});

test("a question is left out of the count only where its command has a row and no answer is lost by it", () => {
	const again = asks("p2", "c1", { about: "rerun", command: null });
	const counted = (...told: Told[]) =>
		summary(shown(...begin, runs("c1", "curl x"), ...told, ends())).find(
			(one) => /command|request/.test(one) && !one.startsWith("What"),
		);
	// A denial counts, though the command went on: also one of which nobody knows whether it arrived.
	expect(counted(asks("p1", "c1"), ...denied("p1"), ran("c1"))).toBe(
		"Ran 1 command; 1 denied",
	);
	expect(
		counted(
			asks("p1", "c1"),
			answers("p1", "deny"),
			over("p1", "withdrawn"),
			ran("c1"),
		),
	).toBe("Ran 1 command; 1 denied");
	// A yes of which that is not known is told by what came of it.
	expect(
		counted(
			asks("p1", "c1"),
			answers("p1", "allow-once"),
			over("p1", "withdrawn"),
			ran("c1"),
		),
	).toBe(FREE);
	// One that was allowed to run again goes on after its turn as any other does.
	expect(counted(again, ...once("p2"))).toBe("1 command left running");
});

test("a yes after a denial that did not arrive says what that denial ended", () => {
	const turn = shown(
		...begin,
		runs("c1", "pip install"),
		asks("p1", "c1"),
		answers("p1", "deny"),
		[
			"notice",
			{
				code: "approval-revoked",
				session_approval_id: "k1",
				approval_id: "p1",
			},
		],
		["notice", { code: "approval-not-given", approval_id: "p1" }],
		...once("p1"),
		ran("c1"),
		ends(),
	);
	expect(read(turn)[0]).toBe(
		"You allowed this once: pip install | Your denial before this did not reach the agent, but it revoked your approval for the session.",
	);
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
			said: "You revoked your approval of",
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
		"You denied this: pip install | This also revoked your approval for the session.",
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
	expect(changed("ask")).toBe(UNREPORTED);
	expect(changed("project")).toBe(UNSEEN);
	expect(
		changed(
			"ask",
			asks("p1", "c1", { about: "sub-command", command: "curl x" }),
			...once("p1"),
		),
	).toBe(FREE);
	// The agent has reported one, and its commands need not have.
	const reported: Told = [
		"file.changed",
		{ status: "completed", changes: [{ path: "/project/a", kind: "add" }] },
		"f1",
	];
	const both = (preset: string) =>
		summary(
			shown(
				["turn.started", { preset }],
				reported,
				runs("c1", "make"),
				ran("c1"),
				ends(),
			),
		);
	expect(both("project")).toEqual([
		"Created a",
		"Other files may have changed",
		"Ran 1 command",
		expect.stringMatching(/^Worked /),
	]);
	expect(both("ask").slice(0, 3)).toEqual(["Created a", "Ran 1 command", HELD]);
	// A tool, or a command without limits, has a line of its own, and that one says nothing of the others.
	const beside = (...told: Told[]) => {
		const said = summary(
			shown(
				["turn.started", { preset: "project" }],
				runs("c1", "make"),
				ran("c1"),
				...told,
				ends(),
			),
		);
		// And that line says already what Studio cannot tell.
		expect(said).not.toContain("Studio could not look for changed files");
		return said;
	};
	expect(
		beside(
			["tool.started", { tool: "x", server: "y" }, "u1"],
			["tool.ended", { tool: "x", server: "y" }, "u1"],
		),
	).toEqual(
		expect.arrayContaining([
			UNSEEN,
			"Used y: x. Studio cannot tell what that tool changed or sent.",
		]),
	);
	expect(
		beside(runs("c2", "curl x"), asks("p1", "c2"), ...once("p1"), ran("c2")),
	).toEqual(expect.arrayContaining([UNSEEN, FREE]));
});

test("that a turn changed nothing is said only where nothing in it leaves that open", () => {
	/** What is said of the files, of the last turn. */
	const files = (...told: Told[]) => {
		const last = turns(events(...told)).at(-1);
		if (!last) throw new Error("none");
		return summaryOf(last, "OpenAI", CODEX).find(
			({ id }) => id === "none" || id === "unseen",
		)?.text;
	};
	const under = (preset?: string | null): Told => [
		"turn.started",
		preset === undefined ? {} : { preset },
	];
	const stop = ends("interrupted", { stopped_by: "person" });
	const halfway: Told = ["command.ended", { status: "stopped" }, "c1"];

	// Nothing ran, or what did not run was refused, or it does nothing to a file.
	expect(files(under("project"), ends())).toBe(UNCHANGED);
	expect(
		files(
			under("project"),
			runs("c1", "make"),
			["command.ended", { status: "declined" }, "c1"],
			ends(),
		),
	).toBe(UNCHANGED);
	const uses = (item_type: string, tool: string): Told[] => [
		["tool.started", { tool, item_type }, "u1"],
		["tool.ended", { tool, item_type }, "u1"],
	];
	expect(files(under("ask"), ...uses("sleep", "sleep"), ends())).toBe(
		UNCHANGED,
	);
	expect(files(under("ask"), ...uses("imageView", "/project/a"), ends())).toBe(
		UNCHANGED,
	);
	expect(files(under("ask"), ...uses("webSearch", "UMAP"), ends())).toBe(
		UNCHANGED,
	);

	// Under the tighter limits a command writes nothing, but for the person's own settings: it is no certainty, however it ended.
	for (const preset of ["ask", "read-only"]) {
		const begun = [under(preset), runs("c1", "make")];
		expect(files(...begun, ran("c1"), ends()), preset).toBe(UNREPORTED);
		expect(files(...begun, halfway, stop), preset).toBe(UNREPORTED);
		expect(files(...begun, ends()), preset).toBe(UNREPORTED);
		expect(files(...begun, stop), preset).toBe(UNREPORTED);
	}
	// Where nobody told the limits, or the window does not know them, it can have written.
	for (const preset of ["project", "gentle", null, undefined]) {
		const begun = [under(preset), runs("c1", "make")];
		expect(files(...begun, ran("c1"), ends()), `${preset}`).toBe(UNSEEN);
		expect(files(...begun, halfway, stop), `${preset}`).toBe(UNSEEN);
	}
	// What the session has now is not what the turn had.
	expect(
		files(runs("c1", "make"), ran("c1"), ends(), [
			"session.configured",
			{ status: "applied", preset: "read-only" },
			null,
			null,
		]),
	).toBe(UNSEEN);

	// A command that has run since an earlier turn has the limits that it was given there.
	const typed: Told[] = [
		under("ask"),
		["command.output", { text: "x = 1\n", terminal: true }, "c0"],
		ends(),
	];
	expect(files(...typed)).toBe(UNSEEN);
	expect(read(shown(...typed))[0]).toContain(
		"A command, left, Which limits it had is not known",
	);
	// So has one that writes in a folder which an earlier turn has opened.
	const second = (told: Told): Told => [
		told[0],
		told[1],
		told[2] ?? null,
		"t2",
	];
	const later = [under("ask"), runs("c2", "make"), ran("c2"), ends()].map(
		second,
	);
	const opens = (changes: object[], detail: object): Told[] => [
		under("ask"),
		["file.changed", { status: "in-progress", changes }, "f1"],
		wants("p1", "file-change", detail, "f1"),
		...once("p1"),
		["file.changed", { status: "completed", changes }, "f1"],
		ends(),
	];
	const change = [{ path: "/data/a", kind: "add" }];
	expect(files(...opens(change, { grant_root: "/data" }), ...later)).toBe(
		UNSEEN,
	);
	expect(files(...opens(change, {}), ...later)).toBe(UNREPORTED);
	// One that the person did not open is not open.
	expect(
		files(
			under("ask"),
			wants("p1", "file-change", { changes: change, grant_root: "/data" }),
			...denied("p1"),
			ends(),
			...later,
		),
	).toBe(UNREPORTED);
	// Not before it was opened, nor once the session has closed since then: also not where it closes a second time.
	const closed: Told = ["session.state", { state: "closed" }, null, null];
	const opened = opens(change, { grant_root: "/data" });
	expect(files(...opened, closed, ...later)).toBe(UNREPORTED);
	expect(files(...opened, closed, ...later, closed)).toBe(UNREPORTED);
	expect(files(...opened, ...later, closed)).toBe(UNSEEN);
	const before = turns(
		events(
			under("ask"),
			runs("c2", "make"),
			ran("c2"),
			ends(),
			...opened.map((told): Told => {
				const [kind, data, item = null] = told;
				return [
					kind,
					kind === "approval.requested" ? { ...data, turn_id: "t2" } : data,
					item,
					"t2",
				];
			}),
		),
	);
	expect(before.map((turn) => summary(turn)[0])).toEqual([
		UNREPORTED,
		"Created /data/a",
	]);

	// They allowed it, and nothing in the turn tells what came of it.
	expect(
		files(
			under("ask"),
			wants("p1", "workspace", { command: { name: "artifacts.create" } }),
			...once("p1"),
			ends(),
		),
	).toBe(UNSEEN);
	expect(
		files(
			under("ask"),
			wants("p1", "file-change", { changes: change }, "f1"),
			...once("p1"),
			stop,
		),
	).toBe(UNSEEN);
	expect(
		files(
			under("ask"),
			["file.changed", { status: "in-progress", changes: change }, "f1"],
			wants("p1", "file-change", { changes: change }, "f1"),
			answers("p1", "allow-once"),
			stop,
		),
	).toBe(UNSEEN);
	// A change that has its row leaves no more open than that.
	expect(files(...opens(change, {}))).toBeUndefined();
	// The runtime took its question back: a rule of its own may have allowed it. What it declined after that did not happen.
	const tool: Told = ["tool.started", { tool: "x", server: "y" }, "u1"];
	const back = [
		tool,
		wants("p1", "tool", { tool: "x", server: "y" }, "u1"),
		over("p1", "withdrawn", "runtime"),
	];
	expect(files(under("ask"), ...back, stop)).toBe(UNSEEN);
	expect(
		files(
			under("ask"),
			...back,
			["tool.ended", { tool: "x", server: "y", status: "declined" }, "u1"],
			stop,
		),
	).toBe(UNCHANGED);
	// Nor does a question, or one that was denied. To a change of Studio's own another window can have said yes.
	for (const [kind, detail, said] of [
		["workspace", { command: { name: "artifacts.create" } }, UNSEEN],
		["user-input", { questions: [{ id: "q", question: "Which?" }] }, UNCHANGED],
	] as const)
		expect(
			files(
				under("ask"),
				wants("p1", kind, detail),
				over("p1", "withdrawn", "runtime"),
				stop,
			),
			kind,
		).toBe(said);
	expect(
		files(
			under("ask"),
			tool,
			wants("p1", "tool", { tool: "x", server: "y" }, "u1"),
			...denied("p1"),
			stop,
		),
	).toBe(UNCHANGED);
	// An approval for the session that nobody saw at work has no record either.
	expect(
		files(
			under("ask"),
			wants("p1", "command", { about: "input", command: "y" }, "c0"),
			answers("p1", "allow-once", { source: "session-approval" }),
			over("p1", "covered", "session-approval"),
			ends(),
		),
	).toBe(UNSEEN);
	// What was lost of its output can have been the start of a command.
	// It belongs to no turn where the bridge knows of none.
	for (const code of [
		"line-too-long",
		"unparseable-output",
		"adapter-stream-ended",
	])
		for (const turn of ["t1", null])
			expect(
				files(
					under("ask"),
					["error", { code, message: "Lost" }, null, turn],
					stop,
				),
				code,
			).toBe(UNSEEN);
	expect(
		files(under("ask"), ["error", { code: "x", message: "Slow" }], stop),
	).toBe(UNCHANGED);
	// What has a line of its own is told there, and once.
	expect(
		files(
			under("ask"),
			tool,
			["tool.ended", { tool: "x", server: "y" }, "u1"],
			stop,
		),
	).toBeUndefined();
	const free = asks("p1", "c1", { about: "sub-command", command: "curl x" });
	expect(
		files(
			under("ask"),
			runs("c1", "make"),
			free,
			...once("p1"),
			ran("c1"),
			ends(),
		),
	).toBeUndefined();
	expect(
		files(
			under("ask"),
			runs("c1", "make"),
			asks("p1", "c1"),
			answers("p1", "allow-once"),
			over("p1", "service-restarted", "bridge"),
			ends("interrupted"),
		),
	).toBeUndefined();
	expect(
		files(under("ask"), wants("p1", "new-kind", {}), ...once("p1"), ends()),
	).toBeUndefined();
	expect(
		files(
			under("ask"),
			runs("c1", "make"),
			asks("p1", "c1"),
			answers("p1", "allow-once", { source: "session-approval" }),
			over("p1", "service-restarted", "session-approval"),
			ends("interrupted"),
		),
	).toBeUndefined();
	// Where every command was allowed more, that is told of the commands, and of nothing else.
	const network = wants("p0", "permissions", {
		permissions: { network: { enabled: true } },
	});
	const more = [under("ask"), network, ...once("p0")];
	const command = [runs("c1", "make"), ran("c1")];
	expect(files(...more, ...command, ends())).toBeUndefined();
	const fails: Told = [
		"file.changed",
		{ status: "failed", changes: change },
		"f1",
	];
	expect(files(...more, ...command, fails, ends())).toBe(UNSEEN);
	// One that the runtime took back is nothing where no command ran.
	const gone = [under("ask"), network, over("p0", "withdrawn", "runtime")];
	expect(files(...gone, stop)).toBe(UNCHANGED);
	expect(files(...gone, ...command, stop)).toBe(UNSEEN);
	// The runtime has a text of what the turn changed, and named no file.
	expect(
		files(
			under("ask"),
			["file.changed", { diff: "--- a\n+++ b\n+x\n" }, null],
			ends(),
		),
	).toBe(UNSEEN);
	expect(
		files(under("ask"), ["file.changed", { diff: "" }, null], ends()),
	).toBe(UNCHANGED);
});

test("what Studio cannot tell of a command without limits or of a tool is told in full once, and after that in short", () => {
	const turn = (n: number, preset: string, ...told: Told[]) =>
		[["turn.started", { preset }] as Told, ...told, ends()].map(
			([kind, data, item = null]): Told => [
				kind,
				kind === "approval.requested" ? { ...data, turn_id: `t${n}` } : data,
				item,
				`t${n}`,
			],
		);
	const uses = (tool: string): Told[] => [
		["tool.started", { tool, server: "ena" }, tool],
		["tool.ended", { tool, server: "ena" }, tool],
	];
	const free = (n: number) => [
		runs(`c${n}`, "curl x"),
		asks(`p${n}`, `c${n}`),
		...once(`p${n}`),
		ran(`c${n}`),
	];
	/** What stands beside how each turn ended, or in its card, and what opens with it. */
	const told = (...some: Told[][]) => {
		const all = turns(events(...some.flat()));
		const before = toldBefore(all);
		return all.map((one, i) => {
			const lines = summaryOf(one, "OpenAI", CODEX, before[i]).filter(
				({ id, isLeftOut }) => !isLeftOut && id !== "ran" && id !== "time",
			);
			const at = lines.filter(({ isQuiet }) => !isQuiet);
			const quiet = lines.filter(({ isQuiet }) => isQuiet);
			return [
				...at.map(({ id, short }) => short ?? `${id}, in full`),
				...quiet.map(({ id }) => `(${id})`),
			].join(" ");
		});
	};
	expect(
		told(
			// One that was denied has told nothing.
			turn(1, "full", runs("c1", "x"), [
				"command.ended",
				{ status: "declined" },
				"c1",
			]),
			turn(2, "ask", ...free(2), ...uses("get")),
			turn(3, "ask", ...free(3)),
			turn(4, "ask", ...uses("get")),
			turn(5, "ask", ...uses("get"), ...uses("put")),
			// To have no limits at all is something else.
			turn(6, "full", runs("c6", "x"), ran("c6")),
			turn(7, "full", runs("c7", "x"), ran("c7")),
			// Beside one of these another may have changed files. In a row that gives way.
			turn(8, "project", ...free(8), runs("d8", "make"), ran("d8")),
			turn(9, "project", ...free(9), runs("d9", "make"), ran("d9"), [
				"file.changed",
				{
					status: "completed",
					changes: [{ path: "/project/a", kind: "add" }],
				},
				"f9",
			]),
		),
	).toEqual([
		"(none)",
		"limits, in full tools, in full",
		"ran without limits",
		"files may have changed (tools)",
		"tools, in full",
		"limits, in full",
		"ran without limits",
		"files may have changed ran partly without limits",
		"changed-a, in full other files may have changed ran partly without limits",
	]);
	// One that ran though the person had denied it, or before they had answered, is told in full each time, and tells nothing of others.
	const against = (n: number) => [
		runs(`c${n}`, "curl x"),
		asks(`p${n}`, `c${n}`),
		...denied(`p${n}`),
		ran(`c${n}`),
	];
	const early = (n: number) => [
		runs(`c${n}`, "curl x"),
		asks(`p${n}`, `c${n}`),
		over(`p${n}`, "withdrawn", "provider"),
		ran(`c${n}`),
	];
	/** The same of a tool, with a yes or without one. */
	const asked = (n: number, tool: string, ...then: Told[]): Told[] => [
		["tool.started", { tool, server: "ena" }, tool],
		wants(`p${n}`, "tool", { tool, server: "ena" }, tool),
		...then,
		["tool.ended", { tool, server: "ena" }, tool],
	];
	expect(
		told(
			turn(1, "ask", ...asked(1, "put", ...once("p1"))),
			turn(2, "ask", ...asked(2, "put", ...denied("p2"))),
			turn(3, "ask", ...asked(3, "put", over("p3", "withdrawn", "provider"))),
			turn(4, "ask", ...asked(4, "put", ...once("p4"))),
			turn(5, "ask", ...asked(5, "new", ...denied("p5"))),
			turn(6, "ask", ...asked(6, "new", ...once("p6"))),
		),
	).toEqual([
		"tools, in full",
		"tools, in full",
		"tools, in full",
		"files may have changed (tools)",
		"tools, in full",
		"tools, in full",
	]);
	expect(
		told(
			turn(1, "ask", ...against(1)),
			turn(2, "ask", ...free(2)),
			turn(3, "ask", ...against(3)),
			turn(4, "ask", ...early(4)),
			turn(5, "ask", ...free(5)),
		),
	).toEqual([
		"limits, in full",
		"limits, in full",
		"limits, in full",
		"limits, in full",
		"ran without limits",
	]);
	// Of more tools than a card names the others were not told.
	const six = ["a", "b", "c", "d", "e", "f"];
	expect(
		told(
			turn(1, "ask", ...six.flatMap(uses)),
			turn(2, "ask", ...uses("c")),
			turn(3, "ask", ...uses("d")),
		),
	).toEqual([
		"tools, in full",
		"files may have changed (tools)",
		"tools, in full",
	]);
	// The next card names them, and then all are told.
	const often = turns(
		events(...[1, 2, 3].flatMap((n) => turn(n, "ask", ...six.flatMap(uses)))),
	);
	const known = toldBefore(often);
	expect(
		often.map(
			(one, i) =>
				summaryOf(one, "OpenAI", CODEX, known[i]).find(
					({ id }) => id === "tools",
				)?.text,
		),
	).toEqual(
		[
			"Used ena: a, ena: b, ena: c and 3 more.",
			"Used ena: d, ena: e, ena: f and 3 more.",
			"Used ena: a, ena: b, ena: c and 3 more.",
		].map(
			(used) => `${used} Studio cannot tell what those tools changed or sent.`,
		),
	);
	expect(known[2].tools).toHaveLength(6);
	// Whoever does not see the row is told as much as it says.
	const all = turns(
		events(...turn(1, "ask", ...free(1)), ...turn(2, "ask", ...free(2))),
	);
	const before = toldBefore(all);
	expect(all.map((one, i) => endedAs(one, before[i]))).toEqual([
		"Done. The summary says more",
		"Done. 1 command ran without this session's limits",
	]);
});

test("each recorded turn has what the service found after it", () => {
	const said = turns(recorded("turn-files")).map((turn) =>
		summaryOf(turn, "OpenAI", PLACE)
			.filter(({ isLeftOut }) => !isLeftOut)
			.map(({ id }) => id),
	);
	expect(said).toEqual([
		[
			"changed-notes.md",
			"found",
			"found:out/old.csv",
			"found:results/fold.csv",
			"time",
		],
		[],
		[],
	]);
});

test("what Studio found in the folder after a turn stands in its summary, and never as the turn's own doing", () => {
	const looked = (
		looked: "all" | "part" | "none",
		files: readonly string[] = [],
		more: Partial<NoticeData> = {},
	): Told => [
		"notice",
		{
			code: "turn-files",
			looked,
			...(looked !== "none" && {
				files: files.map((one) => ({
					path: one.replace(/^[-+?]/, ""),
					ref: `isd://p/file/${encodeURIComponent(one)}?v=${one.startsWith("-") ? "absent" : "sha256:a"}`,
					...(!/^[-?]/.test(one) && { new: one.startsWith("+") }),
				})),
				more_files: 0,
				other_sessions: false,
			}),
			...more,
		},
	];
	const wrote = (path: string, kind = "add", move_to?: string): Told => [
		"file.changed",
		{ status: "completed", changes: [{ path, kind, move_to }] },
		`f-${kind}`,
	];
	const make = [runs("c1", "make"), ran("c1")];
	const said = (...told: Told[]) => {
		const turn = shown(["turn.started", { preset: "project" }], ...told);
		return [
			...summaryOf(turn, "OpenAI", CODEX)
				.filter(({ id }) => /^(changed|none|unseen|found|why)/.test(id))
				.map(({ text, isMore }) => {
					const html = renderToStaticMarkup(createElement("p", null, text));
					const words = html.replace(/<[^>]+>/g, "").replaceAll("&quot;", '"');
					// It is there once somebody asks.
					return isMore ? `(${words})` : words;
				}),
			foundAs(turn),
		].filter(Boolean);
	};
	const HEAD = "In the folder while this turn ran";
	const PART = "There may be more: Studio could not look everywhere";
	// Until it is told nobody knows whether Studio looks.
	expect(said(...make, ends())).toEqual(["Files may have changed"]);
	expect(said(...make, ends(), looked("none"))).toEqual([
		"Files may have changed",
		"Studio could not look for changed files",
	]);
	expect(said(...make, ends(), looked("all"))).toEqual([
		"No change seen in the project folder",
		"No change seen in the project folder",
	]);
	expect(said(...make, ends(), looked("part"))).toEqual([
		"Files may have changed",
		"Studio could not look at the whole project folder",
	]);
	expect(said(...make, ends(), looked("part", ["a.csv"]))).toEqual([
		HEAD,
		"a.csv, changed",
		PART,
		"1 file changed in the folder while it ran",
	]);
	// What is gone stands first, and one more than are named has the place of the line that would count it.
	const six = ["a", "b", "c", "d", "e", "-f"];
	expect(said(...make, ends(), looked("all", six))).toEqual([
		HEAD,
		"f, deleted",
		...["a", "b", "c", "d", "e"].map((one) => `${one}, changed`),
		"6 files changed in the folder while it ran, 1 deleted",
	]);
	expect(said(...make, ends(), looked("all", ["-a"]))).toEqual([
		HEAD,
		"a, deleted",
		"1 file changed in the folder while it ran, deleted",
	]);
	// Then comes what was written over, and what is new last.
	expect(said(...make, ends(), looked("all", ["+a", "b", "-c"]))).toEqual([
		HEAD,
		...["c, deleted", "b, changed", "a, new"],
		"3 files changed in the folder while it ran, 1 deleted",
	]);
	// Whoever cannot tell says so: a wrong "new" would hide that something was lost.
	expect(said(...make, ends(), looked("all", ["?a", "+b"]))).toEqual([
		HEAD,
		...["a, new or changed", "b, new"],
		"2 files changed in the folder while it ran",
	]);
	const news = ["+1", "+2", "+3", "+4", "+5", "+6", "+7"];
	expect(said(...make, ends(), looked("all", news))).toContain(
		"and 2 more new files",
	);
	expect(said(...make, ends(), looked("all", [...news, "?8"]))).toContain(
		"and 3 more new files",
	);
	expect(
		said(...make, ends(), looked("all", news, { more_files: 1 })),
	).toContain("and 3 more files");
	const gone = ["-1", "-2", "-3", "-4", "-5", "-6"];
	expect(
		said(
			...make,
			ends(),
			looked("all", ["a/b", ...gone], {
				more_files: 100,
				other_sessions: true,
			}),
		),
	).toEqual([
		"In the folder while this and another session ran",
		...["1", "2", "3", "4", "5"].map((one) => `${one}, deleted`),
		"(6, deleted)",
		"(a/b, changed)",
		"(and 100 more files)",
		"and 102 more files, 1 deleted",
		"107 files changed in the folder while it ran, 6 deleted",
	]);
	// What is gone is named before the rest: only where nothing else is can more of it be without a name.
	expect(
		said(
			...make,
			ends(),
			looked("all", [...gone, "-7"], { more_files: 100 }),
		).slice(-2),
	).toEqual([
		"and 102 more files, at least 2 deleted",
		"107 files changed in the folder while it ran, at least 7 deleted",
	]);
	// A name that could pass for two has its quotes, there as in what the runtime tells.
	expect(said(...make, ends(), looked("all", ["a\nb"]))).toContain(
		'"a\\nb", changed',
	);
	expect(
		said(wrote("/project/a\nb"), ends(), looked("all", ["+a\nb"])),
	).toEqual(['Created "a\\nb"']);
	expect(said(...make, ends(), looked("all", ["a\u202eb"]))).toContain(
		"aU+202Eb, changed",
	);
	// Its reference says that it is gone, and not its name.
	expect(said(...make, ends(), looked("all", ["absent.csv"]))).toContain(
		"absent.csv, changed",
	);
	// The last look counts, and one that says nothing of itself is none.
	expect(
		said(...make, ends(), looked("all", ["a"]), looked("all", ["b"])),
	).toEqual([HEAD, "b, changed", "1 file changed in the folder while it ran"]);
	expect(said(...make, ends(), ["notice", { code: "turn-files" }])).toEqual([
		"Files may have changed",
		"Studio could not look for changed files",
	]);
	// Whoever did not hear that files may have changed hears nothing of it.
	const words: Told = ["message.completed", { text: "Hello." }, "m1"];
	expect(said(words, ends(), looked("all"))).toEqual([
		"This turn changed nothing",
	]);
	// Of a tool that was told of before they hear only that files may have changed.
	const uses: Told[] = [
		["tool.started", { tool: "x", server: "y" }, "u1"],
		["tool.ended", { tool: "x", server: "y" }, "u1"],
	];
	const again = shown(
		["turn.started", { preset: "ask" }],
		...uses,
		ends(),
		looked("all"),
	);
	const before = { tools: ["y: x"] };
	expect(foundAs(again)).toBeUndefined();
	expect(foundAs(again, before)).toBe("No change seen in the project folder");
	// While the agent only talked, somebody else saved a file.
	expect(said(ends(), looked("all", ["a.csv"]))).toEqual([
		"This turn changed nothing",
	]);
	// What the runtime told is told by that, unless it is not so any more.
	const notes = wrote("/project/notes.md");
	expect(said(notes, ends(), looked("all", ["+notes.md"]))).toEqual([
		"Created notes.md",
	]);
	// Whoever heard that other files may have changed hears that none has.
	expect(said(notes, ...make, ends(), looked("all", ["+notes.md"]))).toEqual([
		"Created notes.md",
		"No other change seen in the project folder",
	]);
	// "Created" where there was one: it was written over.
	const over = [
		`Also ${HEAD.replace("In", "in")}`,
		"notes.md, changed",
		"1 file changed in the folder while it ran",
	];
	expect(said(notes, ends(), looked("all", ["notes.md"]))).toEqual([
		"Created notes.md",
		...over,
	]);
	expect(
		said(
			notes,
			wrote("/project/notes.md", "update"),
			ends(),
			looked("all", ["notes.md"]),
		),
	).toContain("notes.md, changed");
	expect(
		said(
			wrote("/project/a.md", "update", "/project/notes.md"),
			ends(),
			looked("all", ["-a.md", "notes.md"]),
		),
	).toEqual(["Moved notes.md", ...over]);
	expect(
		said(
			wrote("/project/notes.md", "update"),
			ends(),
			looked("all", ["notes.md"]),
		),
	).toEqual(["Changed notes.md"]);
	expect(
		said(
			wrote("/project/notes.md", "delete"),
			notes,
			ends(),
			looked("all", ["notes.md"]),
		),
	).toContain("notes.md, changed");
	// Where nobody can tell, nothing is said against it.
	expect(said(notes, ends(), looked("all", ["?notes.md"]))).toEqual([
		"Created notes.md",
	]);
	// A runtime writes the paths of its system.
	expect(
		said(wrote("sub\\a.md"), ends(), looked("all", ["+sub/a.md"])),
	).toEqual([expect.stringMatching(/^Created /)]);
	expect(
		said(
			wrote("sub\\a.md", "update", "sub\\b.md"),
			ends(),
			looked("all", ["-sub/a.md", "+sub/b.md"]),
		),
	).toEqual([expect.stringMatching(/^Moved /)]);
	// It told of all that Studio names, and there are more.
	expect(
		said(notes, ends(), looked("all", ["+notes.md"], { more_files: 50 })),
	).toEqual([
		"Created notes.md",
		over[0],
		"50 more files",
		"50 files changed in the folder while it ran",
	]);
	expect(said(notes, ends(), looked("all", ["-notes.md", "x"]))).toEqual([
		"Created notes.md",
		`Also ${HEAD.replace("In", "in")}`,
		"notes.md, deleted",
		"x, changed",
		"2 files changed in the folder while it ran, 1 deleted",
	]);
	expect(
		said(
			wrote("/project/a.md", "update", "/project/b.md"),
			ends(),
			looked("all", ["-a.md", "+b.md"]),
		),
	).toEqual(["Moved b.md"]);
	expect(
		said(wrote("/project/a.md", "delete"), ends(), looked("all", ["-a.md"])),
	).toEqual(["Deleted a.md"]);
});

test("what a command without limits wrote in the folder is known where Studio saw all of it", () => {
	const said = (how: "all" | "part") =>
		summaryOf(
			shown(
				...begin,
				runs("c1", "make"),
				asks("p1", "c1"),
				...once("p1"),
				ran("c1"),
				ends(),
				["notice", { code: "turn-files", looked: how, files: [] }],
			),
			"OpenAI",
			CODEX,
		)
			.map(({ text }) => text)
			.filter((text) => `${text}`.includes("cannot tell"));
	const rest = (how: "all" | "part") => {
		const turn = shown(
			["turn.started", { preset: "ask" }],
			wants("p1", "permissions", {
				permissions: { fileSystem: { write: ["/project/out"] } },
			}),
			...once("p1"),
			runs("c1", "touch out/a"),
			ran("c1"),
			["tool.started", { tool: "x", server: "y" }, "u1"],
			["tool.ended", { tool: "x", server: "y" }, "u1"],
			ends(),
			["notice", { code: "turn-files", looked: how, files: [] }],
		);
		return summary(turn).flatMap((text) =>
			`${text}`.split("cannot tell what ").slice(1),
		);
	};
	expect(rest("all")).toEqual([
		"they read, reached or wrote elsewhere.",
		"that tool changed elsewhere or sent.",
	]);
	expect(rest("part")).toEqual([
		"they read, wrote or reached.",
		"that tool changed or sent.",
	]);
	const RAN = "1 command ran without this session's limits.";
	expect(said("all")).toEqual([
		`${RAN} Studio cannot tell what it read, reached or wrote elsewhere.`,
	]);
	expect(said("part")).toEqual([
		`${RAN} Studio cannot tell what it read, wrote or reached.`,
	]);
});

test("how many commands ran is not said again under the one group that says it", () => {
	const drawn = (...told: Told[]) =>
		summaryOf(
			shown(["turn.started", { preset: "project" }], ...told, ends()),
			"OpenAI",
			CODEX,
		).flatMap(({ id, isLeftOut }) => (isLeftOut ? [] : [id]));
	const one = [runs("c1", "make"), ran("c1")];
	const words: Told = ["message.completed", { text: "Again." }, "m1"];
	expect(drawn(...one)).not.toContain("ran");
	expect(drawn(...one, words, runs("c2", "make"), ran("c2"))).toContain("ran");
	// That it changed nothing goes without saying only of a turn that did nothing at all.
	expect(drawn(words)).toEqual([]);
	expect(
		drawn(
			["tool.started", { tool: "webSearch", query: "UMAP" }, "u1"],
			["tool.ended", { tool: "UMAP" }, "u1"],
		),
	).toEqual(["none"]);
});

test("whoever does not see the end of a turn is told what stands beside it", () => {
	const said = (preset: string, ...how: Told[]) =>
		endedAs(shown(["turn.started", { preset }], ...how));
	const make = [runs("c1", "make"), ran("c1")];
	const stop = ends("interrupted", { stopped_by: "person" });
	expect(said("project", ...make, ends())).toBe("Done. Files may have changed");
	expect(said("project", ...make, stop)).toBe(
		"Stopped by you. Files may have changed",
	);
	expect(said("ask", ...make, stop)).toBe(
		"Stopped by you. No change was reported",
	);
	expect(said("ask", stop)).toBe("Stopped by you. This turn changed nothing");
	expect(said("ask", ...make, ends())).toBe("Done");
	// Of what needs a card they are told that there is one, and nothing twice.
	const free = [runs("c1", "x"), asks("p1", "c1"), ...once("p1"), ran("c1")];
	expect(said("ask", ...free, ends())).toBe("Done. The summary says more");
	const lost = ends("interrupted");
	expect(said("project", runs("c1", "make"), lost)).toBe(
		"Interrupted. Files may have changed. 1 command may still be running",
	);
	expect(said("ask", ...free, runs("c2", "make"), lost)).toBe(
		"Interrupted. 1 command may still be running. The summary says more",
	);
	expect(said("project")).toBeUndefined();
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
		"Ran 1 command · 1 s > curl x, done, Ran without your answer, Which limits it had is not known",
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
	// Nor to be none.
	expect(turn.limits).toBeUndefined();
	const [asked] = waitingOf(
		all(
			events(
				["turn.started", { preset: "gentle" }],
				runs("a", "make"),
				asks("q", "a"),
			),
		),
		PLACE,
	);
	const { facts } = cardOf(asked, {
		name: "Agent 1",
		runtime: { name: "Codex" },
		folder: "/project",
		tighter: "",
	});
	expect(facts[0]).toMatchObject({
		name: "Needs",
		lead: "to run without this session's limits.",
	});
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
