// The marks that say "an agent did this" (docs/design/design-system.md, sections 5.3 and 6): the unseen mark before a
// tab's or a row's name, and the badge on what an agent pointed at. (The change marker, a bar for a track or a panel in a data
// view, is not here: every reader of the first two rounds took the bar for a cursor, a handle or a scrollbar and its corner tag
// for an "ask the AI" button. It comes back with the first data view that has tracks and panels, drawn and read there.) Both
// name their actor in words for assistive technology; the shape and the agent tone are the sighted person's second signal
// beside the colour. Forced colours drops backgrounds, so the mark's sparkle is drawn in the system colour CanvasText there: the shape
// stays, and the glyph beside it and the name say who.
import { Sparkles, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ActorGlyph, actorInLine, agentName, type ShownActor } from "./actors";

/**
 * An error line: the warning glyph, then the words, in every theme. The danger colour is the second signal, never the only
 * one: under forced colours it is dropped, and for a person who cannot tell it from the words around it the glyph is what
 * says "this went wrong". It names itself as an alert.
 */
export function ErrorLine({
	children,
	className,
	glyphClassName,
	id,
}: {
	children: ReactNode;
	className?: string;
	glyphClassName?: string;
	/** For a container that is described by this message (`aria-describedby`). */
	id?: string;
}) {
	return (
		<p
			id={id}
			role="alert"
			className={cn("flex items-start gap-1.5 text-danger", className)}
		>
			<TriangleAlert
				aria-hidden
				className={cn(
					"mt-px size-4 shrink-0 forced-colors:text-[color:CanvasText]",
					glyphClassName,
				)}
			/>
			<span>{children}</span>
		</p>
	);
}

/**
 * What stands for a loading placeholder under forced colours: the word "Loading…" in the system's grey text. The placeholder's
 * fill and pulse are dropped there and an outline would read as a box with nothing in it, so the boxes are hidden
 * (`forced-colors:hidden`) and this word takes their place. In the normal themes it is not drawn.
 */
export function LoadingWord({ className }: { className?: string }) {
	return (
		<span
			aria-hidden
			data-slot="loading-word"
			className={cn(
				// The text colour of the system, not a colour of its own: the operator saw GrayText in a colour that read as a link.
				"hidden text-[color:CanvasText] forced-colors:block",
				className,
			)}
		>
			Loading…
		</span>
	);
}

/** What was done: a change to something that was there, an agent making something new, a person's tab that an agent opened. */
export type ChangeVerb = "changed" | "opened" | "created";

/**
 * The one quiet word a row carries after its name beside the unseen mark: "changed", "opened", or "new" for what an agent
 * made (the readers guessed at the sparkle and the dot alone: "made by AI?", "unsaved?"; words settle it, as "in view" did).
 */
export function unseenWord(verb: ChangeVerb = "changed"): string {
	return verb === "created" ? "new" : verb;
}

/** Who did it, as a clause: "changed by Agent 1", "changed outside Studio", "opened by you", "created by Agent 1", "changed by an unknown actor". */
export function changeName(
	actor: ShownActor,
	verb: ChangeVerb = "changed",
): string {
	if (actor.kind === "outside")
		return actor.reportedBy
			? `${verb}, reported by ${agentName(actor.reportedBy)}`
			: `${verb} outside Studio`;
	return `${verb} by ${actorInLine(actor)}`;
}

/** The accessible name of an unseen mark: "changed by Agent 1, not yet viewed", "created by Agent 1, not yet viewed". */
export function unseenName(
	actor: ShownActor,
	verb: ChangeVerb = "changed",
): string {
	return `${changeName(actor, verb)}, not yet viewed`;
}

/** The name and tooltip of an unseen mark: "Changed by Agent 1 · not yet viewed", "Created by Agent 1 · not yet viewed". */
export function changedTitle(
	actor: ShownActor,
	options: { unseen?: boolean; verb?: ChangeVerb } = {},
): string {
	const clause = changeName(actor, options.verb);
	const sentence = clause.charAt(0).toUpperCase() + clause.slice(1);
	return options.unseen ? `${sentence} · not yet viewed` : sentence;
}

/**
 * Whether a change by this actor has a mark before the name: an agent's session, or a change that a session's runtime reported.
 * A change by anyone else (a tool, a job, outside Studio, an actor not known) has none: a row says it by its word alone, a tab
 * shows nothing and its name and tooltip say it. A dot is for unsaved edits and nothing else: five readers of five, over two
 * rounds, could not say whether the dot before a name meant "unsaved" or "unseen", and both of the last two read "not the agent"
 * from the sparkle that was missing.
 */
