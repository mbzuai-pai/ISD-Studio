// The words of a request on its card, by what is asked (docs/design/workspace-interaction.md, section 4), and the same on its record.
// Each kind says what allowing it does. What Studio does not know of a request it says, or it leaves the line out.
import {
	type Exceptions,
	firstLine,
	hiddenIn,
	inOneParagraph,
	type LimitsId,
	type RequestAnswer,
	type RequestCardProps,
	signsOfRequest,
} from "@/design-system/components";
import { type About, asName, type Changed, nameOfChange } from "./about";
import { written } from "./dates";
import { linesOf, textOf } from "./plain";
import type { Approval, Request, Turn } from "./session";
import {
	FOR_THIS_CHANGE,
	forThisSession,
	limitsOf,
	NOT_WITH_A_KEY,
	ONCE_WITHOUT_LIMITS,
	ONLY_ONCE,
	RUNS_ON,
	WITHOUT_ANSWER,
	WITHOUT_LIMITS_NOW,
} from "./words";

/** What the card of a question says of how it is answered. Its record does not: that is over. */
/** What a card and a record say of a request, beside who asks and when. */
type Words = Pick<
	RequestCardProps,
	| "title"
	| "says"
	| "subject"
	| "subjectName"
	| "headed"
	| "changes"
	| "facts"
	| "agentSigns"
	| "prose"
	| "choices"
	| "question"
	| "labels"
	| "does"
	| "allows"
	| "holds"
	| "without"
> & {
	/** All that is asked for in one line, for its record, where the first line of it would leave something out. */
	inLine?: string;
	/** Under the answers at rest, where the session is no answer. */
	rest?: RequestCardProps["scope"];
	/**
	 * What an approval for the session covers, and whether that is each time without limits. `where` is said where the card does not
	 * stand beside it.
	 */
	covers?: Parameters<typeof forThisSession>[0] & {
		where?: string;
		/** "What it asks for", which the card has in a line of its own. */
		asks?: string;
	};
};
export type Asked = Pick<
	Request,
	"command" | "about" | "own" | "under" | "says" | "answers"
>;
export type Asker = {
	/** "Agent 1", and what runs it: "Codex". */
	name: string;
	runtime: { name: string };
	/** The project's folder. */
	folder: string;
};

/** What is asked for where nothing more is said of it: that a command may start in the project's folder. */
export const aboutIn = ({ about, command }: Pick<Asked, "about" | "command">) =>
	about ?? ({ kind: "command", how: "start", command } satisfies About);

/** Left out where nobody told the window which limits there are: then they have no name here, and are not said to be none. */
type Under = LimitsId | undefined;
const quoted = (under: LimitsId) => `“${limitsOf(under).label}”`;
const count = (n: number, one: string, more: string) =>
	n === 1 ? one : `${n} ${more}`;
/** What a runtime asks though there are no limits that would make it ask. */
const ASKS_ANYWAY = {
	name: "Limits",
	value: "none, under “No limits”. The runtime asks all the same.",
};
const WHICH_COMMAND =
	"a command that is running now. Studio was not told which.";
/** In the place of what is asked for, where nobody said it. It is no code, and the runtime's title is not passed off as any. */
const notTold = (what: string) => ({
	subject: `The runtime did not say ${what}.`,
	prose: true,
});

