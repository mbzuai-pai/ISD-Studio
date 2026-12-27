// What a request's card says and which answers it takes, by what is asked (`src/workspace/agent/card.ts`). How it looks and works is
// in agent-request.spec.ts.
import { expect, test } from "@playwright/test";
import {
	limitsInForce,
	type RequestAnswer,
} from "../src/design-system/components";
import type { About } from "../src/workspace/agent/about";
import {
	type Asked,
	approvedAs,
	cardOf,
	exceptionsOf,
	grantedIn,
	linesOf,
	reachedIn,
	shortIn,
	typedIn,
	wordsOf,
} from "../src/workspace/agent/card";
import type { Part, Turn } from "../src/workspace/agent/session";

const BY = {
	name: "Agent 1",
	runtime: { name: "Codex" },
	folder: "/project",
	tighter: "",
};
const NETWORK_ALONE = { network: { enabled: true } };
const ALL: RequestAnswer[] = ["once", "session", "deny", "stop"];
const card = (
	about: About | undefined,
	more: Partial<Asked> & { answers?: readonly RequestAnswer[] } = {},
	by: Partial<typeof BY> = {},
) =>
	cardOf(
		{ command: "make", under: "project", own: 0, answers: ALL, about, ...more },
		{ ...BY, ...by },
	);
const facts = (about: About | undefined, more: Partial<Asked> = {}) =>
	card(about, more).facts.map(({ name, lead, value }) =>
		[name, lead, value].filter(Boolean).join(" "),
	);
/** The answers that it takes. */
const takes = ({ without }: ReturnType<typeof card>) =>
	ALL.filter((answer) => !(answer in without));
const command = (
	how: Extract<About, { kind: "command" }>["how"],
	more: object = {},
): About => ({ kind: "command", how, command: "make", ...more });

const FREE =
	"no limits for this one command. It can then change any file and use the network.";

test("a command that is to start says what it needs and where it runs", () => {
	const plain = card(undefined);
	expect(plain).toMatchObject({
		title: "Agent 1 (Codex) asks to run a command",
		subject: "make",
	});
	expect(takes(plain)).toEqual(ALL);
	expect(facts(undefined)).toEqual([
		`Needs ${FREE}`,
		"Runs in the project folder",
	]);
	expect(facts(command("start", { folder: "/project/data" }))[1]).toBe(
		"Runs in data, in the project folder",
	);
	expect(facts(command("start", { folder: "/other" }))[1]).toBe(
		"Runs in /other",
	);
	// Where nobody said the folder it is not said to be the project's.
	expect(facts(command("start"))).toHaveLength(1);
	// No limits leaves none to run without.
	expect(facts(undefined, { under: "full" })[0]).toContain(
		"none, under “No limits”. The runtime asks all the same.",
	);
});

test("one that ran before says that, and what stopped it", () => {
	const again = card(command("rerun", { host: "rfam.org" }));
	expect(again.title).toBe("Agent 1 (Codex) asks to run a command again");
	expect(again.does?.once).toMatch(/^Runs this once more, without limits/);
	expect(facts(command("rerun", { host: "rfam.org" }))[0]).toBe(
		`Needs ${FREE} This session's limits kept it from rfam.org.`,
	);
	expect(facts(command("rerun"))[0]).toBe(
		`Needs ${FREE} This session's limits stopped it the first time.`,
	);
});

