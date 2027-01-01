// What a request is about, in the window's own terms. What the request leaves out is looked up in the turn, at the thing that it
// names; what neither has is left out here too, for the window makes nothing up.
import type {
	AgentSigns,
	CommandDetail,
	FileChange,
	FileChangeDetail,
	McpElicitationDetail,
	PermissionsDetail,
	ToolDetail,
	UserInputDetail,
	WorkspaceDetail,
} from "@/agent-bridge/types";
import {
	hiddenIn,
	inOneParagraph,
	mayHideAPart,
} from "@/design-system/components";
import type { FollowedRequest, FollowedTurn, Item, ItemOf } from "./follow";
import { linesOf, textOf } from "./plain";

export type Changed = {
	/** Left out where the runtime named no file: a change that nobody can place is a change all the same. */
	path?: string;
	/** "add", "delete" or "update", as the runtime says it. */
	kind?: string;
	/** Where it moves the file. */
	to?: string;
	/** Of a file that is new, or that goes, all that stands in it; of any other a difference with a sign before each line. */
	difference?: string;
};
export type About =
	| {
			kind: "command";
			how: NonNullable<CommandDetail["about"]>;
			/** Left out where nobody said it: then the title is all there is. */
			command?: string;
			/** The folder it runs in. */
			folder?: string;
			/** The host that it wants to reach, and over what: "socks5". */
			host?: string;
			protocol?: string;
			/** What it wants beside that, as the runtime has it: more access than the turn has. */
			wants?: unknown;
			/** Where it runs, if that is not this computer as it is. */
			environment?: string;
			/** The command that runs already, of which this is a part, or that gets this as its input. */
			within?: string;
			/** The last lines that it printed before it was to get this input. */
			said?: string;
	  }
	| {
			kind: "files";
			changes: readonly Changed[];
			/** A folder that it wants to write in from then on. */
			folder?: string;
	  }
	| {
			kind: "permissions";
			asked: unknown;
			/** Where a path in it that does not say so begins. */
			folder?: string;
	  }
	| {
			kind: "tool";
			/** Left out where the runtime did not name it: then `says` is what the question said of it. */
			tool?: string;
			server?: string;
			/** Left out where nobody told it, which is not the same as none. */
			input?: unknown;
			says?: string;
	  }
	/** Something that has to be written or chosen, and that no yes can answer: what is asked, and an address that it names. */
	| {
			kind: "question";
			/** Each with its choices, a line for each. */
			asks: readonly string[];
			/** One of the answers should be known to nobody else. */
			secret?: boolean;
			/** The IDs of what is asked, where words answer it and its turn goes on: of each question the same ones, for the agent reads them. */
			takes?: readonly string[];
			/** It is one question, and one of its choices answers it whole: the question as it is asked without them. */
			choice?: { question: string; of: readonly Choice[] };
	  }
	/** Studio's own question, before one of its tools changes something of the person's. */
	| {
			kind: "workspace";
			/** "replaces your v1 of Figure-2", where the service says it. */
			before?: string;
			facts: readonly { name: string; value: string }[];
	  }
	/**
	 * So is this one: an agent asks to run a job, or to cancel one. The title says which, in a sentence; `given` is what the agent gives
	 * with it. Of one that is to be cancelled it is known whether it waits or runs, and since when.
	 */
	| {
			kind: "job";
			does: "run" | "cancel";
			given?: string;
			state?: "queued" | "running";
			started?: number;
	  }
	/** Any that this window does not know: it has its title, and what else it says as it says it. */
	| { kind: "other"; says?: unknown };

export type Act = ItemOf<"command" | "tool" | "files">;
const isAct = (item: Item): item is Act =>
	item.kind === "command" || item.kind === "tool" || item.kind === "files";

/**
 * What the agent does in the turn that a request is about: the one that it names. A question of an MCP server names none: then it is
 * the call of that tool that was under way, if there was one and no other.
 */
export function actOf(
	request: FollowedRequest,
	turn: FollowedTurn | undefined,
): Act | undefined {
	const { asked } = request;
	const acts = turn?.items.filter(isAct) ?? [];
	if (asked.item_id !== null)
		return acts.find(({ id }) => id === asked.item_id);
	const calls = callsOf(request, turn);
	return calls.length === 1 ? calls[0] : undefined;
}
/** The calls that a question of an MCP server can be about: all of the tool that it names that were under way. */
export function callsOf(
	{ asked, at }: FollowedRequest,
	turn: FollowedTurn | undefined,
): readonly Act[] {
	const { tool, server } = asked.detail as McpElicitationDetail;
	return asked.kind !== "mcp-elicitation" || asked.item_id !== null
		? []
		: (turn?.items.filter(isAct) ?? []).filter(
				(act) =>
					act.kind === "tool" &&
					act.start?.tool === tool &&
					act.start?.server === server &&
					act.at <= at &&
					(!act.end || act.end.at >= at),
			);
}

