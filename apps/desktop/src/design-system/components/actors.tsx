// Who did something (docs/design/design-system.md, section 3, "Actors"). Every place that shows a change names its
// actor with a glyph and words, and a colour that never carries it alone: the agent tone for a session, quieter words for
// everyone else.
import {
	Cog,
	FileQuestion,
	type LucideIcon,
	Sparkles,
	SquareTerminal,
	User,
} from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Who a change is shown as. This is a display model and not the protocol's `Actor` (`workspace-protocol/types.ts`: `person`,
 * `local`, `agent`, `studio`, with a session ID): it needs the session's number and whether the session is external, and it
 * folds a revision's `observed_actor` into "Reported by". Mapping one to the other needs the session list, which the protocol
 * does not hold, so the shell does it: `person` is `user`, `local` is `tool`, `agent` is `agent` with its number and
 * `external` from the list, a `studio` revision of `files.changed` is `outside` (with `reportedBy` only when `observed_actor`
 * is an agent: "probably", never as certain, ADR 0003 section 3) and any other `studio` is `studio`. An actor of a kind the
 * reader does not know (the protocol accepts any string there, and shows an unknown kind as unknown) is `unknown`.
 */
export type ShownActor =
	/** The person. */
	| { kind: "user" }
	/** An agent session. `external` marks a session of an agent outside Studio. */
	| ({ kind: "agent"; external?: boolean } & ShownSession)
	/** The CLI, the Python client, the REST interface, an MCP server outside a session. */
	| { kind: "tool"; name?: string }
	/** A job or a migration of Studio: "Studio · job 14". */
	| { kind: "studio"; detail?: string }
	/** A change Studio found in the folder: "Reported by Agent 1" when that session's runtime reported it. */
	| { kind: "outside"; reportedBy?: ShownSession }
	/** An actor the protocol's reader does not know (a newer Studio's): "Unknown", in quieter words, with the question-mark glyph. */
	| { kind: "unknown" };

/** What the name of a session is made of. */
export type ShownSession = {
	/** Its place in the order in which the project's sessions were started, from 1. */
	number: number;
	/** How many the project has started so far. It never becomes less: a session that is gone counts, so a number once shown stays. */
	started: number;
};

/**
 * What a session is called, everywhere: "Agent" while it is the only one its project has started, and from the second on
 * "Agent 1" and "Agent 2", the first included. To a biologist "s1" is a sample or a supplementary figure, so the number is never
 * alone or lettered.
 */
export function agentName({ number, started }: ShownSession): string {
	return started > 1 ? `Agent ${number}` : "Agent";
}

/** How an actor is written: "You", "Agent 1", "Local tool", "Studio · job 14", "Reported by Agent 1", "Unknown". */
export function actorLabel(actor: ShownActor): string {
	switch (actor.kind) {
		case "user":
			return "You";
		case "agent":
			return `${agentName(actor)}${actor.external ? " (external)" : ""}`;
		case "tool":
			return actor.name ? `Local tool · ${actor.name}` : "Local tool";
		case "studio":
			return actor.detail ? `Studio · ${actor.detail}` : "Studio";
		case "outside":
			return actor.reportedBy
				? `Reported by ${agentName(actor.reportedBy)}`
				: "Changed outside Studio";
		case "unknown":
			return "Unknown";
	}
}

/**
 * How an actor is written in the middle of a line, after "by": "you" and "an unknown actor", where `actorLabel` is written for
 * the start of one ("You", "Unknown"). The rest read the same in both places.
 */
export function actorInLine(actor: ShownActor): string {
	if (actor.kind === "user") return "you";
	if (actor.kind === "unknown") return "an unknown actor";
	return actorLabel(actor);
}

/** Whether the actor takes the agent tone: only a session does, and only together with its glyph or the word "Agent". */
export function isAgentTone(actor: ShownActor): boolean {
	return actor.kind === "agent";
}

/** The class that colours the actor's glyph and words: the agent tone for a session, quieter words for the rest. */
export function actorTextClass(actor: ShownActor): string {
	if (actor.kind === "agent") return "text-agent";
	if (actor.kind === "user") return "text-chalk";
	return "text-quiet";
}

/** The actor's Lucide glyph. */
export const glyphOf = (actor: ShownActor): LucideIcon =>
	({
		user: User,
		agent: Sparkles,
		tool: SquareTerminal,
		studio: Cog,
		outside:
			actor.kind === "outside" && actor.reportedBy ? Sparkles : FileQuestion,
		unknown: FileQuestion,
	})[actor.kind];

/** The same as it is drawn, 16 px by default; `aria-hidden`, because the words always sit beside it. */
export function ActorGlyph({
	actor,
	className,
}: {
	actor: ShownActor;
	className?: string;
}) {
	const Glyph = glyphOf(actor);
	return (
		<Glyph
			aria-hidden
			// Forced colours keeps an SVG's own colour, which was chosen for a ground that is no longer there.
			className={cn(
				"size-4 shrink-0",
				actorTextClass(actor),
				"forced-colors:text-[color:CanvasText]",
				className,
			)}
		/>
	);
}

/** The glyph and the words together, as in a peek's "Last change" line. */
export function ActorLabel({
	actor,
	className,
	label,
}: {
	actor: ShownActor;
	className?: string;
	/** Other words than `actorLabel(actor)`, where the place has said "changed" already ("Outside Studio" under "Last change"). */
	label?: string;
}) {
	return (
		<span className={cn("inline-flex items-center gap-1", className)}>
			<ActorGlyph actor={actor} className="size-3.5" />
			<span className={cn("min-w-0", actorTextClass(actor))}>
				{label ?? actorLabel(actor)}
			</span>
		</span>
	);
}
