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
import {
	ActivityGroup,
	type ActivityRowProps,
	AgentTurn,
	AnswerRecord,
	ArtifactCard,
	Composer,
	ComposerStrip,
	ContextTray,
	Conversation,
	EmptyConversation,
	FirstMessageNotice,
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
	withinLimits,
} from "@/design-system/components";
import { useShell } from "../context";
import type { AgentStatus } from "../TitleRow";

export type AgentState = AgentStatus | "failed" | "idle";

const SESSION = "Agent 1";
const WITHOUT_LIMITS =
	"to run without the preset's limits: it can change any file and use the network";

const FOR_THIS_SESSION =
	"“For this session”: exactly this command, each time without the session's limits, until the session ends or you revoke it.";
const FOLDER = "/data/riboswitch-study";

/** The strings of the preset "Work in this project" for Codex, word for word (workspace interaction, section 4). */
const PROJECT_PRESET =
	"The agent reads, writes and runs commands inside the project folder without asking; its commands can also read files outside it and write to this session's temporary folder. It asks before writing anywhere else, and before running a command without the preset's limits.";
const NETWORK_OFF = "Its commands cannot use the network.";
const PROJECT = "Work in this project";
const NO_LIMITS =
	"Nothing is confined and nothing asks: the agent can do whatever your account can.";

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
	state: "running" | "waiting" | "done" | "stopped" | "failed";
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
];
const peekOf = (chip: Chip): RefChipProps["peek"] => ({
	kind: chip.kind,
	name: chip.range ? `${chip.label}:${chip.range}` : chip.label,
	version: "v1",
	note: "Sent as a reference. The agent reads it through Studio, and each read is shown.",
});
const nameOf = (chip: Chip) =>
	chip.range ? `${chip.label}:${chip.range}` : chip.label;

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
		{ id: "time", text: "Worked 24 s · waited for you 0 s" },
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
					text: `${ran - failed} ${ran - failed === 1 ? "command" : "commands"} ran without the preset's limits: what ${ran - failed === 1 ? "it" : "they"} read, wrote and reached is not limited and not listed`,
				},
			]
		: []),
	{
		id: "read",
		text: "Read 2 items: riboswitch-set.csv (412 records), your view. They went to OpenAI.",
	},
	{ id: "time", text: "Worked 1 min 12 s · waited for you 40 s" },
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
		case "failed":
			return {
				turns: [
					earlierTurn,
					{
						...question,
						parts: [...question.parts, triedAgain],
						state: "failed" as const,
						ended: "Failed · 07:12: Codex stopped and could not go on",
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

/** The session, which the panel, the strip at the canvas's foot and the page's menu share. */
export function useAgentStandIn({
	state,
	onState,
	noLimits,
	asks,
	tabs,
}: {
	state: AgentState;
	onState: (state: AgentState) => void;
	noLimits: boolean;
	asks: Asks;
	tabs: readonly string[];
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
	const [model, setModel] = useState("gpt-5.5");
	const [approved, setApproved] = useState(0);
	const [heldMessage, setHeld] = useState<Words | null>(null);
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

	const begin = (words: Words) => {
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
		});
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
		setHeld((held) => {
			if (held) later(600, () => begin(held));
			return null;
		});
	};
	const stop = () => {
		quiet();
		change(
			(t) => ({
				...t,
				state: "stopped",
				parts: requests.length
					? [
							...t.parts,
							{
								id: id(),
								kind: "record",
								text: `Cancelled: you stopped the turn · ${time()}`,
							},
						]
					: t.parts,
				ended: `Stopped by you · ${time()}`,
				summary: summaryOf(1, 0, false),
			}),
			() => [],
		);
		// What was held was to be sent when the turn ends as Done: it goes back to the message field.
		if (heldMessage) {
			setDraftText((text) =>
				[heldMessage.text, text].filter(Boolean).join("\n"),
			);
			setHeld(null);
		}
		tell("finished");
	};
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
		if (what === "session") setApproved((n) => n + 1);
		if (what === "stop") {
			change((t) => ({ ...t, parts: [...t.parts, record] }));
			stop();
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
					text: request.command.split(" \\")[0],
					mono: true,
					state: "done",
					time: "3 s",
					note: "Ran without the preset's limits",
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
					: what !== "deny" && request.command !== embed.command
						? { ...embed, id: id(), after: "next" }
						: null;
		const waits = left.length > 0 || next !== null;
		change(
			(t) => ({
				...t,
				state: waits ? "waiting" : "running",
				since: Date.now(),
				action:
					what === "deny"
						? "drawing two components"
						: request.command.split(" \\")[0],
				parts:
					what !== "deny" && waits
						? [...t.parts, record, ran]
						: [...t.parts, record],
			}),
			() => (next ? [next] : left.map((r) => ({ ...r, after: "next" }))),
		);
		setAt(0);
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
	const askMore = () =>
		setSession((before) => ({
			...before,
			requests: [...before.requests, { ...embed, id: id() }],
		}));

	/** The chips stop following once the person writes. */
	const setDraft = (text: string) => {
		setDraftText(text);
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
	const offers: Offer[] = offer
		? [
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
			]
		: [];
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
		setOffer({ why: "Still selected", chip: SELECTIONS[selected] });
		if (busy)
			setHeld((held) =>
				held
					? {
							text: `${held.text}\n${words.text}`,
							chips: [...held.chips, ...words.chips],
						}
					: words,
			);
		else begin(words);
	};
	const editHeld = () => {
		if (!heldMessage) return;
		setDraftText(heldMessage.text);
		setChips(heldMessage.chips);
		setHeld(null);
	};

	return {
		turns,
		requests,
		at: Math.min(at, Math.max(0, requests.length - 1)),
		setAt,
		busy,
		last,
		answer,
		askMore,
		stop,
		send,
		draft,
		setDraft,
		chips,
		setChips,
		offer,
		offers,
		view,
		setView,
		tabs,
		model,
		setModel,
		approved,
		noLimits,
		held: heldMessage,
		editHeld,
		withdraw: () => setHeld(null),
		select,
		added: added > 0,
		first: turns.length === 0,
		goTo,
		unavailable: draft.trim() === "" ? "Write a message first" : undefined,
		meaning: busy ? "Will be held until this turn ends" : undefined,
		placeholder: busy
			? "Will be held until this turn ends"
			: "Ask about your data… (@ to refer)",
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

const trace = (what: string) => () => {
	document.body.dataset.standInAction = what;
};

/** Two lines about a preset or a setting: what it is called, and what it means. */
const PRESETS: MenuEntry[] = [
	{
		type: "radio",
		id: "read-only",
		label: "Read only",
		description: "Changes nothing. Asks nothing; the rest is refused.",
		checked: false,
	},
	{
		type: "radio",
		id: "ask",
		label: "Ask first",
		description: "Asks before it changes a file.",
		checked: false,
	},
	{
		type: "radio",
		id: "project",
		label: "Work in this project",
		description:
			"Works freely in the project folder and a temporary folder of its own. Asks before it writes elsewhere.",
		checked: true,
	},
	{
		type: "radio",
		id: "full",
		label: "No limits",
		unavailable: "Not yet tested with Codex",
		checked: false,
	},
];
const presetMenu = (noLimits: boolean): MenuEntry[] => [
	...PRESETS.map(
		(entry): MenuEntry =>
			noLimits && entry.type === "radio"
				? {
						...entry,
						checked: entry.id === "full",
						unavailable: undefined,
						description: entry.id === "full" ? NO_LIMITS : entry.description,
					}
				: entry,
	),
	{ type: "separator", id: "s1" },
	{
		id: "network",
		label: noLimits ? "Network: on" : "Network: off",
		onSelect: trace("network"),
	},
	{
		id: "permissions",
		label: "Permissions of this session…",
		onSelect: trace("permissions"),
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

function Notice({ noLimits }: { noLimits: boolean }) {
	return (
		<FirstMessageNotice
			where="What you send, and what the agent reads, goes to OpenAI through your ChatGPT sign-in."
			may={
				noLimits
					? NO_LIMITS
					: "It works freely in the project folder and asks before it writes elsewhere."
			}
			all={noLimits ? [NO_LIMITS] : [`${PROJECT_PRESET} ${NETWORK_OFF}`]}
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
		turns.reduce((n, turn) => n + 1 + turn.parts.length, 0) + (held ? 1 : 0);
	const records = last?.parts.filter((part) => part.kind === "record") ?? [];
	const lastRecord =
		last?.state === "running" || last?.state === "waiting"
			? records.at(-1)?.id
			: undefined;
	/** The preset that the session has now. */
	const now = session.noLimits ? "No limits" : PROJECT;
	const limits = [
		session.approved > 0 &&
			`${session.approved} ${session.approved === 1 ? "command" : "commands"} without limits`,
	].filter(Boolean);
	const modelMenu = useMemo(
		(): MenuEntry[] => [
			...["gpt-5.5", "gpt-5.5-mini"].map(
				(name): MenuEntry => ({
					type: "radio",
					id: name,
					label: name,
					checked: session.model === name,
					onSelect: () => session.setModel(name),
				}),
			),
			{
				type: "heading",
				id: "note",
				label: "A change applies from the next turn.",
			},
		],
		[session.model, session.setModel],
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
				notice={session.first && <Notice noLimits={session.noLimits} />}
				composer={
					<Composer
						label={`Write to ${SESSION}`}
						tray={
							<ContextTray
								view={{
									on: session.view,
									onChange: session.setView,
									tabs: session.tabs,
									note: session.view
										? `The names of the ${session.tabs.length} tabs you have open, and which one is in front. While the switch is on, the agent can also read what is open in these tabs and what you have selected. Its answer lists what it read.`
										: "The agent cannot see your tabs or what you have selected. What is attached to this message stays in it.",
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
								onRemove={(id) =>
									session.setChips((before) =>
										before.filter((chip) => chip.id !== id),
									)
								}
								offered={
									session.offer
										? `${session.offer.why}: ${nameOf(session.offer.chip)}`
										: undefined
								}
								offers={session.offers}
								rows={requests.length > 0 ? 1 : 2}
							/>
						}
						attach={[
							{
								id: "project",
								label: "From the project…",
								onSelect: trace("attach from the project"),
							},
							{
								id: "computer",
								label: "From this computer…",
								onSelect: trace("attach from this computer"),
							},
							...(session.view
								? []
								: [
										{
											id: "view",
											label: "Your view, with this message only",
											onSelect: trace("attach the view"),
										},
									]),
						]}
						preset={{
							label: now,
							beyond: session.noLimits
								? undefined
								: limits.join(", ") || undefined,
							noLimits: session.noLimits,
							entries: presetMenu(session.noLimits),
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
						<div key={turn.n}>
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
														how: preset ? withinLimits(preset, now) : row.how,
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
													onOpen={trace("open Figure-2")}
												/>
											);
									}
									return null;
								})}
								{turn.state === "waiting" && (
									<ActivityGroup
										label={`Asks to run ${requests.length} ${requests.length === 1 ? "command" : "commands"}`}
										rows={requests.map(({ id, command }) => ({
											id,
											text: command.split(" \\")[0],
											mono: true,
											state: "waiting",
										}))}
									/>
								)}
								{(turn.state === "running" || turn.state === "waiting") && (
									<Live turn={turn} />
								)}
								{turn.ended && (
									<TurnSummary
										ended={turn.ended}
										lines={turn.summary ?? []}
										last={turn === last}
										onReview={trace("review")}
										onUndo={
											turn.summary?.[0].id === "changed"
												? trace("undo")
												: undefined
										}
										menu={[
											{
												id: "history",
												label: "Show in History",
												onSelect: trace("show in history"),
											},
											{
												id: "copy",
												label: "Copy the summary",
												onSelect: trace("copy the summary"),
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
				attached={[
					...(session.view ? ["Your view"] : []),
					...session.chips.map(nameOf),
				]}
				added={session.added}
				onAttached={() => setMain("agent")}
				notice={session.first && <Notice noLimits={session.noLimits} />}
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
