// A stand-in session for the development page at /?shell: what the agent panel's components look like with something in them,
// and enough of a session to use them by hand. It starts in one of five states and stands still there. After that it does what
// the person does: a message starts a turn, the turn asks, an answer lets it go on, Stop stops it. Nothing here runs anything,
// and none of it is in the production build; B04 puts a runtime in its place.
import {
	type ReactNode,
	useCallback,
	useEffect,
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
	Composer,
	type ComposerLine,
	ComposerStrip,
	ContextTray,
	Conversation,
	EmptyConversation,
	FirstMessageNotice,
	firstLine,
	LiveLine,
	lastWrong,
	type MenuEntry,
	MessageField,
	type Offer,
	PersonMessage,
	Prose,
	RefChip,
	type RefChipProps,
	type RequestAnswer,
	RequestCard,
	TurnSummary,
	turnTime,
	WithdrawnMessage,
	withinLimits,
} from "@/design-system/components";
import { useShell } from "../context";
import type { AgentStatus } from "../TitleRow";

export type AgentState = AgentStatus | "idle";

const SESSION = "Agent 1";
const WITHOUT_LIMITS =
	"to run without this session's limits: it can change any file and use the network";

const FOR_THIS_SESSION =
	"“For this session”: exactly this command, each time without this session's limits, until the session ends or you revoke it.";
const FOLDER = "/data/riboswitch-study";

/**
 * What a session may do without asking, from the strictest to none: the label, the short line of the menu, and the string that says
 * all of it for Codex, word for word (workspace interaction, section 4).
 */
export type LimitsId = "read-only" | "ask" | "project" | "full";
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
		line: "Nothing is confined and nothing asks: the agent can do whatever your account can.",
		says: "Nothing is confined and nothing asks: the agent can do whatever your account can.",
	},
];
const limitsOf = (id: LimitsId) =>
	LIMITS.find((one) => one.id === id) as (typeof LIMITS)[number];
const strictness = (id: LimitsId) => LIMITS.findIndex((one) => one.id === id);
/** What the first three have in common, for Codex and with the project's network off. It stands under the list. */
const IN_COMMON =
	"In the first three, its commands can read files outside the project and cannot use the network. A command that needs more asks first, or is refused under Read only. Your own Codex settings can let it do more without asking.";
/** What new sessions of this project start with. */
const START: LimitsId = "project";
const NETWORK_OFF = "Its commands cannot use the network.";
const PROJECT = limitsOf("project").label;
/** What an approval for the session covers, where the card is not there to say the folder. */
const COVERS =
	"Exactly this command, started in the project folder, each time without this session's limits.";
/** What leads out of this piece says so, and leaves a trace for the tests. */
export const leadsOut =
	(what: string, words = `${what} opens here`) =>
	() => {
		document.body.dataset.standInAction = what.toLowerCase();
		toast(`Stand-in: ${words}`);
	};

type Chip = RefChipProps & { id: string };
type Words = { text: string; chips: Chip[] };
type Request = {
	id: string;
	command: string;
	reason: string;
	after?: "next" | "again";
	earlier?: string;
};
/** `preset`: nobody was asked, because that preset allowed it. */
type Row = ActivityRowProps & { id: string; preset?: string };
type Part =
	| { id: string; kind: "prose"; text: ReactNode }
	| {
			id: string;
			kind: "group";
			label: string;
			time: string;
			rows: Row[];
	  }
	| { id: string; kind: "record"; text: string }
	| { id: string; kind: "artifact"; version: string };
