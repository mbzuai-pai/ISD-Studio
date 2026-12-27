// A stand-in session for the development page at /?shell: what the agent panel's components look like with something in them,
// and enough of a session to use them by hand. It starts in one of five states and stands still there. After that it does what
// the person does: a message starts a turn, the turn asks, an answer lets it go on, Stop stops it. Nothing here runs anything,
// and none of it is in the production build; B04 puts a runtime in its place.
import {
	type ReactNode,
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "@/components/ui/sonner";
import {
	ActivityGroup,
	type ActivityRowProps,
	AgentTurn,
	AnswerRecord,
	ArtifactCard,
	agentName,
	approvalsEnd,
	approvalsEnded,
	Composer,
	type ComposerLine,
	ComposerStrip,
	ContextTray,
	Conversation,
	EmptyConversation,
	FirstMessageNotice,
	firstLine,
	hiddenIn,
	type LimitsId,
	LiveLine,
	lastWrong,
	limitsInForce,
	type MenuEntry,
	type MessageEdit,
	MessageField,
	MessageFromRecord,
	type Offer,
	type Offered,
	PersonMessage,
	Prose,
	RefChip,
	type RefChipProps,
	type RequestAnswer,
	RequestCard,
	signsOfRequest,
	TurnNote,
	type TurnRecord,
	TurnSummary,
	turnLines,
	WithdrawnMessage,
	withinLimits,
} from "@/design-system/components";
import {
	detectPlatform,
	matchesShortcut,
	spokenShortcut,
} from "@/design-system/shortcuts";
import { useShell } from "../context";
import {
	boundByEditor,
	focusKindOf,
	REQUEST_KEY,
	reachesStudio,
} from "../keys";
import {
	draftOf,
	edited,
	gone,
	joined,
	type Part as KnownPart,
	putBefore,
	said,
	saying,
	taken,
	wholly,
} from "../returnedWords";
import { MODAL } from "../Shell";
import type { AgentStatus } from "../TitleRow";

export type AgentState = AgentStatus | "idle";

const FOR_THIS_SESSION = [
	"“For this session”: exactly this command, each time without limits, until you close the session, quit Studio or revoke it.",
	"“For this session”: exactly this command, without limits, until you close it, quit Studio or revoke it.",
	"“For this session”: exactly this command, without limits, until it closes or you revoke it.",
] as const;
/** Where tighter limits are chosen for the next turn, an approval given now ends with this one (ADR 0017). */
const FOR_THIS_TURN = (chosen: string): [string, ...string[]] => [
	`“For this session”: exactly this command, each time without limits, until the next turn, as you chose ${chosen} for it.`,
	`“For this session”: exactly this command, without limits, until the next turn has ${chosen}.`,
];
const FOR_THIS_CHANGE = ["“Allow once” applies to this change only."] as const;
const NOT_WITH_A_KEY = [
	"“Allow once”: this command, this one time, without limits.",
] as const;
/** What lifting the limits for one command means, where what it needs may have scrolled out of sight. */
const ONCE_WITHOUT_LIMITS =
	"Runs this once without limits: it can change any file and use the network.";

/**
 * What a session may do without asking, from the strictest to none: the label, the short line of the menu, and the string that says
 * all of it for Codex, word for word (workspace interaction, section 4).
 */
export const LIMITS: readonly {
	id: LimitsId;
	label: string;
	line: string;
	says: string;
}[] = [
	{
		id: "read-only",
		label: "Read only",
		line: "Changes nothing and asks nothing: what it may not do is refused.",
		says: "The agent reads files and runs commands, which cannot change files but can read files outside the project folder. It asks nothing: what it may not do is refused.",
	},
	{
		id: "ask",
		label: "Ask first",
		line: "Runs commands that cannot change files. Asks before it changes one.",
		says: "The agent reads files and runs commands without asking; its commands cannot change files, but can read files outside the project folder. It asks before changing a file, and before running a command without this session's limits.",
	},
	{
		id: "project",
		label: "Work in this project",
		line: "Changes files and runs commands in the project folder without asking. Asks before it writes elsewhere.",
		says: "The agent reads, writes and runs commands inside the project folder without asking; its commands can also read files outside it and write to this session's temporary folder. It asks before writing anywhere else, and before running a command without this session's limits.",
	},
	{
		id: "full",
		label: "No limits",
		line: "Nothing is confined, and no command asks. Only Studio's own tools ask before they replace or remove your work.",
		says: "Nothing is confined: the agent's commands can do whatever your account can, and none of them asks. Studio's own tools still ask before they replace or remove something of yours, and before they write outside the project folder. A command can do all of that without asking.",
	},
];
const limitsOf = (id: LimitsId) =>
	LIMITS.find((one) => one.id === id) as (typeof LIMITS)[number];
const strictness = (id: LimitsId) => LIMITS.findIndex((one) => one.id === id);
/** What holds for all of them with Codex, under the list: two facts, and each has its own line. */
const FOR_ALL = [
	"Commands can read files outside the project.",
	"Your own Codex settings can let the agent do more without asking.",
];
/** What new sessions of this project start with. */
const START: LimitsId = "project";
/** What an approval for the session covers, where the card is not there to say the folder. */
const COVERS =
	"Exactly this command, started in the project folder, each time without this session's limits";
const COVERED =
	"It covered exactly this command, started in the project folder.";
/** What leads out of this piece says so, and leaves a trace for the tests. */
export const leadsOut =
	(what: string, words = `${what} opens here`) =>
	() => {
		document.body.dataset.standInAction = what.toLowerCase();
		toast(`Stand-in: ${words}`);
	};

type Chip = RefChipProps & { id: string };
type Words = {
	text: string;
	chips: Chip[];
	/** What is known of them where they came back once already: it goes with them. */
	parts?: readonly KnownPart[];
};
/** What a request is about: a command that the runtime asks for, or a change that Studio asks about before its own tool makes it. */
type Ask = {
	command: string;
	reason: string;
	change?: true;
	/** A folder that is not the project's. */
	where?: string;
	/** How many of the `<secret>`s in the command the agent wrote itself, where the bridge knows it (`agent_signs`). */
	own?: number;
};
type Request = Ask & {
	id: string;
	/** The limits that the session had when it was asked: the card and its record name them. */
	under: LimitsId;
	after?: "next" | "again";
	/** What happened to an answer that was given before: the person's own denial, or an approval that could not answer. */
	earlier?: string;
};
type Row = ActivityRowProps & {
	id: string;
	/** Nobody was asked, because that preset allowed it. */
	preset?: string;
	/** It is a command, and the session's limits held it or did not. */
	ran?: "within" | "without";
	/** What was read, for the summary. */
	read?: string;
};
type Part =
	| { id: string; kind: "prose"; text: ReactNode }
	| {
			id: string;
			kind: "group";
			label: string;
			time?: string;
			rows: Row[];
	  }
	/** What became of a request, and which it was. */
	| {
			id: string;
			kind: "record";
			said: string;
			saidAfter?: string;
			of: Pick<Request, "command" | "change" | "under" | "own" | "where"> & {
				reason?: string;
			};
			became: "allowed" | "unknown" | "denied" | "cancelled" | "revoked";
			why?: string;
			/** What Studio cannot vouch for: whether the agent got the answer. */
			doubt?: string;
			/** What else came of the answer. */
			note?: string;
			/** A reason that was written and went to nobody. */
			whyNotSent?: string;
			/** The approval for the session that it gave. */
			approval?: string;
	  }
	/** What changed for the session and nobody answered: approvals that ended with tighter limits. */
	| { id: string; kind: "note"; text: string }
	| { id: string; kind: "artifact"; from: string; version: string };
/** An approval for the session. `since` is the limits whose first turn ended its force, for good. */
type Approval = {
	id: string;
	command: string;
	under: LimitsId;
	when: string;
	since?: LimitsId;
};
/** Words of a message that Studio read from a record it cannot answer for. */
type FromRecord = {
	words: Words;
	/** The turn that it waited for: it stands under that one, and not under what comes later. */
	after: number;
	sentSince?: boolean;
	mayHaveArrived: boolean;
	record: "altered" | "unchecked";
};
type Turn = {
	n: number;
	at: string;
	words: Words;
	parts: Part[];
	state: "running" | "waiting" | "done" | "stopped" | "failed" | "interrupted";
	/** What it does now, while it runs; and the command, if it is one that runs. */
	action?: string;
	now?: Row;
	/** The limits that it has. */
	limits: LimitsId;
	/** When the state began, for a turn that the person started; one that was there from the start has a clock that stands. */
	since?: number;
	clock?: string;
	/** When Stop was pressed, where the runtime takes long to end. */
	stopping?: number;
	ended?: string;
	/** The runtime's error, in its own words. */
	because?: string;
	/** How long it worked, in seconds. */
	worked?: number;
	/** What the person did after it had ended. */
	after?: Part[];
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
const nameOf = (chip: Chip) =>
	chip.range ? `${chip.label}:${chip.range}` : chip.label;
/** The same thing at the same version. */
const same = (a: Chip, b: Chip) =>
	nameOf(a) === nameOf(b) && a.version === b.version;

const pip: Ask = {
	command: "pip install umap-learn==0.5.7",
	reason: "UMAP is not installed.",
};
const embed: Ask = {
	command:
		'python analysis/embed.py \\\n  --input "data/riboswitch-set.csv" \\\n  --metric cosine --neighbors 15 --min-dist 0.1 \\\n  --seed 20 --output figures/Figure-2.svg',
	reason:
		"The first run stopped after 200 of 412 records, because the temporary folder of this session was full. I will write the intermediate distances to a folder outside the project this time and remove them when the figure is done. The figure itself goes where you asked for it. If you would rather keep everything inside the project, deny this and I will work on half of the records at a time, which takes about three times as long.",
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
	change: true,
};

/** What the card says of a request, and what its record keeps. */
const factsOf = ({
	change,
	under,
	where,
}: Pick<Request, "change" | "under" | "where">) =>
	change
		? [
				{ name: "Target", value: "Figure-2, now v1, made by you" },
				{ name: "Needs", value: "to replace a version that you made" },
				{
					name: "Change",
					value: "a new version, v2, coloured by Stem 3. v1 is kept.",
				},
			]
		: [
				{
					name: "Needs",
					value: `to run without the limits of “${limitsOf(under).label}”. This one command can then change any file and use the network.`,
				},
				where
					? { name: "Runs in", value: where }
					: {
							name: "Runs in",
							value: "the project folder",
							full: "/data/riboswitch-study",
						},
			];

/** The signs of a hidden part in a request as its card shows it. Of a folder the stand-in does not know whose they are. */
const signsIn = (
	request: Pick<Request, "command" | "change" | "own" | "where" | "under"> & {
		reason?: string;
	},
) =>
	signsOfRequest({
		subject: request.command,
		facts: factsOf(request),
		reason: request.reason,
		agentSigns: { subject: request.own },
	});
/** Why such a request can be allowed only once: the bridge keeps no approval of a text that has the sign in it. */
const ONLY_ONCE = {
	studio: "Only once, as a part is hidden",
	agent: "Only once, as it says <secret>",
	unknown: "Only once, as a part may be hidden",
} as const;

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
		note: "Exit code 1",
		preset: limitsOf(limits).label,
		ran: limits === "full" ? "without" : "within",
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
			text: (
				<>
					<p>
						31 of the 412 records have one. They fall into three families, and
						all but two are longer than 60 nt.
					</p>
					<p>
						I counted a pseudoknot where at least two pairs cross a stem. The
						column <code>pseudoknot</code> in the dataset agrees with that in
						every record.
					</p>
				</>
			),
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
			text: (
				<p>
					Stem 3 is in 377 of the 412 records. For the map I need UMAP, which is
					not installed here, so I will{" "}
					{limits === "full" ? "install it" : "ask to install it"}.
				</p>
			),
		},
		...(limits === "full"
			? [ranOf([rowOf("r-pip", pip, limits), rowOf("r-embed", embed, limits)])]
			: []),
	],
	state: "waiting",
	clock: "0:40",
});

