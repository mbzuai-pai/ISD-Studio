// The marks that say "somebody else did this" (docs/design/design-system.md, sections 5.3 and 6): the unseen mark before a
// tab's or a row's name, the badge on what an agent pointed at, and the change marker, a bar for a track or a panel in a data
// view (never on a list row: the first readers took a bar on a row's trailing edge for a scrollbar, a flag or a second
// selection; and one fact is shown once, so a row has no glyph at its end either). All of them name their actor in words for
// assistive technology; the shape and the agent tone are the sighted person's second signal beside the colour. Forced colours drops backgrounds, so the dot and the bar redraw in the system colour
// CanvasText there: the state stays, and the glyph beside it and the name say who.
import { Sparkles, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
	ActorGlyph,
	actorFillClass,
	actorLabel,
	agentName,
	type ShownActor,
} from "./actors";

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
				"hidden text-[color:GrayText] forced-colors:block",
				className,
			)}
		>
			Loading…
		</span>
	);
}

export type ChangeVerb = "changed" | "opened";

/** Who did it, as a clause: "changed by Agent 1", "changed outside Studio", "opened by You". */
export function changeName(
	actor: ShownActor,
	verb: ChangeVerb = "changed",
): string {
	if (actor.kind === "outside")
		return actor.reportedBy
			? `${verb}, reported by ${agentName(actor.reportedBy)}`
			: `${verb} outside Studio`;
	return `${verb} by ${actorLabel(actor)}`;
}

/** The accessible name of an unseen mark: "changed by Agent 1, not yet viewed". */
export function unseenName(
	actor: ShownActor,
	verb: ChangeVerb = "changed",
): string {
	return `${changeName(actor, verb)}, not yet viewed`;
}

/** The name and tooltip of an unseen mark: "Changed by Agent 1 · not yet viewed", "Opened by Agent 1 · not yet viewed". */
export function changedTitle(
	actor: ShownActor,
	options: { unseen?: boolean; verb?: ChangeVerb } = {},
): string {
	const clause = changeName(actor, options.verb);
	const sentence = clause.charAt(0).toUpperCase() + clause.slice(1);
	return options.unseen ? `${sentence} · not yet viewed` : sentence;
}

/** Whether the actor's unseen mark is a glyph: a session's, or a change that a session's runtime reported. */
const hasGlyphMark = (actor: ShownActor) =>
	actor.kind === "agent" ||
	(actor.kind === "outside" && Boolean(actor.reportedBy));

/**
 * The mark before a tab's or an Explorer row's name: another actor changed or opened it and the person has not looked. It
 * carries the actor by shape as well as by colour (two dots of two colours were told apart by colour alone, and not at all
 * under forced colours): an agent's session is the `Sparkles` glyph, filled, 12 px, in the agent tone; a change that a
 * session's runtime reported keeps its own form from the actors table, the outlined `Sparkles` in quieter words, at the same
 * size; anyone else's (a job, a tool, a change outside Studio) is a 6 px dot in quieter words. Under forced colours the shapes
 * stay and take the system's text colour. Its name is "changed by Agent 1, not yet viewed", which reads on in a row's or a tab's name, and its tooltip the same words as a sentence: "Changed by Agent 1 · not yet viewed".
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
	const title = changedTitle(actor, { unseen: true, verb });
	const name = unseenName(actor, verb);
	// A picture of words that something else says still has its tooltip for the pointer.
	const words = decorative
		? ({ "aria-hidden": true, title } as const)
		: ({ role: "img", "aria-label": name, title } as const);
	if (hasGlyphMark(actor))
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
	return (
		<span
			{...words}
			data-slot="unseen-mark"
			data-shape="dot"
			className={cn(
				"inline-block size-[6px] shrink-0 rounded-full bg-quiet forced-colors:bg-[color:CanvasText]",
				className,
			)}
		/>
	);
}

/**
 * The badge on a tab and an Explorer row that an agent pointed at (`workspace.highlight`). It moves nothing and goes when
 * the person shows the resource. The sparkle and the session's name, "Agent 1", are visible; `short` leaves the word out and
 * shows the sparkle and "1", only where there is no room. The name says "pointed out by Agent 1".
 */
export function HighlightBadge({
	actor,
	short = false,
	className,
	decorative = false,
}: {
	actor: Extract<ShownActor, { kind: "agent" }>;
	short?: boolean;
	className?: string;
	/** The part that holds it says the words already (a tab named from it): the badge is only a picture there. */
	decorative?: boolean;
}) {
	return (
		<span
			{...(decorative
				? ({ "aria-hidden": true } as const)
				: ({
						role: "img",
						"aria-label": `pointed out by ${actorLabel(actor)}`,
					} as const))}
			data-slot="highlight-badge"
			className={cn(
				// Under forced colours the wash is dropped, so the badge keeps its outline.
				"inline-flex h-4 shrink-0 items-center gap-0.5 rounded-xs bg-agent-wash px-1 text-2xs font-medium leading-none text-agent forced-colors:border",
				className,
			)}
		>
			<ActorGlyph actor={actor} className="size-3" />
			<span aria-hidden>{short ? actor.number : agentName(actor.number)}</span>
		</span>
	);
}

/**
 * A change marker: the actor's colour as a 3 px bar on the trailing edge of the changed row or line, or, for a figure, a
 * corner tag that also carries the glyph. It is for the tracks and panels of a data view and for a figure, not for a list row.
 * Place it inside a `relative` parent; it is out of the flow. Its accessible name says who changed it.
 */
export function ChangeMarker({
	actor,
	variant = "bar",
	className,
}: {
	actor: ShownActor;
	variant?: "bar" | "corner";
	className?: string;
}) {
	if (variant === "corner")
		return (
			<span
				role="img"
				aria-label={changeName(actor)}
				data-slot="change-marker"
				data-variant="corner"
				className={cn(
					"absolute right-1 top-1 inline-flex size-5 items-center justify-center rounded-xs border border-line-2 bg-ink-2",
					className,
				)}
			>
				<ActorGlyph actor={actor} className="size-3.5" />
			</span>
		);
	return (
		<span
			role="img"
			aria-label={changeName(actor)}
			data-slot="change-marker"
			data-variant="bar"
			className={cn(
				"pointer-events-none absolute inset-y-0 right-0 w-[3px]",
				actorFillClass(actor),
				"forced-colors:bg-[color:CanvasText]",
				className,
			)}
		/>
	);
}
