// What a request's card says and which answers it takes, by what is asked (`src/workspace/agent/card.ts`). How it looks and works is
// in agent-request.spec.ts.
import { expect, test } from "@playwright/test";
import {
	limitsInForce,
	linesIn,
	type RequestAnswer,
} from "../src/design-system/components";
import type { About } from "../src/workspace/agent/about";
import {
	type Asked,
	approvedAs,
	cardOf,
	exceptionsOf,
	grantedIn,
	openedIn,
	reachedIn,
	shortIn,
	typedIn,
	wordsOf,
} from "../src/workspace/agent/card";
import { linesOf } from "../src/workspace/agent/plain";
import type { Part, Turn } from "../src/workspace/agent/session";
import { summaryOf } from "../src/workspace/agent/summary";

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
	"to run without this session's limits. It can then change any file and use the network.";

test("a command that is to start says what it needs and where it runs", () => {
	const plain = card(undefined);
	expect(plain).toMatchObject({
		title: "Codex asks to run a command",
		subject: "make",
	});
	expect(takes(plain)).toEqual(ALL);
	// Every command runs in the project folder: only another place is told.
	expect(facts(undefined)).toEqual([`Needs ${FREE}`]);
	expect(facts(command("start", { folder: "/project/data" }))[1]).toBe(
		"Runs in data, in the project folder",
	);
	expect(facts(command("start", { folder: "/other" }))[1]).toBe(
		"Runs in /other",
	);
	// Where nobody said the folder it is not said to be the project's.
	for (const how of ["start", "rerun", "sub-command"] as const)
		expect(facts(command(how)).at(-1), how).toBe(
			"Runs in a folder that the runtime did not say",
		);
	// No limits leaves none to run without.
	expect(facts(undefined, { under: "full" })[0]).toContain(
		"none, under “No limits”. The runtime asks all the same.",
	);
});

test("one that ran before says that, and what stopped it", () => {
	const again = card(command("rerun", { host: "rfam.org" }));
	expect(again.title).toBe("Codex asks to run a command again");
	expect(again.does?.once?.[0]).toMatch(/^Runs this once more, without limits/);
	expect(facts(command("rerun", { host: "rfam.org" }))[0]).toBe(
		`Needs ${FREE} This session's limits kept it from rfam.org.`,
	);
	expect(facts(command("rerun"))[0]).toBe(
		`Needs ${FREE} This session's limits stopped it the first time.`,
	);
});