test("what is asked of a command that runs names that command, or that nobody did", () => {
	expect(card(command("sub-command", { within: "make all" }))).toMatchObject({
		title: "Agent 1 (Codex) asks to run a part of a command",
		facts: [
			{ name: "Part of", value: "make all", mono: true },
			{
				name: "Needs",
				lead: "no limits for this part.",
				value: "It can then change any file and use the network.",
			},
		],
	});
	const input = card(command("input", { within: "conda install x" }));
	expect(input).toMatchObject({
		title: "Agent 1 (Codex) asks to type into a running command",
		subjectName: "Input",
		facts: [{ name: "Into", value: "conda install x", mono: true }],
	});
	// An approval of some words does not hold for the next command that gets them.
	expect(takes(input)).toEqual(["once", "deny", "stop"]);
	expect(facts(command("input"))).toEqual([
		"Into a command that is running now. Studio was not told which.",
	]);
	const address = card(
		command("connection", { command: undefined, host: "rcsb.org" }),
	);
	expect(address).toMatchObject({
		title: "Agent 1 (Codex) asks to reach an address",
		subject: "rcsb.org",
		facts: [
			{ name: "For", value: expect.stringContaining("not told which") },
			{ name: "Blocked by", value: expect.stringContaining("off the network") },
		],
	});
	// One answer is for one connection, and says so.
	expect(address.does?.once).toContain("The next one to this address asks");
	expect(address.scope?.[0]).toContain("this address, from any command");
	expect(
		card(command("connection", { host: "rcsb.org" })).scope?.[0],
	).toContain("this address, from exactly this command");
});

const files = (
	changes: [string, string?, string?][],
	folder?: string,
): About => ({
	kind: "files",
	changes: changes.map(([path, kind, to]) => ({ path, kind, to })),
	folder,
});

test("files are named with what is done to them, and where they are", () => {
	const title = (...changes: [string, string?, string?][]) =>
		card(files(changes)).title.replace("Agent 1 (Codex) asks to ", "");
	expect(title(["/project/a", "add"])).toBe("make a file");
	expect(title(["/project/a", "add"], ["/project/b", "add"])).toBe(
		"make 2 files",
	);
	expect(title(["/project/a", "add"], ["/project/b", "delete"])).toBe(
		"change 2 files",
	);
	expect(title(["/project/a", "delete"])).toBe("delete a file");
	expect(title(["/project/a", "update", "/project/b"])).toBe("move a file");
	expect(title()).toBe("change files");
	expect(
		card(files([["/project/a", "update", "/x/b"]])).changes?.[0],
	).toMatchObject({ path: "a → /x/b", did: "moved" });

	const needs = (about: About, under: Asked["under"] = "project") =>
		facts(about, { under })[0];
	expect(needs(files([["/project/a", "add"]]), "ask")).toBe(
		"Limits “Ask first” changes no file without your answer.",
	);
	expect(needs(files([["/x/a"], ["/project/b"]]))).toBe(
		"Where 1 of these 2 files is outside the project folder.",
	);
	// One that is moved out of the folder is written outside it.
	expect(title(["/project/a", "update", "/x/b"])).toBe(
		"move a file outside the project folder",
	);
	// A step back in a path can lead out of the folder: it is not said to be in there.
	expect(shortIn("/project")("/project/../etc/hosts")).toBe(
		"/project/../etc/hosts",
	);
	expect(title(["/project/../etc/hosts"])).toContain("outside");
	// A yes to it lets more happen than is seen.
	const wide = card(files([["/x/a", "add"]], "/x"));
	expect(wide.facts.at(-1)?.value).toContain(
		"write anywhere in /x from then on",
	);
	expect(wide.does?.once).toContain("may then write in /x without asking");
	// Without a name there is nothing to say yes to in the dark.
	expect(card(files([])).subject).toBe("The runtime did not say which files.");
	// What was there before cannot be brought back by a later no.
	expect(
		card(files([["/project/a", "delete"]]), {
			answers: ["once", "deny", "stop"],
		}).without.session,
	).toBe("Deleting can only be allowed once");
});

test("wider limits are told one by one, and nothing that is asked for is left out", () => {
	const wider = card({
		kind: "permissions",
		asked: {
			network: { enabled: true },
			fileSystem: { read: null, write: ["/project", "/x"], globs: ["*.csv"] },
			macos: { automation: "all" },
		},
	});
	expect(wider.subject?.split("\n")).toEqual([
		"Use the network",
		"Write anywhere in the project folder",
		"Write anywhere in /x",
		"fileSystem.globs: *.csv",
		"macos.automation: all",
	]);
	expect(wider.labels).toEqual({ once: "Allow for this turn" });
	expect(takes(wider)).toEqual(["once", "deny", "stop"]);
	expect(wider.scope?.[0]).toContain("Deny it and say what you would allow");
	expect(wider.facts[0]).toMatchObject({
		lead: "all of this, for every command until this turn ends.",
		value: "Writing includes changing and deleting what is there.",
	});
	// Nothing is said of writing where it does not ask for that.
	expect(facts({ kind: "permissions", asked: NETWORK_ALONE })[0]).not.toContain(
		"Writing",
	);
});

