// A reference as an object in a line of text or in the tray above the composer (docs/design/design-system.md, section 6;
// docs/design/workspace-interaction.md, section 1; ADR 0003, section 1). The chip is one focus stop and Enter is a click.
// Its state is one of the five that ADR 0003 names, which stay in the code. On the screen each is written in plain words and in
// a look: a reference the agent can still read as pinned is quiet and dashed ("older · v2, now v4", "removed · v2 kept"); one
// it cannot read is a warning, in the warning tone and with the warning glyph, never by colour alone ("v2 not kept", "file not
// found", "not found in this project"). The danger tone is for an error line and for an action that cannot be undone: a reader
// could not tell "the agent cannot read this" from "this destroys something". "Stale", "gone" and "unresolved" read as bread,
// as loss and as loading to the first readers, and "deleted since" and "no longer kept" could not be told apart.
//
// Every chip does something when it is activated. One that can be read (current, older, deleted since) opens what it points at,
// at the version it holds: that is the host's `onActivate`. One that cannot be read has nothing to open, so activating it shows
// its peek at once and holds it until Escape, a press elsewhere or focus leaving.
import { Crosshair, Pin, RotateCw, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { focusAfterRemoval } from "../focus";
import { ActorGlyph, actorLabel, type ShownActor } from "./actors";
import { KindIcon, type ShownKind } from "./kinds";
import { LoadingWord } from "./marks";
import { PeekCard, type PeekContent, versionWord } from "./PeekCard";
import { useDelayedFlag } from "./useDelayedFlag";

export type RefState = "current" | "stale" | "gone" | "missing" | "unresolved";

/** The words a chip adds after its label for a state that is not current. */
export function refStateText(
	state: RefState,
	version?: string,
	latest?: string,
): string | null {
	switch (state) {
		case "current":
			return null;
		case "stale":
			// "Removed": the resource is gone from the project and the pinned version is still in History, so the agent can read it.
			return latest === "deleted"
				? `removed · ${version ?? "that version"} kept`
				: `older · ${version ?? "an earlier version"}, now ${latest ?? "newer"}`;
		case "gone":
			return `${version ?? "that version"} not kept`;
		case "missing":
			return "file not found";
		case "unresolved":
			return "not found in this project";
	}
}

/** Whether the agent cannot read what the chip points at: the chip is then a warning and carries the warning glyph. */
export function refUnreadable(state: RefState): boolean {
	return state === "gone" || state === "missing" || state === "unresolved";
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * What a chip is called for assistive technology: the words that are drawn first (a name has to contain them, WCAG 2.5.3),
 * then the state, each fact once, joined with commas ("Figure-2, older, version 2, now version 4"; "Current selection,
 * RNA-001:35–52, follows what you select"; "Agent 1 marked RNA-001:35–52"). The words on the screen are the shorter form of the
 * same facts. The state is not said again by the description: that is the kind, the last change and what it means.
 */
export function refName({
	record,
	state = "current",
	version,
	latest,
	actor,
	following = false,
	pinned = false,
}: {
	record: string;
	state?: RefState;
	version?: string;
	latest?: string;
	actor?: Extract<ShownActor, { kind: "agent" }>;
	/** The selection chip: it follows the selection until it is pinned, and is kept after. */
	following?: boolean;
	pinned?: boolean;
}): string {
	const parts: string[] = [
		actor
			? `${actorLabel(actor)} marked ${record}`
			: following && !pinned
				? `Current selection, ${record}`
				: record,
	];
	if (following) parts.push(pinned ? "kept" : "follows what you select");
	switch (state) {
		case "current":
			break;
		case "stale":
			parts.push(
				latest === "deleted"
					? `removed, ${versionWord(version)} kept`
					: `older, ${version ? versionWord(version) : "an earlier version"}, now ${latest ? versionWord(latest) : "newer"}`,
			);
			break;
		case "gone":
			parts.push(`${versionWord(version)} not kept`);
			break;
		case "missing":
			parts.push("file not found");
			break;
		case "unresolved":
			parts.push("not found in this project");
			break;
	}
	return parts.join(", ");
}

/**
 * The sentence a chip's peek says about the reference when the host gives none: what its state means and which version the
 * agent reads. A peek for a state that is not current always carries one. A host that knows why (a version is copied into
 * History only up to a size limit) gives its own in `PeekContent.note`, and the component only shows it.
 */
export function refPeekNote(
	state: RefState,
	{
		label,
		version,
		latest,
	}: { label: string; version?: string; latest?: string },
): string {
	switch (state) {
		case "current":
			return `Attached as a link, not a copy. The agent reads ${version ? versionWord(version) : "it"} through Studio, and each read is shown in the conversation.`;
		case "stale":
			return latest === "deleted"
				? `${label} was removed from the project after you attached it. The agent reads ${versionWord(version)}, the one you attached, which History still holds.`
				: `The agent reads ${versionWord(version)}, the one you attached. ${capital(versionWord(latest))} is the newest.`;
		case "gone":
			return `${capital(versionWord(version))}, the one you attached, was not kept, so the agent cannot read it. Attach the current version to give it something to read.`;
		case "missing":
			return `Studio cannot find ${label} in the project folder, so the agent cannot read it. It may have been moved or renamed outside Studio.`;
		case "unresolved":
			return `${label} is not in this project, so the agent cannot read it. It may be a typo, or an ID that the agent made up.`;
	}
}

/**
 * What an unreadable state means for the agent, in the one sentence that assistive technology hears when focus lands on the chip
 * (the peek is for the eye and nothing tells a screen reader that it opened): "The agent cannot read it. Attach the current
 * version." A host that knows more gives its own in `PeekContent.consequence`. A state the agent can read has none.
 */
export function refConsequence(state: RefState): string | undefined {
	switch (state) {
		case "gone":
			return "The agent cannot read it. Attach the current version.";
		case "missing":
		case "unresolved":
			return "The agent cannot read it.";
		default:
			return undefined;
	}
}

export type RefChipProps = {
	kind: ShownKind;
	/** What the reference is called: "RNA-001", "RNA-001 Stem 3 · v1", "Agent 1". */
	label: string;
	/**
	 * The range after the label: "35–52". Shown as "RNA-001:35–52", always with an en dash, whatever dash it came with. For a base
	 * pair (`kind="pair"`) it is the two positions that pair, and the chip says what they are: "RNA-004 pair 3·21", with a middle
	 * dot, and "RNA-004 pair G3·C21" when the host gives the two bases (`bases`). A range is a stretch of nucleotides, and a reader
	 * took "3–21" with a link glyph for a hyperlinked region of 19, and "3·21" beside "3–21" for the same thing twice over.
	 */
	range?: string;
	/** A base pair's two bases, in the order of its two positions ("G", "C"): the chip says "pair G3·C21". Only for `kind="pair"`. */
	bases?: readonly [string, string];
	state?: RefState;
	/** The version the chip holds ("v2"), for the stale and gone words. */
	version?: string;
	/** What it is now ("v4", or "deleted"), for the stale words. */
	latest?: string;
	/** An agent's mark, in one form: "Agent 1 marked RNA-001:35–52", where `label` is the record's ID. The chip is in the agent tone and has its glyph. */
	actor?: Extract<ShownActor, { kind: "agent" }>;
	/**
	 * The tray's selection chip. While it follows the person's selection it has the leading bar, the follow glyph and the words
	 * "Current selection ·", and is named "Current selection, RNA-001:35–52, follows what you select" (its tooltip: "Follows what
	 * you select until you start typing"). Once `pinned` it is kept: an ordinary chip, without the bar and the words, named
	 * "RNA-001:35–52, kept".
	 */
	following?: boolean;
	/** Smaller, for a line of text. */
	inline?: boolean;
	/** The tray's variant: a remove button, 24 px, beside the label. */
	onRemove?: () => void;
	removeLabel?: string;
	/** A selection chip's pin ("Keep this range"): keeps what it holds when the selection changes; the glyph is filled while it does. Both props together. */
	pinned?: boolean;
	onPinnedChange?: (pinned: boolean) => void;
	/** A missing chip offers to look again ("Look for notes.md again"): the file may come back. One that matches nothing does not. */
	onRetry?: () => void;
	onActivate?: () => void;
	/** What a peek shows. Without it the chip has none. */
	peek?: PeekContent;
	/** The reference is being resolved: a skeleton of the chip's shape after 200 ms. */
	loading?: boolean;
	className?: string;
};

/** One dash in ranges, the en dash: "35-52" and "35 — 52" are written "35–52". */
export function rangeText(range: string): string {
	return range.replace(/(\d)\s*[-‐‑‒–—−]\s*(\d)/g, "$1–$2");
}

/**
 * A base pair, with its word: "pair 3·21", and "pair G3·C21" when the host has the two bases. The positions are written with a
 * middle dot whatever came between them ("3–21", "3-21"); the letters stand before their own positions.
 */
export function pairText(
	range: string,
	bases?: readonly [string, string],
): string {
	const joined = range.replace(/(\d)\s*[-‐‑‒–—−·]\s*(\d)/g, "$1·$2");
	if (!bases) return `pair ${joined}`;
	const [first, second] = joined.split("·");
	if (second === undefined) return `pair ${joined}`;
	return `pair ${bases[0]}${first}·${bases[1]}${second}`;
}

/**
 * The label as it is written for a person and for a screen reader: "RNA-001:35–52", and for a base pair "RNA-004 pair G3·C21"
 * (or "RNA-004 pair 3·21"): a pair carries its word, never the en dash of a range.
 */
export function refLabel(
	label: string,
	range?: string,
	kind?: ShownKind,
	bases?: readonly [string, string],
): string {
	if (!range) return label;
	return kind === "pair"
		? `${label} ${pairText(range, bases)}`
		: `${label}:${rangeText(range)}`;
}

const small =
	"inline-flex size-(--target-min) shrink-0 items-center justify-center rounded-sm text-quiet hover:bg-ink-4 hover:text-chalk";

export function RefChip({
	kind,
	label,
	range,
	bases,
	state = "current",
	version,
	latest,
	actor,
	following = false,
	inline = false,
	onRemove,
	removeLabel,
	pinned = false,
	onPinnedChange,
	onRetry,
	onActivate,
	peek,
	loading = false,
	className,
}: RefChipProps) {
	const late = useDelayedFlag(loading);
	const text = refStateText(state, version, latest);
	const record = refLabel(label, range, kind, bases);
	const agent = Boolean(actor);
	// A selection chip that is pinned has been kept: it is an ordinary chip, no longer the selection's follower.
	const follows = following && !pinned;
	const plain = actor ? `${actorLabel(actor)} marked ${record}` : record;
	const shown = follows ? `Current selection · ${record}` : plain;
	const name = refName({
		record,
		state,
		version,
		latest,
		actor,
		following,
		pinned,
	});
	// What the agent cannot read is a warning (not danger: nothing is destroyed); a missing file may come back, so it can be looked
	// for again, and a reference that matches nothing has nothing to look for.
	const bad = refUnreadable(state);
	const retryable = state === "missing";
	// A chip and its peek show the same kind icon; a range of a record is a region in both.
	const isRegion =
		Boolean(range && kind === "record") || (kind === "selection" && !follows);
	const iconKind: ShownKind = peek?.kind ?? (isRegion ? "region" : kind);
	const followsWords = "Follows what you select until you start typing";
	// The host gives the sentence when it knows more (why a version was not kept); the component only shows it. A reference
	// that matches nothing has no facts: nothing could make a kind, a version, a path or a last change true of it.
	const content = peek && {
		...peek,
		state: text ?? undefined,
		note: peek.note ?? refPeekNote(state, { label: record, version, latest }),
		consequence: peek.consequence ?? refConsequence(state),
		unmatched: state === "unresolved" ? true : peek.unmatched,
	};

	if (loading)
		return (
			<span
				role="status"
				aria-label="Loading reference"
				aria-busy="true"
				className={cn(
					"inline-flex align-middle",
					inline ? "h-6" : "h-[26px]",
					className,
				)}
			>
				{/* The box is there from the first frame, so that what follows does not move when the skeleton comes after 200 ms. */}
				<span
					aria-hidden
					data-slot="skeleton"
					className={cn(
						"relative inline-block h-full w-28 rounded-sm",
						// Under forced colours the box keeps its room and is not drawn; the word stands for it.
						late && "animate-pulse bg-line forced-colors:invisible",
					)}
				>
					{late && (
						<LoadingWord className="absolute inset-0 items-center px-1.5 text-xs forced-colors:visible forced-colors:flex" />
					)}
				</span>
			</span>
		);

	const main = (
		<button
			type="button"
			onClick={onActivate}
			aria-label={name}
			title={follows && !peek ? followsWords : undefined}
			data-slot="ref-chip-main"
			className={cn(
				"inline-flex min-h-(--target-min) min-w-0 items-center gap-1 rounded-[5px] pl-1.5 text-chalk hover:bg-ink-4",
				onRemove || onPinnedChange || (onRetry && retryable)
					? "pr-1"
					: "pr-1.5",
				agent && "text-agent hover:bg-agent-wash",
			)}
		>
			{follows ? (
				<Crosshair aria-hidden className="size-4 shrink-0 text-quiet" />
			) : agent ? (
				<ActorGlyph actor={actor as ShownActor} />
			) : (
				<KindIcon kind={iconKind} className="text-quiet" />
			)}
			<span className="min-w-0 truncate">{shown}</span>
			{text && (
				<em
					className={cn(
						"inline-flex shrink-0 items-center gap-1 font-normal not-italic",
						bad ? "text-warning" : "text-quiet",
					)}
				>
					{bad && <TriangleAlert aria-hidden className="size-3.5" />}
					{text}
				</em>
			)}
		</button>
	);

	return (
		<span
			data-slot="ref-chip"
			data-state={state}
			data-following={follows || undefined}
			data-kept={(following && pinned) || undefined}
			data-agent={agent || undefined}
			className={cn(
				"inline-flex max-w-full items-center rounded-sm border bg-ink-3 align-middle text-xs font-medium forced-colors:[&_svg]:text-[color:CanvasText]",
				inline ? "min-h-(--target-min)" : "min-h-[26px]",
				state === "stale"
					? "border-dashed border-outline"
					: bad
						? "border-warning"
						: "border-line-2",
				follows &&
					"relative border-outline bg-select-wash before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-select before:content-[''] forced-colors:before:bg-[color:Highlight]",
				agent && "border-agent bg-agent-wash",
				className,
			)}
		>
			{content ? (
				<PeekCard content={content} openOnActivate={bad}>
					{main}
				</PeekCard>
			) : (
				main
			)}
			{onRetry && retryable && (
				<button
					type="button"
					onClick={onRetry}
					aria-label={`Look for ${record} again`}
					title={`Look for ${record} again`}
					className={small}
				>
					<RotateCw aria-hidden className="size-3" />
				</button>
			)}
			{onPinnedChange && (
				<button
					type="button"
					aria-pressed={pinned}
					aria-label="Keep this range"
					title="Keep this range"
					onClick={() => onPinnedChange(!pinned)}
					className={cn(small, pinned && "text-chalk")}
				>
					<Pin aria-hidden className={cn("size-3", pinned && "fill-current")} />
				</button>
			)}
			{onRemove && (
				<button
					type="button"
					aria-label={removeLabel ?? `Remove ${plain} from the message`}
					onClick={onRemove}
					// 4 px from the pin: two small targets that are not to be mistaken for each other.
					className={cn(small, "mr-0.5", onPinnedChange && "ml-1")}
				>
					<X aria-hidden className="size-3" />
				</button>
			)}
		</span>
	);
}

export type RefChipTrayProps = {
	/** The tray's heading: the owner that takes focus when the last chip goes, unless the empty state has an action to take it. */
	heading: string;
	chips: (RefChipProps & { id: string })[];
	/** The host removes the chip; focus then goes to the next chip, else the previous one, else the heading. */
	onRemove: (id: string) => void;
	/** The empty state: one sentence and the action that fills it ("Add references"). When the last chip goes, focus goes to it. */
	emptyText?: string;
	emptyAction?: ReactNode;
	className?: string;
};

/**
 * The chips that will go with a message, with their heading. When the chip that has focus goes, by its own × or by the host
 * (an agent's mark that is dismissed elsewhere), focus moves to the next chip of the tray, else the previous one, else the
 * tray's add button (the empty state's action) if it has one, else the heading: never to the message field. Focus that is
 * somewhere else is left there.
 */
export function RefChipTray({
	heading,
	chips,
	onRemove,
	emptyText = "Nothing is attached to this message.",
	emptyAction,
	className,
}: RefChipTrayProps) {
	const headingRef = useRef<HTMLHeadingElement>(null);
	const listRef = useRef<HTMLUListElement>(null);
	const emptyRef = useRef<HTMLDivElement>(null);
	const sectionRef = useRef<HTMLElement>(null);
	/** The chip that last had focus, and the place it had: what to do when it goes, whoever removed it. */
	const lastFocus = useRef<{ id: string; index: number } | null>(null);

	useLayoutEffect(() => {
		const last = lastFocus.current;
		if (!last || chips.some((chip) => chip.id === last.id)) return;
		lastFocus.current = null;
		// Focus fell to the page, or is still in the tray: it moves on. Focus the person put somewhere else is not taken.
		const active = document.activeElement;
		if (
			active &&
			active !== document.body &&
			!sectionRef.current?.contains(active)
		)
			return;
		const index = last.index;
		const mains = Array.from(
			listRef.current?.querySelectorAll<HTMLElement>(
				'[data-slot="ref-chip-main"]',
			) ?? [],
		);
		const owner =
			emptyRef.current?.querySelector<HTMLElement>(
				'[data-slot="ref-chip-tray-action"] :is(button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"]))',
			) ?? headingRef.current;
		if (owner) focusAfterRemoval(mains, index, owner);
	});

	return (
		<section ref={sectionRef} className={cn("grid gap-1.5", className)}>
			<h3
				ref={headingRef}
				tabIndex={-1}
				className="text-2xs font-medium uppercase tracking-[0.04em] text-quiet"
			>
				{heading}
			</h3>
			{chips.length === 0 ? (
				<div ref={emptyRef} className="grid gap-1.5 text-xs">
					<p className="text-quiet">{emptyText}</p>
					<div data-slot="ref-chip-tray-action" className="contents">
						{emptyAction}
					</div>
				</div>
			) : (
				<ul ref={listRef} className="m-0 flex list-none flex-wrap gap-1.5 p-0">
					{chips.map(({ id, onRemove: _own, ...chip }, index) => (
						<li
							key={id}
							className="inline-flex max-w-full"
							onFocus={() => {
								lastFocus.current = { id, index };
							}}
							onBlur={(event) => {
								// Focus that went on to something outside the tray is not a focused chip that went away.
								const to = event.relatedTarget as Node | null;
								if (to && !sectionRef.current?.contains(to))
									lastFocus.current = null;
							}}
						>
							<RefChip
								{...chip}
								onRemove={() => {
									// A pointer press on the × may not focus it (Safari), so the place is kept here too.
									lastFocus.current = { id, index };
									onRemove(id);
								}}
							/>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