test("what is asked of a command that runs names that command, or that nobody did", () => {
	expect(
		card(command("sub-command", { within: "make all", folder: "/project" })),
	).toMatchObject({
		title: "Codex asks to run a part of a command",
		facts: [
			{ name: "Part of", value: "make all", mono: true },
			{
				name: "Needs",
				lead: "to run without this session's limits.",
				value: "It can then change any file and use the network.",
			},
		],
	});
	// Only the part is denied, and that is no end of the command.
	expect(card(command("sub-command")).does?.deny).toBe(
		"This part does not run. The command goes on without it, or fails.",
	);
	const input = card(command("input", { within: "conda install x" }));
	expect(input).toMatchObject({
		title: "Codex asks to type into a running command",
		subjectName: "Input",
		facts: [
			{ name: "Into", value: "conda install x", mono: true },
			// Why anyone is asked: the limits do not hold the command that gets it.
			{ name: "Access", lead: "beyond this session's limits." },
		],
	});
	// An approval of some words does not hold for the next command that gets them.
	expect(takes(input)).toEqual(["once", "deny", "stop"]);
	expect(facts(command("input"))[0]).toBe(
		"Into a command that is running now. Studio was not told which.",
	);
	const address = card(
		command("connection", { command: undefined, host: "rcsb.org" }),
	);
	expect(address).toMatchObject({
		title: "Codex asks to reach an address",
		subject: "rcsb.org",
		facts: [
			{ name: "For", value: expect.stringContaining("not told which") },
			{
				name: "Needs",
				lead: "the network for this one connection.",
				value: "It can then send data there. Studio cannot see what.",
			},
		],
	});
	// One answer is for one connection, and says so.
	expect(address.does?.once?.[0]).toBe(
		"Lets this one connection send data there. The next one asks again.",
	);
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
		card(files(changes)).title.replace("Codex asks to ", "");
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
	expect(facts(files([["/x/a", "add"]], "/x"))[0]).toBe(
		"Folder all of /x. The agent can then change and delete anything there without asking.",
	);
	// The one change that is shown is the least of it.
	expect(wide.title).toBe("Codex asks to make a file and for a whole folder");
	// What stands over the answers speaks of the folder too, and not of this change only.
	const opens = [
		"Until this session closes the agent can change and delete anything in “/x”. There is no Revoke.",
		"Until this session closes the agent can change and delete anything in that folder. There is no Revoke.",
	];
	expect(wide.does?.once).toEqual(opens);
	expect(takes(wide)).not.toContain("session");
	expect(wide.scope).toEqual(opens);
	// A character in its name that is not seen could make it look like another one: there it is not named.
	expect(card(files([["/x/a", "add"]], "/x\u202e")).scope).toEqual([opens[1]]);
	for (const like of ["/x” and /y", "/x\u2800", "/x\u3164", ""])
		expect(card(files([["/x/a"]], like)).scope, like).toEqual([opens[1]]);
	// One that nobody named is asked for all the same.
	expect(facts(files([["/x/a"]], ""))[0]).toContain(
		"all of a folder that was not named.",
	);
	// Why it is asked is seen where the title or the folder says that it lies outside, and is told where neither does.
	const why = (about: About) => facts(about).join("\n");
	const LETS =
		"Limits “Work in this project” lets the agent change files in the project folder only.";
	expect(why(files([["/x/a"]]))).not.toContain("Limits");
	expect(why(files([["/x/a"]], "/x"))).not.toContain("Limits");
	for (const unlike of ["/project/out", ""])
		expect(why(files([["/x/a"]], unlike)), unlike).toContain(LETS);
	// Without a name there is nothing to say yes to in the dark.
	expect(card(files([])).subject).toBe("The runtime did not say which files.");
	// What was there before cannot be brought back by a later no.
	expect(
		card(files([["/project/a", "delete"]]), {
			answers: ["once", "deny", "stop"],
		}).without.session,
	).toBe("");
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
		// What the window has no words for can be anything.
		"macos.automation: all",
		"fileSystem.globs: *.csv",
		"Write anywhere in /x",
		"Write anywhere in the project folder",
	]);
	expect(wider.labels).toEqual({ once: "Allow for this turn" });
	expect(takes(wider)).toEqual(["once", "deny", "stop"]);
	expect(wider.facts[0]).toMatchObject({
		lead: "all of this, for every command until this turn ends.",
		value:
			"Writing includes changing and deleting what is there. To allow only a part, deny it and say which.",
	});
	expect(
		facts({
			kind: "permissions",
			asked: { network: { enabled: true }, fileSystem: { write: ["/x"] } },
		})[0],
	).toContain("Writing includes changing and deleting what is there. To allow");
	// Of one thing there is no part.
	expect(
		facts({ kind: "permissions", asked: { network: { enabled: true } } }),
	).toEqual(["Needs all of this, for every command until this turn ends."]);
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
	const holds = (command: string, how: "start" | "sub-command" = "start") =>
		card({ kind: "command", how, command }, { command }).holds?.session;
	for (const run of [
		"touch one.txt",
		"pip install umap",
		"maker a",
		"ls a.pyc",
	])
		expect(holds(run), run).toBe("this command, every time");
	expect(holds("rm a", "sub-command")).toBe("this part, every time");
	// Where it plainly runs a file, that this can be another one by then comes before all else.
	for (const run of [
		"make",
		"cd a && make all",
		"./fold a",
		"/opt/fold a",
		"python fold.py",
		"python 'my fold.py' a",
		"bash run.sh; ls",
		"Rscript a.R",
		"snakemake -n",
		"~/fold a",
		"uv run fold.py",
		".venv/bin/python fold.py",
		"/bin/bash run.sh",
		"(cd a && python fold.py)",
		"time ./run",
		"OMP_NUM_THREADS=4 ./fold a",
		"for f in a b; do ./fold $f; done",
		"curl x | sh",
	]) {
		expect(holds(run), run).toBe("even if its script changes");
		// Codex hands every command to a shell.
		const inShell = `/bin/zsh -lc '${run.replaceAll("'", "'\\''")}'`;
		expect(holds(inShell), inShell).toBe("even if its script changes");
	}
	expect(holds("cat > a.txt <<E\n1\nE\npython fold.py")).toBe(
		"even if its script changes",
	);
	// The shell is no script, nor is a file that a command only names, nor a tool of the system.
	for (const run of [
		"touch one.txt",
		"rm old.py",
		"cat fold.py",
		"git add src/app.ts",
		"/bin/rm a",
		"/usr/bin/wc -l a",
		"python -V",
		"python -c 1; rm fold.py",
		"python -c print(1) a.py",
		"perl -pi -e s/a/b/ src/app.ts",
		"echo ./fold",
		"make_table a",
	])
		for (const one of [run, `/bin/zsh -lc '${run}'`, `bash -c "${run}"`])
			expect(holds(one), one).toBe("this command, every time");
	// However long it is, that is told at once.
	const began = performance.now();
	for (const part of ["\n", "a ", "python ", "./", "X=1 ", "( "])
		holds(part.repeat(30_000));
	expect(performance.now() - began).toBeLessThan(2000);
	// While nobody has come to an answer that there are no limits is said of both that allow it, and not of "once" alone.
	for (const [how, says] of [
		["start", "Runs this without limits"],
		["rerun", "Runs this again, without limits"],
		["sub-command", "Runs this without limits"],
	] as const) {
		const { allows, does } = card({ kind: "command", how });
		expect(allows).toEqual([
			`${says}: it can change any file and use the network.`,
			`${says}.`,
		]);
		expect(does?.once?.[0]).toMatch(/^Runs this once/);
	}
	expect(
		card({ kind: "command", how: "start" }, { under: "full" }).allows,
	).toBeUndefined();
	// Only what the two differ in: that there are no limits holds for both, and the card says it of both.
	expect(JSON.stringify(card(undefined).holds)).not.toContain("limits");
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
	// What "Allow once" lets happen stands above it. One that lasts has a line, whatever it is called.
	expect(card(files(2)).holds?.once).toBeUndefined();
	expect(card(files(1, "/x")).holds?.once).toBe("this session, no Revoke");
	expect([0, 1, 2].map((n) => card(files(n)).holds?.session)).toEqual([
		"any later change",
		"this file, any change",
		"these 2 files, any change",
	]);
	const folder = card(files(1, "/x"));
	expect(folder.holds?.once).toBe("this session, no Revoke");
	// It is not for once, and is not called so.
	expect(folder.labels?.once).toBe("Allow the whole folder");
	expect(card(files(1)).labels?.once).toBeUndefined();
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
	// It is written in the message box, and the Stop of the turn is there too.
	expect(takes(question)).toEqual([]);
	// Where the agent can go on without an answer that is given at once and without a reason: nobody denies a question.
	const form = card({ kind: "question", asks: ["Which one?"] });
	expect(takes(form)).toEqual(["deny"]);
	expect(form.labels?.deny).toBe("Go on without an answer");
	expect(form.question).toBe(true);
	// Its choices are the answers. The turn has its Stop at the message box, where another answer is written.
	const of = [{ label: "A", says: "the long one" }, { label: "B" }];
	const choice = card(
		{
			kind: "question",
			asks: ["Which one?\n• A: the long one\n• B"],
			takes: ["q"],
			choice: { question: "Which one?", of },
		},
		{ answers: ["once", "stop"] },
	);
	expect(takes(choice)).toEqual([]);
	expect(choice.choices).toEqual(of);
	// They are not said twice.
	expect(choice.subject).toBe("Which one?");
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
	expect(how.title).toBe("Codex asks about a command");
	expect(takes(how)).toEqual(["once", "deny", "stop"]);
});