test("a tool shows its input, and Studio does not say what it does", () => {
	const tool = card(
		{ kind: "tool", tool: "add", server: "zotero", input: { n: 1, to: null } },
		{ command: "zotero: add" },
	);
	expect(tool.subject).toBe("zotero: add\nn: 1\nto: null");
	expect(tool.facts[0].value).toContain("Studio cannot tell in advance");
	expect(tool.scope?.[0]).toContain("this tool, with any input");
	// A name with a line break cannot pass for the input.
	expect(
		card({ kind: "tool", tool: "x" }, { command: "a\nb" }).subject,
	).not.toContain("\n");
});

test("what a tool is given is told in lines, and no value of it passes for another line", () => {
	expect(
		linesOf({
			collection: "Riboswitches",
			dois: ["10.1038/nature02798", "x"],
			where: { depth: 2, tags: [], more: {} },
			ok: true,
		}),
	).toBe(
		[
			"collection: Riboswitches",
			"dois:",
			"  - 10.1038/nature02798",
			"  - x",
			"where:",
			"  depth: 2",
			"  tags: []",
			"  more: {}",
			"ok: true",
		].join("\n"),
	);
	// What could be read as something else stands as code has it.
	for (const text of [
		"a\nto: everyone",
		"a\rb",
		"a\u2028b",
		"to: everyone",
		"true",
		"null",
		"12",
		"-3.5",
		"",
		" a",
		"a ",
		"- a",
		'"a"',
	])
		expect(linesOf({ x: text }), JSON.stringify(text)).toBe(
			`x: ${JSON.stringify(text)}`,
		);
	expect(linesOf({ "a\nb": 1 })).toBe('"a\\nb": 1');
	expect(linesOf([["a"], "b"])).toBe("-\n  - a\n- b");
	// Nothing, words alone, a number alone.
	expect([null, "a b", 3].map((one) => linesOf(one))).toEqual(["", "a b", "3"]);
});

test("the buttons say in short what the lines under them say whole", () => {
	expect(card(undefined).holds).toEqual({
		once: "without limits",
		session: "each time without limits",
	});
	// Under No limits there is nothing to be without.
	expect(card(undefined, { under: "full" }).holds).toEqual({
		once: undefined,
		session: "exactly this command",
	});
	const address = (command?: string): About => ({
		kind: "command",
		how: "connection",
		host: "rcsb.org",
		command,
	});
	expect(card(address()).holds?.session).toBe("from any command");
	expect(card(address("curl x")).holds?.session).toBe("from this command");
	const files = (n: number, folder?: string): About => ({
		kind: "files",
		changes: Array.from({ length: n }, (_, i) => ({ path: `/x/${i}` })),
		folder,
	});
	expect([0, 1, 2].map((n) => card(files(n)).holds?.once)).toEqual([
		undefined,
		"this change",
		"these 2 changes",
	]);
	expect(card(files(1, "/x")).holds?.once).toBe("and any in that folder");
	// What runs under such an approval can be another thing by then.
	expect(card(undefined).scope?.[0]).toContain(
		"even if a script that it runs has changed",
	);
	expect(card(address()).scope?.[0]).not.toContain("script");
});

test("a question cannot be allowed", () => {
	const question = card(
		{ kind: "question", asks: ["Which one?", "Why?"] },
		{ answers: ["once", "stop"] },
	);
	expect(question.subject).toBe("Which one?\n\nWhy?");
	expect(takes(question)).toEqual(["stop"]);
	expect(question.labels).toEqual({ stop: "Stop the turn" });
	// One that can be refused can be: then "Deny and stop" is another thing than that.
	const form = card({ kind: "question", asks: ["Which one?"] });
	expect(takes(form)).toEqual(["deny", "stop"]);
	expect(form.labels).toBeUndefined();
});