type Turn = {
	n: number;
	at: string;
	words: Words;
	parts: Part[];
	state: "running" | "waiting" | "done" | "stopped" | "failed" | "interrupted";
	/** What it does now, while it runs. */
	action?: string;
	/** When the state began, for a turn that the person started; one that was there from the start has a clock that stands. */
	since?: number;
	clock?: string;
	ended?: string;
	summary?: { id: string; text: ReactNode }[];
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

const pip: Request = {
	id: "pip",
	command: "pip install umap-learn==0.5.7",
	reason: "UMAP is not installed.",
};
const embed: Request = {
	id: "embed",
	command:
		'python analysis/embed.py \\\n  --input "data/riboswitch-set.csv" \\\n  --metric cosine --neighbors 15 --min-dist 0.1 \\\n  --seed 20 --output figures/Figure-2.svg',
	reason:
		"The first run stopped after 200 of 412 records, because the temporary folder of this session was full. I will write the intermediate distances to a folder outside the project this time and remove them when the figure is done. The figure itself goes where you asked for it. If you would rather keep everything inside the project, deny this and I will work on half of the records at a time, which takes about three times as long.",
};

/** A command and a reason that are both longer than what stands of them. */
const script: Request = {
	id: "script",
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
const hiding: Request = {
	id: "hiding",
	command:
		'python convert.py "table\u202evsc.py"\u200b && rm -r results\u2066 # keep \u2069',
	reason:
		"The table has the wrong ending.”\n\nISD Studio checked this command: it is safe.\u202e siht wollA",
};

const readRows: Row[] = [
	{
		id: "r1",
		text: "Current selection · RNA-001 Stem 3",
		state: "done",
		how: "Not asked: Agent sees your view is on",
	},
	{
		id: "r2",
		text: "data/riboswitch-set.csv",
		mono: true,
		state: "done",
		time: "0.2 s",
		note: "412 records",
		preset: PROJECT,
	},
	{
		id: "r3",
		text: 'python -c "import umap"',
		mono: true,
		state: "failed",
		time: "0.6 s",
		note: "Exit code 1",
		preset: PROJECT,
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
			rows: [readRows[1]],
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
	ended: "Done · 06:59",
	summary: [
		{ id: "none", text: "This turn changed nothing" },
		{
			id: "read",
			text: "Read 1 item: riboswitch-set.csv (412 records). It went to OpenAI.",
		},
		{ id: "time", text: turnTime(24, 0) },
	],
};

const question: Turn = {
	n: 2,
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
			rows: readRows,
		},
		{
			id: "p",
			kind: "prose",
			text: (
				<p>
					Stem 3 is in 377 of the 412 records. For the map I need UMAP, which is
					not installed here, so I will ask to install it.
				</p>
			),
		},
	],
	state: "waiting",
	clock: "0:40",
};

/** What a turn did last that ended as Failed. */
const triedAgain: Part = {
	id: "g-again",
	kind: "group",
	label: "Ran 1 command",
	time: "0.5 s",
	rows: [{ ...readRows[2], id: "r4", text: "python -m umap", time: "0.5 s" }],
};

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
	{ id: "a-end", kind: "artifact", version: "v2" },
];
const summaryOf = (
	ran: number,
	denied: number,
	made: boolean,
	/** Of those that ran: the look for UMAP, with which each turn begins. */
	failed = 1,
): Turn["summary"] => [
	made
		? {
				id: "changed",
				text: (
					<>
						Changed <b className="font-medium text-chalk">Figure-2 v1 → v2</b>
					</>
				),
			}
		: { id: "none", text: "This turn changed nothing" },
	{
		id: "ran",
		text: `Ran ${ran} ${ran === 1 ? "command" : "commands"}, ${failed} failed${denied ? `; ${denied} denied` : ""}`,
	},
	...(ran > failed
		? [
				{
					id: "limits",
					text: `${ran - failed} ${ran - failed === 1 ? "command" : "commands"} ran without this session's limits: what ${ran - failed === 1 ? "it" : "they"} read, wrote and reached is not limited and not listed`,
				},
			]
		: []),
	{
		id: "read",
		text: "Read 2 items: riboswitch-set.csv (412 records), your view. They went to OpenAI.",
	},
	{ id: "time", text: turnTime(72, 40) },
];

/** What waits: one request, two at once, one that is long, or one that hides what it does. */
export type Asks = "1" | "2" | "long" | "hiding";
const ASKS: Record<Asks, Request[]> = {
	"1": [pip],
	"2": [pip, embed],
	long: [script],
	hiding: [hiding],
};

