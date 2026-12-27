// What a request's card says and which answers it takes, by what is asked (`src/workspace/agent/card.ts`). How it looks and works is
// in agent-request.spec.ts.
import { expect, test } from "@playwright/test";
import type { RequestAnswer } from "../src/design-system/components";
import type { About } from "../src/workspace/agent/about";
import { type Asked, cardOf, shortIn } from "../src/workspace/agent/card";

const BY = {
	name: "Agent 1",
	runtime: { name: "Codex" },
	folder: "/project",
	tighter: "",
};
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
	card(about, more).facts.map(({ name, value }) => `${name} ${value}`);
/** The answers that it takes. */
const takes = ({ without }: ReturnType<typeof card>) =>
	ALL.filter((answer) => !(answer in without));
const command = (
	how: Extract<About, { kind: "command" }>["how"],
	more: object = {},
): About => ({ kind: "command", how, command: "make", ...more });

const FREE = "This one command can then change any file and use the network.";
const WITHOUT = "without the limits of “Work in this project”";

test("a command that is to start says what it needs and where it runs", () => {
	const plain = card(undefined);
	expect(plain).toMatchObject({
		title: "Agent 1 (Codex) asks to run a command",
		subject: "make",
	});
	expect(takes(plain)).toEqual(ALL);
	expect(facts(undefined)).toEqual([
		`Needs to run ${WITHOUT}. ${FREE}`,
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
		"nothing is confined under “No limits”",
	);
});

test("one that ran before says that, and what stopped it", () => {
	const again = card(command("rerun", { host: "rfam.org" }));
	expect(again.title).toBe("Agent 1 (Codex) asks to run a command again");
	expect(again.onceDoes).toMatch(/^Runs this once more, without limits/);
	expect(facts(command("rerun", { host: "rfam.org" }))[0]).toBe(
		`Needs to run again ${WITHOUT}, which kept it from rfam.org. ${FREE}`,
	);
	expect(facts(command("rerun"))[0]).toBe(
		`Needs to run again ${WITHOUT}, which stopped it the first time. ${FREE}`,
	);
});

test("what is asked of a command that runs names that command, or that nobody did", () => {
	expect(card(command("sub-command", { within: "make all" }))).toMatchObject({
		title: "Agent 1 (Codex) asks to run a part of a command",
		facts: [{ name: "Needs" }, { name: "Part of", value: "make all" }],
	});
	const input = card(command("input", { within: "conda install x" }));
	expect(input).toMatchObject({
		title: "Agent 1 (Codex) asks to type into a running command",
		subjectName: "Input",
		facts: [{ name: "Into", value: "conda install x" }],
	});
	// An approval of some words does not hold for the next command that gets them.
	expect(takes(input)).toEqual(["once", "deny", "stop"]);
	expect(facts(command("input"))).toEqual([
		"Into a command that runs. Studio was not told which.",
	]);
	const address = card(
		command("connection", { command: undefined, host: "rcsb.org" }),
	);
	expect(address).toMatchObject({
		title: "Agent 1 (Codex) asks to reach an address",
		subject: "rcsb.org",
		labels: { session: "Allow this address for the session" },
	});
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
		"Needs your answer: “Ask first” changes no file without it.",
	);
	expect(needs(files([["/x/a"], ["/project/b"]]))).toBe(
		"Needs to write outside the project folder, for 1 of these 2 files.",
	);
	// One that is moved out of the folder is written outside it.
	expect(needs(files([["/project/a", "update", "/x/b"]]))).toBe(
		"Needs to write outside the project folder.",
	);
	// A step back in a path can lead out of the folder: it is not said to be in there.
	expect(shortIn("/project")("/project/../etc/hosts")).toBe(
		"/project/../etc/hosts",
	);
	expect(needs(files([["/project/../etc/hosts"]]))).toContain("outside");
	// A yes to it lets more happen than is seen.
	const wide = card(files([["/x/a", "add"]], "/x"));
	expect(wide.facts[0].value).toContain("write anywhere in /x from then on");
	expect(wide.onceDoes).toContain("may then write in /x without asking");
	// Without a name there is nothing to say yes to in the dark.
	expect(card(files([])).subject).toBe("The runtime did not say which files.");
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
		"Write in the project folder",
		"Write in /x",
		"fileSystem.globs: *.csv",
		"macos.automation: all",
	]);
	expect(wider.labels).toEqual({ once: "Allow for this turn" });
	expect(takes(wider)).toEqual(["once", "deny", "stop"]);
	expect(wider.scope?.[0]).toContain("It ends with this turn");
});

test("a tool shows its input, and Studio does not say what it does", () => {
	const tool = card(
		{ kind: "tool", tool: "add", server: "zotero", input: { n: 1, to: null } },
		{ command: "zotero: add" },
	);
	expect(tool.subject).toBe('zotero: add\n{\n  "n": 1,\n  "to": null\n}');
	expect(tool.facts[0].value).toContain("Studio cannot tell it beforehand");
	expect(tool.scope?.[0]).toContain("this tool, with any input");
	// A name with a line break cannot pass for the input.
	expect(
		card({ kind: "tool", tool: "x" }, { command: "a\nb" }).subject,
	).not.toContain("\n");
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
		"Studio cannot say what allowing it does",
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