test("what this window does not know is shown as it came", () => {
	const other = card(
		{ kind: "other", says: { model: "x", reason: null, agent_signs: [] } },
		{ says: "Switch the model", answers: ["once", "deny"] },
	);
	expect(other.subject).toBe('Switch the model\n{\n  "model": "x"\n}');
	expect(other.facts[0].value).toContain(
		"Studio cannot say what allowing this does",
	);
	expect(takes(other)).toEqual(["once", "deny"]);
	const how = card(command("later" as "start"));
	expect(how.title).toBe("Agent 1 (Codex) asks about a command");
	expect(takes(how)).toEqual(["once", "deny", "stop"]);
});

test("Studio's own question says who asks", () => {
	const own = card({ kind: "workspace", facts: [] });
	expect(own.title).toBe(
		"Studio asks before Agent 1 changes something of yours",
	);
	expect(own.facts[0].value).toContain("under any limits");
	expect(takes(own)).toEqual(["once", "deny", "stop"]);
});

test("a hidden part in what is asked leaves only an answer for this once", () => {
	const hidden = (about: About | undefined, command: string, own?: number) =>
		card(about, { command, own });
	expect(takes(hidden(undefined, "curl <secret>"))).toEqual([
		"once",
		"deny",
		"stop",
	]);
	expect(hidden(undefined, "curl <secret>").without.session).toBe(
		"Only once, as a part may be hidden",
	);
	expect(hidden(undefined, "curl <secret>", 0).without.session).toBe(
		"Only once, as a part is hidden",
	);
	expect(hidden(undefined, "curl <secret>", 1).without.session).toBe(
		"Only once, as it says <secret>",
	);
	const input = { key: "<secret>" };
	expect(takes(hidden({ kind: "tool", tool: "x", input }, "x"))).not.toContain(
		"session",
	);
});

test("what is allowed for the session ends with tighter limits", () => {
	const until = card(undefined, {}, { tighter: "Ask first" });
	expect(until.scope?.[0]).toContain("until the next turn");
	expect(card(undefined).scope?.[0]).toContain("until you close the session");
	// A session that was not offered is not spoken of.
	expect(card(undefined, { answers: ["once", "deny"] }).scope?.[0]).toBe(
		"“Allow once”: this command, this one time, without limits.",
	);
});

test("what is typed is shown as keys, where the runtime's line for it can be read", () => {
	const keys = (word: string) => typedIn(`write_stdin --session-id 7 ${word}`);
	expect(keys("'y\n'")).toEqual({ text: "y", ends: "presses Return" });
	expect(keys("y")).toEqual({ text: "y", ends: "does not press Return" });
	expect(keys("'\n'")).toEqual({ text: "Return" });
	expect(keys("'a b\r\nc\n'")).toEqual({
		text: "a b\nc",
		ends: "presses Return",
	});
	expect(keys(`'it'"'"'s'`)?.text).toBe("it's");
	expect(typedIn("write_stdin y")?.text).toBe("y");
	// Anything else stands as it came: more than one word, an open quote, another form, nothing at all.
	for (const line of [
		"write_stdin 1 y",
		"write_stdin --session-id 1 'y",
		"write_stdin --session-id 1 'a' 'b'",
		'write_stdin {"chars":"y"}',
		"write_stdin --session-id 1 ''",
		"make",
	]) {
		expect(typedIn(line), line).toBeUndefined();
		expect(card(command("input"), { command: line }).subject).toBe(line);
	}
	const typed = card(
		command("input", { within: "conda install x", said: "Proceed ([y]/n)?" }),
		{ command: "write_stdin --session-id 1 'y\n'" },
	);
	expect(typed.subject).toBe("y");
	expect(typed.facts.map(({ name, value }) => `${name} ${value}`)).toEqual([
		"Then presses Return",
		"Into conda install x",
		"It printed Proceed ([y]/n)?",
	]);
});

