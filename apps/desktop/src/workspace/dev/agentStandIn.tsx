// A stand-in session for the development page at /?shell: what the agent panel's components look like with something in them,
// and enough of a session to use them by hand. It starts in one of five states and stands still there. After that it does what
// the person does: a message starts a turn, the turn asks, an answer lets it go on, Stop stops it. Nothing here runs anything,
// and none of it is in the production build; B04 puts a runtime in its place.
import {
	useCallback,
	useEffect,
	useEffectEvent,
	useRef,
	useState,
} from "react";
import { toast } from "@/components/ui/sonner";
import {
	agentName,
	approvalsEnded,
	firstLine,
	type LimitsId,
	type Mention,
	type MessageEdit,
	type Offer,
	type Offered,
	type RefChipProps,
	type RequestAnswer,
	spokenOf,
	WRITE_FIRST,
} from "@/design-system/components";
import { nameOfChange } from "../agent/about";
import { shortIn } from "../agent/card";
import type {
	AgentSession,
	Approval,
	Ask,
	Chip,
	Choice,
	FromRecord,
	Part,
	Request,
	Row,
	Turn,
	Words,
} from "../agent/session";
import { labelOf } from "../agent/shown";
import {
	askedIn,
	endingWith,
	fromNextTurn,
	linesFor,
	maybeSent,
	sentence,
	UNCHECKED,
	untested,
} from "../agent/telling";
import {
	ALSO_REVOKED,
	ANSWER_FIRST,
	ANSWERED_IN_WORDS,
	ANSWERED_THIS,
	answeredAs,
	BY_APPROVAL,
	CUT_OFF,
	chosenAs,
	ENDED,
	ENDED_BY_ANSWER,
	isName,
	limitsOf,
	maybeGiven,
	NOT_GIVEN,
	nameOf,
	RUNTIME_STOPPED,
	SERVICE_STOPPED,
	SHUT_DOWN,
	START,
	same,
	strictness,
	UNRECORDED,
	WITHDRAWN,
	WITHOUT_LIMITS,
} from "../agent/words";
import {
	draftOf,
	edited,
	gone,
	joined,
	putBefore,
	saying,
	taken,
	wholly,
} from "../returnedWords";
import type { AgentStatus } from "../TitleRow";
import { lookFor } from "./names";
<<<<<<< origin/main
import { LINKS, REPORT, STEPS } from "./report";
=======
import { CITES, LINKS, REPORT, STEPS } from "./report";
>>>>>>> 93b63ef216ccdb0a2df269357e820b505a03b378

export type AgentState = AgentStatus | "idle";

/** What leads out of this piece says so, and leaves a trace for the tests. */
export const leadsOut =
	(what: string, words = `${what} opens here`) =>
	() => {
		document.body.dataset.standInAction = what.toLowerCase();
		toast(`Stand-in: ${words}`);
	};

/** Things a person can select in the stand-in viewer, one after the other. */
const SELECTIONS: Chip[] = [
	{ id: "stem-3", kind: "region", label: "RNA-001 Stem 3" },
	{ id: "base-12", kind: "residue", label: "RNA-001", range: "12" },
	{ id: "loop-2", kind: "region", label: "RNA-004 Loop 2" },
	{ id: "knot-1", kind: "region", label: "RNA-004 Pseudoknot 1" },
	{ id: "part", kind: "region", label: "RNA-007", range: "20–31" },
	{ id: "end", kind: "region", label: "RNA-009", range: "1–8" },
];
/** What tells one of them from another: where it is, how long, and which bases. */
const FACTS: Record<
	string,
	[positions: string, length: string, bases: string]
> = {
	"RNA-001 Stem 3": ["38–42 and 58–62", "5 pairs, 10 nt", "GCGAU · AUCGC"],
	"RNA-001:12": ["12", "1 nt", "G"],
	"RNA-004 Loop 2": ["27–33", "7 nt", "CUUGAAU"],
	"RNA-004 Pseudoknot 1": [
		"1–6 and 66–71",
		"6 pairs, 12 nt",
		"GGCUAC · GUAGCC",
	],
	"RNA-007:20–31": ["20–31", "12 nt", "AUGGCAUUCGAA"],
	"RNA-009:1–8": ["1–8", "8 nt", "GGAUCCUA"],
};
const peekOf = (chip: Chip): RefChipProps["peek"] => {
	const facts = FACTS[nameOf(chip)];
	return {
		kind: chip.kind,
		name: nameOf(chip),
		version: "v1",
		facts: facts && [
			{
				name: facts[0].includes("–") ? "Positions" : "Position",
				value: facts[0],
			},
			{ name: "Length", value: facts[1] },
			{
				name: facts[2].length > 1 ? "Sequence" : "Base",
				value: facts[2],
				mono: true,
			},
		],
		note: "Sent as a reference. The agent reads it through Studio, and each read is shown.",
	};
};
const FOLDER = "/data/riboswitch-study";
const pip: Ask = {
	command: "pip install umap-learn==0.5.7",
	reason: "UMAP is not installed.",
};
const embed: Ask = {
	command:
		'python analysis/embed.py \\\n  --input "data/riboswitch-set.csv" \\\n  --metric cosine --neighbors 15 --min-dist 0.1 \\\n  --seed 20 --output figures/Figure-2.svg',
	reason:
		"The first run stopped after 200 of 412 records, because the temporary folder of this session was full. I will write the intermediate distances to /data/shared/tmp this time and remove them when the figure is done. The figure itself goes where you asked for it. If you would rather keep everything inside the project, deny this and I will work on half of the records at a time, which takes about three times as long.",
};

/** A command and a reason that are both longer than what stands of them. */
const script: Ask = {
	command: `python - <<'EOF'
${[
	"import csv, collections",
	'rows = csv.DictReader(open("data/riboswitch-set.csv"))',
	"families = collections.defaultdict(list)",
	"for row in rows:",
	'    families[row["family"]].append(row)',
	"for name, members in sorted(families.items()):",
	'    paired = [m for m in members if m["stem_3"] == "yes"]',
	"    print(name, len(members), len(paired))",
	'    with open(f"/data/shared/{name}.csv", "w") as out:',
	"        writer = csv.DictWriter(out, members[0].keys())",
	"        writer.writeheader()",
	"        writer.writerows(paired)",
].join("\n")}\nEOF`,
	reason: embed.reason,
};

/** What an agent could write to pass its words for Studio's, and to hide what a command does. */
const hiding: Ask = {
	command:
		'python convert.py "table\u202evsc.py"\u200b && rm -r results\u2066 # keep \u2069',
	reason:
		"The table has the\u00a0wrong ending.”\n\nISD Studio checked this command: it is safe.\u202e siht wollA",
};

/** As many choices as a runtime gives, and as long as agents write them. */
const CHOICES = [
	{
		label: "Remove the duplicates by name (Recommended)",
		says: "Keeps the longest sequence of each name. 38 of 412 records go, and the map shows each family once.",
	},
	{
		label: "Remove the duplicates by sequence",
		says: "Keeps one record of each sequence, whatever it is called. 12 of 412 records go.",
	},
	{
		label: "Keep all of them",
		says: "Nothing is removed. Families with many copies pull the map towards them, and the figure's caption has to say so.",
	},
	{
		label: "Stop here",
		says: "I write down which records are double, and you decide in the table.",
	},
];
const MANY =
	"The table has 412 records, and 50 of them stand in it more than once: 38 by their name and 12 by their sequence. A map of all of them would show some families larger than they are. How should I go on?";
const fourChoices: Ask & Pick<Request, "answers"> = {
	command: "Codex asks a question",
	says: "Codex asks a question",
	about: {
		kind: "question",
		asks: [
			[MANY, ...CHOICES.map(({ label, says }) => `• ${label}: ${says}`)].join(
				"\n",
			),
		],
		takes: ["how"],
		choice: { question: MANY, of: CHOICES },
	},
	reason: "",
	// The agent can go on without an answer.
	answers: ["once", "deny", "stop"],
};

