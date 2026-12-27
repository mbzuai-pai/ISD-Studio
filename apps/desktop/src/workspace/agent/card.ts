// The words of a request on its card, by what is asked (docs/design/workspace-interaction.md, section 4), and the same on its record.
// Each kind says what allowing it does. What Studio does not know of a request it says, or it leaves the line out.
import {
	inOneParagraph,
	type LimitsId,
	type RequestAnswer,
	type RequestCardProps,
	signsOfRequest,
} from "@/design-system/components";
import type { About, Changed } from "./about";
import type { Request } from "./session";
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
	| "onceDoes"
	| "without"
> & {
	/** Under the answers at rest, where the session is no answer. */
	rest?: RequestCardProps["scope"];
	/** What an approval for the session covers, and whether that is each time without limits. */
	covers?: Parameters<typeof forThisSession>[0];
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
const count = (n: number, one: string, more: string) =>
	n === 1 ? one : `${n} ${more}`;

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
			return {
				...filesOf(about, under, by, own),
				title: `${asks} to ${doTo(about.changes)}`,
			};
		case "permissions":
			return {
				title: `${asks} for wider limits`,
				subject: permissionsIn(about.asked, short).join("\n") || request.says,
				subjectName: "Permissions",
				agentSigns: signs,
				facts: [
					{
						name: "Needs",
						value: "all of this, for every command until this turn ends.",
					},
				],
				labels: { once: "Allow for this turn" },
				onceDoes:
					"Every command can do all of this without asking, until this turn ends.",
				without: { session: "For longer, change the session's limits" },
				rest: ["It ends with this turn. You cannot allow a part of it alone."],
			};
		case "tool": {
			const input = textOf(about.input);
			return {
				title: `${asks} to use a tool`,
				subject: [inOneParagraph(command), input].filter(Boolean).join("\n"),
				subjectName: "Tool",
				headed: true,
				agentSigns: signs,
				facts: [
					{
						name: "Needs",
						value: `your answer. What a tool does is not held by ${under === "full" ? "any limits" : `the limits of ${quoted(under)}`}, and Studio cannot tell it beforehand.`,
					},
				],
				onceDoes: `Uses this tool once${input ? ", with this input" : ""}.`,
				labels: { session: "Allow this tool for the session" },
				covers: { of: "the", what: "this tool, with any input" },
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
						name: "Needs",
						value:
							"an answer in words, and Studio cannot give one from here yet.",
					},
				],
				// A yes answers nothing, and the runtime would take it for an answer.
				without: { once: null, session: null, deny: null },
				labels: request.answers?.includes("deny")
					? undefined
					: { stop: "Stop the turn" },
				rest: ["Stop the turn, then write your answer in a message."],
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
									name: "Needs",
									value:
										"your answer: Studio's own tools ask before they replace or remove your work, under any limits.",
								},
							],
				without: { session: "Not offered for replacing a version" },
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
				facts: [
					{
						name: "Needs",
						value: "your answer. Studio cannot say what allowing it does.",
					},
				],
				onceDoes: "Allows it once. Studio cannot say what that does.",
			};
	}
}