/** What a tool got when it was called. */
const givenTo = (act: Act | undefined) =>
	(act?.kind === "tool" ? act.start?.arguments : undefined) ?? undefined;

/** The last three lines that a command printed: most likely what it asks. */
const lastOf = (output: string) =>
	output
		.split("\n")
		.filter((line) => line.trim())
		.slice(-3)
		.join("\n");

export function aboutOf(
	request: FollowedRequest,
	turn: FollowedTurn | undefined,
): About {
	const { asked } = request;
	const act = actOf(request, turn);
	switch (asked.kind) {
		case "command": {
			const detail = asked.detail as CommandDetail;
			const how = detail.about ?? "start";
			// One that may run again names no command: it is the one that ran.
			const ran =
				(how === "start" || how === "rerun") && act?.kind === "command"
					? act
					: undefined;
			const into = !ran && act?.kind === "command" ? act : undefined;
			return {
				kind: "command",
				how,
				command: detail.command || ran?.start?.command || undefined,
				folder: detail.cwd ?? ran?.start?.cwd ?? undefined,
				host: detail.network?.host || undefined,
				protocol: detail.network?.protocol || undefined,
				wants: detail.permissions ?? undefined,
				environment: detail.environment || undefined,
				within: into?.start?.command || undefined,
				said: (how === "input" && into && lastOf(into.output)) || undefined,
			};
		}
		case "file-change": {
			const detail = asked.detail as FileChangeDetail;
			const known = (act?.kind === "files" && act.data.changes) || [];
			return {
				kind: "files",
				changes: changesOf(detail.changes ?? known, known),
				folder: detail.grant_root ?? undefined,
			};
		}
		case "permissions": {
			const { permissions, cwd } = asked.detail as PermissionsDetail;
			return {
				kind: "permissions",
				asked: permissions,
				folder: cwd ?? undefined,
			};
		}
		case "tool": {
			const { tool, server, arguments: input } = asked.detail as ToolDetail;
			return tool
				? {
						kind: "tool",
						tool,
						server: server ?? undefined,
						input: input ?? givenTo(act),
					}
				: { kind: "other", says: asked.detail };
		}
		case "mcp-elicitation": {
			const { tool, server, meta, message, url } =
				asked.detail as McpElicitationDetail;
			const { requested_schema: form } = asked.detail as McpElicitationDetail;
			const { codex_approval_kind: approves, tool_params: input } = {
				...(meta as {
					codex_approval_kind?: unknown;
					tool_params?: unknown;
				} | null),
			};
			// Whether a tool may be used, asked in the form of a form: a yes answers it, also where nobody could tell which tool.
			// Any other form has to be filled in.
			return tool || approves === "mcp_tool_call"
				? {
						kind: "tool",
						tool: tool || undefined,
						server: server || undefined,
						input: input ?? givenTo(act),
						says: (!tool && message) || undefined,
					}
				: {
						kind: "question",
						asks: [message, url, ...fieldsOf(form)].flatMap((one) => one || []),
					};
		}
		case "workspace": {
			const { command, targets } = asked.detail as WorkspaceDetail;
			const asks = (command ?? {}) as Record<string, unknown>;
			const { name, op } = asks;
			const does = JOBS.get(op);
			if (does) {
				const { op: _, state, started_at, ...given } = asks;
				const started = Date.parse(String(started_at));
				const isKnown = state === "queued" || state === "running";
				const all = {
					...given,
					...(!isKnown && { state }),
					...(Number.isNaN(started) && { started_at }),
				};
				return {
					kind: "job",
					does,
					given: givenToJob(asked.title, all, targets ?? []) || undefined,
					...(isKnown && { state }),
					...(!Number.isNaN(started) && { started }),
				};
			}
			return {
				kind: "workspace",
				before: TAKES_AWAY[String(op ?? name)],
				facts: [
					{ name: "Command", of: command },
					{ name: "Changes", of: targets },
				].flatMap(({ name, of }) => {
					const value = saysAll(asked.title, of) ? "" : linesOf(of);
					return value ? [{ name, value }] : [];
				}),
			};
		}
		case "user-input": {
			const questions = (asked.detail as UserInputDetail).questions ?? [];
			return {
				kind: "question",
				asks: questions.map(questionOf),
				...takenAs(questions),
				secret:
					questions.some(
						(one) => (one as { isSecret?: unknown } | null)?.isSecret === true,
					) || undefined,
			};
		}
		default:
			// One of a later bridge: its kind is none of these.
			return { kind: "other", says: request.asked.detail };
	}
}