export function wordsOf(request: Asked, by: Asker): Words {
	const about = aboutIn(request);
	// The panel is that of one session: which one it is stands over it.
	const asks = `${by.runtime.name} asks`;
	const { command, own, under } = request;
	const signs = { subject: own };
	const short = shortIn(by.folder);
	switch (about.kind) {
		case "command":
			return commandWords(about, request, by, asks);
		case "files":
			return filesOf(about, under, by, asks, own);
		case "permissions": {
			const all = widestFirst(permissionsIn(about.asked, short, about.folder));
			const writes = all.some((one) => one.startsWith(WRITE));
			return {
				title: `${asks} for wider limits`,
				subject: all.join("\n") || request.says,
				inLine: all.length > 1 ? all.join(" · ") : undefined,
				subjectName: "Permissions",
				agentSigns: signs,
				facts: [
					{
						name: "Needs",
						lead: "all of this, for every command until this turn ends.",
						value: [
							writes && "Writing includes changing and deleting what is there.",
							// It is answered whole.
							all.length > 1 && "To allow only a part, deny it and say which.",
						]
							.filter(Boolean)
							.join(" "),
					},
				],
				labels: { once: "Allow for this turn" },
				does: {
					once: "Every command can do all of this without asking, until this turn ends.",
				},
				holds: { once: "every command" },
			};
		}
		case "tool": {
			const input = linesOf(about.input);
			const told = about.input !== undefined && about.input !== null;
			return {
				title: `${asks} to use a tool`,
				subject: [inOneParagraph(command), input].filter(Boolean).join("\n"),
				subjectName: "Tool",
				headed: true,
				agentSigns: signs,
				facts: [
					...(about.tool
						? []
						: [
								{
									name: "Which",
									lead: "not known.",
									value: about.says
										? `The question was: ${about.says}`
										: "The runtime did not say which tool.",
								},
							]),
					...(told
						? []
						: [
								{
									name: "Input",
									lead: "not known.",
									value: "The runtime did not say what this tool gets.",
								},
							]),
					{
						name: "Limits",
						value: `${under === "full" ? "none, under “No limits”" : "do not hold tools"}. Studio cannot tell in advance what this tool does.`,
					},
				],
				does: {
					once: `Uses this tool once${input ? ", with this input" : told ? ", with no input" : ""}.`,
				},
				holds: { session: "this tool, any input" },
				covers: { what: "this tool, with any input" },
			};
		}
		case "question":
			return {
				title:
					(about.takes?.length ?? 1) > 1
						? `${asks} ${about.takes?.length} questions`
						: `${asks} a question`,
				subject:
					about.choice?.question || about.asks.join("\n\n") || request.says,
				choices: about.choice?.of,
				subjectName: "Question",
				prose: true,
				// That it is written in the message box one sees there, with the Stop of the turn beside it.
				facts: about.secret
					? [
							{
								name: "Secret",
								value:
									"it asks for something that nobody else should know. What you write in the message box stays in this session's record, and ends this turn.",
							},
						]
					: [],
				// A yes answers nothing, and the runtime would take it for an answer.
				without: { once: null, session: null, deny: null, stop: null },
				// Nobody denies a question: where the agent can go on without an answer, that is one press and needs no reason.
				question: true,
				labels: { deny: WITHOUT_ANSWER },
				does: { deny: "" },
			};
		case "job":
			return {
				title: `${asks} to ${about.does} a job`,
				// Studio's own sentence; and in the block what the agent gives with it, and nothing else.
				says: command,
				subject: about.given,
				subjectName: "Job",
				agentSigns: signs,
				facts: about.does === "run" ? [RUNS_ON] : sinceOf(about),
				// The job could be meant as well.
				labels: { stop: "Deny and stop agent" },
				does: {
					// One after the other.
					once:
						about.does === "run"
							? "It starts once the jobs before it are done."
							: "",
				},
			};
		case "workspace":
			return {
				title: `Studio asks before ${by.runtime.name} ${about.before ?? "changes something of yours"}`,
				subject: command,
				subjectName: "Change",
				agentSigns: signs,
				facts: [
					...about.facts.map((one) => ({
						mono: one.value.includes("\n"),
						...one,
					})),
				],
				rest: FOR_THIS_CHANGE,
			};
		default:
			return {
				title: `${asks} for something that Studio does not know`,
				subject: [request.says ?? command, textOf(told(about.says))]
					.filter(Boolean)
					.join("\n"),
				subjectName: "Request",
				headed: true,
				facts: [UNKNOWN],
				labels: { once: "Allow" },
				does: { once: "Allows it. Studio cannot say what that does." },
				rest: [
					"If you deny it, the agent goes on without it. You can say why, or what to do instead.",
				],
			};
	}
}
const UNKNOWN = {
	name: "Effect",
	lead: "not known.",
	value: "Studio cannot say what allowing this does.",
};

