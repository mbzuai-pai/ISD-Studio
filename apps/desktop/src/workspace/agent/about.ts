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
} from "@/agent-bridge/types";
import type { FollowedRequest, FollowedTurn, Item, ItemOf } from "./follow";

export type Changed = {
	path: string;
	/** "add", "delete" or "update", as the runtime says it. */
	kind?: string;
	/** Where it moves the file. */
	to?: string;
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
			/** The host that it wants to reach. */
			host?: string;
	  }
	| {
			kind: "files";
			changes: readonly Changed[];
			/** A folder that it wants to write in from then on. */
			folder?: string;
	  }
	| { kind: "permissions"; asked: unknown }
	| { kind: "tool"; tool: string; server?: string; input?: unknown }
	/** Something that has to be written or chosen, and that no yes can answer. */
	| { kind: "question" }
	/** Studio's own question, and any that this window does not know: it has its title. */
	| { kind: "other" };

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
			return {
				kind: "command",
				how,
				command: detail.command ?? ran?.start?.command ?? undefined,
				folder: detail.cwd ?? ran?.start?.cwd ?? undefined,
				host: detail.network?.host,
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
		case "permissions":
			return {
				kind: "permissions",
				asked: (asked.detail as PermissionsDetail).permissions,
			};
		case "tool": {
			const { tool, server, arguments: input } = asked.detail as ToolDetail;
			return tool
				? { kind: "tool", tool, server: server ?? undefined, input }
				: { kind: "other" };
		}
		case "mcp-elicitation": {
			const { tool, server, meta } = asked.detail as McpElicitationDetail;
			// Whether a tool may be used, asked in the form of a form: a yes answers it. Any other form has to be filled in.
			return tool
				? {
						kind: "tool",
						tool,
						server: server ?? undefined,
						input: (meta as { tool_params?: unknown } | null)?.tool_params,
					}
				: { kind: "question" };
		}
		case "user-input":
			return { kind: "question" };
		default:
			return { kind: "other" };
	}
}

/** The changes with the difference of each, which a request leaves out. */
export const changesOf = (
	asked: readonly FileChange[],
	known: readonly FileChange[] = [],
): Changed[] =>
	asked.flatMap(({ path, kind, move_to, diff }) =>
		path
			? [
					{
						path,
						kind: kind ?? undefined,
						to: move_to ?? undefined,
						difference:
							diff ??
							known.find((one) => one.path === path && one.kind === kind)
								?.diff ??
							undefined,
					},
				]
			: [],
	);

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
				? about.changes
						.map(({ path, to }) =>
							to ? `${short(path)} → ${short(to)}` : short(path),
						)
						.join("\n")
				: title;
		case "tool":
			return about.server ? `${about.server}: ${about.tool}` : about.tool;
		default:
			return title;
	}
}