test("Studio's own question says who asks", () => {
	const own = card({ kind: "workspace", facts: [] });
	expect(own.title).toBe("Studio asks before Codex changes something of yours");
	expect(
		card({
			kind: "workspace",
			before: "deletes something of yours",
			facts: [],
		}).title,
	).toBe("Studio asks before Codex deletes something of yours");
	expect(own.facts).toEqual([]);
	expect(takes(own)).toEqual(["once", "deny", "stop"]);
});

test("a job is asked for by the agent, and goes on without its turn", () => {
	const asks = "Predict 3 sequences with 10M-Alpha (revision 1f0c2d94).";
	const run = card(
		{ kind: "job", does: "run", given: "workflow: rna_classification" },
		{ command: asks, answers: ["once", "deny", "stop"] },
	);
	expect(run).toMatchObject({
		title: "Codex asks to run a job",
		// Studio's sentence, and apart from it what the agent gives.
		says: asks,
		subject: "workflow: rna_classification",
		subjectName: "Job",
		facts: [
			{
				name: "Runs",
				value: "until it is done, even if you stop the agent",
				isNow: true,
			},
		],
		// The job could be meant as well.
		labels: { stop: "Deny and stop agent" },
	});
	// The service runs one after the other.
	expect(run.does?.once).toBe("It starts once the jobs before it are done.");
	expect(takes(run)).toEqual(["once", "deny", "stop"]);
	expect(run.without.session).toBe("");
	const cancels = (more: object = {}) =>
		card({ kind: "job", does: "cancel", ...more }, { command: "Cancel 1" });
	const cancel = cancels();
	expect(cancel.title).toBe("Codex asks to cancel a job");
	expect(cancel.says).toBe("Cancel 1");
	expect(cancel.subject).toBeUndefined();
	expect(cancel.labels?.stop).toBe("Deny and stop agent");
	// What it costs is there without anybody who points at an answer, in any case.
	const facts = (more: object = {}) =>
		cancels(more).facts.map(({ name, value, isNow }) => {
			expect(isNow).toBe(true);
			return `${name} ${value}`;
		});
	const lost = "What it has computed is lost.";
	expect(facts()).toEqual(["If it runs what it has computed is lost"]);
	// How far it is, and a day where that is not today.
	const now = new Date();
	now.setHours(14, 2);
	const today = now.getTime();
	expect(facts({ state: "running", started: today })).toEqual([
		`Running since 14:02. ${lost}`,
	]);
	const before = new Date(2026, 6, 4, 9, 30).getTime();
	expect(facts({ state: "running", started: before })).toEqual([
		`Running since 09:30 on 4 Jul. ${lost}`,
	]);
	expect(facts({ state: "running" })).toEqual([`Running now. ${lost}`]);
	expect(cancel.does?.once).toBe("");
	// It can have begun since, and a yes counts all the same.
	expect(facts({ state: "queued" })).toEqual([
		"Waiting when this was asked. What it may have computed since is lost.",
	]);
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
	// Nobody misses an answer that would not be there without it either: "once" is not what the one that is there is called.
	expect(
		hidden({ kind: "permissions", asked: { write: ["/<secret>"] } }, "x")
			.without.session,
	).toBe("");
	expect(
		hidden(
			{ kind: "command", how: "input", command: "write_stdin <secret>" },
			"x",
		).without.session,
	).toBe("");
	expect(
		card(files([["/project/<secret>"]]), {
			own: undefined,
			answers: ["once", "deny", "stop"],
		}).without.session,
	).toBe("");
	// Of a change it is the reason.
	expect(hidden(files([["/project/<secret>"]]), "x").without.session).toBe(
		"Only once, as a part may be hidden",
	);
	const input = { key: "<secret>" };
	expect(takes(hidden({ kind: "tool", tool: "x", input }, "x"))).not.toContain(
		"session",
	);
});