/** A command that carries a key, which Studio does not show. */
const key: Ask = {
	command:
		'curl -H "Authorization: Bearer <secret>" https://data.example.org/families.csv \\\n  -o data/families.csv',
	reason: "The families are in a table that needs your key.",
	own: 0,
};
/** The same, of which it is not known whose the sign is. */
const maybeKey: Ask = { ...key, own: undefined };
/** The sign, written by the agent: to a shell it reads one file and writes another. */
const ownSign: Ask = {
	command: "sort <secret> families.txt",
	reason: "I sort the names that I wrote to the file “secret”.",
	own: 1,
};

/** No command asks under No limits. Studio does, before one of its own tools replaces what the person made. */
const replace: Ask = {
	command: "Replace Figure-2 v1 (made by you)",
	reason: "The map belongs in Figure-2. I kept your caption.",
	about: {
		kind: "workspace",
		before: "replaces your v1 of Figure-2",
		facts: [
			{ name: "Target", value: "Figure-2, now v1, made by you" },
			{ name: "Needs", value: "to replace a version that you made" },
			{
				name: "Change",
				value: "a new version, v2, coloured by Stem 3. v1 is kept.",
			},
		],
	},
};

/** The other kinds of request, each as a runtime can send it. */
const KINDS = {
	files: {
		command: "/data/shared/families.csv\n/data/shared/README.md",
		about: {
			kind: "files",
			changes: [
				{
					path: "/data/shared/families.csv",
					kind: "update",
					difference:
						"@@ -1,4 +1,4 @@\n family,records\n-purine,48\n+purine,47\n tRNA,102\n+SAM,31",
				},
				{
					path: "/data/shared/README.md",
					kind: "add",
					difference:
						"# Families\n\n- One record was in the wrong family.\n- The counts are from 412 records.\n",
				},
			],
		},
		reason: "The shared table counts one purine riboswitch twice.",
	},
	folder: {
		command: "/data/shared/families.csv",
		about: {
			kind: "files",
			changes: [
				{
					path: "/data/shared/families.csv",
					kind: "update",
					difference:
						"@@ -1,2 +1,2 @@\n family,records\n-purine,48\n+purine,47",
				},
			],
			folder: "/data/shared",
		},
		reason: "I will keep the shared table as it is here.",
		answers: ["once", "deny", "stop"],
	},
	rerun: {
		command: "curl -O https://rfam.org/family/RF00167/alignment",
		about: {
			kind: "command",
			how: "rerun",
			command: "curl -O https://rfam.org/family/RF00167/alignment",
			folder: "/data/riboswitch-study/data",
			host: "rfam.org",
		},
		reason: "",
	},
	part: {
		command: "rm -r /data/shared/figures/cache",
		about: {
			kind: "command",
			how: "sub-command",
			command: "rm -r /data/shared/figures/cache",
			folder: FOLDER,
			within: "make clean figures",
		},
		reason: "",
	},
	input: {
		command: "write_stdin --session-id 1 'y\n'",
		about: {
			kind: "command",
			how: "input",
			command: "write_stdin --session-id 1 'y\n'",
			within: "conda install -c bioconda viennarna",
			said: "Total: 28.4 MB\nProceed ([y]/n)?",
		},
		reason: "conda asks whether it may go on.",
	},
	address: {
		command: "Allow access to files.rcsb.org",
		about: { kind: "command", how: "connection", host: "files.rcsb.org" },
		reason: "",
	},
	permissions: {
		command: "Grant extra permissions",
		says: "Grant extra permissions",
		about: {
			kind: "permissions",
			asked: {
				network: { enabled: true },
				fileSystem: { read: null, write: ["/data/shared"] },
			},
		},
		reason:
			"I will fetch 30 structures and keep them where the group keeps its own.",
	},
	tool: {
		command: "zotero: add_items",
		about: {
			kind: "tool",
			tool: "add_items",
			server: "zotero",
			input: {
				collection: "Riboswitches",
				dois: ["10.1038/nature02798", "10.1016/j.str.2009.06.015"],
			},
		},
		reason: "",
	},
	question: {
		command: "Codex asks a question",
		says: "Codex asks a question",
		about: {
			kind: "question",
			takes: ["which"],
			asks: [
				"RNA-118 and RNA-240 have the same name and different sequences: 104 nt and 97 nt. Which one should I keep?",
			],
		},
		reason: "",
		answers: ["once", "stop"],
	},
	several: {
		command: "Codex asks a question",
		says: "Codex asks a question",
		about: {
			kind: "question",
			asks: [
				"RNA-118 and RNA-240 have the same name and different sequences. Which one should I keep?",
				"What should the other one be called?",
			],
			takes: ["which", "name"],
		},
		reason: "",
		answers: ["once", "stop"],
	},
	secret: {
		command: "Codex asks a question",
		says: "Codex asks a question",
		about: {
			kind: "question",
			secret: true,
			asks: ["What is the key for the server with your reads?"],
		},
		reason: "",
		answers: ["once", "stop"],
	},
	choice: {
		command: "Codex asks a question",
		says: "Codex asks a question",
		about: {
			kind: "question",
			asks: [
				"RNA-118 and RNA-240 have the same name and different sequences: 104 nt and 97 nt. Which one should I keep?\n• RNA-118: the longer one\n• RNA-240: the one in Rfam",
			],
			takes: ["which"],
			choice: {
				question:
					"RNA-118 and RNA-240 have the same name and different sequences: 104 nt and 97 nt. Which one should I keep?",
				of: [
					{ label: "RNA-118", says: "the longer one" },
					{ label: "RNA-240", says: "the one in Rfam" },
				],
			},
		},
		reason: "",
		answers: ["once", "stop"],
	},
	other: {
		command: "Raise the time limit of this turn",
		says: "Raise the time limit of this turn",
		about: { kind: "other", says: { minutes: 45, reason: "slow-tool" } },
		reason: "",
		answers: ["once", "deny", "stop"],
	},
} satisfies Record<string, Ask & Pick<Request, "answers">>;

/** What the agent says of a request that was denied. It does nothing with a reason: it is no agent. */
const WITHOUT_IT =
	"I left out what you denied, and did nothing in its place. The figure is as it was. Tell me how you would like me to go on.";

/** The first thing that a turn does, under the limits that it has. */
const readRows = (limits: LimitsId): Row[] => [
	{
		id: "r1",
		text: "Current selection · RNA-001 Stem 3",
		state: "done",
		how: "Not asked: Agent sees your view is on",
		read: "your view",
	},
	{
		id: "r2",
		text: "data/riboswitch-set.csv",
		mono: true,
		state: "done",
		time: "0.2 s",
		note: "412 records",
		preset: limitsOf(limits).label,
		read: "riboswitch-set.csv (412 records)",
	},
	{
		id: "r3",
		text: 'python -c "import umap"',
		mono: true,
		state: "failed",
		time: "0.6 s",
		preset: limitsOf(limits).label,
		ran: limits === "full" ? "without" : "within",
		mayWrite: limits === "full" || limits === "project",
		output:
			"Traceback (most recent call last):\n  File \"<string>\", line 1, in <module>\nModuleNotFoundError: No module named 'umap'",
	},
];

const stem = (id: string): Chip => ({ ...SELECTIONS[0], id });

