// The context tray (docs/design/workspace-interaction.md, section 2): the chips that will go with the message, at the top of the
// composer's card. The first is the view, a switch and its label in one; then what is attached; then, as an outline and not as a
// chip, a selection that is offered and goes nowhere until the person takes it.
import { Eye, EyeOff, Plus } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { PeekCard } from "./PeekCard";
import { type RefChipProps, RefChipTray } from "./RefChip";
import { Switch } from "./Switch";

export type ViewChipProps = {
	/** Whether the session sees the person's view: the tabs, the tab in front and the selection. */
	on: boolean;
	onChange: (on: boolean) => void;
	/** The names of the open tabs, the one in front first. */
	tabs: readonly string[];
	/** What the switch shares, or that it shares nothing: one text, which Permissions has too. */
	note: string;
};

/** The switch stands first, so that it never moves when the words after it change. */
export function ViewChip({ on, onChange, tabs, note }: ViewChipProps) {
	const count = `${tabs.length} ${tabs.length === 1 ? "tab" : "tabs"}`;
	const Glyph = on ? Eye : EyeOff;
	return (
		<span
			data-slot="view-chip"
			className="inline-flex min-h-[26px] max-w-full items-center rounded-md bg-fill pl-0.5 text-sm forced-colors:border"
		>
			<Tooltip content="Agent sees your view">
				<Switch label="Agent sees your view" on={on} onChange={onChange} />
			</Tooltip>
			<PeekCard
				openOnActivate
				content={{
					kind: "selection",
					icon: Glyph,
					name: on ? `Your view · ${count}` : "Your view · off",
					// It is no resource: it has no version, no path and no last change.
					unmatched: true,
					consequence: note,
					note: (
						<>
							{note}
							{on && (
								<span className="mt-1.5 block text-chalk">
									{tabs.map((tab) => (
										<span key={tab} className="block truncate">
											{tab}
										</span>
									))}
								</span>
							)}
						</>
					),
				}}
			>
				<button
					type="button"
					data-slot="view-chip-main"
					// Taking the last chip away leads here: it only tells, and the switch beside it would switch.
					data-tray-owner
					className="inline-flex min-h-(--target-min) min-w-0 items-center rounded-sm pr-1.5 pl-1 hover:bg-fill-hover"
				>
					{/* One line that is never cut inside a word: what has no room goes to a second line, which nobody sees. */}
					<span
						className={cn("h-lh min-w-0 overflow-hidden", !on && "text-quiet")}
					>
						{on ? (
							<>
								Your view
								{/* The count gives way first, where the first chip has no room beside it. It stays in the name. */}
								<span className="group-data-short/before:sr-only">
									{` · ${count}`}
								</span>
							</>
						) : (
							"Your view · off"
						)}
					</span>
				</button>
			</PeekCard>
		</span>
	);
}

export type Offer = {
	id: string;
	/** What the button does, with what is offered: "RNA-001 Stem 3", "Use RNA-001:12 instead", "Add it". */
	label: string;
	/** Its name for assistive technology where the label says too little: "Add RNA-001:12 too". */
	name?: string;
	/** It adds, and has the plus; a button that replaces has none. */
	adds?: boolean;
	onSelect: () => void;
};

/** Something that is not in the message: why it is offered, in sight, and what can be done with it. */
export type Offered = {
	id: string;
	/** "New selection", "Still selected", "Taken out": in sight where there is more than one thing to do with it. */
	why: string;
	/** What it is: "RNA-001:12". */
	what: string;
	offers: readonly Offer[];
};

export type ContextTrayProps = {
	view?: ViewChipProps;
	chips: (RefChipProps & { id: string })[];
	onRemove: (id: string) => void;
	offered?: readonly Offered[];
	/** How many rows of chips show before "+3 more": two, and one while a request waits or the panel is low. */
	rows?: number;
	className?: string;
};

export function ContextTray({
	view,
	chips,
	onRemove,
	offered = [],
	rows = 2,
	className,
}: ContextTrayProps) {
	return (
		<RefChipTray
			heading="Goes with this message"
			headingHidden
			chips={chips}
			onRemove={onRemove}
			rows={rows}
			before={view && <ViewChip {...view} />}
			after={
				offered.length > 0 && (
					<span className="inline-flex max-w-full flex-wrap gap-x-2.5 gap-y-1">
						{offered.map(({ id, why, what, offers }) => (
							// biome-ignore lint/a11y/useSemanticElements: a fieldset would head the group with a legend that nobody should see
							<span
								key={id}
								role="group"
								aria-label={`${why}: ${what}`}
								data-slot="offered"
								className="inline-flex max-w-full flex-wrap items-center gap-1"
							>
								{/* One thing with a plus before it says itself that it can be added. */}
								{offers.length > 1 && (
									<span className="text-sm text-quiet">{why}:</span>
								)}
								{offers.map(({ id, label, name, adds, onSelect }) => (
									<button
										key={id}
										type="button"
										data-slot="offer"
										aria-label={name}
										onClick={onSelect}
										className="inline-flex min-h-[26px] min-w-0 items-center gap-1 rounded-md pr-2.25 pl-1.75 text-sm text-word-2 shadow-[inset_0_0_0_1px_var(--line-2)] hover:bg-fill hover:text-chalk forced-colors:border"
									>
										{adds && <Plus aria-hidden className="size-3 shrink-0" />}
										<span className="truncate">{label}</span>
									</button>
								))}
							</span>
						))}
					</span>
				)
			}
			className={className}
		/>
	);
}
