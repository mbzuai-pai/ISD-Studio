// A reference as an object in a line of text or in the tray above the composer (docs/design/design-system.md, section 6;
// docs/design/workspace-interaction.md, section 1; ADR 0003, section 1). The chip is one focus stop and Enter is a click.
// Its state is one of the five that ADR 0003 names, which stay in the code. On the screen each is written in plain words and in
// a look: a reference the agent can still read as pinned is quiet and dashed ("older · v2, now v4", "v2 · deleted since"); one
// it cannot read is a warning with the warning glyph, never by colour alone ("v2 no longer kept", "file not found", "not found
// in this project"). "Stale", "gone" and "unresolved" read as bread, as loss and as loading to the first readers.
import { Crosshair, Pin, RotateCw, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { focusAfterRemoval } from "../focus";
import { type Actor, ActorGlyph, actorLabel } from "./actors";
import { KindIcon, type ResourceKind } from "./kinds";
import { LoadingWord } from "./marks";
import { PeekCard, type PeekContent } from "./PeekCard";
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
			return latest === "deleted"
				? `${version ?? "that version"} · deleted since`
				: `older · ${version ?? "an earlier version"}, now ${latest ?? "newer"}`;
		case "gone":
			return `${version ?? "that version"} no longer kept`;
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

/** "v2" as a sentence has it: "version 2". */
const versionWord = (version?: string) =>
	version ? `version ${version.replace(/^v/i, "")}` : "that version";
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The one sentence a chip's peek says about the reference: what its state means and which version the agent reads. A peek
 * for a state that is not current always carries it.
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
				? `${label} was deleted after you attached it. The agent reads ${versionWord(version)}, the one you attached, which History still holds.`
				: `The agent reads ${versionWord(version)}, the one you attached. ${capital(versionWord(latest))} is the newest.`;
		case "gone":
			return `${capital(versionWord(version))}, the one you attached, is no longer kept, so the agent cannot read it. Attach the current version to give it something to read.`;
		case "missing":
			return `Studio cannot find ${label} in the project folder, so the agent cannot read it. It may have been moved or renamed outside Studio.`;
		case "unresolved":
			return `${label} is not in this project, so the agent cannot read it. It may be a typo, or an ID that the agent made up.`;
	}
}