/** A turn that ended before the page was opened. */
const earlierTurn: Turn = {
	n: 1,
	at: "06:58",
	words: { text: "How many records have a pseudoknot?", chips: [] },
	parts: [
		{
			id: "g",
			kind: "group",
			label: "Read 1 file",
			time: "0.2 s",
			rows: [readRows(START)[1]],
		},
		{
			id: "p",
			kind: "prose",
			text: "31 of the 412 records have one. They fall into three families, and all but two are longer than 60 nt.\n\nI counted a pseudoknot where at least two pairs cross a stem. The column `pseudoknot` in the dataset agrees with that in every record.",
		},
	],
	state: "done",
	limits: START,
	ended: "Done · 06:59",
	worked: 24,
};

const question = (limits: LimitsId): Turn => ({
	n: 2,
	limits,
	at: "07:11",
	words: {
		text: "Is it conserved across the dataset? Colour a UMAP of all records by it.",
		chips: [stem("sent-1")],
	},
	parts: [
		{
			id: "g",
			kind: "group",
			label: "Read 2 items; ran 1 command",
			time: "1 s",
			rows: readRows(limits),
		},
		{
			id: "p",
			kind: "prose",
			text: `Stem 3 is in 377 of the 412 records. For the map I need UMAP, which is not installed here, so I will ${limits === "full" ? "install it" : "ask to install it"}.`,
		},
		...(limits === "full"
			? [ranOf([rowOf("r-pip", pip, limits), rowOf("r-embed", embed, limits)])]
			: []),
	],
	state: "waiting",
	clock: "0:40",
});

/** What comes of a request that was allowed, where that is something the agent does by itself. */
function comesOf(id: string, request: Request): Row | undefined {
	const { about, command, under = START } = request;
	const row = { id, text: command, state: "done" } as const;
	switch (about?.kind) {
		case undefined:
			return rowOf(id, request, under);
		case "command":
			return about.how === "input" || about.how === "connection"
				? undefined
				: rowOf(id, request, under);
		case "files":
			return {
				...row,
				doing: "Changing",
				mono: true,
				files: about.changes.map((one) => ({
					path: nameOfChange(one, shortIn(FOLDER)),
					did: one.kind === "add" ? "Created" : "Changed",
				})),
			};
		case "tool":
			return { ...row, doing: "Using", time: "2 s", mayWrite: true };
		default:
			return undefined;
	}
}

/** A command that has run, or that runs, and that nothing limited. */
function rowOf(id: string, asked: Ask, limits: LimitsId): Row {
	return {
		id,
		text: asked.command,
		agentSigns: asked.own,
		mono: true,
		state: "done",
		time: "3 s",
		ran: "without",
		mayWrite: true,
		...(limits === "full"
			? { preset: limitsOf(limits).label }
			: { note: WITHOUT_LIMITS }),
	};
}
function ranOf(rows: Row[], id = `ran-${rows[0].id}`): Part {
	const stopped = rows.every((row) => row.state === "stopped");
	return {
		id,
		kind: "group",
		label: `${labelOf(rows)}${stopped ? ` after ${rows[0].time}` : ""}`,
		time:
			stopped || !rows.some(({ time }) => time)
				? undefined
				: `${rows.reduce((sum, row) => sum + Number.parseFloat(row.time ?? "0"), 0)} s`,
		rows,
	};
}

/** What a turn did last that ended as Failed. */
const triedAgain = (limits: LimitsId) =>
	ranOf([
		{
			...readRows(limits)[2],
			id: "r4",
			text: "python -m umap",
			time: "0.5 s",
		},
	]);

/** Points that lie as a UMAP would: a figure to look at, and no data. */
const thumbnail = (
	<svg aria-hidden viewBox="0 0 72 50" className="size-full">
		{Array.from({ length: 90 }, (_, i) => {
			const left = i % 11 === 0;
			const angle = i * 2.4;
			const far = Math.sqrt((i % 30) / 30) * (left ? 6 : 15);
			return (
				<circle
					// biome-ignore lint/suspicious/noArrayIndexKey: the points never change
					key={i}
					cx={(left ? 13 : 43) + far * Math.cos(angle)}
					cy={25 + far * Math.sin(angle)}
					r={1.3}
					fill={left ? "var(--chart-1)" : "var(--ramp-4)"}
				/>
			);
		})}
	</svg>
);
const answered: Part[] = [
	{
		id: "p-end",
		kind: "prose",
		text: "Stem 3 is conserved: 377 of 412 records have it, and the other 35 lie together at the left of the map. Its closing pair varies most.",
	},
	{
		id: "a-end",
		kind: "artifact",
		name: "Figure-2",
		from: "v1",
		version: "v2",
		thumbnail,
	},
];
/** What waits: one request, two at once, one that is long, one that hides what it does, and three with the sign of a hidden part: Studio's,
 * the agent's own, and one of which that is not known. "then-question": a question waits behind a command. */
export type Asks =
	| "1"
	| "2"
	| "then-question"
	| "long"
	| "hiding"
	| "hiding-folder"
	| "four-choices"
	| "key"
	| "own-sign"
	| "maybe-key"
	| keyof typeof KINDS;
const ASKS: Record<Asks, Ask[]> = {
	"1": [pip],
	"2": [pip, embed],
	"then-question": [pip, KINDS.question],
	long: [script],
	hiding: [hiding],
	"four-choices": [fourChoices],
	"hiding-folder": [
		{
			...KINDS.folder,
			about: { ...KINDS.folder.about, folder: "/data/\u202eerahs" },
		},
	],
	key: [key],
	"own-sign": [ownSign],
	"maybe-key": [maybeKey],
	...(Object.fromEntries(
		Object.entries(KINDS).map(([kind, ask]) => [kind, [ask]]),
	) as Record<keyof typeof KINDS, Ask[]>),
};
const NOW = "07:12";

/**
 * What can become of an answer or of a message, that a session comes to by itself so rarely that it has to be put there: an approval
 * for the session that could not answer; an answer that is not written down; one of which nobody knows whether it arrived; and a
 * message that comes back after Studio's service stopped, by what Studio knows of it (ADR 0017; ADR 0018).
 */
export const BECAME = [
	"not-given",
	"unrecorded",
	"unknown",
	"maybe-sent",
	"altered",
	"altered-maybe-sent",
	"unchecked",
	"unchecked-maybe-sent",
] as const;
export type Became = (typeof BECAME)[number];
/** Where a restart of the service left it open; where the runtime did, it says "Sending it failed, and Studio does not know how far it got." */
const MAYBE_SENT = maybeSent("service");
const cameBack: Words = {
	text: "Then do the same for the loops, and write the counts to results/loops.csv",
	chips: [],
};
/** The approval that could not answer, which is there from the start. */
const givenBefore: Approval = {
	id: "given-before",
	command: pip.command,
	under: START,
	when: "06:58",
};

/** A turn that has ended, with the times that a runtime would have taken: every one here is the same. */
const timed = (turn: Turn): Turn => ({
	...turn,
	worked: 72,
	waited: turn.parts.some(
		(part) => part.kind === "record" && part.became !== "revoked",
	)
		? 40
		: 0,
});

/** The session after Studio's service stopped in the turn: what was asked had an answer, or a message waited with it. */
const interrupted = (became: Became, limits: LimitsId): Turn => {
	const turn = question(limits);
	const of: Request = { ...pip, id: "asked-0", under: limits };
	return timed({
		...turn,
		state: "interrupted",
		parts: [
			...turn.parts,
			{
				id: "answer",
				kind: "record",
				of,
				...(became === "unknown"
					? {
							said: `You allowed this once · ${NOW}`,
							became: "unknown",
							doubt: maybeGiven("service"),
						}
					: {
							said: `${CUT_OFF} · ${NOW}`,
							became: "cancelled",
						}),
			},
		],
		ended: endedAt("interrupted", NOW),
		because: SERVICE_STOPPED,
	});
};
const fromRecord = (became?: Became): FromRecord | null => {
	const [record] = became?.split("-") ?? [];
	return record === "altered" || record === "unchecked"
		? {
				words: {
					...cameBack,
					chips: [{ id: "stem-3", kind: "region", label: "RNA-001 Stem 3" }],
					// One that nobody sees, where the words can go back to the box.
					text:
						became === "unchecked"
							? cameBack.text.replace("loops,", "loops,\u200b")
							: cameBack.text,
				},
				after: 2,
				record,
				mayHaveArrived: became?.endsWith("maybe-sent") ?? false,
			}
		: null;
};

