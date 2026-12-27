// The words of a request on its card, by what is asked (docs/design/workspace-interaction.md, section 4), and the same on its record.
// Each kind says what allowing it does. What Studio does not know of a request it says, or it leaves the line out.
import {
	type Exceptions,
	inOneParagraph,
	type LimitsId,
	type RequestAnswer,
	type RequestCardProps,
	signsOfRequest,
} from "@/design-system/components";
import type { About, Changed } from "./about";
import type { Approval, Request, Turn } from "./session";
import {
	FOR_THIS_CHANGE,
	forThisSession,
	limitsOf,
	NOT_WITH_A_KEY,
	ONCE_WITHOUT_LIMITS,
	ONLY_ONCE,
} from "./words";

/** What a card and a record say of a request, beside who asks and when. */
type Words = Pick<
	RequestCardProps,
	| "title"
	| "subject"
	| "subjectName"
	| "headed"
	| "changes"
	| "facts"
	| "agentSigns"
	| "prose"
	| "labels"
	| "does"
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
	covers?: Parameters<typeof forThisSession>[0] & { where?: string };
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

const quoted = (under: LimitsId) => `“${limitsOf(under).label}”`;
const limitsNow = (under: LimitsId) =>
	`this session's limits (${quoted(under)})`;
const count = (n: number, one: string, more: string) =>
	n === 1 ? one : `${n} ${more}`;
/** What a runtime asks though there are no limits that would make it ask. */
const ASKS_ANYWAY = {
	name: "Limits",
	value: "none, under “No limits”. The runtime asks all the same.",
};
const WHICH_COMMAND =
	"a command that is running now. Studio was not told which.";