test("what is allowed for the session ends with tighter limits", () => {
	const until = card(undefined, {}, { tighter: "Ask first" });
	expect(until.scope?.[0]).toContain("until the next turn");
	// In every form of it, however short.
	for (const form of until.scope ?? [])
		expect(form).toMatch(
			/without limits, .*until the next turn(, as you chose Ask first for it| has Ask first)\.$/,
		);
	expect(card(undefined).scope?.[0]).toContain("until you close the session");
	// A session that was not offered is not spoken of.
	expect(card(undefined, { answers: ["once", "deny"] }).scope?.[0]).toBe(
		"“Allow once”: this command, this one time, without limits.",
	);
});

test("what is typed is shown as keys, where the runtime's line for it can be read", () => {
	const keys = (word: string) => typedIn(`write_stdin --session-id 7 ${word}`);
	expect(keys("'y\n'")).toEqual({ text: "y", returns: 1 });
	expect(keys("y")).toEqual({ text: "y", returns: 0 });
	expect(keys("'\n'")).toEqual({ text: "", returns: 1 });
	// To a terminal each of the two signs is the key.
	expect(keys("'y\r\n'")).toEqual({ text: "y", returns: 2 });
	expect(keys("'a b\nc\n'")).toEqual({ text: "a b\nc", returns: 1 });
	expect(keys("'a\0b'")).toEqual({ text: "a\0b", returns: 0 });
	/** What the card says is typed, and how that ends. */
	const says = (word: string) => {
		const { subject, facts, prose } = card(command("input"), {
			command: `write_stdin --session-id 7 ${word}`,
		});
		const then = facts.find(({ name }) => name === "Then")?.value;
		return [subject, then, prose && "in words"].filter(Boolean).join(" | ");
	};
	expect(says("'y\n\n'")).toBe("y | presses Return twice");
	expect(says("'y\n\n\n'")).toBe("y | presses Return 3 times");
	// The key is told from the word.
	expect(says("'\n'")).toBe("Presses Return, and types nothing. | in words");
	expect(says("Return")).toBe("Return | does not press Return");
	expect(says("'  \n'")).toBe('"  " | presses Return');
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
		"Access The command that gets this may change any file and use the network.",
	]);
});