function commandWords(
	about: Extract<About, { kind: "command" }>,
	request: Asked,
	by: Asker,
	asks: string,
): Words {
	const { command, own, under } = request;
	const signs = { subject: own };
	const short = shortIn(by.folder);
	const { how, within, host } = about;
	const free = `This one command can then change any file and use the network.`;
	const runsIn = about.folder
		? short(about.folder) === about.folder
			? [{ name: "Runs in", value: about.folder }]
			: [
					{
						name: "Runs in",
						value: short(about.folder)
							? `${short(about.folder)}, in the project folder`
							: "the project folder",
						full: about.folder,
					},
				]
		: request.about
			? []
			: [
					{
						name: "Runs in",
						value: "the project folder",
						full: by.folder,
					},
				];
	const limits = `the limits of ${quoted(under)}`;
	const beyond = (again = "") => ({
		name: "Needs",
		value:
			under === "full"
				? "your answer: the runtime asks, though nothing is confined under “No limits”."
				: `to run${again && " again"} without ${limits}${again}. ${free}`,
	});
	switch (how) {
		case "start":
			return {
				title: `${asks} to run a command`,
				subject: command,
				agentSigns: signs,
				facts: [beyond(), ...runsIn],
				onceDoes: under === "full" ? undefined : ONCE_WITHOUT_LIMITS,
				covers: { what: "exactly this command", free: true },
				rest: NOT_WITH_A_KEY,
			};
		case "rerun":
			return {
				title: `${asks} to run a command again`,
				subject: command,
				agentSigns: signs,
				facts: [
					beyond(
						host
							? `, which kept it from ${host}`
							: ", which stopped it the first time",
					),
					...runsIn,
				],
				onceDoes:
					"Runs this once more, without limits: it can change any file and use the network.",
				covers: { what: "exactly this command", free: true },
				rest: NOT_WITH_A_KEY,
			};
		case "sub-command":
			return {
				title: `${asks} to run a part of a command`,
				subject: command,
				agentSigns: signs,
				facts: [
					beyond(),
					...(within ? [{ name: "Part of", value: within }] : []),
					...runsIn,
				],
				onceDoes: ONCE_WITHOUT_LIMITS,
				covers: { what: "exactly this part", free: true },
				rest: NOT_WITH_A_KEY,
			};
		case "input":
			return {
				title: `${asks} to type into a running command`,
				subject: command,
				subjectName: "Input",
				agentSigns: signs,
				facts: [
					{
						name: "Into",
						value: within ?? "a command that runs. Studio was not told which.",
					},
				],
				onceDoes:
					"Types this, once. What comes of it is up to the command that gets it.",
				without: { session: "Only once: it depends on the command" },
				rest: ["What comes of it is up to the command that gets it."],
			};
		case "connection":
			return {
				title: `${asks} to reach an address`,
				subject: host ?? command,
				subjectName: "Address",
				facts: [
					{
						name: "Needs",
						value: `the network, for this address. ${under === "full" ? "Your own Codex settings may keep it off" : `The limits of ${quoted(under)} keep it off`}.`,
					},
					{
						name: "For",
						value:
							about.command ??
							"a command that runs. Studio was not told which.",
					},
				],
				onceDoes: "Lets it reach this address, this one time.",
				labels: { session: "Allow this address for the session" },
				covers: {
					of: "the",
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
				facts: [
					{
						name: "Needs",
						value: "your answer. Studio does not know what is asked of it.",
					},
					...runsIn,
				],
				onceDoes: "Allows it once. Studio cannot say what that does.",
			};
	}
}

/** The whole of a request's card but what is done with its answer. */
export function cardOf(
	request: Asked,
	by: Asker & {
		/** The limits that are chosen for the next turn, where they end what is allowed until then. */
		tighter: string;
	},
) {
	const { rest, covers, without = {}, ...words } = wordsOf(request, by);
	const signs = signsOfRequest(words);
	const takes =
		request.answers ?? (["once", "session", "deny", "stop"] as const);
	/** Beside what the runtime takes: a yes that answers nothing is no answer, and no approval is kept of what has a sign in it. */
	const offered = (answer: RequestAnswer) =>
		takes.includes(answer) &&
		!(answer === "once" && without.once !== undefined) &&
		!(answer === "session" && (!covers || signs.any));
	const no = {
		once: "Not offered for this request",
		session: signs.any
			? ONLY_ONCE[signs.by ?? "unknown"]
			: "Not offered for this request",
		deny: "Not offered for this request",
		stop: "Not offered for this request",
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

function filesOf(
	{ changes, folder }: Extract<About, { kind: "files" }>,
	under: LimitsId,
	{ folder: project }: Asker,
	own?: number,
): Omit<Words, "title"> {
	const short = shortIn(project);
	const outside = changes.filter(({ path, to }) =>
		[path, to ?? path].some((one) => short(one) === one),
	).length;
	const these = count(changes.length, "this file", "files");
	const removes = changes.some(({ kind }) => kind === "delete");
	const wide = folder && (short(folder) || "the project folder");
	const needs = [
		outside === 0
			? under === "ask"
				? "your answer: “Ask first” changes no file without it."
				: "to change files in the project folder."
			: outside === changes.length
				? "to write outside the project folder."
				: `to write outside the project folder, for ${outside} of these ${changes.length} files.`,
		wide && `It also asks to write anywhere in ${wide} from then on.`,
	];
	return {
		...(changes.length > 0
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
		facts: [{ name: "Needs", value: needs.filter(Boolean).join(" ") }],
		onceDoes: wide
			? `Makes ${changes.length === 1 ? "this change" : "these changes"}. The agent may then write in ${wide} without asking.`
			: `Makes ${changes.length === 1 ? "this change" : `these ${changes.length} changes`} and no other.`,
		labels: {
			session: `Allow ${changes.length === 1 ? "this file" : "these files"} for the session`,
		},
		without: {
			session: removes
				? "Not offered for deleting a file"
				: wide
					? "Not offered for a whole folder"
					: "Not offered for this change",
		},
		covers: {
			of: "the",
			what: `any later change to ${changes.length === 1 ? these : `these ${these}`}`,
		},
		rest: FOR_THIS_CHANGE,
	};
}

/** What Codex can ask for, in words, and anything else as it stands: nothing that is asked for is left out. */
function permissionsIn(
	asked: unknown,
	short: (path: string) => string,
	at: readonly string[] = [],
): string[] {
	const here = at.join(".");
	if (asked === null || asked === undefined || asked === false) return [];
	if (here === "network.enabled") return ["Use the network"];
	if (Array.isArray(asked))
		return asked.flatMap((one) =>
			typeof one === "string" && here === "fileSystem.write"
				? `Write in ${short(one) || "the project folder"}`
				: typeof one === "string" && here === "fileSystem.read"
					? `Read ${short(one) || "the project folder"}`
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

/** What a request says beside its title: nothing of what it leaves open, nor of Studio's own count. */
function told(says: unknown) {
	if (typeof says !== "object" || says === null) return says;
	const all = Object.entries(says).filter(
		([name, value]) => name !== "agent_signs" && value !== null,
	);
	return all.length > 0 ? Object.fromEntries(all) : undefined;
}