const JOBS = new Map<unknown, "run" | "cancel">([
	["jobs.submit", "run"],
	["jobs.cancel", "cancel"],
]);
/**
 * What a job is given, and what the sentence over it does not say already: that one names what is run, how much of it and where, and
 * what is read or cancelled by its kind and number.
 */
function givenToJob(
	title: string,
	args: Record<string, unknown>,
	targets: readonly unknown[],
) {
	const { operation: _, parameters, ...more } = args;
	// One after the other and not as one object: two of a name are two.
	const given = [
		...Object.entries((parameters as object | undefined) ?? {}),
		...Object.entries(more),
	];
	const { job_ids: jobs } = { ...(parameters as { job_ids?: unknown } | null) };
	const isSaidOf = ([name, value]: [string, unknown]) =>
		Object.hasOwn(SAID, name) && title.includes(SAID[name](value));
	const unsaid = targets.filter(
		(one) => !isCut(one) && !isNamedIn(title, one) && !isJobOf(jobs, one),
	);
	const others = unsaid.length > 0 ? [...unsaid, ...targets.filter(isCut)] : [];
	return [
		...given.flatMap(([name, value]) =>
			value === undefined || isSaidOf([name, value])
				? []
				: isSequences(value)
					? []
					: // Of many jobs the sentence says how many there are. Their numbers take a line, and not one each.
						[
							linesOf({
								[name]: name === "job_ids" ? inALine(value) : value,
							}),
						],
		),
		...given.flatMap(([, value]) => (isSequences(value) ? rowsOf(value) : [])),
		...(others.length > 0 ? [linesOf({ uses: others })] : []),
	].join("\n");
}
const inALine = (value: unknown) =>
	Array.isArray(value) && value.every((one) => typeof one !== "object")
		? // The sentence counts each of them once.
			[...new Set(value)].join(", ")
		: value;