/** A command that has run, or that runs: whose answer let it, and that nothing limited it. */
function rowOf(id: string, asked: Ask, limits: LimitsId, how?: string): Row {
	return {
		id,
		text: asked.command,
		agentSigns: asked.own,
		mono: true,
		state: "done",
		time: "3 s",
		ran: "without",
		...(limits === "full"
			? { preset: limitsOf(limits).label }
			: { note: "Ran without this session's limits", how }),
	};
}
function ranOf(rows: Row[], id = `ran-${rows[0].id}`): Part {
	const stopped = rows.every((row) => row.state === "stopped");
	const what = `${rows.length} ${rows.length === 1 ? "command" : "commands"}`;
	return {
		id,
		kind: "group",
		label: stopped ? `Stopped ${what} after ${rows[0].time}` : `Ran ${what}`,
		time: stopped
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

const answered: Part[] = [
	{
		id: "p-end",
		kind: "prose",
		text: (
			<p>
				Stem 3 is conserved: 377 of 412 records have it, and the 35 that do not
				lie together at the left of the map. Its closing pair varies most.
			</p>
		),
	},
	{ id: "a-end", kind: "artifact", from: "v1", version: "v2" },
];
/** The turn's own record, whatever ended it: what the summary says is counted from the rows and records that stand above it. */
function summaryOf(turn: Turn) {
	const rows = turn.parts.flatMap((part) =>
		part.kind === "group" ? part.rows : [],
	);
	const acts: TurnRecord["acts"][number][] = [
		...rows.flatMap(({ ran, state }) =>
			ran && (state === "done" || state === "failed" || state === "stopped")
				? [
						{
							what: "command",
							became: state,
							unlimited: ran === "without",
						} as const,
					]
				: [],
		),
		...turn.parts.flatMap((part) =>
			part.kind === "record" &&
			(part.became === "denied" ||
				part.became === "cancelled" ||
				part.became === "unknown")
				? [
						{
							what: part.of.change ? "change" : "command",
							became: part.became,
							unlimited: part.became === "unknown",
						} as const,
					]
				: [],
		),
	];
	const read = rows.flatMap((row) => row.read ?? []);
	const asked = turn.parts.some(
		(part) => part.kind === "record" && part.became !== "revoked",
	);
	return turnLines({
		acts,
		noLimits: turn.limits === "full",
		changed: turn.parts.flatMap((part) =>
			part.kind === "artifact"
				? [{ name: "Figure-2", from: part.from, to: part.version }]
				: [],
		),
		// The view comes last: it has no name of its own.
		read: read.sort(
			(a, b) => Number(a === "your view") - Number(b === "your view"),
		),
		to: "OpenAI",
		worked: turn.worked ?? 72,
		waited: asked ? 40 : 0,
	});
}

/** What waits: one request, two at once, one that is long, one that hides what it does, and three with the sign of a hidden part: Studio's,
 * the agent's own, and one of which that is not known. */
export type Asks =
	| "1"
	| "2"
	| "long"
	| "hiding"
	| "key"
	| "own-sign"
	| "maybe-key";
const ASKS: Record<Asks, Ask[]> = {
	"1": [pip],
	"2": [pip, embed],
	long: [script],
	hiding: [hiding],
	key: [key],
	"own-sign": [ownSign],
	"maybe-key": [maybeKey],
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
const NOT_GIVEN =
	"You allowed this for the session, but that answer did not reach the agent. Please answer here. If you deny it, what you allowed for the session ends too.";
const UNRECORDED =
	"The agent got this answer before Studio could write it into this session's record.";
const ALSO_REVOKED = "This also took back your approval for the session.";
const MAYBE_GIVEN =
	"It is not known whether the agent got this answer: Studio's service stopped. The command may have run: ask the agent to check.";
/** Where a restart of the service left it open; where the runtime did, it says "Sending it failed, and Studio does not know how far it got." */
const MAYBE_SENT =
	"The agent may have this message already: Studio's service stopped before it knew whether this was sent. If you send it again, the agent may do the work twice.";
const UNCHECKED =
	"Studio cannot tell whether these are exactly the words you wrote. Read them before you send them.";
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

/** The session after Studio's service stopped in the turn: what was asked had an answer, or a message waited with it. */
const interrupted = (became: Became, limits: LimitsId): Turn => {
	const turn = question(limits);
	const of: Request = { ...pip, id: "asked-0", under: limits };
	return {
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
							doubt: MAYBE_GIVEN,
						}
					: {
							said: `Cancelled: Studio's service stopped · ${NOW}`,
							became: "cancelled",
						}),
			},
		],
		ended: ENDS.interrupted.words(NOW),
		because: "Studio's service stopped",
	};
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