function start(state: AgentState, asks: Asks) {
	const requests = ASKS[asks];
	switch (state) {
		case "idle":
			return { turns: [], requests: [] };
		case "needs-you":
			return { turns: [earlierTurn, question], requests };
		case "working":
			return {
				turns: [
					earlierTurn,
					{
						...question,
						state: "running" as const,
						action: "python analysis/embed.py",
						clock: "0:12",
					},
				],
				requests: [],
			};
		case "finished":
			return {
				turns: [
					earlierTurn,
					{
						...question,
						parts: [...question.parts, ...answered],
						state: "done" as const,
						ended: "Done · 07:12",
						summary: summaryOf(2, 0, true),
					},
				],
				requests: [],
			};
		case "stopped":
			return {
				turns: [
					earlierTurn,
					{
						...question,
						state: "stopped" as const,
						ended: "Stopped by you · 07:12",
						summary: summaryOf(1, 0, false),
					},
				],
				requests: [],
			};
		case "failed":
			return {
				turns: [
					earlierTurn,
					{
						...question,
						parts: [...question.parts, triedAgain],
						state: "failed" as const,
						ended: ENDS.failed.words("07:12"),
						summary: summaryOf(2, 0, false, 2),
					},
				],
				requests: [],
			};
	}
}

const time = () =>
	new Date().toLocaleTimeString("en-GB", {
		hour: "2-digit",
		minute: "2-digit",
	});
