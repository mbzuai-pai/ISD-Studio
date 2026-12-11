// Who did something (docs/design/design-system.md, section 3, "Actors"). Every place that shows a change names its
// actor with a glyph and words, and a colour that never carries it alone: the agent tone for a session, quieter words for
// everyone else.
import {
	Cog,
	FileQuestion,
	Sparkles,
	SquareTerminal,
	User,
} from "lucide-react";
import { cn } from "@/lib/utils";

export type Actor =
	/** The person. */
	| { kind: "user" }
	/** An agent session. The tag ("s1") is always part of the label; `external` marks a session of an agent outside Studio. */
	| { kind: "agent"; tag: string; external?: boolean }
	/** The CLI, the Python client, the REST interface, an MCP server outside a session. */
	| { kind: "tool"; name?: string }
	/** A job or a migration of Studio: "Studio · job 14". */
	| { kind: "studio"; detail?: string }
	/** A change Studio found in the folder: "Reported by Agent · s1" when that session's runtime reported it. */
	| { kind: "outside"; reportedBy?: string };

/** How an actor is written: "You", "Agent · s1", "Local tool", "Studio · job 14", "Reported by Agent · s1". */
export function actorLabel(actor: Actor): string {
	switch (actor.kind) {
		case "user":
			return "You";
		case "agent":
			return `Agent · ${actor.tag}${actor.external ? " (external)" : ""}`;
		case "tool":
			return actor.name ? `Local tool · ${actor.name}` : "Local tool";
		case "studio":
			return actor.detail ? `Studio · ${actor.detail}` : "Studio";
		case "outside":
			return actor.reportedBy
				? `Reported by Agent · ${actor.reportedBy}`
				: "Changed outside Studio";
	}
}

/** Whether the actor takes the agent tone: only a session does, and only together with its glyph or the word "Agent". */
export function isAgentTone(actor: Actor): boolean {
	return actor.kind === "agent";
}

/** The class that colours the actor's glyph and words: the agent tone for a session, quieter words for the rest. */
export function actorTextClass(actor: Actor): string {
	if (actor.kind === "agent") return "text-agent";
	if (actor.kind === "user") return "text-chalk";
	return "text-quiet";
}

/** The class that colours the actor's bar or dot. */
export function actorFillClass(actor: Actor): string {
	return actor.kind === "agent" ? "bg-agent" : "bg-quiet";
}

/** The actor's Lucide glyph, 16 px by default; `aria-hidden`, because the words always sit beside it. */
export function ActorGlyph({
	actor,
	className,
}: {
	actor: Actor;
	className?: string;
}) {
	const Glyph = {
		user: User,
		agent: Sparkles,
		tool: SquareTerminal,
		studio: Cog,
		outside:
			actor.kind === "outside" && actor.reportedBy ? Sparkles : FileQuestion,
	}[actor.kind];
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
}: {
	actor: Actor;
	className?: string;
}) {
	return (
		<span className={cn("inline-flex items-center gap-1", className)}>
			<ActorGlyph actor={actor} className="size-3.5" />
			<span className={cn("min-w-0", actorTextClass(actor))}>
				{actorLabel(actor)}
			</span>
		</span>
	);
}