test("what nobody said is not shown as if it were known", () => {
	const untold = (how: Parameters<typeof command>[0]) =>
		card(command(how, { command: undefined }), { command: "Run: a command" });
	for (const [how, says] of [
		["start", "The runtime did not say which command."],
		["rerun", "The runtime did not say which command."],
		["sub-command", "The runtime did not say which part."],
		["input", "The runtime did not say what it would type."],
		["connection", "The runtime did not say which address."],
	] as const) {
		const { subject, prose } = untold(how);
		expect(subject, how).toBe(says);
		// In the face of words: it is no command.
		expect(prose, how).toBe(true);
	}
	expect(untold("start").facts[1]).toMatchObject({
		name: "Effect",
		lead: "not known.",
	});
	// A change to a file that nobody named is one all the same, and one that deletes says so.
	const some: About = {
		kind: "files",
		changes: [
			{ path: "/project/a", kind: "add", difference: "x\n" },
			{ kind: "delete" },
			{ path: "/project/b", kind: "chmod" },
		],
	};
	expect(card(some).title).toContain("to change 3 files");
	expect(card(some).changes).toEqual([
		{ path: "a", did: "new file", whole: "added", difference: "x\n" },
		{
			path: "a file that was not named",
			did: "deleted",
			whole: "removed",
			difference: undefined,
		},
		{
			path: "b",
			did: "“chmod”, which Studio does not know",
			difference: undefined,
		},
	]);
	// A tool that nobody named can be allowed, and the card says that it is not known.
	const tool: About = {
		kind: "tool",
		server: "ena",
		input: { id: "X1" },
		says: "Allow ena to run a tool?",
	};
	expect(
		card(tool, { command: "ena: a tool that was not named" }),
	).toMatchObject({
		title: "Codex asks to use a tool",
		subject: "ena: a tool that was not named\nid: X1",
		facts: [
			{
				name: "Which",
				lead: "not known.",
				value: "The question was: Allow ena to run a tool?",
			},
			{ name: "Limits" },
		],
	});
	// Limits that nobody told are not said to be none, nor are they given a name.
	for (const about of [undefined, some, command("connection", { host: "x" })]) {
		const said = JSON.stringify(facts(about, { under: undefined }));
		expect(said).not.toContain("No limits");
		expect(said).not.toContain("“”");
	}
});

test("each answer says how much it lets happen, and why there is no other", () => {
	const tool = (input?: unknown): About => ({
		kind: "tool",
		tool: "add",
		server: "zotero",
		input,
	});
	expect(card(tool({ id: 1 }))).toMatchObject({
		does: { once: "Uses this tool once, with this input." },
		holds: { session: "this tool, any input" },
	});
	expect(card(tool())).toMatchObject({
		does: { once: "Uses this tool once." },
		holds: { session: "this tool, any input" },
	});
	// That nobody told what it gets is not the same as that it gets nothing.
	expect(facts(tool())[0]).toBe(
		"Input not known. The runtime did not say what this tool gets.",
	);
	expect(card(tool({}))).toMatchObject({
		does: { once: "Uses this tool once, with no input." },
	});
	expect(facts(tool({})).join()).not.toContain("Input");
	expect(card(files([["/project/a"]])).does?.once).toBe(
		"Makes this change and no other.",
	);
	expect(card(files([["/project/a"], ["/project/b"]]))).toMatchObject({
		does: { once: "Makes these 2 changes and no other." },
		holds: { once: undefined, session: "these 2 files, any change" },
	});
	expect(card(files([])).does?.once).toBe("Makes these changes and no other.");
	const why = (about: About) => card(about, { answers: ["once"] }).without;
	// That the one answer is for once its name says, and the place of the other stays empty.
	for (const about of [
		{ kind: "permissions", asked: NETWORK_ALONE },
		command("input"),
		files([["/project/a"]]),
		files([["/project/a", "delete"]]),
		files([["/x/a"]], "/x"),
		{ kind: "workspace", before: "replaces your v1", facts: [] },
	] satisfies About[])
		expect(why(about).session).toBe("");
});