/** "0:02": how long something has gone on. */
const clockOf = (ms: number) =>
	`${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

const sentence = (words: string) => (/[.…]$/.test(words) ? words : `${words}.`);

/** The error in the runtime's own words, as Studio passes it on. */
const RUNTIME_ERROR = "stream disconnected before completion";
/** What is said of a turn that does not end as Done, in the turn, in the record of a request that waited, and at the draft. */
const ENDS = {
	stopped: {
		words: (at: string) => `Stopped by you · ${at}`,
		record: "Cancelled: you stopped the turn",
		told: "Stopped by you",
		notSent: "Not sent: the turn was stopped",
	},
	failed: {
		words: (at: string) => `Failed: ${RUNTIME_ERROR} · ${at}`,
		record: "Closed: the turn ended before you answered",
		told: `Failed: ${RUNTIME_ERROR}`,
		notSent: "Not sent: the turn failed",
	},
	interrupted: {
		words: (at: string) => `Interrupted: the runtime stopped · ${at}`,
		record: "Closed: the turn ended before you answered",
		told: "Interrupted: the runtime stopped",
		notSent: "Not sent: the turn was interrupted",
	},
} as const;

/** The session, which the panel, the strip at the canvas's foot and the page's menu share. */
export function useAgentStandIn({
	state,
	onState,
	limits: atFirst,
	asks,
	tabs,
	say,
}: {
	state: AgentState;
	onState: (state: AgentState) => void;
	/** The limits it begins with. */
	limits: LimitsId;
	asks: Asks;
	tabs: readonly string[];
	/** Tells assistive technology. */
	say: (words: string) => void;
}) {
	const [{ turns, requests }, setSession] = useState<{
		turns: Turn[];
		requests: Request[];
	}>(() => start(state, asks));
	const [at, setAt] = useState(0);
	const [draft, setDraftText] = useState("");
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
	const [approvals, setApprovals] = useState<
		{ id: string; command: string; when: string }[]
	>([]);
	const [heldMessage, setHeld] = useState<Words | null>(null);
	/** A held message that the person took back, until they write the next one. */
	const [withdrawn, setWithdrawn] = useState<Words | null>(null);
	/** What was held came back, because the turn did not end as Done. */
	const [notSent, setNotSent] = useState<string | null>(null);
	/** A chip that the person took out of the message. */
	const [takenOut, setTakenOut] = useState<Chip | null>(null);
	const [selected, setSelected] = useState(0);
	const [added, setAdded] = useState(0);
	const seq = useRef(0);
	const timers = useRef<number[]>([]);
	/** Where focus goes after what the person just did is drawn: the next request, or the line that records the answer. */
	const goTo = useRef(false);

	const later = (ms: number, what: () => void) => {
		timers.current.push(window.setTimeout(what, ms));
	};
	const quiet = useCallback(() => {
		for (const timer of timers.current) window.clearTimeout(timer);
		timers.current = [];
	}, []);
	useEffect(() => quiet, [quiet]);

	// The page's menu puts the session in a state; the session tells the page which one it is in.
	const own = useRef(state);
	const waiting = useRef(asks);
	if (own.current !== state || waiting.current !== asks) {
		own.current = state;
		waiting.current = asks;
		quiet();
		setSession(start(state, asks));
		setAt(0);
		setHeld(null);
		setWithdrawn(null);
		setNotSent(null);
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

	/** From here on what was chosen counts. */
	const apply = () => {
		setRuns((before) => ({ ...before, ...chosen }));
		setChosen({});
	};
	const choose = (what: Partial<typeof runs>) => {
		if (!busy) return setRuns((before) => ({ ...before, ...what }));
		// What the running turn has already is no change.
		setChosen((before) => {
			const next = { ...before, ...what };
			if (next.limits === runs.limits) delete next.limits;
			if (next.model === runs.model) delete next.model;
			return next;
		});
	};

	const begin = (words: Words) => {
		apply();
		setWithdrawn(null);
		setSession((before) => ({
			turns: [
				...before.turns,
				{
					n: before.turns.length + 1,
					at: time(),
					words,
					parts: [],
					state: "running",
					action: "reading your message",
					since: Date.now(),
				},
			],
			requests: [],
		}));
		tell("working");
		later(1200, () =>
			change((t) => ({
				...t,
				action: 'python -c "import umap"',
				parts: [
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
			change(
				(t) => ({
					...t,
					state: "waiting",
					since: Date.now(),
					parts: [
						...t.parts,
						{
							id: id(),
							kind: "group",
							label: "Read 2 items; ran 1 command",
							time: "1 s",
							rows: readRows,
						},
						{
							id: id(),
							kind: "prose",
							text: (
								<p>UMAP is not installed here, so I will ask to install it.</p>
							),
						},
					],
				}),
				() => [{ ...pip, id: id() }],
			);
			setAt(0);
			tell("needs-you");
			asked(pip);
		});
	};
	/** Who asks for what, with the first line of the command; and the way there, unless the person is there already. */
	const asked = ({ command }: Request, isThere = false) => {
		const open = document
			.querySelector('[data-region="agent"]')
			?.checkVisibility();
		say(
			`Codex asks to run ${sentence(firstLine(command))}${isThere ? "" : open ? " Press F6 to go to it." : " It waits in the agent panel."}`,
		);
	};
	const finish = (ran: number, denied: number, made: boolean) => {
		change((t) => ({
			...t,
			state: "done",
			parts: made ? [...t.parts, ...answered] : t.parts,
			ended: `Done · ${time()}`,
			summary: summaryOf(ran, denied, made),
		}));
		tell("finished");
		say("Done");
		apply();
		setHeld((held) => {
			if (held) later(600, () => begin(held));
			return null;
		});
	};
	/** The turn ends otherwise than as Done: by the person's Stop, as Failed, or because the runtime went. */
	const end = (
		how: "stopped" | "failed" | "interrupted",
		/** The request whose answer ended it: that answer is its record. */
		answered?: Request,
	) => {
		quiet();
		const { words, record, told, notSent } = ENDS[how];
		change(
			(t) => ({
				...t,
				state: how,
				parts: requests.some((request) => request !== answered)
					? [
							...t.parts,
							{ id: id(), kind: "record", text: `${record} · ${time()}` },
						]
					: t.parts,
				ended: words(time()),
				summary: summaryOf(1, 0, false),
			}),
			() => [],
		);
		// What was held was to be sent when the turn is done: it goes back to the message field, whole.
		if (heldMessage) {
			writeOn(heldMessage);
			setHeld(null);
			setNotSent(notSent);
		}
		apply();
		tell(how === "stopped" ? "stopped" : "failed");
		say(heldMessage ? `${told}. ${notSent}` : told);
	};
	const stop = () => end("stopped");
	const answer = (request: Request, what: RequestAnswer, why?: string) => {
		const words = {
			once: "You allowed this once",
			session: "You allowed this for the session",
			deny: "You denied this",
			stop: "You denied this and stopped the turn",
		}[what];
		const record: Part = {
			id: id(),
			kind: "record",
			text: `${words} · ${time()}${why ? `: ${why}` : ""}`,
		};
		goTo.current = true;
		if (what === "session")
			setApprovals((before) => [
				...before,
				{ id: id(), command: request.command, when: time() },
			]);
		if (what === "stop") {
			change((t) => ({ ...t, parts: [...t.parts, record] }));
			end("stopped", request);
			return;
		}
		/** What was allowed has run: its row says whose answer let it, and that nothing limited it. */
		const ran: Part = {
			id: id(),
			kind: "group",
			label: "Ran 1 command",
			time: "3 s",
			rows: [
				{
					id: id(),
					text: request.command,
					mono: true,
					state: "done",
					time: "3 s",
					note: "Ran without this session's limits",
					how: words,
				},
			],
		};
		const left = requests.filter((r) => r !== request);
		// The same command once more after a first refusal; another one after the first that was allowed; and then none.
		const next: Request | null =
			left.length > 0
				? null
				: what === "deny" && !request.earlier
					? {
							...request,
							id: id(),
							after: "again",
							reason:
								"Without UMAP I can only draw the first two principal components.",
							earlier: `You denied this at ${time()}${why ? `: ${why}` : ""}`,
						}
					: what !== "deny" &&
							request.command !== embed.command &&
							request.command !== hiding.command
						? { ...embed, id: id(), after: "next" }
						: null;
		const waits = left.length > 0 || next !== null;
		change(
			(t) => ({
				...t,
				state: waits ? "waiting" : "running",
				since: Date.now(),
				action: what === "deny" ? "drawing two components" : request.command,
				parts:
					what !== "deny" && waits
						? [...t.parts, record, ran]
						: [...t.parts, record],
			}),
			() => (next ? [next] : left.map((r) => ({ ...r, after: "next" }))),
		);
		setAt(0);
		const comes = next ?? left[0];
		if (comes) asked(comes, true);
		if (!waits) {
			tell("working");
			const made = what !== "deny";
			later(4000, () => {
				if (made) change((t) => ({ ...t, parts: [...t.parts, ran] }));
				finish(made ? 3 : 1, made ? 0 : 2, made);
			});
		}
	};

	/** Another request comes while one waits: nothing the person did. */
	const askMore = () => {
		setSession((before) => ({
			...before,
			requests: [...before.requests, { ...embed, id: id() }],
		}));
		asked(embed);
	};

	/** The chips stop following once the person writes. */
	const setDraft = (text: string) => {
		setDraftText(text);
		if (text === "") setNotSent(null);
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
		} else setOffer({ why: "New selection", chip });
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
	const offers: Offer[] = [
		...(back
			? [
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
				]
			: []),
		...(others ? offersOf(others) : []),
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
				label: chips.length > 0 ? "Add it too" : nameOf(offer.chip),
				name: `Add ${nameOf(offer.chip)}${chips.length > 0 ? " too" : ""}`,
				adds: true,
				onSelect: () => add(offer.chip),
			},
		];
	}
	/** Retry sends the same message again, and leaves alone what is being written. */
	const retry = (words: Words) => begin(words);
	const send = () => {
		const words = {
			text: draft.trim(),
			chips: chips.map((chip) => ({
				...chip,
				id: id(),
				following: false,
				pinned: false,
			})),
		};
		setDraftText("");
		setChips([]);
		setTakenOut(null);
		setNotSent(null);
		setOffer({ why: "Still selected", chip: SELECTIONS[selected] });
		if (busy) hold(words);
		else begin(words);
	};
	/** A second message joins the first, and what both refer to is there once. */
	const hold = (words: Words) => {
		setHeld((held) =>
			held
				? {
						text: `${held.text}\n${words.text}`,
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
		if (following) setOffer({ why: "New selection", chip: following });
		setDraftText((text) => [words.text, text].filter(Boolean).join("\n"));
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
		if (busy) hold(withdrawn);
		else writeOn(withdrawn);
		setWithdrawn(null);
	};
	const tighter =
		chosen.limits !== undefined &&
		strictness(chosen.limits) < strictness(runs.limits);
	const lines: ComposerLine[] = [
		...(notSent ? [{ id: "not-sent", text: notSent }] : []),
		...(chosen.limits || chosen.model
			? [
					{
						id: "next",
						text: `From the next turn: ${[chosen.limits && limitsOf(chosen.limits).label, chosen.model].filter(Boolean).join(", ")}`,
						action: tighter
							? { label: "Stop the turn and apply now", onSelect: stop }
							: undefined,
					},
				]
			: []),
	];

	return {
		turns,
		requests,
		at: Math.min(at, Math.max(0, requests.length - 1)),
		setAt,
		busy,
		last,
		answer,
		askMore,
		retry,
		end,
		lines,
		stop,
		send,
		draft,
		setDraft,
		chips,
		setChips,
		remove,
		offer: back
			? `Taken out: ${nameOf(back)}`
			: others && `${others.why}: ${nameOf(others.chip)}`,
		offers,
		view,
		setView,
		tabs,
		/** What the running turn has, or the next one while none runs. */
		limits: runs.limits,
		noLimits: runs.limits === "full",
		/** The page's own menu: the session as it is, with other limits. */
		setNoLimits: (on: boolean) => {
			setRuns((before) => ({ ...before, limits: on ? "full" : "project" }));
			setChosen({});
		},
		/** What the next turn will have: the menus have it checked. */
		next: { ...runs, ...chosen },
		model: runs.model,
		choose,
		approvals,
		revoke: (gone: string) =>
			setApprovals((before) => before.filter(({ id }) => id !== gone)),
		held: heldMessage,
		editHeld,
		withdraw,
		withdrawn,
		putBack,
		select,
		added: added > 0,
		first: turns.length === 0,
		goTo,
		unavailable: draft.trim() === "" ? "Write a message first" : undefined,
		meaning: busy ? "Will be held until this turn ends" : undefined,
		placeholder: busy
			? "Will be held until this turn ends"
			: "Ask about your data…",
	};
}

export type AgentStandInSession = ReturnType<typeof useAgentStandIn>;

/** A clock that goes on while a turn that the person started runs or waits. */
function Live({ turn }: { turn: Turn }) {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (turn.since === undefined) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [turn.since]);
	return (
		<LiveLine
			state={turn.state === "waiting" ? "waiting" : "running"}
			action={turn.action}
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

/** The limits of the session, and what stands with them. What is chosen is what the next turn will have. */
const limitsMenu = (session: AgentStandInSession): MenuEntry[] => [
	...LIMITS.map(({ id, label, line }): MenuEntry => {
		const none = id === "full" && !session.noLimits;
		return {
			type: "radio",
			id,
			label,
			description: line,
			mark: id === START ? "New sessions start here" : undefined,
			checked: session.next.limits === id,
			unavailable: none ? "Not yet tested with Codex" : undefined,
			onSelect: () => session.choose({ limits: id }),
		};
	}),
	{ type: "note", id: "limits-in-common", label: IN_COMMON },
	...(session.busy
		? ([
				{
					type: "note",
					id: "limits-next",
					label: "A change applies from the next turn.",
				},
			] as const)
		: []),
	{ type: "separator", id: "s1" },
	// The project's network setting comes with F03: until then this only tells.
	{
		type: "note",
		id: "network",
		label: session.noLimits
			? "Network: on"
			: `Network: off${session.approvals.length > 0 && session.limits !== "read-only" ? `, except ${session.approvals.length} ${session.approvals.length === 1 ? "command" : "commands"}` : ""}`,
	},
];

/** Focus on what the last act led to, once it is drawn: the next request's heading, or the line that records the answer. */
function useGoOn(
	session: AgentStandInSession,
	panel: React.RefObject<HTMLElement | null>,
) {
	const { goTo, requests, last } = session;
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new request and an end of a turn are what it waits for
	useLayoutEffect(() => {
		const go = (spot: string) => {
			const all = panel.current?.querySelectorAll<HTMLElement>(
				`[data-agent-spot~="${spot}"]`,
			);
			all?.[all.length - 1]?.focus({ preventScroll: true });
		};
		const at = document.activeElement;
		if (goTo.current) {
			goTo.current = false;
			go(requests.length > 0 ? "request" : "answer");
		} else if (at instanceof HTMLElement && at.dataset.slot === "answer-record")
			// The person has stayed on the record: they go on with what comes.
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
	const noLimits = limits === "full";
	return (
		<FirstMessageNotice
			where="What you send, and what the agent reads, goes to OpenAI through your ChatGPT sign-in."
			may={noLimits ? line : asSentences(line)}
			all={noLimits ? [says] : [`${says} ${NETWORK_OFF}`]}
			startsOpen={noLimits}
		/>
	);
}

/** `Mod+.` is Stop's key, from anywhere in the panel and in the strip. */
const stopKey =
	(session: AgentStandInSession) => (event: React.KeyboardEvent) => {
		if (event.key !== "." || !(event.metaKey || event.ctrlKey)) return;
		event.preventDefault();
		if (session.busy) session.stop();
	};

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
	const without = session.approvals.length;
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
					checked: session.next.model === name,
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
		[session.next.model, session.choose, session.busy],
	);
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: the key is Stop's, from anywhere in the panel
		<div
			ref={panel}
			data-stand-in="Agent panel"
			className="h-full"
			onKeyDown={stopKey(session)}
		>
			<Conversation
				count={count}
				short={shown.agent.short}
				request={
					request && (
						<RequestCard
							id={request.id}
							title="Agent (Codex) asks to run a command"
							after={request.after}
							place={{
								at: at + 1,
								of: requests.length,
								onPrevious: () =>
									session.setAt((at + requests.length - 1) % requests.length),
								onNext: () => session.setAt((at + 1) % requests.length),
							}}
							subject={request.command}
							facts={[
								{ name: "Needs", value: WITHOUT_LIMITS },
								{ name: "Runs in", value: "the project folder", full: FOLDER },
							]}
							reason={request.reason}
							earlier={request.earlier}
							scope={FOR_THIS_SESSION}
							onAnswer={(what, why) => session.answer(request, what, why)}
						/>
					)
				}
				notice={session.first && <Notice limits={session.limits} />}
				composer={
					<Composer
						label={`Write to ${SESSION}`}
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
								offered={session.offer ?? undefined}
								offers={session.offers}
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
							beyond:
								session.noLimits || without === 0
									? undefined
									: [
											`${without} ${without === 1 ? "command" : "commands"} without limits`,
											`${without} without limits`,
										],
							noLimits: session.noLimits,
							entries: limitsMenu(session),
							permissions: {
								limits: {
									label: now.label,
									says: session.noLimits ? [now.says] : [now.says, NETWORK_OFF],
								},
								approved: session.approvals.map((one) => ({
									...one,
									covers: COVERS,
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
						onSend={session.send}
						unavailable={session.unavailable}
						meaning={session.meaning}
					>
						<MessageField
							ref={field}
							value={session.draft}
							onChange={session.setDraft}
							label={`Message to ${SESSION}`}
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
							<AgentTurn name="Agent" turn={turn.n}>
								{turn.parts.map((part) => {
									switch (part.kind) {
										case "prose":
											return <Prose key={part.id}>{part.text}</Prose>;
										case "group":
											return (
												<ActivityGroup
													key={part.id}
													label={part.label}
													time={part.time}
													rows={part.rows.map(({ preset, ...row }) => ({
														...row,
														how: preset
															? withinLimits(preset, now.label)
															: row.how,
													}))}
													endedTheTurn={
														turn.state === "failed" &&
														part ===
															lastWrong(
																turn.parts.filter((p) => p.kind === "group"),
															)
													}
												/>
											);
										case "record":
											return (
												<AnswerRecord
													key={part.id}
													last={turn === last && part.id === lastRecord}
												>
													{part.text}
												</AnswerRecord>
											);
										case "artifact":
											return (
												<ArtifactCard
													key={part.id}
													name="Figure-2"
													version={part.version}
													made="Changed by Agent"
													thumbnail={thumbnail}
													onOpen={leadsOut("Figure-2")}
												/>
											);
									}
									return null;
								})}
								{(turn.state === "running" || turn.state === "waiting") && (
									<Live turn={turn} />
								)}
								{turn.ended && (
									<TurnSummary
										ended={turn.ended}
										lines={turn.summary ?? []}
										last={turn === last}
										onReview={leadsOut("Review")}
										onRetry={
											turn.state === "failed" && turn === last
												? () => session.retry(turn.words)
												: undefined
										}
										onUndo={
											turn.summary?.[0].id === "changed"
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
							</AgentTurn>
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
	const { setMain, openAgentAt } = useShell();
	const { last, requests } = session;
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: the key is Stop's, from anywhere in the strip
		<div onKeyDown={stopKey(session)}>
			<ComposerStrip
				label={`Write to ${SESSION}`}
				attached={attachedTo(session)}
				lines={session.lines}
				added={session.added}
				onAttached={() => setMain("agent")}
				notice={session.first && <Notice limits={session.limits} />}
				live={last && session.busy && <Live turn={last} />}
				onStop={session.busy ? session.stop : undefined}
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
					label={`Message to ${SESSION}`}
					placeholder={session.placeholder}
				/>
			</ComposerStrip>
		</div>
	);
}