test("where the agent says no reason the card says that, and where none is due it does not", () => {
	const reason = (about: About | undefined, reason: string) =>
		cardOf(
			{ command: "make", under: "project", own: 0, about, reason },
			BY,
		).facts.some(({ name }) => name === "Reason");
	expect(reason(undefined, "")).toBe(true);
	expect(reason(undefined, "It is needed.")).toBe(false);
	expect(reason(command("connection"), "")).toBe(true);
	expect(reason({ kind: "question", asks: ["Which?"] }, "")).toBe(false);
});

const record = (
	about: About | undefined,
	became: Extract<Part, { kind: "record" }>["became"] = "allowed",
): Part => ({
	id: `${Math.random()}`,
	kind: "record",
	said: "",
	of: { command: "make", under: "project", about },
	became,
});
const turn = (...parts: Part[]) => ({ parts }) as unknown as Turn;
const NETWORK = { network: { enabled: true }, fileSystem: { write: ["/x"] } };

test("what the person let every command of a turn do is known from what they answered", () => {
	const wider: About = { kind: "permissions", asked: NETWORK };
	expect(grantedIn(turn(record(wider), record(wider)), BY)).toEqual([
		"Use the network",
		"Write anywhere in /x",
	]);
	for (const became of ["denied", "cancelled", "unknown"] as const)
		expect(grantedIn(turn(record(wider, became)), BY)).toEqual([]);
	expect(grantedIn(turn(record(undefined)), BY)).toEqual([]);
	const address = command("connection", { host: "rcsb.org" });
	expect(reachedIn(turn(record(address), record(address, "denied")))).toEqual([
		"rcsb.org",
	]);
	// All of it in one line, for its record.
	expect(wordsOf({ command: "", under: "project", about: wider }, BY)).toEqual(
		expect.objectContaining({
			inLine: "Use the network · Write anywhere in /x",
		}),
	);
});

test("an approval is listed as what it is, and only commands and addresses open the network", () => {
	const of = (about: About | undefined, more: object = {}) =>
		approvedAs({ command: "make", under: "project", about, ...more }, BY);
	expect(of(undefined)).toEqual({
		command: "make",
		covers:
			"Exactly this command, started in the project folder, each time without this session's limits, until you close the session or quit Studio.",
	});
	expect(of(undefined, { ended: true, mark: "x" }).covers).toBe(
		"It covered exactly this command, started in the project folder.",
	);
	expect(of(files([["/x/a"]]), { mark: "x" }).covers).toBe(
		"Any later change to this file.",
	);
	expect(of(files([["/x/a"], ["/x/b"]])).covers).toContain(
		"Any later change to these 2 files, until",
	);
	expect(of(command("connection", { host: "rcsb.org" }))).toMatchObject({
		command: "rcsb.org",
	});

	const tool: About = { kind: "tool", tool: "x" };
	const said = (
		abouts: (About | undefined)[],
		granted: string[] = [],
		limits: "project" | "read-only" | "full" = "project",
	) => {
		const { network, beyond } = limitsInForce(
			limits,
			exceptionsOf(
				abouts.map((about) => ({ command: "make", about })),
				granted,
			),
		);
		return [network, beyond?.short, beyond?.says];
	};
	expect(said([])).toEqual(["Network: off", undefined, undefined]);
	expect(said([tool])).toEqual([
		"Network: off",
		"+1",
		"1 thing is allowed for this session.",
	]);
	expect(said([undefined, command("connection"), tool])).toEqual([
		"Network: off, except 1 command and 1 address",
		"+3",
		"1 command may run without these limits; 1 address may be reached; 1 more thing is allowed.",
	]);
	expect(said([], ["Use the network"])[0]).toBe(
		"Network: on until this turn ends",
	);
	// More room for writing opens no network.
	expect(said([], ["Write in /x"])).toEqual([
		"Network: off",
		"+1",
		"Every command has wider limits until this turn ends.",
	]);
	for (const limits of ["read-only", "full"] as const)
		expect(said([undefined], ["Use the network"], limits)[1]).toBeUndefined();
});