test("a card names the limits that are there, and what they hold", () => {
	const limit = (about: About, under?: Asked["under"]) =>
		card(about, { under }).facts.find(({ name }) =>
			["Limits", "Blocked by"].includes(name),
		)?.value;
	const address = command("connection", { command: "make", host: "x.org" });
	expect(limit(address, "project")).toBeUndefined();
	expect(limit(address, "full")).toMatch(/^perhaps your own Codex settings/);
	const tool: About = { kind: "tool", tool: "add" };
	expect(limit(tool, "project")).toMatch(/^do not hold tools\./);
	expect(limit(tool, "full")).toMatch(/^none, under “No limits”\./);
	const change = files([["/x/a"]], "/x");
	// Where they are says why it is asked, in the title or beside "Folder".
	expect(limit(change, "project")).toBeUndefined();
	expect(limit(files([["/x/a"]]), "project")).toBeUndefined();
	expect(limit(files([["/x/a"], ["/project/b"]]), "project")).toContain(
		"in the project folder only",
	);
	expect(limit(change, "ask")).toContain("changes no file without your answer");
	expect(limit(change)).toBe(
		"Studio was not told which ones this session has.",
	);
	expect(facts(change)[0]).toBe(
		"Folder all of /x. The agent can then change and delete anything there without asking.",
	);
	// The command that an address is for is code, as everywhere.
	expect(card(address).facts[0]).toEqual({
		name: "For",
		value: "make",
		mono: true,
	});
	const secret: About = { kind: "question", asks: ["Key?"], secret: true };
	expect(card(secret).facts.map(({ name }) => name)).toEqual(["Secret"]);
});

test("a part that is hidden is told on each kind of card, by who wrote its sign", () => {
	for (const about of [
		undefined,
		command("sub-command"),
		command("input"),
		{ kind: "permissions", asked: NETWORK_ALONE },
		{ kind: "tool", tool: "add" },
	] satisfies (About | undefined)[])
		expect(
			card(about, { own: 2 }).agentSigns?.subject,
			JSON.stringify(about),
		).toBe(2);
	expect(card(files([["/x/a"]]), { own: 2 }).agentSigns?.changes).toBe(2);
});

test("a name cannot pass for two, and what is printed or ends a line as Windows has it is no sign to warn of", () => {
	const names = (...changes: [string, string?, string?][]) =>
		card(files(changes)).changes?.map(({ path }) => path);
	expect(
		names(
			["/project/notes.md\nREADME.md"],
			["/project/a → b"],
			["/project/a", "update", "/project/ b"],
			["/project"],
			["/project/a, b.csv"],
		),
	).toEqual([
		'"notes.md\\nREADME.md"',
		'"a → b"',
		'a → " b"',
		"/project",
		"a, b.csv",
	]);
	const { facts: said } = card(
		command("input", { said: "Continuer\u00a0? [o/n]" }),
	);
	expect(said.find(({ name }) => name === "It printed")).toMatchObject({
		printed: true,
	});
	expect(linesIn("a\r\nb\r\n", "added")).toEqual(["a", "b"]);
	expect(linesIn("a\r\nb\nc", "added")).toEqual(["a\r", "b", "c"]);
	expect(linesIn("a\r\nb", "added")).toEqual(["a", "b"]);
	expect(linesIn("a\r", "added")).toEqual(["a\r"]);
	expect(linesIn("a\r\nb\r", "added")).toEqual(["a", "b\r"]);
	expect(linesIn("a\nb\n", "removed")).toEqual(["a", "b"]);
	// In a difference it can be all that changes.
	expect(linesIn("-a\n+a\r\n")).toEqual(["-a", "+a\r"]);
	expect(linesIn("@@ -1 +1 @@\n-a\r\n+b\r\n")).toEqual([
		"@@ -1 +1 @@",
		"-a",
		"+b",
	]);
});

