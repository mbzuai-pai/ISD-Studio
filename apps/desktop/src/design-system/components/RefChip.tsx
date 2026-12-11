// A reference as an object in a line of text or in the tray above the composer (docs/design/design-system.md, section 6;
// docs/design/workspace-interaction.md, section 1; ADR 0003, section 1). The chip is one focus stop and Enter is a click.
// Its state is one of the five that ADR 0003 names, always in words as well as in the look: a reference that is not current
// says so in text.
import { Crosshair, Pin, RotateCw, X } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { focusAfterRemoval } from "../focus";
import { type Actor, ActorGlyph } from "./actors";
import { KindIcon, type ResourceKind } from "./kinds";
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
			return `stale · ${version ?? "an earlier version"}, now ${latest ?? "newer"}`;
		case "gone":
			return `gone · ${version ?? "that version"} not kept`;
		case "missing":
			return "missing";
		case "unresolved":
			return "unresolved";
	}
}

export type RefChipProps = {
	kind: ResourceKind;
	/** What the reference is called: "RNA-001", "RNA-001 Stem 3 · v1", "Agent · s1". */
	label: string;
	/** The range after the label, with an en dash: "35–52". Shown as "RNA-001:35–52". */
	range?: string;
	state?: RefState;
	/** The version the chip holds ("v2"), for the stale and gone words. */
	version?: string;
	/** What it is now ("v4", or "deleted"), for the stale words. */
	latest?: string;
	/** An agent's mark: the chip is in the agent tone and has its glyph. */
	actor?: Extract<Actor, { kind: "agent" }>;
	/** The tray's selection chip that still follows the person's selection: it says "Selection" and has the follow glyph. */
	following?: boolean;
	/** Smaller, for a line of text. */
	inline?: boolean;
	/** The tray's variant: a remove button, 24 px, beside the label. */
	onRemove?: () => void;
	removeLabel?: string;
	/** A selection chip's pin: keeps what it holds when the selection changes. Both props together. */
	pinned?: boolean;
	onPinnedChange?: (pinned: boolean) => void;
	/** A missing or unresolved chip offers to look again. */
	onRetry?: () => void;
	onActivate?: () => void;
	/** What a peek shows. Without it the chip has none. */
	peek?: PeekContent;
	/** The reference is being resolved: a skeleton of the chip's shape after 200 ms. */
	loading?: boolean;
	className?: string;
};

/** The label as it is written for a person and for a screen reader: "RNA-001:35–52". */
export function refLabel(label: string, range?: string): string {
	return range ? `${label}:${range}` : label;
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
	const shown = refLabel(following ? `Selection · ${label}` : label, range);
	const bad = state === "missing" || state === "unresolved";
	const agent = Boolean(actor);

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
					<span
						aria-hidden
						className="inline-block h-full w-28 animate-pulse rounded-sm bg-ink-3 forced-colors:border forced-colors:border-dashed"
					/>
				)}
			</span>
		);

	const main = (
		<button
			type="button"
			onClick={onActivate}
			data-slot="ref-chip-main"
			className={cn(
				"inline-flex min-h-(--target-min) min-w-0 items-center gap-1 rounded-[5px] pl-1.5 text-chalk hover:bg-ink-4",
				onRemove || onPinnedChange || (onRetry && bad) ? "pr-1" : "pr-1.5",
				agent && "text-agent hover:bg-agent-wash",
			)}
		>
			{following ? (
				<Crosshair aria-hidden className="size-4 shrink-0 text-quiet" />
			) : agent ? (
				<ActorGlyph actor={actor as Actor} />
			) : (
				<KindIcon kind={kind} className="text-quiet" />
			)}
			{following && <span className="sr-only">Following the selection. </span>}
			<span className="min-w-0 truncate">{shown}</span>
			{text && (
				<>
					<span className="sr-only">, </span>
					<em
						className={cn(
							"shrink-0 font-normal not-italic",
							bad ? "text-danger" : "text-quiet",
						)}
					>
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
				state === "stale" || state === "gone"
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
			{peek ? <PeekCard content={peek}>{main}</PeekCard> : main}
			{onRetry && bad && (
				<button
					type="button"
					onClick={onRetry}
					aria-label={`Retry resolving ${shown}`}
					className={small}
				>
					<RotateCw aria-hidden className="size-3" />
				</button>
			)}
			{onPinnedChange && (
				<button
					type="button"
					aria-pressed={pinned}
					aria-label="Pin: keep this selection when the selection changes"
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