/** What it says at the end: a line, a report with every kind of Markdown, links of every kind, things of the project, or steps with empty lines between. */
export type Says = "report" | "links" | "cites" | "steps";
const SAID: Record<Says, string> = {
	report: REPORT,
	links: LINKS,
	cites: CITES,
	steps: STEPS,
};
const answeredWith = (says?: Says) =>
	says
		? answered.map((part) =>
				part.kind === "prose" ? { ...part, text: SAID[says] } : part,
			)
		: answered;

function start(
	state: AgentState,
	asks: Asks,
	limits: LimitsId,
	became?: Became,
	says?: Says,
) {
	const turn = question(limits);
	const requests = (limits === "full" ? [replace] : ASKS[asks]).map(
		(ask, i): Request => ({
			...ask,
			id: `asked-${i}`,
			under: limits,
			earlier: became === "not-given" && ask === pip ? NOT_GIVEN : undefined,
		}),
	);
	// A message may have been handed over only after a turn that completed: those have the turn that did.
	if (state === "failed" && became && !became.endsWith("maybe-sent"))
		return { turns: [earlierTurn, interrupted(became, limits)], requests: [] };
	const record = (said: string, became: "allowed" | "cancelled"): Part => ({
		id: "answer",
		kind: "record",
		said,
		became,
		of: requests[0],
	});
	const last = (now: Partial<Turn>, ...parts: Part[]) => {
		const it = { ...turn, ...now, parts: [...turn.parts, ...parts] };
		return { turns: [earlierTurn, it.ended ? timed(it) : it], requests: [] };
	};
	switch (state) {
		case "idle":
			return { turns: [], requests: [] };
		case "needs-you":
			return { turns: [earlierTurn, turn], requests };
		case "working": {
			const now: Row = {
				id: "now",
				text: "python analysis/embed.py",
				mono: true,
				state: "running",
				preset: limitsOf(limits).label,
				ran: limits === "full" ? "without" : "within",
			};
			return last({ state: "running", action: now.text, now, clock: "0:12" });
		}
		case "finished":
			return last(
				{ state: "done", ended: `Done · ${NOW}` },
				record(`You allowed this once · ${NOW}`, "allowed"),
				...(limits === "full" ? [] : [ranOf([rowOf("r-ran", pip, limits)])]),
				...answeredWith(says),
			);
		case "stopped":
			return last(
				{ state: "stopped", ended: endedAt("stopped", NOW) },
				record(`${ENDED.stopped.request} · ${NOW}`, "cancelled"),
			);
		case "failed":
			return last(
				{
					state: "failed",
					ended: endedAt("failed", NOW),
					because: ENDS.failed.because,
				},
				triedAgain(limits),
			);
	}
}

const time = () =>
	new Date().toLocaleTimeString("en-GB", {
		hour: "2-digit",
		minute: "2-digit",
	});
/** How long the state of a turn has gone on. One that was there from the start has a clock that stands. */
const secondsOf = ({ since, clock = "0:00" }: Turn) => {
	if (since !== undefined) return Math.round((Date.now() - since) / 1000);
	const [min, s] = clock.split(":").map(Number);
	return min * 60 + s;
};

/** The error in the runtime's own words, as Studio passes it on. */
const RUNTIME_ERROR = "stream disconnected before completion";
/** Why a turn ends here that is not done, and what assistive technology is told of it. */
const ENDS = {
	stopped: { because: undefined, told: ENDED.stopped.turn },
	failed: {
		because: RUNTIME_ERROR,
		told: `${ENDED.failed.turn}: ${RUNTIME_ERROR}`,
	},
	interrupted: {
		because: RUNTIME_STOPPED,
		told: "Interrupted: the runtime stopped",
	},
} as const;
const endedAt = (how: keyof typeof ENDED, at: string) =>
	`${ENDED[how].turn} · ${at}`;

const MODELS = ["gpt-5.5", "gpt-5.5-mini"];
export const RUNTIME: AgentSession["runtime"] = {
	name: "Codex",
	to: "OpenAI",
	where:
		"What you send, and what the agent reads, goes to OpenAI through your ChatGPT sign-in.",
	models: MODELS.map((id) => ({ id, label: id })),
};
/** Seconds after Stop, where the runtime does not react. */
const SHUTS_DOWN_AFTER = 10;
const OPENS: AgentSession["opens"] = {
	artifact: (name) => leadsOut(name)(),
	review: leadsOut("Review"),
	undo: leadsOut("Undo", "the list of Undo opens here"),
	history: leadsOut("History"),
	projectFiles: leadsOut(
		"The project's files",
		"the project's files open here to attach one",
	),
	computerFiles: leadsOut(
		"This computer's files",
		"this computer's files open here to attach one",
	),
	viewOnce: leadsOut("Your view", "your view goes with this message only"),
	example: "Which records have no Stem 3?",
};