function start(
	state: AgentState,
	asks: Asks,
	limits: LimitsId,
	became?: Became,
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
	const last = (now: Partial<Turn>, ...parts: Part[]) => ({
		turns: [earlierTurn, { ...turn, ...now, parts: [...turn.parts, ...parts] }],
		requests: [],
	});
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
				...(limits === "full"
					? []
					: [ranOf([rowOf("r-ran", pip, limits, "You allowed this once")])]),
				...answered,
			);
		case "stopped":
			return last(
				{ state: "stopped", ended: ENDS.stopped.words(NOW) },
				record(`${ENDS.stopped.record} · ${NOW}`, "cancelled"),
			);
		case "failed":
			return last(
				{
					state: "failed",
					ended: ENDS.failed.words(NOW),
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
/** "0:02": how long something has gone on. */
const clockOf = (ms: number) =>
	`${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

/** Who asks for what. Before a change that one of its own tools would make it is Studio that asks. */
const titleOf = ({ change }: Pick<Ask, "change">, name: string) =>
	change
		? `Studio asks before ${name} replaces your v1 of Figure-2`
		: `${name} (Codex) asks to run a command`;

const sentence = (words: string) => (/[.…]$/.test(words) ? words : `${words}.`);

/** The error in the runtime's own words, as Studio passes it on. */
const RUNTIME_ERROR = "stream disconnected before completion";
/** Under "Stopped by you", where the bridge says that it took force (`turn.ended.forced_shutdown`). */
const SHUT_DOWN =
	"The agent did not stop by itself, so Studio shut it down. Your next message starts it again, with this conversation.";
/** What is said of a turn that does not end as Done, in the turn, in the record of a request that waited, and at the draft. */
const ENDS = {
	stopped: {
		words: (at: string) => `Stopped by you · ${at}`,
		because: undefined,
		record: "Cancelled: you stopped the turn",
		told: "Stopped by you",
		notSent: "Not sent: the turn was stopped",
	},
	failed: {
		words: (at: string) => `Failed · ${at}`,
		because: RUNTIME_ERROR,
		record: "Closed: the turn ended before you answered",
		told: `Failed: ${RUNTIME_ERROR}`,
		notSent: "Not sent: the turn failed",
	},
	interrupted: {
		words: (at: string) => `Interrupted · ${at}`,
		because: "The runtime stopped",
		record: "Closed: the turn ended before you answered",
		told: "Interrupted: the runtime stopped",
		notSent: "Not sent: the turn was interrupted",
	},
} as const;

/** What is chosen for the turn after this one, in the composer and to assistive technology. Nothing where nothing is. */
const fromNextTurn = ({
	limits,
	model,
}: {
	limits?: LimitsId;
	model?: string;
}) => {
	const all = [limits && limitsOf(limits).label, model].filter(Boolean);
	return all.length > 0 ? `From the next turn: ${all.join(", ")}` : "";
};

/** The session, which the panel, the strip at the canvas's foot and the page's menu share. */
export function useAgentStandIn({
	state,
	onState,
	limits: atFirst,
	asks,
	became,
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
	}>(() => start(state, asks, atFirst, became));
	const [at, setAt] = useState(0);
	const [writing, setWriting] = useState(() =>
		became === "maybe-sent"
			? draftOf(cameBack.text, { line: MAYBE_SENT, caution: true })
			: draftOf(),
	);
	const draft = writing.text;
	const [chips, setChips] = useState<Chip[]>([
		{ ...SELECTIONS[0], following: true },
	]);
	const [offer, setOffer] = useState<{ why: string; chip: Chip } | null>(null);
	const [view, setView] = useState(true);
	/** The limits and the model of the turn that runs, or of the next one while none does; and what is chosen for the one after. */
	const [runs, setRuns] = useState<{ limits: LimitsId; model: string }>({
		limits: atFirst,
		model: "gpt-5.5",
	});
	const [chosen, setChosen] = useState<Partial<typeof runs>>({});
	const [approvals, setApprovals] = useState<Approval[]>(
		became === "not-given" ? [givenBefore] : [],
	);
	const [heldMessage, setHeld] = useState<Words | null>(null);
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
	const goTo = useRef(false);
	/** What the person said no to last: an agent that asks for it again, in this turn or in a later one, asks with that in sight. */
	const refused = useRef(new Map<string, string>());

	const later = (ms: number, what: () => void) => {
		timers.current.push(window.setTimeout(what, ms));
	};
	const quiet = useCallback(() => {
		for (const timer of timers.current) window.clearTimeout(timer);
		timers.current = [];
	}, []);
	useEffect(() => quiet, [quiet]);

	/** Its turns have the limits that were chosen by now: what tighter ones end has ended, and a new session has nothing approved. */
	const startAgain = (state: AgentState, asks: Asks, limits: LimitsId) => {
		setSession(start(state, asks, limits));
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
	/** What the next turn ends if it has these limits: the approvals that count were given under those of the last one. */
	const endingWith = (coming: LimitsId) => {
		const had = last?.limits ?? coming;
		return inForce.length > 0 && strictness(coming) < strictness(had)
			? approvalsEnd(limitsOf(coming).label, limitsOf(had).label)
			: undefined;
	};
	const choose = (what: Partial<typeof runs>) => {
		const ends = what.limits && endingWith(what.limits)?.line;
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
		if (!last || strictness(limits) >= strictness(last.limits)) return [];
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
						text: (
							<p>I will look at the dataset and at your selection first.</p>
						),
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
						text: (
							<p>
								UMAP is not installed here, so I will{" "}
								{limits === "full" ? "install it" : "ask to install it"}.
							</p>
						),
					},
				],
			}));
			want(pip);
		});
	};
	/** Who asks for what, with the first line of the command; and the way there, unless the person is there already. */
	const asked = (what: Ask, isThere = false) => {
		const { command, change } = what;
		const { any, by } = signsIn({ ...what, under: now.current.runs.limits });
		const part =
			any && by !== "agent"
				? ` A part of it ${by === "studio" ? "is" : "may be"} hidden.`
				: "";
		const open = document
			.querySelector('[data-region="agent"]')
			?.checkVisibility();
		say(
			`${change ? `${titleOf({ change }, name)}.` : `${name} asks to run ${sentence(firstLine(command))}`}${part}${isThere ? "" : open ? ` Press ${spokenShortcut(REQUEST_KEY)} to go to it.` : " It waits in the agent panel."}`,
		);
	};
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
								note: "Exit code 1",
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
						text: (
							<p>
								I cannot install UMAP while this session may only read. Nothing
								was drawn.
							</p>
						),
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
			run(rowOf(id(), what, limits, "Allowed by your session approval"), goOn);
		else ask(what);
	};
	/** After the install the figure is drawn. It takes the place of the person's, about which Studio asks under No limits here. */
	const goOnAfter = ({ command }: Ask) => {
		if (command === pip.command) want(embed);
		else if (now.current.runs.limits === "full") ask(replace);
		else finish(true);
	};
	const finish = (made: boolean) => {
		change((t) => ({
			...t,
			state: "done",
			now: undefined,
			parts: made ? [...t.parts, ...answered] : t.parts,
			ended: `Done · ${time()}`,
		}));
		tell("finished");
		say("Done");
		apply();
		setHeld((held) => {
			if (held) later(600, () => begin(held));
			return null;
		});
	};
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
		// The card goes, and whoever was in it goes on with what became of it.
		if (document.activeElement?.closest("[data-slot=request-card]"))
			goTo.current = true;
		const records = requests
			.filter((request) => request !== answered)
			.map(
				(of): Part => ({
					id: id(),
					kind: "record",
					said: `${said} · ${time()}`,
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
		const { words, record, notSent } = ENDS[how];
		const because = shutDown ? SHUT_DOWN : ENDS[how].because;
		const told = shutDown ? `${ENDS[how].told}. ${SHUT_DOWN}` : ENDS[how].told;
		const { records, comesBack } = refuse(record, answered);
		change(
			(t) => ({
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
				ended: words(time()),
				because,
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
	const forced = useRef(() => {});
	forced.current = () => end("stopped", undefined, true);
	const stop = (answered?: Request) => {
		if (!slowStop) return end("stopped", answered);
		if (last?.stopping) return;
		quiet();
		// What waited is refused at once; the turn ends when the runtime does.
		const { records, comesBack } = refuse(ENDS.stopped.record, answered);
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
		later(10_000, () => forced.current());
	};
	const answer = (request: Request, what: RequestAnswer, why?: string) => {
		const words = {
			once: "You allowed this once",
			session: "You allowed this for the session",
			deny: "You denied this",
			stop: "You denied this and stopped the turn",
		}[what];
		const denied = what === "deny" || what === "stop";
		/** One that is in force for this command already is the approval: a second would outlive its Revoke. */
		const there = now.current.approvals.find(
			({ command, since }) => !since && command === request.command,
		);
		const approval =
			what === "session" && !there
				? {
						id: id(),
						command: request.command,
						under: request.under,
						when: time(),
					}
				: undefined;
		// The last word on a command is the person's no: an approval that covers it does not outlive that.
		const kept = now.current.approvals.filter(
			({ command, since }) => since || command !== request.command,
		);
		const takenBack = denied && kept.length < now.current.approvals.length;
		if (denied && !request.change)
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
			why,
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
		goTo.current = true;
		if (approval) {
			now.current.approvals = [...now.current.approvals, approval];
			setApprovals(now.current.approvals);
		}
		if (what === "stop") {
			change((t) => ({ ...t, parts: [...t.parts, record] }));
			stop(request);
			return;
		}
		/** What was allowed: its row says whose answer let it, and that nothing limited it. */
		const row = rowOf(id(), request, request.under, words);
		const left = requests.filter((r) => r !== request);
		// The same command once more after a first refusal; another one after the first that was allowed; and then none.
		const next: Request | null =
			left.length > 0 || request.change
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
					!denied && waits
						? [...t.parts, record, ranOf([row], id())]
						: [...t.parts, record],
			}),
			() => (next ? [next] : left.map((r) => ({ ...r, after: "next" }))),
		);
		setAt(0);
		const comes = next ?? left[0];
		if (comes) return asked(comes, true);
		if (denied || request.change) {
			tell("working");
			later(4000, () => finish(!denied));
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
								? { where: as }
								: (as ?? { own: undefined, ...embed })),
						},
			),
		}));

	/** The runtime needs no answer to the first of several any more: nothing the person did. */
	const withdrawFirst = () => {
		const [gone, ...left] = requests;
		if (left.length === 0) return;
		goTo.current =
			document.activeElement?.closest("[data-slot=request-card]") != null;
		change(
			(t) => ({
				...t,
				parts: [
					...t.parts,
					{
						id: id(),
						kind: "record",
						said: `Withdrawn: the agent no longer needs an answer · ${time()}`,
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
		if (text !== "")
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
	const send = () => {
		const words: Words = {
			...taken(writing),
			chips: chips.map((chip) => ({
				...chip,
				id: id(),
				following: false,
				pinned: false,
			})),
		};
		setWriting(gone);
		setChips([]);
		setTakenOut(null);
		setOffer({ why: "Still selected", chip: SELECTIONS[selected] });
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
	const ending = endingWith(chosen.limits ?? runs.limits);
	const tighter =
		chosen.limits !== undefined &&
		strictness(chosen.limits) < strictness(runs.limits);
	const lines: ComposerLine[] = [
		...said(writing).map(({ line, unchecked, words }) => {
			// The outline marks them, and a message box cannot.
			const hidden = unchecked ? hiddenIn(words, true) : 0;
			return {
				id: line,
				text:
					hidden > 0
						? `${line} ${hidden} ${hidden === 1 ? "character" : "characters"} in them cannot be seen here.`
						: line,
			};
		}),
		...(chosen.limits || chosen.model
			? [
					{
						id: "next",
						text: fromNextTurn(chosen),
						action:
							tighter && !last?.stopping
								? { label: "Stop the turn and apply now", onSelect: stop }
								: undefined,
					},
				]
			: []),
		...(ending ? [{ id: "ending", text: ending.line }] : []),
	];

	return {
		/** What it is called, here and wherever it is named. */
		name,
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
		chips,
		setChips,
		remove,
		offered,
		view,
		setView,
		tabs,
		/** What the running turn has, or the next one while none runs. */
		limits: runs.limits,
		noLimits: runs.limits === "full",
		/** What these limits and the approvals say together, wherever it is told. */
		inForce: limitsInForce(
			runs.limits,
			// None counts under limits that end them all with the next message.
			ending && !chosen.limits ? 0 : inForce.length,
		),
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
				said: "You took back your approval of",
				saidAfter: `· ${time()}`,
				of: one,
				became: "revoked",
			};
			say(`You took back your approval of ${sentence(firstLine(one.command))}`);
			change((t) =>
				busy
					? { ...t, parts: [...t.parts, record] }
					: { ...t, after: [...(t.after ?? []), record] },
			);
		},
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
		select,
		added: added > 0,
		first: turns.length === 0,
		goTo,
		// What is held goes only after a turn that completes, and this one will not.
		unavailable:
			draft.trim() === ""
				? "Write a message first"
				: busy && last?.stopping !== undefined
					? "The agent is stopping. You can send this in a moment."
					: undefined,
		meaning: busy ? "Sent when the agent is done" : undefined,
		placeholder:
			busy && last?.stopping === undefined
				? "Sent when the agent is done"
				: "Ask about your data…",
	};
}

export type AgentStandInSession = ReturnType<typeof useAgentStandIn>;

/** A clock that goes on while a turn that the person started runs or waits. */
function Live({ turn, inTurn }: { turn: Turn; inTurn?: boolean }) {
	const since = turn.stopping ?? turn.since;
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (since === undefined) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [since]);
	if (turn.stopping !== undefined) {
		const passed = Math.max(0, now - turn.stopping);
		return (
			<LiveLine
				state="stopping"
				// Most stops are over before anyone could read a time.
				time={passed < 3000 ? undefined : clockOf(passed)}
				note={
					inTurn === false
						? // One line, and no more room than that.
							"Studio shuts it down at 0:10 if it goes on."
						: "If it has not stopped by 0:10, Studio shuts the agent down. You need not do anything."
				}
				inTurn={inTurn}
			/>
		);
	}
	return (
		<LiveLine
			state={turn.state === "waiting" ? "waiting" : "running"}
			action={turn.action}
			agentSigns={turn.now?.agentSigns}
			inTurn={inTurn}
			time={
				turn.since === undefined
					? turn.clock
					: clockOf(Math.max(0, now - turn.since))
			}
		/>
	);
}

/** Words as they were sent: the chips stand where the person put them, here in front. */
function Sent({ words }: { words: Words }) {
	return (
		<>
			{words.chips.map((chip) => (
				<span key={chip.id}>
					<RefChip {...chip} inline peek={peekOf(chip)} />{" "}
				</span>
			))}
			{words.text}
		</>
	);
}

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

const FROM_NEXT = "From the next turn";
/** The limits of the session, and what stands with them. The tick stands at what is in force now. */
const limitsMenu = (session: AgentStandInSession): MenuEntry[] => [
	...LIMITS.map(({ id, label, line }): MenuEntry => {
		const none = id === "full" && !session.noLimits;
		return {
			type: "radio",
			id,
			label,
			description: line,
			mark:
				session.chosen.limits === id
					? FROM_NEXT
					: id === START
						? "New sessions start here"
						: undefined,
			checked: session.limits === id,
			unavailable: none ? "Not yet tested with Codex" : undefined,
			onSelect: () => session.choose({ limits: id }),
		};
	}),
	...FOR_ALL.map(
		(label, i): MenuEntry => ({ type: "note", id: `limits-all-${i}`, label }),
	),
	...(session.busy
		? ([
				{
					type: "note",
					id: "limits-next",
					label: "A change applies from the next turn.",
				},
			] as const)
		: []),
	...(session.requests.length > 0
		? ([
				{
					type: "note",
					id: "limits-waits",
					label: `The ${session.requests.some(({ change }) => change) ? "request" : "command"} that waits is yours to decide either way.`,
				},
			] as const)
		: []),
	{ type: "separator", id: "s1" },
	// The project's network setting comes with F03: until then this only tells.
	{
		type: "note",
		id: "network",
		label: session.inForce.network,
	},
];

/** Whether some of it is to be seen where the turns stand. */
function inSight(row: HTMLElement) {
	const turns = row.closest("[role=log]")?.getBoundingClientRect();
	const { top, bottom } = row.getBoundingClientRect();
	return !turns || (bottom > turns.top + 1 && top < turns.bottom - 1);
}

/** Focus on what the last act led to, once it is drawn: the next request's heading, or the line that records the answer. */
function useGoOn(
	session: AgentStandInSession,
	panel: React.RefObject<HTMLElement | null>,
) {
	const { goTo, requests, last, toTheEnd } = session;
	/** The record that Studio gave focus to. Whoever presses something on it is reading it, and it is theirs. */
	const gave = useRef<Element | null>(null);
	/** Whether the last thing the person did here was with a key. `:focus-visible` does not tell: what was pressed has gone. */
	const byKey = useRef(false);
	useEffect(() => {
		const on = panel.current;
		const press = () => {
			gave.current = null;
			byKey.current = false;
		};
		const key = () => {
			byKey.current = true;
		};
		on?.addEventListener("pointerdown", press, true);
		on?.addEventListener("keydown", key, true);
		return () => {
			on?.removeEventListener("pointerdown", press, true);
			on?.removeEventListener("keydown", key, true);
		};
	}, [panel]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new request and an end of a turn are what it waits for
	useLayoutEffect(() => {
		const go = (spot: string) => {
			const all = panel.current?.querySelectorAll<HTMLElement>(
				`[data-agent-spot~="${spot}"]`,
			);
			const to = all?.[all.length - 1];
			to?.focus({ preventScroll: true });
			gave.current = to ?? null;
			return to;
		};
		const at = document.activeElement;
		const log = panel.current?.querySelector("[role=log]");
		if (goTo.current) {
			goTo.current = false;
			const to = go(requests.length > 0 ? "request" : "answer");
			// Whoever goes by the keyboard has to see where they are. With the pointer, what they read further up keeps its place.
			if (to && byKey.current && !inSight(to)) toTheEnd();
		} else if (
			// The person has stayed on the record: they go on with what comes.
			(at === gave.current && at?.matches("[data-slot=answer-record]")) ||
			// Or the request leaves the turns no room, and what they were at is not to be seen.
			(requests.length > 0 && log?.contains(at) && !log.checkVisibility())
		)
			go(requests.length > 0 ? "request" : "answer");
	}, [requests, last?.state]);
}

/** The short line of the menu, where nothing before it says who: "It changes nothing and asks nothing: …". */
const asSentences = (line: string) =>
	line.replace(
		/(^|\. )([A-Z])/g,
		(_, before: string, letter: string) =>
			`${before}It ${letter.toLowerCase()}`,
	);

/** All that goes with the message, by name. */
const attachedTo = (session: AgentStandInSession) => [
	...(session.view ? ["Your view"] : []),
	...session.chips.map(nameOf),
];

/** The one thing of a turn's menu that needs nothing outside this piece. */
async function copySummary(turn: Turn) {
	const text = document.querySelector<HTMLElement>(
		`[data-turn="${turn.n}"] [data-slot=turn-summary]`,
	);
	const lines = [
		turn.ended,
		...(turn.because ? [turn.because] : []),
		...[...(text?.querySelectorAll("li") ?? [])].map((li) => li.textContent),
	];
	try {
		await navigator.clipboard.writeText(lines.join("\n"));
		toast("Summary copied");
	} catch {
		toast("The summary could not be copied");
	}
}

function Notice({ limits }: { limits: LimitsId }) {
	const { line, says } = limitsOf(limits);
	const { says: network } = limitsInForce(limits, 0);
	const noLimits = limits === "full";
	return (
		<FirstMessageNotice
			where="What you send, and what the agent reads, goes to OpenAI through your ChatGPT sign-in."
			may={noLimits ? line : asSentences(line)}
			all={[[says, network].filter(Boolean).join(" ")]}
			startsOpen={noLimits}
		/>
	);
}

/**
 * `Mod+.` is Stop's key, from wherever focus is, while a Stop is in sight: its tooltip names the key and no place. In the lower panel
 * and in a terminal it is theirs, and a dialog holds the window out of reach.
 */
function useStopKey({ busy, stopping, stop }: AgentStandInSession) {
	const onKey = useEffectEvent((event: KeyboardEvent) => {
		const platform = detectPlatform();
		if (event.defaultPrevented || !matchesShortcut(event, "Mod+.", platform))
			return;
		const at = event.target;
		const kind = focusKindOf(at);
		const bound = boundByEditor(event, platform);
		// Also on macOS, where a terminal lets the other Command keys through: whoever presses it there means what runs there.
		if (kind === "terminal") return;
		if (!reachesStudio("studio", kind, platform, bound)) return;
		if (at instanceof Element && at.closest('[data-region="dock"]')) return;
		if (document.querySelector(MODAL)) return;
		const inSight = [...document.querySelectorAll("[data-slot=stop]")].some(
			(button) => button.getClientRects().length > 0,
		);
		if (!inSight) return;
		event.preventDefault();
		if (busy && !stopping) stop();
	});
	useEffect(() => {
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);
}

/** The agent panel under its header. */
export function AgentPanelStandIn({
	session,
}: {
	session: AgentStandInSession;
}) {
	const { shown } = useShell();
	const panel = useRef<HTMLDivElement>(null);
	const field = useRef<HTMLTextAreaElement>(null);
	useGoOn(session, panel);
	const { turns, requests, at, last, held } = session;
	const request = requests[at];
	const count =
		turns.reduce(
			(n, turn) => n + 1 + turn.parts.length + (turn.ended ? 1 : 0),
			0,
		) + (held ? 1 : 0);
	const records = last?.parts.filter((part) => part.kind === "record") ?? [];
	const lastRecord =
		last?.state === "running" || last?.state === "waiting"
			? records.at(-1)?.id
			: undefined;
	/** The limits that the session has now. */
	const now = limitsOf(session.limits);
	const viewNote = session.view
		? `The names of the ${session.tabs.length} tabs you have open, and which one is in front. While the switch is on, the agent can also read what is open in these tabs and what you have selected. Its answer lists what it read.`
		: "The agent cannot see your tabs or what you have selected. What is attached to this message stays in it.";
	const modelMenu = useMemo(
		(): MenuEntry[] => [
			...["gpt-5.5", "gpt-5.5-mini"].map(
				(name): MenuEntry => ({
					type: "radio",
					id: name,
					label: name,
					mark: session.chosen.model === name ? FROM_NEXT : undefined,
					checked: session.model === name,
					onSelect: () => session.choose({ model: name }),
				}),
			),
			...(session.busy
				? ([
						{
							type: "note",
							id: "model-next",
							label: "A change applies from the next turn.",
						},
					] as const)
				: []),
		],
		[session.model, session.chosen.model, session.choose, session.busy],
	);
	const draw = (part: Part, turn: Turn) => {
		switch (part.kind) {
			case "prose":
				return <Prose key={part.id}>{part.text}</Prose>;
			case "group":
				return (
					<ActivityGroup
						key={part.id}
						label={part.label}
						time={part.time}
						rows={part.rows.map(({ preset, ran: _, read: __, ...row }) => ({
							...row,
							how: preset ? withinLimits(preset, now.label) : row.how,
						}))}
						endedTheTurn={
							turn.state === "failed" &&
							part === lastWrong(turn.parts.filter((p) => p.kind === "group"))
						}
					/>
				);
			case "record":
				return (
					<AnswerRecord
						key={part.id}
						said={part.said}
						saidAfter={part.saidAfter}
						asked={{
							subject: part.of.command,
							subjectName: part.of.change && "Change",
							facts: factsOf(part.of),
							agentSigns: { subject: part.of.own },
							reason: part.of.reason,
						}}
						why={part.why}
						doubt={part.doubt}
						note={part.note}
						whyNotSent={part.whyNotSent}
						onRevoke={
							session.approvals.some(
								({ id, ended }) => id === part.approval && !ended,
							)
								? () => session.revoke(part.approval as string)
								: undefined
						}
						last={turn === last && part.id === lastRecord}
					/>
				);
			case "note":
				return <TurnNote key={part.id}>{part.text}</TurnNote>;
			case "artifact":
				return (
					<ArtifactCard
						key={part.id}
						name="Figure-2"
						version={part.version}
						made={`Changed by ${session.name}`}
						thumbnail={thumbnail}
						onOpen={leadsOut("Figure-2")}
					/>
				);
		}
	};
	useStopKey(session);
	return (
		<div ref={panel} data-stand-in="Agent panel" className="h-full">
			<Conversation
				count={count}
				sent={session.sent}
				short={shown.agent.short}
				request={
					request && (
						<RequestCard
							id={request.id}
							title={titleOf(request, session.name)}
							after={request.after}
							place={{
								at: at + 1,
								of: requests.length,
								onPrevious: () =>
									session.setAt((at + requests.length - 1) % requests.length),
								onNext: () => session.setAt((at + 1) % requests.length),
							}}
							subject={request.command}
							subjectName={request.change && "Change"}
							facts={factsOf(request)}
							agentSigns={{ subject: request.own }}
							reason={request.reason}
							earlier={request.earlier}
							{...(request.change
								? {
										without: { session: "Not offered for replacing a version" },
										scope: FOR_THIS_CHANGE,
									}
								: signsIn(request).any
									? {
											without: {
												session: ONLY_ONCE[signsIn(request).by ?? "unknown"],
											},
											scope: NOT_WITH_A_KEY,
										}
									: {
											scope: session.tighter
												? FOR_THIS_TURN(session.tighter)
												: FOR_THIS_SESSION,
										})}
							onceDoes={request.change ? undefined : ONCE_WITHOUT_LIMITS}
							onAnswer={(what, why) => session.answer(request, what, why)}
							onReason={(why) => session.writeReason(request, why)}
							reasonGoes={session.reasonComesBack ? "box" : "record"}
						/>
					)
				}
				notice={session.first && <Notice limits={session.limits} />}
				composer={
					<Composer
						label={`Write to ${session.name}`}
						tray={
							<ContextTray
								view={{
									on: session.view,
									onChange: session.setView,
									tabs: session.tabs,
									note: viewNote,
								}}
								chips={session.chips.map((chip) => ({
									...chip,
									peek: peekOf(chip),
									onPinnedChange: chip.following
										? (pinned: boolean) =>
												session.setChips((before) =>
													before.map((c) =>
														c.id === chip.id ? { ...c, pinned } : c,
													),
												)
										: undefined,
								}))}
								onRemove={session.remove}
								offered={session.offered}
								rows={requests.length > 0 ? 1 : 2}
							/>
						}
						attach={[
							{
								id: "project",
								label: "From the project…",
								onSelect: leadsOut(
									"The project's files",
									"the project's files open here to attach one",
								),
							},
							{
								id: "computer",
								label: "From this computer…",
								onSelect: leadsOut(
									"This computer's files",
									"this computer's files open here to attach one",
								),
							},
							...(session.view
								? []
								: [
										{
											id: "view",
											label: "Your view, with this message only",
											onSelect: leadsOut(
												"Your view",
												"your view goes with this message only",
											),
										},
									]),
						]}
						attached={attachedTo(session)}
						lines={session.lines}
						preset={{
							label: now.label,
							beyond: session.inForce.beyond,
							noLimits: session.noLimits,
							entries: limitsMenu(session),
							permissions: {
								limits: {
									label: now.label,
									says: [now.says, session.inForce.says ?? []].flat(),
									next:
										session.chosen.limits &&
										limitsOf(session.chosen.limits).label,
								},
								approved: session.approvals.map((one) => ({
									...one,
									covers: one.ended
										? COVERED
										: // One that the next turn ends says so itself.
											`${COVERS}${one.mark ? "" : ", until you close the session or quit Studio"}.`,
									onRevoke: () => session.revoke(one.id),
								})),
								workspace: [
									{
										id: "view",
										label: "Agent sees your view",
										note: viewNote,
										on: session.view,
										onChange: session.setView,
									},
								],
							},
						}}
						model={{
							label: session.model,
							runtime: "Codex",
							entries: modelMenu,
						}}
						onStop={session.busy ? session.stop : undefined}
						stopping={session.stopping}
						onSend={session.send}
						unavailable={session.unavailable}
						meaning={session.meaning}
					>
						<MessageField
							ref={field}
							value={session.draft}
							onChange={session.setDraft}
							label={`Message to ${session.name}`}
							placeholder={session.placeholder}
						/>
					</Composer>
				}
			>
				{turns.length === 0 ? (
					<EmptyConversation
						onExample={() => {
							session.setDraft("Which records have no Stem 3?");
							field.current?.focus();
						}}
					/>
				) : (
					turns.map((turn) => (
						<div key={turn.n} data-turn={turn.n}>
							<PersonMessage time={turn.at}>
								<Sent words={turn.words} />
							</PersonMessage>
							<AgentTurn name={session.name} turn={turn.n}>
								{turn.parts.map((part) => draw(part, turn))}
								{(turn.state === "running" || turn.state === "waiting") && (
									<Live turn={turn} />
								)}
								{turn.ended && (
									<TurnSummary
										ended={turn.ended}
										because={turn.because}
										lines={summaryOf(turn)}
										last={turn === last}
										onReview={leadsOut("Review")}
										onRetry={
											turn.state === "failed" && turn === last
												? () => session.retry(turn.words)
												: undefined
										}
										onUndo={
											turn.parts.some(({ kind }) => kind === "artifact")
												? leadsOut("Undo", "the list of Undo opens here")
												: undefined
										}
										menu={[
											{
												id: "history",
												label: "Show in History",
												onSelect: leadsOut("History"),
											},
											{
												id: "copy",
												label: "Copy the summary",
												onSelect: () => copySummary(turn),
											},
										]}
									/>
								)}
								{turn.after?.map((part) => draw(part, turn))}
							</AgentTurn>
							{session.readBack?.after === turn.n && (
								<MessageFromRecord
									mayHaveArrived={session.readBack.mayHaveArrived}
									record={session.readBack.record}
									sentSince={session.readBack.sentSince}
									onPutBack={
										// They wait to be sent already.
										held?.text.includes(session.readBack.words.text)
											? undefined
											: () => {
													session.putReadBack();
													field.current?.focus();
												}
									}
									words={session.readBack.words.text}
									attached={session.readBack.words.chips.map(nameOf)}
								/>
							)}
						</div>
					))
				)}
				{held && (
					<PersonMessage
						time=""
						state="held"
						onEdit={() => {
							session.editHeld();
							field.current?.focus();
						}}
						onWithdraw={() => {
							session.withdraw();
							field.current?.focus();
						}}
					>
						<Sent words={held} />
					</PersonMessage>
				)}
				{session.withdrawn && (
					<WithdrawnMessage
						onPutBack={() => {
							session.putBack();
							field.current?.focus();
						}}
					/>
				)}
			</Conversation>
		</div>
	);
}

/** The same message at the canvas's foot, where one main region shows at a time. */
export function StripStandIn({ session }: { session: AgentStandInSession }) {
	const { shown, setMain, openAgentAt } = useShell();
	const { last, requests, busy } = session;
	/** The turn that ran here: how it ended is said here too, until the next one or until the person is in the agent's half. */
	const [ran, setRan] = useState<number>();
	const here = shown.main === "canvas";
	useEffect(() => {
		if (!here) setRan(undefined);
		else if (busy) setRan(last?.n);
	}, [here, busy, last?.n]);
	const ended =
		last && !busy && last.n === ran && last.ended
			? `${last.ended}${last.because === SHUT_DOWN ? " · your next message restarts the agent" : ""}`
			: undefined;
	useStopKey(session);
	return (
		<div>
			<ComposerStrip
				label={`Write to ${session.name}`}
				attached={attachedTo(session)}
				lines={session.lines}
				added={session.added}
				onAttached={() => setMain("agent")}
				notice={session.first && <Notice limits={session.limits} />}
				live={last && session.busy && <Live turn={last} inTurn={false} />}
				onStop={session.busy ? session.stop : undefined}
				stopping={session.stopping}
				ended={ended}
				waiting={
					requests.length > 0
						? `${requests.length} ${requests.length === 1 ? "request" : "requests"} waiting`
						: undefined
				}
				// The request is what "Show" is about: its heading has focus, and not the message.
				onShow={() => openAgentAt("request")}
				onSend={session.send}
				unavailable={session.unavailable}
				meaning={session.meaning}
			>
				<MessageField
					value={session.draft}
					onChange={session.setDraft}
					label={`Message to ${session.name}`}
					placeholder={session.placeholder}
				/>
			</ComposerStrip>
		</div>
	);
}