/** Where a command begins, after what can stand before it in the same line: "OMP_NUM_THREADS=4", "time". */
const BEGINS = String.raw`(?:^|[\n;&|(])[^\S\n]*(?:(?:\w{1,40}=\S{0,200}|then|do|else|time|nohup|sudo|exec|env)[^\S\n]+){0,8}`;
/** What runs a script. With "-c" or "-e" it runs what stands in the command itself. */
const RUNNERS = String.raw`(?:(?:python[\d.]*|(?:ba|z)?sh|uv run|source|sbatch|torchrun)\s(?!(?:-\S+\s+){0,3}-\w*c\b)|(?:Rscript|perl|ruby|node|julia)\s(?!(?:-\S+\s+){0,3}-\w*e\b))`;
const SCRIPT = String.raw`[^\s"']\.(?:py|r|sh|bash|zsh|pl|rb|m?js|ts|jl)`;
/**
 * A program by its path that is none of the system's, one that does what a file tells it, a script behind what runs it, or what is
 * fetched into a shell: "./fold", "make", "python fold.py", "curl x | sh". "rm old.py" only names a script. Each count has an end, for
 * a command can be very long.
 */
const RUNS_A_FILE = new RegExp(
	[
		String.raw`${BEGINS}(?:(?!\/(?:usr\/)?s?bin\/)(?:\.{0,2}|~)\/\S|(?:make|snakemake|nextflow|npm|npx)\b)`,
		String.raw`(?:^|[\s;&|(/])${RUNNERS}[^\n;&|]{0,200}${SCRIPT}(?=$|[\s;&|"')<>${"`"}])`,
		String.raw`\|[^\S\n]*(?:sudo\s+)?(?:ba|z)?sh(?=$|[\s;&|"')])`,
	].join("|"),
	"i",
);
/** Codex hands every command to a shell, "/bin/zsh -lc 'touch a'": what that is given is what runs. */
const IN_A_SHELL = /^\S*\b(?:ba|z)?sh\s+-l?c\s+["']?/;

function commandWords(
	about: Extract<About, { kind: "command" }>,
	request: Asked,
	by: Asker,
	asks: string,
): Words {
	const { command, own, under } = request;
	const signs = { subject: own };
	const short = shortIn(by.folder);
	const { how, within, host, said, environment, protocol } = about;
	/** One that nobody named is not shown as if its title were the command. */
	const known = !request.about || about.command !== undefined;
	const it = known
		? { subject: command, agentSigns: signs }
		: notTold(how === "sub-command" ? "which part" : "which command");
	/** What it asks for beside that it may run: nothing of it may be allowed unseen. */
	const wants = widestFirst(permissionsIn(about.wants, short, about.folder))
		.map((one) => one.replace(/^[A-Z]/, (first) => first.toLowerCase()))
		.join("; ");
	const besides = [
		...(wants ? [{ name: "Also", value: `asks for this: ${wants}.` }] : []),
		// It is what a connection is for, and what the limits kept a command from that asks again.
		...(host && how !== "connection" && (how !== "rerun" || under === "full")
			? [{ name: "Reaches", value: host }]
			: []),
		...(protocol ? [{ name: "Over", value: protocol }] : []),
	];
	const unknown = known ? [] : [UNKNOWN];
	const folder = about.folder ?? (request.about ? undefined : by.folder);
	const inside =
		folder === undefined || short(folder) === folder
			? folder
			: short(folder)
				? `${short(folder)}, in the project folder`
				: "the project folder";
	const runsIn = [
		// The project folder is where every command runs: only another place has to be told, and that nobody knows it.
		...(inside === "the project folder" ||
		// Of one that runs already, and of a connection, it is told where it is known.
		(inside === undefined && ["input", "connection"].includes(how))
			? []
			: [
					{
						name: "Runs in",
						value: inside ?? "a folder that the runtime did not say",
						full: inside === folder ? undefined : folder,
					},
				]),
		...(environment ? [{ name: "Runs on", value: environment }] : []),
	];
	const placed = [
		inside && `started in ${inside}`,
		environment && `on ${environment}`,
	]
		.filter(Boolean)
		.join(" ");
	const withWants = wants && " with what it asks for";
	const free = (what: string) => ({
		what: `exactly this ${what}${withWants}`,
		asks: wants,
		where: placed || undefined,
		free: true,
	});
	/** The one thing to know of it comes first, and stands out. "Needs no limits" was read as that it needs nothing. */
	const beyond = (kept = "") =>
		under === "full"
			? ASKS_ANYWAY
			: {
					name: "Needs",
					lead: "to run without this session's limits.",
					value: `It can then change any file and use the network.${kept}`,
				};
	/**
	 * On the answer that lasts, and that is all it differs in: where only one of the two said "no limits", the other one was taken for
	 * the one that has them. That what it runs may be another thing by then matters most where it plainly runs a file.
	 */
	const holds = (what: string) => ({
		session: RUNS_A_FILE.test(command.replace(IN_A_SHELL, ""))
			? "even if its script changes"
			: `this ${what}, every time`,
	});
	switch (how) {
		case "start":
			return {
				title: `${asks} to run a command`,
				...it,
				facts: [beyond(), ...unknown, ...besides, ...runsIn],
				does: under === "full" ? undefined : { once: ONCE_WITHOUT_LIMITS },
				allows: under === "full" ? undefined : WITHOUT_LIMITS_NOW,
				holds: holds("command"),
				covers: free("command"),
				rest: NOT_WITH_A_KEY,
			};
		case "rerun":
			return {
				title: `${asks} to run a command again`,
				...it,
				facts: [
					beyond(
						host
							? ` This session's limits kept it from ${host}.`
							: " This session's limits stopped it the first time.",
					),
					...unknown,
					...besides,
					...runsIn,
				],
				does: {
					once: [
						"Runs this once more, without limits: it can change any file and use the network.",
						"Runs this once more, without limits.",
					],
				},
				allows: [
					"Runs this again, without limits: it can change any file and use the network.",
					"Runs this again, without limits.",
				],
				holds: holds("command"),
				covers: free("command"),
				rest: NOT_WITH_A_KEY,
			};
		case "sub-command":
			return {
				title: `${asks} to run a part of a command`,
				...it,
				inLine: within && `${it.subject} · part of ${within}`,
				facts: [
					...(within ? [{ name: "Part of", value: within, mono: true }] : []),
					beyond(),
					...unknown,
					...besides,
					...runsIn,
				],
				does: {
					once: ONCE_WITHOUT_LIMITS,
					deny: "This part does not run. The command goes on without it, or fails.",
				},
				allows: WITHOUT_LIMITS_NOW,
				holds: holds("part"),
				covers: free("part"),
				rest: NOT_WITH_A_KEY,
			};
		case "input": {
			const typed = known ? typedIn(command) : undefined;
			const keys = !known
				? notTold("what it would type")
				: typed
					? asKeys(typed)
					: { subject: command };
			return {
				title: `${asks} to type into a running command`,
				...keys,
				inLine: within && `${keys.subject} · into ${within}`,
				subjectName: "Input",
				agentSigns: signs,
				facts: [
					...(typed?.text ? [{ name: "Then", value: endsOf(typed) }] : []),
					within
						? { name: "Into", value: within, mono: true }
						: { name: "Into", value: WHICH_COMMAND },
					...(said
						? [
								{
									name: "It printed",
									value: said,
									mono: true,
									printed: true,
								},
							]
						: []),
					// Why anyone is asked at all: Codex does not ask about input to a command that the limits hold.
					{
						name: "Access",
						lead:
							under === "full"
								? "no limits, under “No limits”."
								: "beyond this session's limits.",
						value:
							"The command that gets this may change any file and use the network.",
					},
					...besides,
					...runsIn,
				],
				does: {
					once: "Types this, once. What happens next depends on that command.",
				},
				rest: [
					"What happens next depends on the command that gets it. To type something else, deny this and say what.",
				],
			};
		}
		case "connection":
			return {
				title: `${asks} to reach an address`,
				...(host ? { subject: host } : notTold("which address")),
				subjectName: "Address",
				facts: [
					...(host ? [] : [UNKNOWN]),
					...besides,
					about.command
						? { name: "For", value: about.command, mono: true }
						: { name: "For", value: WHICH_COMMAND },
					under === "full"
						? {
								name: "Blocked by",
								value:
									"perhaps your own Codex settings: under “No limits” Studio keeps no command off the network.",
							}
						: {
								name: "Needs",
								lead: "the network for this one connection.",
								value: "It can then send data there. Studio cannot see what.",
							},
					...runsIn,
				],
				does: {
					once: [
						"Lets this one connection send data there. The next one asks again.",
						"Lets this one connection send data there.",
					],
				},
				holds: {
					session: about.command ? "from this command" : "from any command",
				},
				covers: {
					what: `this address, from ${about.command ? "exactly this" : "any"} command${withWants}`,
					asks: wants,
					// In the list the address stands alone.
					where:
						[
							about.command && `“${firstLine(about.command)}”`,
							placed,
							protocol && `over ${protocol}`,
						]
							.filter(Boolean)
							.join(", ") || undefined,
				},
			};
		default:
			return {
				title: `${asks} about a command`,
				...it,
				facts: [UNKNOWN, ...besides, ...runsIn],
				does: { once: "Allows it once. Studio cannot say what that does." },
			};
	}
}

type Typed = {
	/** What stands before the last presses of Return; nothing where these are all. */
	text: string;
	returns: number;
};
/**
 * What the keys are that a runtime wants to type, from its own line for it: "write_stdin --session-id 1 'y⏎'". Nothing where that line
 * reads otherwise: then it is shown as it is.
 */
export function typedIn(command: string): Typed | undefined {
	const [, word] =
		/^write_stdin(?: --session-id \S+)? ([\s\S]+)$/.exec(command) ?? [];
	if (word === undefined) return;
	// One word as a shell has it, in single quotes or in none. A quote in it breaks it in pieces, `'"'"'`, that are put together again.
	const parts = /^'[\s\S]*'$/.test(word)
		? word.slice(1, -1).split(`'"'"'`)
		: /^[\w@%+=:,./-]+$/.test(word)
			? [word]
			: undefined;
	if (!parts || parts.some((one) => one.includes("'"))) return;
	// A terminal takes each of the two signs that end a line for a press of Return.
	const keys = parts.join("'").replace(/\r/g, "\n");
	if (keys === "") return;
	const text = keys.replace(/\n+$/, "");
	return { text, returns: keys.length - text.length };
}
const presses = (n: number) =>
	n === 1 ? "" : n === 2 ? " twice" : ` ${n} times`;
const endsOf = ({ returns }: Typed) =>
	returns === 0 ? "does not press Return" : `presses Return${presses(returns)}`;
/** The keys as words where they are Return alone: "Return" in the face of code would be the word. */
const asKeys = ({ text, returns }: Typed) =>
	text === ""
		? {
				subject: `Presses Return${presses(returns)}, and types nothing.`,
				prose: true,
			}
		: // Spaces alone would be nothing to see.
			{ subject: text.trim() === "" ? JSON.stringify(text) : text };

/** What a session's approval lets happen, as its list says it. */
export function approvedAs(
	one: Pick<Approval, "command" | "about" | "under" | "own"> & {
		ended?: boolean;
		mark?: string;
	},
	by: Asker,
) {
	const { subject, covers } = wordsOf(one, by);
	const { what = "this", asks, where, free } = covers ?? {};
	const all = [
		asks ? `${what} (${asks})` : what,
		where,
		!one.ended && free && UNLIMITED_EACH_TIME,
	]
		.filter(Boolean)
		.join(", ");
	return {
		// Of a tool its name alone: the input was that of one use, and the approval holds with any.
		command:
			one.about?.kind === "tool" ? one.command : (subject ?? one.command),
		covers: one.ended
			? `It covered ${all}.`
			: // One that the next turn ends says so itself.
				`${all.replace(/^./, (first) => first.toUpperCase())}${one.mark ? "" : ", until you close the session or quit Studio"}.`,
	};
}
const UNLIMITED_EACH_TIME = "each time without this session's limits";

/** The requests that the person allowed in a turn, of one kind. */
const allowedIn = <Kind extends About["kind"]>(turn: Turn, kind: Kind) =>
	turn.parts.flatMap((part) => {
		if (part.kind !== "record" || part.became !== "allowed") return [];
		const about = aboutIn(part.of);
		return about.kind === kind
			? [{ ...part.of, about: about as Extract<About, { kind: Kind }> }]
			: [];
	});

/** The widest first: a list that is cut must not hide it. What the window does not know can be anything. */
const widthOf = (one: string) =>
	isOfNetwork(one)
		? 0
		: one.startsWith(WRITE)
			? 2
			: one.startsWith(READ)
				? 3
				: 1;
const widestFirst = (all: readonly string[]) =>
	[...all].sort((a, b) => widthOf(a) - widthOf(b) || a.length - b.length);
/** What the person let every command of a turn do beyond the session's limits: "Use the network", "Write in /data/shared". */
export const grantedIn = (turn: Turn, by: Pick<Asker, "folder">) =>
	widestFirst([
		...new Set(
			allowedIn(turn, "permissions").flatMap(({ about, says, command }) => {
				const all = permissionsIn(
					about.asked,
					shortIn(by.folder),
					about.folder,
				);
				return all.length > 0 ? all : [says ?? command];
			}),
		),
	]);

/** The folders that a change was allowed to open for writing from then on. */
export const foldersOpened = (
	turns: readonly Turn[],
	by: Pick<Asker, "folder">,
) => [
	...new Set(
		turns.flatMap((turn) =>
			allowedIn(turn, "files").flatMap(({ about }) =>
				about.folder !== undefined
					? [placeOf(about.folder, shortIn(by.folder))]
					: [],
			),
		),
	),
];
/** Those that are open now, as Permissions lists them: they end with the session's runtime. */
export const openedIn = (turns: readonly Turn[], by: Pick<Asker, "folder">) =>
	foldersOpened(
		turns.filter(({ past }) => !past),
		by,
	).map((folder) => `${WRITE}${folder}`);

/** The addresses that the person let it reach, now or with an approval for the session. */
export const reachedIn = (turn: Turn) => [
	...new Set([
		...allowedIn(turn, "command").flatMap(({ about }) =>
			about.how === "connection"
				? [about.host ?? "an address that was not named"]
				: [],
		),
		...(turn.reached ?? []),
	]),
];

/** How often they let it type into a command: what came of that, nothing tells. */
export const typedTimes = (turn: Turn) =>
	allowedIn(turn, "command").filter(({ about }) => about.how === "input")
		.length;
/** How often they allowed what Studio does not know. */
export const unknownTimes = (turn: Turn) => allowedIn(turn, "other").length;

/** What is allowed beyond the limits now, by what it is: only commands and addresses open the network, and not each approval is one. */
export function exceptionsOf(
	approvals: readonly Pick<Approval, "command" | "about">[],
	granted: readonly string[],
	opened: readonly string[] = [],
): Exceptions {
	const kinds = approvals.map((one) => {
		const about = aboutIn(one);
		return about.kind !== "command"
			? "others"
			: about.how === "connection"
				? "addresses"
				: "commands";
	});
	const of = (kind: (typeof kinds)[number]) =>
		kinds.filter((one) => one === kind).length;
	return {
		commands: of("commands"),
		addresses: of("addresses"),
		others: of("others"),
		folders: opened.length,
		turn:
			granted.length > 0 ? { network: granted.some(isOfNetwork) } : undefined,
	};
}

/** Of a job that is to be cancelled, whether it has begun, and when. */
function sinceOf({ state, started }: Extract<About, { kind: "job" }>) {
	if (state === undefined)
		return [
			{
				name: "If it runs",
				value: "what it has computed is lost",
				isNow: true,
			},
		];
	if (state === "queued")
		return [
			{
				name: "Waiting",
				// A yes counts also if it has begun meanwhile.
				value: "when this was asked. What it may have computed since is lost.",
				isNow: true,
			},
		];
	const day = (at: number) => written("dayOfYear", at);
	const since =
		started === undefined
			? "now"
			: `since ${written("time", started)}${day(started) === day(Date.now()) ? "" : ` on ${written("day", started)}`}`;
	return [
		{
			name: "Running",
			value: `${since}. What it has computed is lost.`,
			isNow: true,
		},
	];
}

/** The whole of a request's card but what is done with its answer. */
export function cardOf(
	request: Asked & Partial<Pick<Request, "reason">>,
	by: Asker & {
		/** The limits that are chosen for the next turn, where they end what is allowed until then. */
		tighter: string;
	},
) {
	const { rest, covers, inLine, without = {}, ...words } = wordsOf(request, by);
	const signs = signsOfRequest(words);
	const takes =
		request.answers ?? (["once", "session", "deny", "stop"] as const);
	/** Beside what the runtime takes: a yes that answers nothing is no answer, and no approval is kept of what has a sign in it. */
	const offered = (answer: RequestAnswer) =>
		takes.includes(answer) &&
		!(
			(answer === "once" || answer === "stop") &&
			without[answer] !== undefined
		) &&
		!(answer === "session" && (!covers || signs.any));
	const no = {
		once: "Cannot be allowed here",
		// That it is allowed once the one answer says that allows it. Only where another would be there but for what is hidden is it said.
		session:
			signs.any && covers && takes.includes("session")
				? ONLY_ONCE[signs.by ?? "unknown"]
				: "",
		deny: "Cannot be denied alone",
		stop: "Use Stop to end the turn",
		...without,
	};
	return {
		...words,
		without: Object.fromEntries(
			(Object.keys(no) as RequestAnswer[])
				.filter((answer) => !offered(answer))
				.map((answer) => [answer, no[answer]]),
		),
		scope:
			covers && offered("session") ? forThisSession(covers, by.tighter) : rest,
	} satisfies Partial<RequestCardProps>;
}

/** "to change 3 files", and what it does to them where it does the same to all. */
function doTo(changes: readonly Changed[]) {
	const kinds = new Set(changes.map(({ kind, to }) => (to ? "move" : kind)));
	const [kind] = kinds;
	const what = count(changes.length, "a file", "files");
	const all = kinds.size === 1;
	if (changes.length === 0) return "change files";
	return `${
		all && kind === "add"
			? "make"
			: all && kind === "delete"
				? "delete"
				: all && kind === "move"
					? "move"
					: "change"
	} ${what}`;
}

/**
 * Over the answers, where nothing is cut: in a low window the line with the folder's name may be out of sight. The first that fits is
 * shown, so a long name does not push the end away; and one with a character that is not seen is not named here, but where that is shown.
 */
const opens = (folder: string) => {
	const says = (what: string) =>
		`Until this session closes the agent can change and delete anything in ${what}. There is no Revoke.`;
	const that = says("that folder");
	return folder === "" || hiddenIn(folder) > 0 || /[“”"]/.test(folder)
		? ([that] as const)
		: ([says(`“${folder}”`), that] as const);
};

function filesOf(
	{ changes, folder }: Extract<About, { kind: "files" }>,
	under: Under,
	{ folder: project }: Asker,
	asks: string,
	own?: number,
): Words {
	const short = shortIn(project);
	const outside = changes.filter(({ path, to }) =>
		[path, to].some((one) => one !== undefined && short(one) === one),
	).length;
	const n = changes.length;
	const all = outside > 0 && outside === n;
	const wide = folder !== undefined && placeOf(folder, short);
	return {
		// The more that is asked for comes first to the eye: it is not the one change that is shown.
		title: `${asks} to ${doTo(changes)}${wide ? " and for a whole folder" : all ? " outside the project folder" : ""}`,
		...(n > 0
			? {
					changes: changes.map((one) => ({
						path: nameOfChange(one, short),
						...didTo(one),
						difference: one.difference,
					})),
				}
			: {
					subject: "The runtime did not say which files.",
					subjectName: "Change",
				}),
		agentSigns: { changes: own },
		facts: [
			// It reaches further than the change that is shown, and comes before anything that a low window cuts off.
			...(wide
				? [
						{
							name: "Folder",
							lead: `all of ${wide}.`,
							value:
								"The agent can then change and delete anything there without asking.",
						},
					]
				: []),
			...(outside > 0 && !all
				? [
						{
							name: "Where",
							value: `${outside} of these ${n} files ${outside === 1 ? "is" : "are"} outside the project folder.`,
						},
					]
				: []),
			...(under === "full"
				? [ASKS_ANYWAY]
				: under === "project" &&
						all &&
						(folder === undefined ||
							(folder !== "" && short(folder) === folder))
					? // Where they are says why it is asked: the title does, or the folder.
						[]
					: [
							{
								name: "Limits",
								value:
									under === undefined
										? "Studio was not told which ones this session has."
										: under === "project"
											? `${quoted(under)} lets the agent change files in the project folder only.`
											: `${quoted(under)} changes no file without your answer.`,
							},
						]),
		],
		does: {
			once: wide
				? opens(folder)
				: `Makes ${n === 1 ? "this change" : `these ${n || ""} changes`.replace("  ", " ")} and no other.`,
		},
		// It holds for longer than once, and says so before anything else.
		labels: wide ? { once: "Allow the whole folder" } : undefined,
		holds: {
			once: wide ? "this session, no Revoke" : undefined,
			session:
				n === 0
					? "any later change"
					: `${n === 1 ? "this file" : `these ${n} files`}, any change`,
		},
		// Nobody can tell what "for this session" would hold beside a folder that is open from then on.
		covers: wide
			? undefined
			: {
					what: `any later change to ${count(n, "this file", "files").replace(/^\d/, "these $&")}`,
				},
		rest: wide ? opens(folder) : FOR_THIS_CHANGE,
	};
}
/** What it does to a file that is no change of what stands in it, and whose lines all come or all go. */
function didTo({ kind, to }: Changed) {
	switch (kind) {
		case "add":
			return { did: "new file", whole: "added" } as const;
		case "delete":
			return { did: "deleted", whole: "removed" } as const;
		case "update":
		case undefined:
			return { did: to ? "moved" : undefined };
		default:
			return { did: `“${kind}”, which Studio does not know` };
	}
}

const USE_THE_NETWORK = "Use the network";

/** What Codex can ask for, in words, and anything else as it stands: nothing that is asked for is left out. */
const WRITE = "Write anywhere in ";
const READ = "Read ";
/** Also one that is asked for in a form that the window does not know. */
const isOfNetwork = (one: string) =>
	one === USE_THE_NETWORK || /^network\b/.test(one);
/** A folder or a file in words. A name that could pass for words of Studio's, or for two names, stands in quotes. */
const placeOf = (path: string, short: (path: string) => string) => {
	if (path === "") return "a folder that was not named";
	const name = short(path);
	const own = /[,;] | in /.test(name) ? JSON.stringify(name) : asName(name);
	// One in the project's folder says that: "out" by itself reads as a word.
	return name === ""
		? "the project folder"
		: name === path
			? own
			: `${own}, in the project folder`;
};
function permissionsIn(
	asked: unknown,
	short: (path: string) => string,
	/** Where a path begins that does not say so. */
	folder?: string,
	at: readonly string[] = [],
): string[] {
	const here = at.join(".");
	const place = (path: string) => placeOf(from(path, folder), short);
	if (asked === null || asked === undefined) return [];
	if (here === "network.enabled" && typeof asked === "boolean")
		return asked ? [USE_THE_NETWORK] : [];
	if (Array.isArray(asked))
		return asked.flatMap((one) => {
			const { path, access } =
				here === "fileSystem.write" || here === "fileSystem.read"
					? { path: one, access: at[1] }
					: here === "fileSystem.entries"
						? entryIn(one)
						: {};
			return typeof path === "string" && access === "write"
				? `${WRITE}${place(path)}`
				: typeof path === "string" && access === "read"
					? `${READ}${place(path)}`
					: `${here}: ${textOf(one)}`;
		});
	if (typeof asked === "object")
		return Object.entries(asked).flatMap(([name, value]) =>
			permissionsIn(value, short, folder, [...at, name]),
		);
	return [`${here}: ${asked}`];
}
/** The other form that Codex has for a folder. One that says anything more stands as it is. */
function entryIn(one: unknown): { path?: unknown; access?: unknown } {
	const { path: at, access, ...more } = { ...(one as Record<string, unknown>) };
	const { type, path, ...rest } = { ...(at as Record<string, unknown>) };
	return type === "path" && Object.keys({ ...more, ...rest }).length === 0
		? { path, access }
		: {};
}
/** A path that begins in a folder, from the start of the disk on. */
const from = (path: string, folder?: string) => {
	if (folder === undefined || /^(?:[\\/~]|[a-z]:[\\/])/i.test(path))
		return path;
	const rest = path.replace(/^\.(?:[\\/]|$)/, "");
	// The whole disk is a folder too, and ends as it begins.
	return rest === ""
		? folder
		: `${folder}${/[\\/]$/.test(folder) ? "" : "/"}${rest}`;
};

/** From the project's folder on, where it is in there: nothing for the folder itself. One with a step back in it stays as it is. */
export const shortIn = (folder: string) => (path: string) => {
	if (path === folder) return "";
	const inside =
		path.startsWith(`${folder}/`) || path.startsWith(`${folder}\\`);
	return inside && !/(^|[\\/])\.\.([\\/]|$)/.test(path)
		? path.slice(folder.length + 1)
		: path;
};

/** What a request says beside its title: nothing of what it leaves open, nor of Studio's own count. */
function told(says: unknown) {
	if (typeof says !== "object" || says === null) return says;
	const all = Object.entries(says).filter(
		([name, value]) => name !== "agent_signs" && value !== null,
	);
	return all.length > 0 ? Object.fromEntries(all) : undefined;
}