/** How the sentence has what a job is given (`workspace/words.py`): that is not said again. */
const SAID: Record<string, (value: unknown) => string> = {
	model: (value) => `with ${value} (`,
	sae: (value) => `of the ${value} dictionary`,
	feature: (value) => `feature ${value} `,
	dataset_id: (value) => `on dataset ${value} (`,
	artifact_id: (value) => `in artifact ${value} to`,
	job_ids: (value) =>
		`of jobs ${Array.isArray(value) ? value.join(", ") : value}, on`,
	// Left to Studio, it is what the sentence says.
	device: (value) =>
		`, on this computer's ${value === "auto" ? "" : value === "cpu" ? "CPU." : value === "mps" ? "GPU." : `GPU (${value}).`}`,
};
/** "dataset 7" in the title is isd://…/dataset/7, in whichever version it is pinned. */
function isNamedIn(title: string, target: unknown) {
	const [, kind, id] =
		/^isd:\/\/[^/]+\/([a-z-]+)\/([^/?#]+)(?:\?[^#]*)?$/.exec(String(target)) ??
		[];
	return (
		kind !== undefined &&
		new RegExp(
			`\\b${kind}s? (?:\\d+(?:,| and) )*${id.replace(/\W/g, "\\$&")}(?!\\w)`,
		).test(title)
	);
}
/** One of the jobs that are listed by their numbers. */
const isJobOf = (jobs: unknown, target: unknown) => {
	const [, id] = /\/job\/(\d+)$/.exec(String(target)) ?? [];
	return Array.isArray(jobs) && jobs.some((one) => String(one) === id);
};
type Sequence = { id: string; sequence: string };
/** Where the service has shortened a list, a line in it says by how many. */
const CUT = /^… (\d+) more …$/;
const isCut = (one: unknown) => typeof one === "string" && CUT.test(one);
/** Somewhere in it a list is. */
export const hasCut = (value: unknown): boolean =>
	typeof value === "object" && value !== null
		? Object.values(value).some(hasCut)
		: isCut(value);
const isSequences = (value: unknown): value is (Sequence | string)[] =>
	Array.isArray(value) &&
	value.some((one) => typeof one !== "string") &&
	value.every((one) =>
		typeof one === "string"
			? CUT.test(one)
			: typeof one?.id === "string" &&
				typeof one.sequence === "string" &&
				Object.keys(one).length === 2,
	);
/** So many are shown where the card has not got all of them: a longer piece of the list would pass for the whole. */
const SOME = 3;
/** What they are the sentence says. */
function rowsOf(list: readonly (Sequence | string)[]) {
	const all = list.filter((one) => typeof one !== "string");
	const cut = list.reduce(
		(n, one) => n + (typeof one === "string" ? Number(CUT.exec(one)?.[1]) : 0),
		0,
	);
	const some = cut > 0 ? all.slice(0, SOME) : all;
	return [
		...some.map(({ id, sequence }) => linesOf({ [id]: sequence })),
		...(cut > 0
			? [`… ${all.length - some.length + cut} more, not shown here …`]
			: []),
	];
}

/** Of Studio's own commands those that take something away: "changes" would be too small a word for it. */
const TAKES_AWAY: Partial<Record<string, string>> = {
	delete: "deletes something of yours",
	"artifacts.remove": "removes something of yours",
};
/**
 * Whether the title has all of it already: a command that is no more than its first word, "delete" in "Delete Figure-2", or one thing
 * that is all that it names after that. Anything else is shown: two names in a title can read as one, and nothing that is asked is
 * left out.
 */
function saysAll(title: string, one: unknown) {
	const [does, ...names] = title.split(" ");
	if (Array.isArray(one))
		return one.length === 0 || (one.length === 1 && one[0] === names.join(" "));
	const { name, ...rest } = (one ?? {}) as { name?: unknown };
	return (
		typeof name === "string" &&
		name !== "" &&
		Object.keys(rest).length === 0 &&
		(does === name ||
			does === name.replace(/^./, (first) => first.toUpperCase()))
	);
}
/** What can be chosen, by its name, and what the agent says of it. */
export type Choice = { label: string; says?: string };
/** How the questions are answered. A secret has no place in the message box, and one without an ID of its own nowhere to go to. */
function takenAs(questions: readonly unknown[]) {
	const takes = questions.flatMap((one) => {
		const { id, isSecret } = { ...(one as Record<string, unknown> | null) };
		return typeof id === "string" && id !== "" && isSecret !== true ? [id] : [];
	});
	if (takes.length === 0 || new Set(takes).size !== questions.length) return;
	return {
		takes,
		choice: questions.length === 1 ? choiceOf(questions[0]) : undefined,
	};
}
/**
 * The choices, where a press on one can answer: the question takes one of them, each has a name of its own, and nothing in any of them
 * has to be shown with a sign. Else they stand as they came, and the answer is written.
 */
function choiceOf(one: unknown) {
	const { question, options, multiSelect } = {
		...(one as Record<string, unknown> | null),
	};
	if (typeof question !== "string" || !question.trim()) return;
	if (multiSelect === true || !Array.isArray(options)) return;
	const of = options.map((one): Choice | undefined => {
		const { label, description, ...rest } = {
			...(one as Record<string, unknown> | null),
		};
		return typeof label === "string" &&
			label.trim() !== "" &&
			(description == null || typeof description === "string") &&
			Object.keys(rest).length === 0
			? { label, says: description || undefined }
			: undefined;
	});
	const texts = of.flatMap((one) => [one?.label ?? "", one?.says ?? ""]);
	return of.length > 0 &&
		of.every((one) => one !== undefined) &&
		new Set(of.map(({ label }) => label)).size === of.length &&
		!texts.some((text) => hiddenIn(text, true) > 0 || mayHideAPart(text))
		? { question, of }
		: undefined;
}

/** A question with its choices, a line for each. One that reads otherwise stands as it came: nothing that is asked is left out. */
function questionOf(one: unknown): string {
	const { question, header, options, multiSelect } = {
		...(one as {
			question?: unknown;
			header?: unknown;
			options?: unknown;
			multiSelect?: unknown;
		} | null),
	};
	const asked = question || header;
	if (typeof asked !== "string") return linesOf(one);
	return [
		asked,
		...(Array.isArray(options) ? options : []).map(choice),
		...(multiSelect === true ? ["More than one can be chosen."] : []),
	].join("\n");
}
const choice = (one: unknown) => {
	const { label, description, ...more } = {
		...(one as { label?: unknown; description?: unknown } | null),
	};
	const words = [label, description].filter(Boolean).map(textOf);
	if (words.length === 0) return `• ${inOneParagraph(textOf(one))}`;
	const rest = Object.keys(more).length > 0 ? ` (${linesOf(more)})` : "";
	return `• ${inOneParagraph(words.join(": ") + rest)}`;
};
/** What can be chosen in a field of a form, in the words that it has for each. */
function choicesOf(field: unknown): string | undefined {
	const {
		enum: values,
		oneOf,
		anyOf,
	} = {
		...(field as { enum?: unknown; oneOf?: unknown; anyOf?: unknown } | null),
	};
	const all = [values, oneOf, anyOf].find(Array.isArray);
	return all
		?.map((one) => {
			const { title, const: value } = {
				...(one as { title?: unknown; const?: unknown } | null),
			};
			return inOneParagraph(textOf(title ?? value ?? one));
		})
		.join(", ");
}
/** What a form asks for: the name of each field, and what it says of itself. */
function fieldsOf(form: unknown): string[] {
	const { properties } = { ...(form as { properties?: unknown } | null) };
	if (typeof properties !== "object" || properties === null) return [];
	const fields = Object.entries(properties).map(([name, field]) => {
		const { title, description, items } = { ...field };
		const one = choicesOf(field);
		const several = choicesOf(items);
		return choice({
			label: title || name,
			description: [
				description,
				one && `one of ${one}`,
				several && `any of ${several}`,
			]
				.filter(Boolean)
				.map(textOf)
				.join(", "),
		});
	});
	return fields.length > 0 ? [`It asks for:\n${fields.join("\n")}`] : [];
}

/** Codex tells where it moves a file, and writes the same under the difference. */
const withoutMove = (diff: string, to?: string | null) => {
	const end = `\n\nMoved to: ${to}`;
	return to && diff.endsWith(end) ? diff.slice(0, -end.length) : diff;
};
/**
 * The bridge puts a mark before every line of a file that is new, or that goes. Without them it is the file itself. A text that has it
 * before some lines only came without, and those are the file's own.
 */
const withoutMarks = (diff: string, kind?: string | null) => {
	const mark = { add: "+", delete: "-" }[kind ?? ""];
	if (!mark) return diff;
	const lines = diff.split("\n");
	const end = lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
	return lines.slice(0, end).every((line) => line.startsWith(mark))
		? lines.map((line) => line.slice(1)).join("\n")
		: diff;
};
/** The changes with the difference of each, which a request leaves out. */
export const changesOf = (
	asked: readonly FileChange[],
	known: readonly FileChange[] = [],
): Changed[] =>
	asked.map(({ path, kind, move_to, diff }) => {
		const difference =
			diff ??
			known.find((one) => path && one.path === path && one.kind === kind)?.diff;
		return {
			path: path || undefined,
			kind: kind ?? undefined,
			to: move_to || undefined,
			difference:
				difference == null
					? undefined
					: withoutMarks(withoutMove(difference, move_to), kind),
		};
	});

/**
 * How many of the signs of a hidden part in the text at `path` the agent wrote itself: none where the bridge counted and found none
 * there, and nothing where it could not tell.
 */
export const signsAt = (
	signs: readonly AgentSigns[] | null | undefined,
	...path: (string | number)[]
) =>
	signs?.find(
		({ at }) =>
			at.length === path.length && at.every((key, i) => key === path[i]),
	)?.count ?? (signs ? 0 : undefined);

/** The reason that the agent gave for it. */
export const reasonOf = ({ detail }: FollowedRequest["asked"]) =>
	(detail as { reason?: string | null }).reason ?? undefined;

const NO_TOOL = "a tool that was not named";
/** A name that could pass for two, or for the words beside it, stands in quotes. */
export const asName = (name: string) =>
	/[\p{Cc}\p{Zl}\p{Zp}"]| → |^\s|\s$/u.test(name) ? JSON.stringify(name) : name;
/** What a change is to be known by: the path, and where the file goes. */
export const nameOfChange = (
	{ path, to }: Changed,
	short: (path: string) => string,
) =>
	[
		path === undefined
			? "a file that was not named"
			: asName(short(path) || path),
		to && asName(short(to) || to),
	]
		.filter(Boolean)
		.join(" → ");

/** How it is named in one line, where its field has it: what is asked for, and never what Studio makes of it. */
export function subjectOf(
	about: About,
	title: string,
	short: (path: string) => string,
): string {
	switch (about.kind) {
		case "command":
			return about.command ?? title;
		case "files":
			return about.changes.length > 0
				? about.changes.map((one) => nameOfChange(one, short)).join("\n")
				: title;
		case "tool":
			return [about.server, about.tool ?? NO_TOOL].filter(Boolean).join(": ");
		case "question":
			return about.asks.join("\n") || title;
		default:
			return title;
	}
}