test("nothing that a command is given beside is left out", () => {
	const given = command("start", {
		folder: "/project",
		environment: "remote-gpu-7",
		host: "rfam.org",
		wants: { fileSystem: { read: ["/etc"], write: ["/data"] } },
	});
	expect(facts(given)).toEqual([
		`Needs ${FREE}`,
		"Also asks for this: write anywhere in /data; read /etc.",
		"Reaches rfam.org",
		"Runs on remote-gpu-7",
	]);
	// So does what an approval for the session covers.
	expect(card(given).scope?.[0]).toContain(
		"exactly this command with what it asks for, each time without limits",
	);
	expect(
		approvedAs({ command: "make", about: given, under: "project" }, BY).covers,
	).toContain("started in the project folder on remote-gpu-7");
	expect(
		facts(command("connection", { host: "x.org", protocol: "socks5" }))[0],
	).toBe("Over socks5");
	expect(facts(command("sub-command", { host: "x.org" }))).toContain(
		"Reaches x.org",
	);
	// Whatever a command is asked about for, all that comes with it is there.
	const { command: _, ...more } = given as Extract<About, { kind: "command" }>;
	for (const how of [
		"start",
		"rerun",
		"sub-command",
		"input",
		"connection",
	] as const)
		for (const under of ["project", "full"] as const) {
			const about = command(how, { ...more, how, protocol: "socks5" });
			const all = facts(about, { under });
			expect(all, `${how}, ${under}`).toEqual(
				expect.arrayContaining([
					"Also asks for this: write anywhere in /data; read /etc.",
					"Over socks5",
					"Runs on remote-gpu-7",
				]),
			);
			const whole = card(about, { under });
			expect([whole.subject, ...all].join("\n")).toContain("rfam.org");
			// And in the list of what is allowed, where the card does not stand beside it.
			const { covers } = approvedAs({ command: "make", about, under }, BY);
			if (how !== "input") {
				expect(covers).toContain(
					"with what it asks for (write anywhere in /data; read /etc)",
				);
				expect(covers).toContain(
					"started in the project folder on remote-gpu-7",
				);
			}
			if (how === "connection") expect(covers).toContain("over socks5");
		}
	expect(facts(command("input"), { under: "full" }).join()).not.toContain(
		"this session's limits",
	);
	// An address in the list is told with the command that may reach it.
	expect(
		approvedAs(
			{
				command: "x.org",
				about: command("connection", { host: "x.org", command: "make all" }),
				under: "project",
			},
			BY,
		).covers,
	).toContain("this command, “make all”");
	// Studio's own question says what it was asked to do, and to what.
	const own = card({
		kind: "workspace",
		facts: [{ name: "Command", value: "delete" }],
	});
	expect(own.facts.map(({ name }) => name)).toEqual(["Command"]);
	expect(own.without.session).toBe("");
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
	// The widest first, for a list of them can be cut: the network, what is written, and last what is read.
	const many: About = {
		kind: "permissions",
		asked: {
			fileSystem: { read: ["/a", "/b"], write: ["/data/shared", "/"] },
			network: { mode: "full" },
		},
	};
	expect(grantedIn(turn(record(many)), BY)).toEqual([
		"network.mode: full",
		"Write anywhere in /",
		"Write anywhere in /data/shared",
		"Read /a",
		"Read /b",
	]);
	// A form of the network that the window does not know opens it too.
	expect(
		exceptionsOf([], grantedIn(turn(record(many)), BY)).turn?.network,
	).toBe(true);
	// A name that could pass for Studio's words, or for two names, stands in quotes.
	const odd = (path: string) =>
		card({ kind: "permissions", asked: { fileSystem: { read: [path] } } })
			.subject;
	expect(odd("/etc in the project folder")).toBe(
		'Read "/etc in the project folder"',
	);
	expect(odd("/a\nUse the network")).toBe('Read "/a\\nUse the network"');
	expect(odd("/a b")).toBe("Read /a b");
	const asked = (fileSystem: object, folder?: string) =>
		card({ kind: "permissions", asked: { fileSystem }, folder }).subject;
	// One that does not say where it begins does so in the folder that the request names.
	expect(asked({ write: ["."] }, "/project/out")).toBe(
		"Write anywhere in out, in the project folder",
	);
	expect(asked({ write: ["./a", "b"] }, "/data/")).toBe(
		"Write anywhere in /data/a\nWrite anywhere in /data/b",
	);
	expect(asked({ read: ["../x", "~/y", "C:\\z"] }, "/project/a")).toBe(
		"Read ~/y\nRead C:\\z\nRead /project/a/../x",
	);
	expect(asked({ write: ["."] })).toBe("Write anywhere in .");
	// The whole disk is never the project's folder, whichever way it is asked for.
	expect(asked({ write: [".", "etc", "./x"] }, "/")).toBe(
		"Write anywhere in /\nWrite anywhere in /x\nWrite anywhere in /etc",
	);
	expect(asked({ write: ["."] }, "/project/")).toBe(
		"Write anywhere in the project folder",
	);
	expect(asked({ write: [""] })).toBe(
		"Write anywhere in a folder that was not named",
	);
	const wide = command("start", {
		folder: "/",
		wants: { fileSystem: { read: ["/a"], write: ["."] } },
	});
	expect(facts(wide)[1]).toBe(
		"Also asks for this: write anywhere in /; read /a.",
	);
	expect(
		grantedIn(
			turn(
				record({
					kind: "permissions",
					asked: { fileSystem: { write: ["."] } },
					folder: "/",
				}),
			),
			BY,
		),
	).toEqual(["Write anywhere in /"]);
	// The widest first, as in the turn's summary.
	expect(
		card({
			kind: "permissions",
			asked: {
				fileSystem: { read: ["/a"], write: ["/data/shared", "/"] },
				network: { enabled: true },
			},
		}).subject,
	).toBe(
		"Use the network\nWrite anywhere in /\nWrite anywhere in /data/shared\nRead /a",
	);
	// The other form of the same, and one that says more than these words would.
	const entry = (access: string, more: object = {}) => ({
		access,
		path: { type: "path", path: "/" },
		...more,
	});
	expect(asked({ entries: [entry("write"), entry("read")] })).toBe(
		"Write anywhere in /\nRead /",
	);
	for (const other of [
		entry("none"),
		entry("write", { deep: true }),
		{ access: "write", path: { type: "special", value: { kind: "root" } } },
	]) {
		expect(asked({ entries: [other] })).toContain("fileSystem.entries: {");
		// It can be anything, and comes before what is known, for a list of them can be cut.
		expect(
			grantedIn(
				turn(
					record({
						kind: "permissions",
						asked: { fileSystem: { write: ["/a", "/b"], entries: [other] } },
					}),
				),
				BY,
			)[0],
		).toContain("fileSystem.entries");
	}
	// "No" to something that the window does not know is told too. That the network is not asked for is no request.
	expect(
		card({
			kind: "permissions",
			asked: { sandbox: false, network: { enabled: false }, macos: null },
		}).subject,
	).toBe("sandbox: false");
	// What was asked for without a word for it stands under the title that it had.
	expect(
		grantedIn(turn(record({ kind: "permissions", asked: {} })), BY),
	).toEqual(["make"]);
	expect(reachedIn(turn(record(command("connection"))))).toEqual([
		"an address that was not named",
	]);
	// An approval of a tool holds with any input: its list has the tool alone.
	expect(
		approvedAs(
			{
				command: "zotero: add",
				about: { kind: "tool", tool: "add", input: { id: 1 } },
				under: "project",
			},
			BY,
		).command,
	).toBe("zotero: add");
	// What a change to a file opened from then on holds for the session.
	const opens: About = {
		kind: "files",
		changes: [{ path: "/data/x" }],
		folder: "/data",
	};
	expect(openedIn([turn(record(opens)), turn(record(opens))], BY)).toEqual([
		"Write anywhere in /data",
	]);
	expect(openedIn([turn(record(opens, "denied"))], BY)).toEqual([]);
	// It was open until the session was closed.
	const before = { ...turn(record(opens)), past: true };
	expect(openedIn([before], BY)).toEqual([]);
	expect(openedIn([before, turn(record(opens))], BY)).toHaveLength(1);
	const opened = exceptionsOf([], [], ["Write anywhere in /data"]);
	expect(opened).toMatchObject({ folders: 1, others: 0 });
	// Nobody can take it back from the runtime, so that it is told under Read only too, where no approval counts.
	for (const limits of ["project", "read-only"] as const)
		expect(limitsInForce(limits, { ...opened, others: 0 }).beyond).toEqual({
			words: "1 exception",
			short: "+1",
			says: "1 folder was opened for writing.",
		});
	expect(
		limitsInForce("read-only", { commands: 1, others: 2 }).beyond,
	).toBeUndefined();
	expect(summaryOf(turn(record(opens)), "OpenAI", BY)).toContainEqual({
		id: "opened",
		text: "You let it write anywhere in /data until the session closes. Studio cannot tell what it writes there.",
	});
	expect(
		summaryOf(turn(record(opens)), "OpenAI", BY).map(({ text }) => text),
	).not.toContain("This turn changed nothing");
	// An address that an approval let it reach in a later turn has no record there.
	expect(reachedIn({ ...turn(), reached: ["rcsb.org"] })).toEqual(["rcsb.org"]);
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
	expect(said([])).toEqual([
		"Commands cannot use the network",
		undefined,
		undefined,
	]);
	expect(said([tool])).toEqual([
		"Commands cannot use the network",
		"+1",
		"1 thing is allowed for this session.",
	]);
	expect(said([undefined, command("connection"), tool])).toEqual([
		"Commands reach the network only where you allowed it",
		"+3",
		"1 command may run without these limits; 1 address may be reached; 1 more thing is allowed.",
	]);
	expect(said([], ["Use the network"])[0]).toBe(
		"Commands can use the network until this turn ends",
	);
	// More room for writing opens no network.
	expect(said([], ["Write in /x"])).toEqual([
		"Commands cannot use the network",
		"+1",
		"Every command has wider limits until this turn ends.",
	]);
	for (const limits of ["read-only", "full"] as const)
		expect(said([undefined], ["Use the network"], limits)[1]).toBeUndefined();
});