export function wordsOf(request: Asked, by: Asker): Words {
	const about = aboutIn(request);
	const asks = `${by.name} (${by.runtime.name}) asks`;
	const { command, own, under } = request;
	const signs = { subject: own };
	const short = shortIn(by.folder);
	switch (about.kind) {
		case "command":
			return commandWords(about, request, by, asks);
		case "files":
			return filesOf(about, under, by, asks, own);
		case "permissions": {
			const all = permissionsIn(about.asked, short);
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
						value: writes
							? "Writing includes changing and deleting what is there."
							: "",
					},
				],
				labels: { once: "Allow for this turn" },
				does: {
					once: "Every command can do all of this without asking, until this turn ends.",
				},
				holds: { once: "every command" },
				without: {
					session: "Only for this turn: it cannot be allowed for longer",
				},
				rest: [
					"You cannot allow a part of it alone. Deny it and say what you would allow: the agent can then ask for that.",
				],
			};
		}
		case "tool": {
			const input = linesOf(about.input);
			return {
				title: `${asks} to use a tool`,
				subject: [inOneParagraph(command), input].filter(Boolean).join("\n"),
				subjectName: "Tool",
				headed: true,
				agentSigns: signs,
				facts: [
					{
						name: "Limits",
						value: `${under === "full" ? "none, under “No limits”" : "they hold commands, not tools"}. Studio cannot tell in advance what this tool does.`,
					},
				],
				does: {
					once: `Uses this tool once${input ? ", with this input" : ""}.`,
				},
				holds: {
					once: input ? "with this input" : undefined,
					session: "with any input",
				},
				covers: { what: "this tool, with any input" },
			};
		}
		case "question":
			return {
				title: `${asks} a question`,
				subject: about.asks.join("\n\n") || request.says,
				subjectName: "Question",
				prose: true,
				facts: [
					{
						name: "To answer",
						value:
							"write in the message box. Sending it ends this turn, and the agent goes on with your answer.",
					},
				],
				// A yes answers nothing, and the runtime would take it for an answer.
				without: { once: null, session: null, deny: null },
				...(request.answers?.includes("deny")
					? undefined
					: {
							labels: { stop: "Stop the turn" },
							does: {
								stop: "Stops the agent without an answer. You can still write one afterwards.",
							},
						}),
				rest: [
					"What the agent did so far stays, also when your answer ends the turn.",
				],
			};
		case "workspace":
			return {
				title: `Studio asks before ${by.name} ${about.before ?? "changes something of yours"}`,
				subject: command,
				subjectName: "Change",
				agentSigns: signs,
				facts:
					about.facts.length > 0
						? about.facts
						: [
								{
									name: "Rule",
									value:
										"Studio's own tools ask before they replace or remove your work, under any limits.",
								},
							],
				without: { session: "Replacing a version can only be allowed once" },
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
				holds: { once: "effect not known" },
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

function commandWords(
	about: Extract<About, { kind: "command" }>,
	request: Asked,
	by: Asker,
	asks: string,
): Words {
	const { command, own, under } = request;
	const signs = { subject: own };
	const short = shortIn(by.folder);
	const { how, within, host, said } = about;
	const folder = about.folder ?? (request.about ? undefined : by.folder);
	const inside =
		folder === undefined || short(folder) === folder
			? folder
			: short(folder)
				? `${short(folder)}, in the project folder`
				: "the project folder";
	const runsIn =
		folder === undefined || inside === undefined
			? []
			: [
					{
						name: "Runs in",
						value: inside,
						full: inside === folder ? undefined : folder,
					},
				];
	const free = (what: string) => ({
		what: `exactly this ${what}`,
		where: inside && `started in ${inside}`,
		free: true,
	});
	/** The one thing to know of it comes first, and stands out. */
	const beyond = (what: string, kept = "") =>
		under === "full"
			? ASKS_ANYWAY
			: {
					name: "Needs",
					lead: `no limits for this ${what}.`,
					value: `It can then change any file and use the network.${kept}`,
				};
	/** On the answers themselves: "without limits". */
	const holds = (what: string) => ({
		once: under === "full" ? undefined : "without limits",
		session:
			under === "full" ? `exactly this ${what}` : "each time without limits",
	});
	switch (how) {
		case "start":
			return {
				title: `${asks} to run a command`,
				subject: command,
				agentSigns: signs,
				facts: [beyond("one command"), ...runsIn],
				does: under === "full" ? undefined : { once: ONCE_WITHOUT_LIMITS },
				holds: holds("command"),
				covers: free("command"),
				rest: NOT_WITH_A_KEY,
			};
		case "rerun":
			return {
				title: `${asks} to run a command again`,
				subject: command,
				agentSigns: signs,
				facts: [
					beyond(
						"one command",
						host
							? ` This session's limits kept it from ${host}.`
							: " This session's limits stopped it the first time.",
					),
					...runsIn,
				],
				does: {
					once: "Runs this once more, without limits: it can change any file and use the network.",
				},
				holds: holds("command"),
				covers: free("command"),
				rest: NOT_WITH_A_KEY,
			};
		case "sub-command":
			return {
				title: `${asks} to run a part of a command`,
				subject: command,
				inLine: within && `${command} · part of ${within}`,
				agentSigns: signs,
				facts: [
					...(within ? [{ name: "Part of", value: within, mono: true }] : []),
					beyond("part"),
					...runsIn,
				],
				does: {
					once: ONCE_WITHOUT_LIMITS,
					deny: "This part does not run. The command goes on without it, or fails.",
				},
				holds: holds("part"),
				covers: free("part"),
				rest: NOT_WITH_A_KEY,
			};
		case "input": {
			const typed = typedIn(command);
			return {
				title: `${asks} to type into a running command`,
				subject: typed?.text ?? command,
				inLine: within && `${typed?.text ?? command} · into ${within}`,
				subjectName: "Input",
				agentSigns: signs,
				facts: [
					...(typed?.ends ? [{ name: "Then", value: typed.ends }] : []),
					within
						? { name: "Into", value: within, mono: true }
						: { name: "Into", value: WHICH_COMMAND },
					...(said ? [{ name: "It printed", value: said, mono: true }] : []),
				],
				does: {
					once: "Types this, once. What happens next depends on that command.",
				},
				without: { session: "Typing can only be allowed once" },
				rest: [
					"What happens next depends on the command that gets it. To type something else, deny this and say what.",
				],
			};
		}
		case "connection":
			return {
				title: `${asks} to reach an address`,
				subject: host ?? command,
				subjectName: "Address",
				facts: [
					about.command
						? { name: "For", value: about.command, mono: true }
						: { name: "For", value: WHICH_COMMAND },
					{
						name: "Blocked by",
						value:
							under === "full"
								? "perhaps your own Codex settings: under “No limits” Studio keeps no command off the network."
								: `${limitsNow(under)}, which keep commands off the network.`,
					},
				],
				does: {
					once: "Allows this connection only. The next one to this address asks again.",
				},
				holds: {
					once: "this connection",
					session: about.command ? "from this command" : "from any command",
				},
				covers: {
					what: about.command
						? "this address, from exactly this command"
						: "this address, from any command",
				},
			};
		default:
			return {
				title: `${asks} about a command`,
				subject: command,
				agentSigns: signs,
				facts: [UNKNOWN, ...runsIn],
				does: { once: "Allows it once. Studio cannot say what that does." },
			};
	}
}

/**
 * What the keys are that a runtime wants to type, from its own line for it: "write_stdin --session-id 1 'y⏎'". Nothing where that line
 * reads otherwise: then it is shown as it is.
 */
export function typedIn(
	command: string,
): { text: string; ends?: string } | undefined {
	const [, word] =
		/^write_stdin(?: --session-id \S+)? ([\s\S]+)$/.exec(command) ?? [];
	if (word === undefined) return;
	// One word as a shell has it, in single quotes or in none. A quote in it breaks it in pieces, `'"'"'`, that are put together again.
	const quote = `'"'"'`;
	const inside = /^'[\s\S]*'$/.test(word)
		? word.slice(1, -1).replaceAll(quote, "\0")
		: /^[\w@%+=:,./-]+$/.test(word)
			? word
			: undefined;
	if (inside === undefined || /'/.test(inside)) return;
	const keys = inside.replaceAll("\0", "'").replace(/\r\n?/g, "\n");
	if (keys === "") return;
	if (keys === "\n") return { text: "Return" };
	return keys.endsWith("\n")
		? { text: keys.slice(0, -1), ends: "presses Return" }
		: { text: keys, ends: "does not press Return" };
}

/** What a session's approval lets happen, as its list says it. */
export function approvedAs(
	one: Pick<Approval, "command" | "about" | "under" | "own"> & {
		ended?: boolean;
		mark?: string;
	},
	by: Asker,
) {
	const { subject, covers } = wordsOf(one, by);
	const { what = "this", where, free } = covers ?? {};
	const all = [what, where, !one.ended && free && UNLIMITED_EACH_TIME]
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

/** What the person let every command of a turn do beyond the session's limits: "Use the network", "Write in /data/shared". */
export const grantedIn = (turn: Turn, by: Pick<Asker, "folder">) => [
	...new Set(
		allowedIn(turn, "permissions").flatMap(({ about, says, command }) => {
			const all = permissionsIn(about.asked, shortIn(by.folder));
			return all.length > 0 ? all : [says ?? command];
		}),
	),
];

/** The addresses that the person let it reach. */
export const reachedIn = (turn: Turn) => [
	...new Set(
		allowedIn(turn, "command").flatMap(({ about }) =>
			about.how === "connection" && about.host ? [about.host] : [],
		),
	),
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
		turn:
			granted.length > 0
				? { network: granted.includes(USE_THE_NETWORK) }
				: undefined,
	};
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
	const { kind } = aboutIn(request);
	const takes =
		request.answers ?? (["once", "session", "deny", "stop"] as const);
	/** Beside what the runtime takes: a yes that answers nothing is no answer, and no approval is kept of what has a sign in it. */
	const offered = (answer: RequestAnswer) =>
		takes.includes(answer) &&
		!(answer === "once" && without.once !== undefined) &&
		!(answer === "session" && (!covers || signs.any));
	const no = {
		once: "Cannot be allowed here",
		session: signs.any
			? ONLY_ONCE[signs.by ?? "unknown"]
			: "This can only be allowed once",
		deny: "Cannot be denied alone",
		stop: "Use Stop to end the turn",
		...without,
	};
	return {
		...words,
		facts: [
			...words.facts,
			// It matters to whoever decides that nobody said what it is for.
			...(request.reason === "" &&
			["command", "files", "permissions", "tool"].includes(kind)
				? [{ name: "Reason", value: "The agent gave none." }]
				: []),
		],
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

function filesOf(
	{ changes, folder }: Extract<About, { kind: "files" }>,
	under: LimitsId,
	{ folder: project }: Asker,
	asks: string,
	own?: number,
): Words {
	const short = shortIn(project);
	const outside = changes.filter(({ path, to }) =>
		[path, to ?? path].some((one) => short(one) === one),
	).length;
	const n = changes.length;
	const all = outside > 0 && outside === n;
	const removes = changes.some(({ kind }) => kind === "delete");
	const wide = folder && (short(folder) || "the project folder");
	return {
		title: `${asks} to ${doTo(changes)}${all ? " outside the project folder" : ""}`,
		...(n > 0
			? {
					changes: changes.map(({ path, to, kind, difference }) => ({
						path: to ? `${short(path)} → ${short(to)}` : short(path),
						did:
							kind === "add"
								? "new file"
								: kind === "delete"
									? "deleted"
									: to
										? "moved"
										: undefined,
						difference,
					})),
				}
			: {
					subject: "The runtime did not say which files.",
					subjectName: "Change",
				}),
		agentSigns: { changes: own },
		facts: [
			...(outside > 0 && !all
				? [
						{
							name: "Where",
							value: `${outside} of these ${n} files ${outside === 1 ? "is" : "are"} outside the project folder.`,
						},
					]
				: []),
			under === "full"
				? ASKS_ANYWAY
				: {
						name: "Limits",
						value:
							under === "project"
								? `${quoted(under)} lets the agent change files in the project folder only.`
								: `${quoted(under)} changes no file without your answer.`,
					},
			...(wide
				? [
						{
							name: "Also",
							value: `asks to write anywhere in ${wide} from then on, without asking. That includes changing and deleting what is there.`,
						},
					]
				: []),
		],
		does: {
			once: wide
				? `Makes ${n === 1 ? "this change" : "these changes"}. The agent may then write in ${wide} without asking.`
				: `Makes ${n === 1 ? "this change" : `these ${n || ""} changes`.replace("  ", " ")} and no other.`,
		},
		holds: {
			once: wide
				? "and any in that folder"
				: n === 0
					? undefined
					: n === 1
						? "this change"
						: `these ${n} changes`,
			session: "any later change",
		},
		without: {
			session: wide
				? "There is no other way to allow this"
				: removes
					? "Deleting can only be allowed once"
					: "This can only be allowed once",
		},
		covers: {
			what: `any later change to ${count(n, "this file", "files").replace(/^\d/, "these $&")}`,
		},
		rest: FOR_THIS_CHANGE,
	};
}

const USE_THE_NETWORK = "Use the network";

/** What Codex can ask for, in words, and anything else as it stands: nothing that is asked for is left out. */
const WRITE = "Write anywhere in ";
function permissionsIn(
	asked: unknown,
	short: (path: string) => string,
	at: readonly string[] = [],
): string[] {
	const here = at.join(".");
	/** One in the project's folder says that: "out" by itself reads as a word. */
	const place = (path: string) => {
		const name = short(path);
		return name === ""
			? "the project folder"
			: name === path
				? path
				: `${name}, in the project folder`;
	};
	if (asked === null || asked === undefined || asked === false) return [];
	if (here === "network.enabled") return [USE_THE_NETWORK];
	if (Array.isArray(asked))
		return asked.flatMap((one) =>
			typeof one === "string" && here === "fileSystem.write"
				? `${WRITE}${place(one)}`
				: typeof one === "string" && here === "fileSystem.read"
					? `Read ${place(one)}`
					: `${here}: ${textOf(one)}`,
		);
	if (typeof asked === "object")
		return Object.entries(asked).flatMap(([name, value]) =>
			permissionsIn(value, short, [...at, name]),
		);
	return [`${here}: ${asked}`];
}

/** From the project's folder on, where it is in there: nothing for the folder itself. One with a step back in it stays as it is. */
export const shortIn = (folder: string) => (path: string) => {
	if (path === folder) return "";
	const inside =
		path.startsWith(`${folder}/`) || path.startsWith(`${folder}\\`);
	return inside && !/(^|[\\/])\.\.([\\/]|$)/.test(path)
		? path.slice(folder.length + 1)
		: path;
};

/** Anything as text, without what is empty in it. */
export function textOf(value: unknown): string {
	if (value === null || value === undefined) return "";
	if (typeof value === "string") return value;
	return JSON.stringify(value, null, 2);
}

/**
 * What a tool is given, a line for each: "collection: Riboswitches". It is read faster than code and says no less: a value that
 * could pass for a line of its own, or for another kind of value, stays as code has it.
 */
export function linesOf(value: unknown, before = ""): string {
	if (typeof value !== "object" || value === null)
		return typeof value === "string" ? plainly(value) : (textOf(value) ?? "");
	const list = Array.isArray(value);
	return Object.entries(value)
		.map(([name, one]) => {
			const key = `${before}${list ? "-" : `${plainly(name)}:`}`;
			if (typeof one !== "object" || one === null)
				return `${key} ${one === null ? "null" : linesOf(one)}`;
			if (Object.keys(one).length === 0) return `${key} ${JSON.stringify(one)}`;
			return `${key}\n${linesOf(one, `${before}  `)}`;
		})
		.join("\n");
}
/** Words as they are, and in quotes what is no plain word: with a line's end, a space at an end, a quote, or a number in letters. */
const plainly = (text: string) =>
	/[\p{Cc}\u2028\u2029]|^\s|\s$|^["-]|: |^(?:true|false|null|-?\d+(?:\.\d+)?)?$/u.test(
		text,
	)
		? JSON.stringify(text)
		: text;

/** What a request says beside its title: nothing of what it leaves open, nor of Studio's own count. */
function told(says: unknown) {
	if (typeof says !== "object" || says === null) return says;
	const all = Object.entries(says).filter(
		([name, value]) => name !== "agent_signs" && value !== null,
	);
	return all.length > 0 ? Object.fromEntries(all) : undefined;
}