export type RefChipProps = {
	kind: ResourceKind;
	/** What the reference is called: "RNA-001", "RNA-001 Stem 3 · v1", "Agent 1". */
	label: string;
	/** The range after the label: "35–52". Shown as "RNA-001:35–52", always with an en dash, whatever dash it came with. */
	range?: string;
	state?: RefState;
	/** The version the chip holds ("v2"), for the stale and gone words. */
	version?: string;
	/** What it is now ("v4", or "deleted"), for the stale words. */
	latest?: string;
	/** An agent's mark, in one form: "Agent 1 marked RNA-001:35–52", where `label` is the record's ID. The chip is in the agent tone and has its glyph. */
	actor?: Extract<Actor, { kind: "agent" }>;
	/** The tray's selection chip that still follows the person's selection: it says "Selection", has the follow glyph, and its name and tooltip are "Follows your selection until you start typing". */
	following?: boolean;
	/** Smaller, for a line of text. */
	inline?: boolean;
	/** The tray's variant: a remove button, 24 px, beside the label. */
	onRemove?: () => void;
	removeLabel?: string;
	/** A selection chip's pin ("Keep this range"): keeps what it holds when the selection changes. Both props together. */
	pinned?: boolean;
	onPinnedChange?: (pinned: boolean) => void;
	/** A missing or unresolved chip offers to look again ("Look for notes.md again"). */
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

/** The label as it is written for a person and for a screen reader: "RNA-001:35–52". */
export function refLabel(label: string, range?: string): string {
	return range ? `${label}:${rangeText(range)}` : label;
}

const small =
	"inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-quiet hover:bg-ink-4 hover:text-chalk";

export function RefChip({
	kind,
	label,
	range,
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
	const record = refLabel(label, range);
	const agent = Boolean(actor);
	const shown = actor
		? `${actorLabel(actor)} marked ${record}`
		: following
			? `Selection · ${record}`
			: record;
	// What the agent cannot read is a warning; a missing or unresolved reference can be looked for again.
	const bad = refUnreadable(state);
	const retryable = state === "missing" || state === "unresolved";
	// A chip and its peek show the same kind icon; a range of a record is a region in both.
	const iconKind: ResourceKind =
		peek?.kind ?? (range && kind === "record" ? "region" : kind);
	const followsWords = "Follows your selection until you start typing";
	const content = peek && {
		...peek,
		note:
			state === "current"
				? (peek.note ?? refPeekNote(state, { label: record, version }))
				: refPeekNote(state, { label: record, version, latest }),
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
				{late && (
					<>
						<span
							aria-hidden
							className="inline-block h-full w-28 animate-pulse rounded-sm bg-ink-3 forced-colors:hidden"
						/>
						<LoadingWord className="self-center px-1.5 text-xs" />
					</>
				)}
			</span>
		);

	const main = (
		<button
			type="button"
			onClick={onActivate}
			title={following && !peek ? followsWords : undefined}
			data-slot="ref-chip-main"
			className={cn(
				"inline-flex min-h-(--target-min) min-w-0 items-center gap-1 rounded-[5px] pl-1.5 text-chalk hover:bg-ink-4",
				onRemove || onPinnedChange || (onRetry && retryable)
					? "pr-1"
					: "pr-1.5",
				agent && "text-agent hover:bg-agent-wash",
			)}
		>
			{following ? (
				<Crosshair aria-hidden className="size-4 shrink-0 text-quiet" />
			) : agent ? (
				<ActorGlyph actor={actor as Actor} />
			) : (
				<KindIcon kind={iconKind} className="text-quiet" />
			)}
			{following && <span className="sr-only">{followsWords}. </span>}
			<span className="min-w-0 truncate">{shown}</span>
			{text && (
				<>
					<span className="sr-only">, </span>
					<em
						className={cn(
							"inline-flex shrink-0 items-center gap-1 font-normal not-italic",
							bad ? "text-danger" : "text-quiet",
						)}
					>
						{bad && <TriangleAlert aria-hidden className="size-3.5" />}
						{text}
					</em>
				</>
			)}
		</button>
	);

	return (
		<span
			data-slot="ref-chip"
			data-state={state}
			data-following={following || undefined}
			data-agent={agent || undefined}
			className={cn(
				"inline-flex max-w-full items-center rounded-sm border bg-ink-3 align-middle text-xs font-medium forced-colors:[&_svg]:text-[color:CanvasText]",
				inline ? "min-h-(--target-min)" : "min-h-[26px]",
				state === "stale"
					? "border-dashed border-line-2"
					: bad
						? "border-danger"
						: "border-line-2",
				following &&
					"relative border-outline bg-select-wash before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-select before:content-[''] forced-colors:before:bg-[color:Highlight]",
				agent && "border-agent bg-agent-wash",
				className,
			)}
		>
			{content ? <PeekCard content={content}>{main}</PeekCard> : main}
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
					className={cn(
						small,
						pinned &&
							"relative text-chalk after:absolute after:inset-x-1 after:bottom-0 after:h-[2px] after:bg-select after:content-[''] forced-colors:after:bg-[color:Highlight]",
					)}
				>
					<Pin aria-hidden className="size-3" />
				</button>
			)}
			{onRemove && (
				<button
					type="button"
					aria-label={removeLabel ?? `Remove ${shown} from the message`}
					onClick={onRemove}
					className={cn(small, "mr-0.5")}
				>
					<X aria-hidden className="size-3" />
				</button>
			)}
		</span>
	);
}

export type RefChipTrayProps = {
	/** The tray's heading: the owner that takes focus when the last chip goes. */
	heading: string;
	chips: (RefChipProps & { id: string })[];
	/** The host removes the chip; focus then goes to the next chip, else the previous one, else the heading. */
	onRemove: (id: string) => void;
	/** The empty state: one sentence and the action that fills it. */
	emptyText?: string;
	emptyAction?: ReactNode;
	className?: string;
};

/**
 * The chips that will go with a message, with their heading. Removing a chip moves focus to the next chip of the tray, else
 * the previous one, else the heading: never to the message field.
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
	const removed = useRef<number | null>(null);

	useLayoutEffect(() => {
		if (removed.current === null) return;
		const index = removed.current;
		removed.current = null;
		const mains = Array.from(
			listRef.current?.querySelectorAll<HTMLElement>(
				'[data-slot="ref-chip-main"]',
			) ?? [],
		);
		if (headingRef.current) focusAfterRemoval(mains, index, headingRef.current);
	});

	return (
		<section className={cn("grid gap-1.5", className)}>
			<h3
				ref={headingRef}
				tabIndex={-1}
				className="text-2xs font-medium uppercase tracking-[0.04em] text-quiet"
			>
				{heading}
			</h3>
			{chips.length === 0 ? (
				<div className="grid gap-1.5 text-xs">
					<p className="text-quiet">{emptyText}</p>
					{emptyAction}
				</div>
			) : (
				<ul ref={listRef} className="m-0 flex list-none flex-wrap gap-1.5 p-0">
					{chips.map(({ id, onRemove: _own, ...chip }, index) => (
						<li key={id} className="inline-flex max-w-full">
							<RefChip
								{...chip}
								onRemove={() => {
									removed.current = index;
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