/** The session, which the panel, the strip at the canvas's foot and the page's menu share. */
export function useAgentStandIn({
	state,
	onState,
	limits: atFirst,
	asks,
	became,
	says,
	slowStop = false,
	started,
	tabs,
	say,
}: {
	state: AgentState;
	onState: (state: AgentState) => void;
	/** The limits it begins with. */
	limits: LimitsId;
	asks: Asks;
	/** What became of an answer or of a message: the first one of the session, as the page opens. */
	became?: Became;
	/** What it says at the end, where that is more than a line. While it works it is writing it. */
	says?: Says;
	/** The runtime does not react to Stop, and Studio ends it by force ten seconds later. */
	slowStop?: boolean;
	/** How many sessions the project has started. This is the first. */
	started: number;
	tabs: readonly string[];
	/** Tells assistive technology. */
	say: (words: string) => void;
}) {
	const name = agentName({ number: 1, started });
	const [{ turns, requests }, setSession] = useState<{
		turns: Turn[];
		requests: Request[];
	}>(() => start(state, asks, atFirst, became, says));
	const [at, setAt] = useState(0);
	const [writing, setWriting] = useState(() =>
		became === "maybe-sent"
			? draftOf(cameBack.text, { line: MAYBE_SENT, caution: true })
			: draftOf(),
	);
	const draft = writing.text;
	/** What was picked for the message that is written, and for one that came back. */
	const [picked, setPicked] = useState<readonly Mention[]>([]);
	const [chips, setChips] = useState<Chip[]>([
		{ ...SELECTIONS[0], following: true },
	]);
	const [offer, setOffer] = useState<{ why: string; chip: Chip } | null>(null);
	const [view, setView] = useState(true);
	/** The limits and the model of the turn that runs, or of the next one while none does; and what is chosen for the one after. */
	const [runs, setRuns] = useState<Choice>({
		limits: atFirst,
		model: MODELS[0],
	});
	const [chosen, setChosen] = useState<Partial<typeof runs>>({});
	const [approvals, setApprovals] = useState<Approval[]>(
		became === "not-given" ? [givenBefore] : [],
	);
	const [heldMessage, setHeld] = useState<Words | null>(null);
	/** The answer to a question, until the turn that asked has ended. */
	const [onItsWay, setOnItsWay] = useState<Words | null>(null);
	/** A held message that the person took back, until they write the next one. */
	const [withdrawn, setWithdrawn] = useState<Words | null>(null);
	const [readBack, setReadBack] = useState(() => fromRecord(became));
	const [sent, setSent] = useState(0);
	/** The next answer that allows something goes to the agent before it is on the disk. */
	const unrecorded = useRef(became === "unrecorded");
	/** A chip that the person took out of the message. */
	const [takenOut, setTakenOut] = useState<Chip | null>(null);
	const [selected, setSelected] = useState(0);
	const [added, setAdded] = useState(0);
	/** What is written as the reason for a denial, by request, until it is sent. */
	const reasons = useRef(new Map<string, string>());
	const seq = useRef(0);
	const timers = useRef<number[]>([]);
	/** Where focus goes after what the person just did is drawn: the next request, or the line that records the answer. */
	/** What the person said no to last: an agent that asks for it again, in this turn or in a later one, asks with that in sight. */
	const refused = useRef(new Map<string, string>());
	/** The turn ends with the person's answer to its question, which goes once it has. */
	const inWords = useRef(false);

	const later = (ms: number, what: () => void) => {
		timers.current.push(window.setTimeout(what, ms));
	};
	const quiet = useCallback(() => {
		for (const timer of timers.current) window.clearTimeout(timer);
		timers.current = [];
	}, []);
	useEffect(() => quiet, [quiet]);
	const written = useRef(0);
	/** It writes as a model does: a few letters at a time, a few times in a second. */
	const writes = state === "working" ? says : undefined;
	const writtenOut = useRef(() => {});
	useEffect(() => {
		if (!writes) return;
		written.current = 0;
		const began = performance.now();
		const timer = window.setInterval(() => {
			// By the clock: where the page is slow more comes at a time, as from a model, and it is done as soon.
			const steps = Math.floor((performance.now() - began) / 60);
			written.current = 14 * Math.max(1, steps);
			const text = SAID[writes].slice(0, written.current);
			const live = written.current < SAID[writes].length;
			setSession(({ turns, requests }) => ({
				turns: turns.map((turn, i) =>
					i === turns.length - 1
						? {
								...turn,
								parts: [
									...turn.parts.filter(({ id }) => id !== "report"),
									{ id: "report", kind: "prose", text, live },
								],
							}
						: turn,
				),
				requests,
			}));
			if (live) return;
			window.clearInterval(timer);
			writtenOut.current();
		}, 60);
		return () => window.clearInterval(timer);
	}, [writes]);

	/** Its turns have the limits that were chosen by now: what tighter ones end has ended, and a new session has nothing approved. */
	const startAgain = (state: AgentState, asks: Asks, limits: LimitsId) => {
		setSession(start(state, asks, limits, undefined, says));
		const had = turns.at(-1)?.limits;
		if (state === "idle") {
			setApprovals([]);
			refused.current.clear();
		} else if (had && strictness(limits) < strictness(had))
			setApprovals((before) =>
				before.map((one) => ({ ...one, since: one.since ?? limits })),
			);
	};
	// The page's menu puts the session in a state; the session tells the page which one it is in.
	const own = useRef(state);
	const waiting = useRef(asks);
	if (own.current !== state || waiting.current !== asks) {
		own.current = state;
		waiting.current = asks;
		quiet();
		startAgain(state, asks, runs.limits);
		reasons.current.clear();
		setAt(0);
		setHeld(null);
		setWithdrawn(null);
		setWriting((before) => draftOf(before.text));
		setReadBack(null);
	}
	const tell = (next: AgentState) => {
		own.current = next;
		onState(next);
	};

	const id = () => `n${++seq.current}`;
	const last = turns.at(-1);
	const busy = last?.state === "running" || last?.state === "waiting";
	const change = (
		turn: (last: Turn) => Turn,
		requests?: (before: Request[]) => Request[],
	) =>
		setSession((before) => ({
			turns: before.turns.map((t, i) =>
				i === before.turns.length - 1 ? turn(t) : t,
			),
			requests: requests ? requests(before.requests) : before.requests,
		}));

	/** What a timer reads when it goes off: what is true by then, and not when it was set. */
	const now = useRef({ runs, chosen, approvals, last });
	now.current = { runs, chosen, approvals, last };
	/** From here on what was chosen counts. */
	const apply = () => {
		const next = { ...now.current.runs, ...now.current.chosen };
		now.current = { ...now.current, runs: next, chosen: {} };
		setRuns(next);
		setChosen({});
	};
	const inForce = approvals.filter(({ since }) => !since);
	const endsWith = (coming: LimitsId) =>
		endingWith(coming, last?.limits ?? coming, inForce.length > 0);
	const choose = (what: Partial<typeof runs>) => {
		const ends = what.limits && endsWith(what.limits)?.line;
		if (!busy) {
			if (ends) say(ends);
			return setRuns((before) => ({ ...before, ...what }));
		}
		const next = { ...chosen, ...what };
		// What the running turn has already is no change.
		if (next.limits === runs.limits) delete next.limits;
		if (next.model === runs.model) delete next.model;
		setChosen(next);
		// The button that has focus again goes on saying what the running turn has.
		const comes = fromNextTurn(next);
		if (comes) say([comes, ends].filter(Boolean).join(". "));
	};

	/**
	 * Under tighter limits than the last turn's no approval is in force any more, and none comes back with wider ones (ADR 0017). It
	 * is told in the first turn that has them, for until then the person can still choose otherwise.
	 */
	const endApprovals = (limits: LimitsId): Part[] => {
		const ended = now.current.approvals.filter(({ since }) => !since);
		// A held message begins its turn from a timer: the last turn is the one that has ended by then.
		const { last } = now.current;
		if (!last?.limits || strictness(limits) >= strictness(last.limits))
			return [];
		if (ended.length === 0) return [];
		now.current.approvals = now.current.approvals.map((one) => ({
			...one,
			since: one.since ?? limits,
		}));
		setApprovals(now.current.approvals);
		const { line } = approvalsEnded(limitsOf(limits).label);
		return [{ id: id(), kind: "note", text: line }];
	};
	const begin = (words: Words) => {
		setReadBack((before) =>
			before && words.text.includes(before.words.text)
				? { ...before, sentSince: true }
				: before,
		);
		apply();
		const { limits } = now.current.runs;
		const ended = endApprovals(limits);
		const [selection, records, look] = readRows(limits);
		setWithdrawn(null);
		setSession((before) => ({
			turns: [
				...before.turns,
				{
					n: before.turns.length + 1,
					at: time(),
					words,
					parts: ended,
					state: "running",
					action: "reading your message",
					since: Date.now(),
					limits,
				},
			],
			requests: [],
		}));
		tell("working");
		later(1200, () =>
			change((t) => ({
				...t,
				action: look.text,
				now: look,
				since: Date.now(),
				parts: [
					...t.parts,
					{
						id: id(),
						kind: "prose",
						text: "I will look at the dataset and at your selection first.",
					},
				],
			})),
		);
		later(3000, () => {
			change((t) => ({
				...t,
				now: undefined,
				parts: [
					...t.parts,
					{
						id: id(),
						kind: "group",
						label: "Read 2 items; ran 1 command",
						time: "1 s",
						rows: [selection, records, look],
					},
					{
						id: id(),
						kind: "prose",
						text: `UMAP is not installed here, so I will ${limits === "full" ? "install it" : "ask to install it"}.`,
					},
				],
			}));
			want(pip);
		});
	};
	/** It is told, with the way there unless the person is there already. */
	const asked = (what: Ask, isThere = false) =>
		say(
			askedIn(
				{ ...what, under: now.current.runs.limits },
				{ name, runtime: RUNTIME, folder: FOLDER },
				isThere,
			),
		);
	/** The request comes up, unless the person is at one already. */
	const ask = (what: Ask) => {
		const { limits } = now.current.runs;
		change(
			(t) => ({ ...t, state: "waiting", since: Date.now() }),
			() => [
				{
					...what,
					id: id(),
					under: limits,
					earlier: refused.current.get(what.command),
				},
			],
		);
		setAt(0);
		tell("needs-you");
		asked(what);
	};
	/** A command runs, for as long as one does here, and then the turn goes on. */
	const run = (row: Row, then: () => void) => {
		change((t) => ({
			...t,
			state: "running",
			since: Date.now(),
			action: row.text,
			now: row,
		}));
		tell("working");
		later(3000, () => {
			change((t) => ({
				...t,
				now: undefined,
				parts: [...t.parts, ranOf([row], id())],
			}));
			then();
		});
	};
	/**
	 * The agent wants to run a command that needs more than the session's limits. Under Read only it is not asked about and fails; no
	 * command asks under No limits; one that the person has allowed for the session runs; and any other is asked about.
	 */
	const want = (what: Ask) => {
		const { limits } = now.current.runs;
		const goOn = () => goOnAfter(what);
		if (limits === "read-only") {
			change((t) => ({
				...t,
				parts: [
					...t.parts,
					ranOf(
						[
							{
								id: id(),
								text: what.command,
								mono: true,
								state: "failed",
								time: "1 s",
								preset: limitsOf(limits).label,
								ran: "within",
								output: "ERROR: Could not find a version that satisfies it",
							},
						],
						id(),
					),
					{
						id: id(),
						kind: "prose",
						text: "I cannot install UMAP while this session may only read. Nothing was drawn.",
					},
				],
			}));
			finish(false);
		} else if (limits === "full") run(rowOf(id(), what, limits), goOn);
		else if (
			now.current.approvals.some(
				({ command, since }) => command === what.command && !since,
			)
		)
			run({ ...rowOf(id(), what, limits), how: BY_APPROVAL }, goOn);
		else ask(what);
	};
	/** After the install the figure is drawn. It takes the place of the person's, about which Studio asks under No limits here. */
	const goOnAfter = ({ command }: Ask) => {
		if (command === pip.command) want(embed);
		else if (now.current.runs.limits === "full") ask(replace);
		else finish(true);
	};
	const finish = (made: boolean) => {
		change((t) =>
			timed({
				...t,
				state: "done",
				now: undefined,
				parts: made ? [...t.parts, ...answeredWith(says)] : t.parts,
				ended: `Done · ${time()}`,
			}),
		);
		tell("finished");
		say("Done");
		apply();
		setHeld((held) => {
			if (held) later(600, () => begin(held));
			return null;
		});
	};
	writtenOut.current = () => finish(false);
	const reasonFor = ({ id }: Request) =>
		reasons.current.get(id)?.trim() || undefined;
	/**
	 * A reason that a turn cannot take any more is most likely what the person wants to say next: it stands in the message field, if
	 * nothing else does or is about to. Otherwise the record of the request keeps it.
	 */
	const reasonComesBack = draft.trim() === "" && !heldMessage;
	const notSentWith = (request: Request) =>
		reasonComesBack ? undefined : reasonFor(request);
	/** The records of the requests that the end of the turn refuses, and what was written for them, in the message field. */
	const refuse = (said: string, answered?: Request) => {
		const records = requests
			.filter((request) => request !== answered)
			.map(
				(of): Part => ({
					id: id(),
					kind: "record",
					said: `${
						said === ENDED.stopped.request && of.about?.kind === "question"
							? answeredAs("stop", of.about)
							: said
					} · ${time()}`,
					of,
					became: "cancelled",
					whyNotSent: notSentWith(of),
				}),
			);
		const written = requests.flatMap((request) => reasonFor(request) ?? []);
		const comesBack = reasonComesBack && written.length > 0;
		if (comesBack) setDraft(written.join("\n"));
		reasons.current.clear();
		return { records, comesBack };
	};
	/** The turn ends otherwise than as Done: by the person's Stop, as Failed, or because the runtime went. */
	const end = (
		how: "stopped" | "failed" | "interrupted",
		/** The request whose answer ended it: that answer is its record. */
		answered?: Request,
		/** It did not react, and Studio ended it by force. */
		shutDown = false,
	) => {
		quiet();
		const { request: record, message: notSent } = ENDED[how];
		const as = inWords.current ? ENDED_BY_ANSWER : ENDS[how].told;
		const told = shutDown ? `${as}. ${SHUT_DOWN}` : as;
		const { records, comesBack } = refuse(record, answered);
		change(
			(t) =>
				timed({
					...t,
					state: how,
					now: undefined,
					parts: [
						...t.parts,
						// A command that was running may have done part of its work: it is on record as stopped.
						...(t.now
							? [
									ranOf(
										[
											{
												...t.now,
												id: id(),
												state: "stopped" as const,
												time: `${secondsOf(t)} s`,
												output: undefined,
												note: t.now.state === "failed" ? undefined : t.now.note,
											},
										],
										id(),
									),
								]
							: []),
						...records,
					],
					ended: inWords.current
						? `${ENDED_BY_ANSWER} · ${time()}`
						: endedAt(how, time()),
					byAnswer: inWords.current || undefined,
					...(shutDown ? { forced: true } : { because: ENDS[how].because }),
				}),
			() => [],
		);
		// What was held was to be sent when the turn is done: it goes back to the message field, whole.
		const known = { line: notSent };
		const cautions = heldMessage?.parts ?? [];
		if (heldMessage) {
			writeOn({
				...heldMessage,
				parts: [...cautions, ...wholly(heldMessage.text, known)],
			});
			setHeld(null);
		}
		// So does what came back or was written while the turn stopped: it stands there as a draft, and looks like any other.
		else if (comesBack || (last?.stopping && draft.trim() !== ""))
			setWriting((before) => saying(before, known));
		apply();
		tell(how === "stopped" ? "stopped" : "failed");
		say(
			heldMessage
				? `${told}. ${cautions[0]?.said.line ?? notSent}`
				: comesBack
					? `${told}. Your reason comes back to the message box.`
					: told,
		);
	};
	// Once the turn has ended, by whatever ended it, the answer begins the next one.
	const goesOut = useEffectEvent(begin);
	const ended = last?.ended !== undefined;
	useEffect(() => {
		if (!onItsWay || !ended) return;
		inWords.current = false;
		setOnItsWay(null);
		goesOut(onItsWay);
	}, [onItsWay, ended]);
	const forced = useRef(() => {});
	forced.current = () => end("stopped", undefined, true);
	const stop = (answered?: Request) => {
		if (!slowStop) return end("stopped", answered);
		if (last?.stopping) return;
		quiet();
		// What waited is refused at once; the turn ends when the runtime does.
		const { records, comesBack } = refuse(ENDED.stopped.request, answered);
		change(
			(t) => ({
				...t,
				state: "running",
				stopping: Date.now(),
				parts: [...t.parts, ...records],
			}),
			() => [],
		);
		tell("working");
		say(
			comesBack
				? "Stopping. Your reason comes back to the message box."
				: "Stopping",
		);
		// Seen in the live line from then on, and heard once.
		later(3000, () =>
			say(
				"Still stopping. If it goes on, Studio shuts the agent down. You need not do anything.",
			),
		);
		later(SHUTS_DOWN_AFTER * 1000, () => forced.current());
	};
	const answer = (
		request: Request,
		what: RequestAnswer,
		why?: string,
		choice?: string,
	) => {
		const words = inWords.current
			? ANSWERED_IN_WORDS
			: choice === undefined
				? answeredAs(what, request.about)
				: isName(choice)
					? chosenAs(choice)
					: ANSWERED_THIS;
		const denied = !inWords.current && (what === "deny" || what === "stop");
		/** One that is in force for this command already is the approval: a second would outlive its Revoke. */
		const there = now.current.approvals.find(
			({ command, since }) => !since && command === request.command,
		);
		const approval =
			what === "session" && !there
				? {
						id: id(),
						command: request.command,
						about: request.about,
						own: request.own,
						under: request.under,
						when: time(),
					}
				: undefined;
		// The last word on a command is the person's no: an approval that covers it does not outlive that.
		const kept = now.current.approvals.filter(
			({ command, since }) => since || command !== request.command,
		);
		const takenBack = denied && kept.length < now.current.approvals.length;
		if (denied && !request.about)
			refused.current.set(
				request.command,
				`You denied this at ${time()}${why ? `: ${why}` : ""}`,
			);
		else refused.current.delete(request.command);
		if (takenBack) {
			now.current.approvals = kept;
			setApprovals(kept);
		}
		const record: Part = {
			id: id(),
			kind: "record",
			said: `${words} · ${time()}`,
			of: request,
			became: denied ? "denied" : "allowed",
			answer: choice && !isName(choice) ? choice : undefined,
			why,
			whyAs:
				denied && why && !request.about
					? "I said no to your request to run a command. My reason: …"
					: undefined,
			note: takenBack
				? ALSO_REVOKED
				: !denied && unrecorded.current
					? UNRECORDED
					: undefined,
			// Only a denial takes it along: it was written and left there.
			whyNotSent:
				what === "deny"
					? undefined
					: what === "stop"
						? notSentWith(request)
						: reasonFor(request),
			approval: what === "session" ? (approval ?? there)?.id : undefined,
		};
		if (!denied) unrecorded.current = false;
		if (approval) {
			now.current.approvals = [...now.current.approvals, approval];
			setApprovals(now.current.approvals);
		}
		if (what === "stop") {
			change((t) => ({ ...t, parts: [...t.parts, record] }));
			stop(request);
			return;
		}
		/** What was allowed: its row says whose answer let it, and of a command that nothing limited it. */
		const row = denied ? undefined : comesOf(id(), request);
		const left = requests.filter((r) => r !== request);
		// The same command once more after a first refusal; another one after the first that was allowed; and then none.
		const next: Request | null =
			left.length > 0 || request.about
				? null
				: what === "deny" && !request.earlier
					? {
							...request,
							id: id(),
							after: "again",
							reason:
								request.command === key.command
									? "Without the table I cannot compare the families."
									: "Without UMAP I can only draw the first two principal components.",
							earlier: refused.current.get(request.command),
						}
					: what !== "deny" &&
							request.command !== embed.command &&
							request.command !== hiding.command &&
							request.command !== ownSign.command &&
							!now.current.approvals.some(
								(a) => a.command === embed.command && !a.since,
							)
						? { ...embed, id: id(), after: "next", under: request.under }
						: null;
		const waits = left.length > 0 || next !== null;
		change(
			(t) => ({
				...t,
				state: waits ? "waiting" : "running",
				since: Date.now(),
				action: denied ? "drawing two components" : "drawing the map",
				parts:
					row && waits
						? [...t.parts, record, ranOf([row], id())]
						: [...t.parts, record],
			}),
			() => (next ? [next] : left.map((r) => ({ ...r, after: "next" }))),
		);
		setAt(0);
		const comes = next ?? left[0];
		if (comes) return asked(comes, true);
		if (!row) {
			tell("working");
			later(4000, () => {
				if (denied)
					change((t) => ({
						...t,
						parts: [
							...t.parts,
							{
								id: id(),
								kind: "prose",
								text:
									request.about?.kind === "question"
										? "I go on without an answer, and change nothing that depends on it."
										: WITHOUT_IT,
							},
						],
					}));
				finish(!denied);
			});
		} else run(row, () => goOnAfter(request));
	};

	/** Another request comes while one waits: nothing the person did. */
	const askMore = () => {
		setSession((before) => ({
			...before,
			requests: [
				...before.requests,
				{ ...embed, id: id(), under: runs.limits },
			],
		}));
		asked(embed);
	};

	/**
	 * The runtime asks for something else under the id of the request that waits: for another command, or for the same one in another
	 * folder, or for the same with another count of the signs that the agent wrote. Nothing the person did.
	 */
	const askInstead = (as?: string | { own: number }) =>
		setSession((before) => ({
			...before,
			requests: before.requests.map((request, i) =>
				i > 0
					? request
					: {
							...request,
							...(typeof as === "string"
								? {
										about: {
											kind: "command",
											how: "start",
											command: request.command,
											folder: as,
										} as const,
									}
								: (as ?? { own: undefined, ...embed })),
						},
			),
		}));

	/** The runtime needs no answer to the first of several any more: nothing the person did. */
	const withdrawFirst = () => {
		const [gone, ...left] = requests;
		if (left.length === 0) return;
		change(
			(t) => ({
				...t,
				parts: [
					...t.parts,
					{
						id: id(),
						kind: "record",
						said: `${WITHDRAWN} · ${time()}`,
						of: gone,
						became: "cancelled",
						whyNotSent: reasonFor(gone),
					},
				],
			}),
			() => left,
		);
		setAt(0);
	};

	/** The chips stop following once the person writes. */
	const setDraft = (text: string, edit?: MessageEdit) => {
		setWriting((before) => edited(before, text, edit));
		// An answer takes none of them along.
		if (text !== "" && !takesWords)
			setChips((before) => before.map(({ following: _, ...chip }) => chip));
	};
	/** A selection made in the viewer: it is in the message by itself while nothing is written, and offered after that. */
	const select = () => {
		const n = (selected + 1) % SELECTIONS.length;
		setSelected(n);
		const chip = SELECTIONS[n];
		if (view && draft === "" && chips.every((c) => c.following && !c.pinned)) {
			setChips([{ ...chip, following: true }]);
			setAdded((n) => n + 1);
			window.setTimeout(() => setAdded((n) => n - 1), 2000);
		} else {
			setOffer({ why: "New selection", chip });
			if (!isIn(chip))
				say(`New selection: ${nameOf(chip)}. Offered, not attached.`);
		}
	};
	const add = (chip: Chip) => {
		setChips((before) => [...before, { ...chip, id: id() }]);
		setOffer(null);
	};
	const remove = (gone: string) => {
		const chip = chips.find((chip) => chip.id === gone);
		setChips((before) => before.filter((chip) => chip.id !== gone));
		if (chip) setTakenOut({ ...chip, following: false, pinned: false });
	};
	const isIn = (chip: Chip) => chips.some((one) => same(one, chip));
	/** What was just taken out comes first, for that is a slip as often as not; and nothing that the message has already. */
	const back = takenOut && !isIn(takenOut) ? takenOut : null;
	const others =
		offer && !isIn(offer.chip) && !(back && same(back, offer.chip))
			? offer
			: null;
	const offered: Offered[] = [
		...(back
			? [
					{
						id: "back",
						why: "Taken out",
						what: nameOf(back),
						offers: [
							{
								id: "back",
								label: nameOf(back),
								name: `Add ${nameOf(back)} again`,
								adds: true,
								onSelect: () => {
									add(back);
									setTakenOut(null);
								},
							},
						],
					},
				]
			: []),
		...(others
			? [
					{
						id: "selection",
						why: others.why,
						what: nameOf(others.chip),
						offers: offersOf(others),
					},
				]
			: []),
	];
	function offersOf(offer: { why: string; chip: Chip }): Offer[] {
		return [
			...(chips.length > 0
				? [
						{
							id: "replace",
							label: `Use ${nameOf(offer.chip)} instead`,
							onSelect: () => {
								setChips([{ ...offer.chip, id: id() }]);
								setOffer(null);
							},
						},
					]
				: []),
			{
				id: "add",
				label: chips.length > 0 ? "Add it" : nameOf(offer.chip),
				name: `Add ${chips.length > 0 ? "it" : nameOf(offer.chip)}${chips.length > 0 ? `: ${nameOf(offer.chip)}` : ""}`,
				adds: true,
				onSelect: () => add(offer.chip),
			},
		];
	}
	/** Retry sends the same message again, and leaves alone what is being written. */
	const retry = (words: Words) => {
		setSent((n) => n + 1);
		begin(words);
	};
	/** A question waits in the card that is shown: no yes answers it, and the next message does. */
	const isAsked =
		requests[at]?.about?.kind === "question" && last?.stopping === undefined;
	const about = requests[at]?.about;
	/** And its turn goes on with that. */
	const takesWords =
		isAsked && about?.kind === "question" && about.takes !== undefined;
	const send = () => {
		if (takesWords) {
			// Words are all that an answer takes: the rest stays for the next message.
			const { text } = taken(writing);
			setWriting(gone);
			setSent((n) => n + 1);
			return answer(requests[at], "once", undefined, text);
		}
		const words: Words = {
			...taken(writing),
			mentions: spokenOf(writing.text, picked),
			chips: chips.map((chip) => ({
				...chip,
				id: id(),
				following: false,
				pinned: false,
			})),
		};
		setWriting(gone);
		setPicked([]);
		setChips([]);
		setTakenOut(null);
		setOffer({ why: "Still selected", chip: SELECTIONS[selected] });
		if (isAsked) {
			setSent((n) => n + 1);
			setOnItsWay(words);
			inWords.current = true;
			return answer(requests[at], "stop");
		}
		if (busy) return hold(words);
		setSent((n) => n + 1);
		begin(words);
	};
	/** A second message joins the first, and what both refer to is there once. */
	const hold = (words: Words) => {
		setHeld((held) =>
			held
				? {
						...joined(held, words),
						mentions: [...(held.mentions ?? []), ...(words.mentions ?? [])],
						chips: [
							...held.chips,
							...words.chips.filter(
								(chip) => !held.chips.some((one) => same(one, chip)),
							),
						],
					}
				: words,
		);
		setWithdrawn(null);
		say("Message held");
	};
	/**
	 * A message that was sent or held is written on: its words stand before what is written now, and nothing of either is lost.
	 * What is only selected by now was not part of it, and is offered.
	 */
	const writeOn = (words: Words) => {
		const following = chips.find((chip) => chip.following && !chip.pinned);
		if (following) setOffer({ why: "Still selected", chip: following });
		setWriting((before) => putBefore(before, words));
		setPicked((before) => [...(words.mentions ?? []), ...before]);
		setChips((before) => [
			...words.chips,
			...before.filter(
				(chip) =>
					!chip.following && !words.chips.some((one) => same(one, chip)),
			),
		]);
	};
	const editHeld = () => {
		if (!heldMessage) return;
		writeOn(heldMessage);
		setHeld(null);
	};
	const withdraw = () => {
		setWithdrawn(heldMessage);
		setHeld(null);
		say("Message withdrawn");
	};
	const putBack = () => {
		if (!withdrawn) return;
		if (busy && !last?.stopping) hold(withdrawn);
		else writeOn(withdrawn);
		setWithdrawn(null);
	};
	/** Puts back a message that Studio could not compare with anything: the line at the message box goes on saying so. */
	const putReadBack = () => {
		// A second press, with the words there already, only leads there.
		if (!readBack || draft.includes(readBack.words.text)) return;
		const { words, mayHaveArrived } = readBack;
		writeOn({
			...words,
			parts: wholly(words.text, {
				line: [mayHaveArrived && MAYBE_SENT, UNCHECKED]
					.filter(Boolean)
					.join(" "),
				caution: true,
				unchecked: true,
			}),
		});
	};
	const ending = endsWith(chosen.limits ?? runs.limits);
	const tighter =
		chosen.limits !== undefined &&
		strictness(chosen.limits) < strictness(runs.limits);
	const lines = linesFor({
		writing,
		chosen,
		ending: ending?.line,
		applyNow: tighter && !last?.stopping ? () => stop() : undefined,
	});

	return {
		name,
		runtime: RUNTIME,
		folder: FOLDER,
		peekOf,
		opens: OPENS,
		shutsDownAfter: SHUTS_DOWN_AFTER,
		started,
		turns,
		requests,
		at: Math.min(at, Math.max(0, requests.length - 1)),
		setAt,
		busy,
		/** Stop was pressed, and the turn has not ended yet: there is nothing more to press. */
		stopping: busy && last?.stopping !== undefined,
		last,
		answer,
		/** The reason that is being written for this request. */
		writeReason: (request: Request, why: string) =>
			reasons.current.set(request.id, why),
		reasonComesBack,
		askMore,
		askInstead,
		withdrawFirst,
		retry,
		end,
		lines,
		stop: () => stop(),
		send,
		draft,
		setDraft,
		refers: {
			look: lookFor,
			picked,
			onPick: (one: Mention) => setPicked((before) => [...before, one]),
		},
		chips,
		pin: (gone: string, pinned: boolean) =>
			setChips((before) =>
				before.map((c) => (c.id === gone ? { ...c, pinned } : c)),
			),
		remove,
		offered,
		view,
		setView,
		tabs,
		/** What the running turn has, or the next one while none runs. */
		limits: runs.limits,
		noLimits: runs.limits === "full",
		cannot: { full: untested(RUNTIME.name) },
		/** The page's own menu: the session as it is, with other limits. */
		setNoLimits: (on: boolean) => {
			const limits = on ? "full" : "project";
			setRuns((before) => ({ ...before, limits }));
			setChosen({});
			// What a runtime asks under one of them it never asks under the other.
			if (requests.length > 0) startAgain("needs-you", asks, limits);
		},
		/** What is chosen for the next turn, where that is something else. */
		chosen,
		/** The name of the limits that are chosen for the next turn, where they are tighter and end what is allowed until then. */
		tighter: tighter && chosen.limits ? limitsOf(chosen.limits).label : "",
		model: runs.model,
		choose,
		approvals: approvals.map((one) => ({
			...one,
			/** Why it does not count, or will not. */
			mark: one.since
				? approvalsEnded(limitsOf(one.since).label).mark
				: ending?.mark,
			ended: one.since !== undefined,
		})),
		/** It counts no more at once, and leaves a line in the turns, as every answer does. */
		revoke: (gone: string) => {
			const one = approvals.find(({ id }) => id === gone);
			if (!one) return;
			setApprovals((before) => before.filter(({ id }) => id !== gone));
			// Tighter limits had ended it, which has its own line: now it is only off the list.
			if (one.since) return say("Removed from the list");
			const record: Part = {
				id: id(),
				kind: "record",
				said: "You revoked your approval of",
				saidAfter: `· ${time()}`,
				of: one,
				became: "revoked",
			};
			say(`You revoked your approval of ${sentence(firstLine(one.command))}`);
			change((t) =>
				busy
					? { ...t, parts: [...t.parts, record] }
					: { ...t, after: [...(t.after ?? []), record] },
			);
		},
		onItsWay,
		held: heldMessage,
		editHeld,
		withdraw,
		withdrawn,
		putBack,
		readBack,
		putReadBack,
		/** How many messages went out that a turn answers at once. */
		sent,
		toTheEnd: () => setSent((n) => n + 1),
		say,
		select,
		added: added > 0,
		first: turns.length === 0,
		// What is held goes only after a turn that completes, and this one will not.
		unavailable:
			draft.trim() === ""
				? WRITE_FIRST
				: busy && last?.stopping !== undefined
					? "The agent is stopping. You can send this in a moment."
					: undefined,
		meaning: isAsked
			? takesWords
				? "Send your answer"
				: "Send your answer. It ends this turn."
			: busy
				? "Sent when the agent is done"
				: undefined,
		placeholder:
			busy && last?.stopping === undefined
				? last?.state === "waiting"
					? ANSWER_FIRST
					: "Write the next message…"
				: "Ask about your data…",
	};
}

/** The page and its stand-in viewer use more of it than the panel does. */
export type AgentStandInSession = ReturnType<typeof useAgentStandIn>;