export const hasUnseenMark = (actor: ShownActor) =>
	actor.kind === "agent" ||
	(actor.kind === "outside" && Boolean(actor.reportedBy));

/**
 * The mark before a tab's or an Explorer row's name: an agent changed or opened it and the person has not looked. An agent's
 * session is the `Sparkles` glyph, filled, 12 px, in the agent tone; a change that a session's runtime reported keeps its own
 * form from the actors table, the outlined `Sparkles` in quieter words, at the same size. Under forced colours the shape stays
 * and takes the system's text colour. For anyone else's change (a job, a tool, a change outside Studio, an actor not known) it
 * draws nothing (`hasUnseenMark` says which): the word on a row and the name and tooltip of a tab say it, and a dot is for
 * unsaved edits alone. Its name is "changed by Agent 1, not yet viewed", which reads on in a row's or a tab's name, and its
 * tooltip the same words as a sentence: "Changed by Agent 1 · not yet viewed".
 */
export function UnseenMark({
	actor,
	verb = "changed",
	className,
	decorative = false,
}: {
	actor: ShownActor;
	verb?: ChangeVerb;
	className?: string;
	/** The place that holds it says the words already (a button named from it): the mark is only a picture there. */
	decorative?: boolean;
}) {
	if (!hasUnseenMark(actor)) return null;
	const title = changedTitle(actor, { unseen: true, verb });
	const name = unseenName(actor, verb);
	// A picture of words that something else says still has its tooltip for the pointer.
	const words = decorative
		? ({ "aria-hidden": true, title } as const)
		: ({ role: "img", "aria-label": name, title } as const);
	return (
		<span
			{...words}
			data-slot="unseen-mark"
			data-shape="glyph"
			className={cn("inline-flex shrink-0", className)}
		>
			<Sparkles
				aria-hidden
				className={cn(
					"size-3 forced-colors:text-[color:CanvasText]",
					actor.kind === "agent" ? "fill-current text-agent" : "text-quiet",
				)}
			/>
		</span>
	);
}

/** What the badge says: "Agent 1 points here". With the sparkle alone the three readers took "Agent 1" for "the agent is working on this now". */
const pointsHereWords = (actor: Extract<ShownActor, { kind: "agent" }>) =>
	`${agentName(actor)} points here`;

/** The badge's words as a name begins with them: "Agent 1 points here", "Agent 2 points here (external)". */
export const pointsHere = (actor: Extract<ShownActor, { kind: "agent" }>) =>
	`${pointsHereWords(actor)}${actor.external ? " (external)" : ""}`;

/**
 * The badge on a tab and an Explorer row that an agent pointed at (`workspace.highlight`). It moves nothing and goes when
 * the person shows the resource. The sparkle and "Agent 1 points here" are visible; `short` shows the sparkle and the number
 * only, where there is no room. Its name begins with what it shows (a name has to contain the visible words): "Agent 1 points
 * here", and, when it is given what it points at (`target`), "Agent 1 points here, to umap-embedding.csv".
 */
export function HighlightBadge({
	actor,
	target,
	short = false,
	className,
	decorative = false,
}: {
	actor: Extract<ShownActor, { kind: "agent" }>;
	/** What it points at, for its name: "umap-embedding.csv". */
	target?: string;
	short?: boolean;
	className?: string;
	/** The part that holds it says the words already (a row or a tab named from it): the badge is only a picture there. */
	decorative?: boolean;
}) {
	const words = target
		? `${pointsHere(actor)}, to ${target}`
		: pointsHere(actor);
	return (
		<span
			{...(decorative
				? ({ "aria-hidden": true, title: words } as const)
				: ({ role: "img", "aria-label": words, title: words } as const))}
			data-slot="highlight-badge"
			className={cn(
				// Under forced colours the wash is dropped, so the badge keeps its outline.
				"inline-flex h-4 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-xs bg-agent-wash px-1 text-xs font-medium leading-none text-agent forced-colors:border",
				className,
			)}
		>
			<ActorGlyph actor={actor} className="size-3" />
			<span aria-hidden>
				{short ? actor.started > 1 && actor.number : pointsHereWords(actor)}
			</span>
		</span>
	);
}
