// The kinds of resource a reference can address (ADR 0003, section 1), with the word and the Lucide glyph each one is shown
// with. The documents name no glyph per kind, so these are this piece's choice, kept in one place. `project` is the root and
// not a kind segment; the other seventeen are the protocol's `KINDS` (`workspace-protocol/refs.ts`), and a test holds the two
// lists equal, so a kind that the protocol gains cannot go without a word and a glyph.
import {
	Atom,
	Box,
	CircleDot,
	Dna,
	File,
	FileQuestion,
	FlaskConical,
	Folder,
	Library,
	ListChecks,
	type LucideIcon,
	Play,
	Rows3,
	Shapes,
	Sparkles,
	Spline,
	Table2,
	TextSelect,
	Waypoints,
} from "lucide-react";
import { cn } from "@/lib/utils";

export const resourceKinds = [
	"project",
	"dataset",
	"record",
	"region",
	"pair",
	"residue",
	"file",
	"row",
	"artifact",
	"experiment",
	"job",
	"run",
	"selection",
	"mark",
	"model",
	"sae",
	"feature",
	"point",
] as const;

export type ResourceKind = (typeof resourceKinds)[number];

/**
 * What a component draws: a kind of the list above, or `unknown`, for a kind the protocol's reader does not know (it accepts
 * any string there and keeps the reference as unknown). `resourceKinds` stays the protocol's list, so a test can hold the two
 * equal; "unknown" is a way of showing a kind that is not on it.
 */
export type ShownKind = ResourceKind | "unknown";

/** The kind to show for what a reader gave: the kind itself when it is one of the list, else `unknown`. */
export function shownKind(kind: string): ShownKind {
	return (resourceKinds as readonly string[]).includes(kind)
		? (kind as ResourceKind)
		: "unknown";
}

export const kindInfo: Record<ShownKind, { word: string; icon: LucideIcon }> = {
	project: { word: "Project", icon: Folder },
	dataset: { word: "Dataset", icon: Table2 },
	record: { word: "Record", icon: Dna },
	region: { word: "Region", icon: TextSelect },
	// An arc between two points: the two positions that pair. A chain link read as a hyperlinked region.
	pair: { word: "Base pair", icon: Spline },
	residue: { word: "Residue", icon: Atom },
	file: { word: "File", icon: File },
	row: { word: "Row", icon: Rows3 },
	artifact: { word: "Artifact", icon: Shapes },
	experiment: { word: "Experiment", icon: FlaskConical },
	job: { word: "Job", icon: ListChecks },
	run: { word: "Run", icon: Play },
	// The crosshair is for the chip that follows the selection: what is kept of one is a stretch that was marked.
	selection: { word: "Selection", icon: TextSelect },
	mark: { word: "Agent mark", icon: Sparkles },
	model: { word: "Model", icon: Box },
	sae: { word: "Dictionary", icon: Library },
	feature: { word: "Feature", icon: Waypoints },
	point: { word: "Point", icon: CircleDot },
	// The same glyph as an actor that is not known: both say "this is not something Studio can name".
	unknown: { word: "Unknown kind", icon: FileQuestion },
};

/** The word for a kind, as a peek and an accessible name write it. */
export function kindWord(kind: ShownKind): string {
	return kindInfo[kind].word;
}

/** The kind's glyph. It repeats what the words beside it say, so it is hidden from assistive technology. */
export function KindIcon({
	kind,
	className,
}: {
	kind: ShownKind;
	className?: string;
}) {
	const Icon = kindInfo[kind].icon;
	return (
		<Icon
			aria-hidden
			className={cn(
				"size-4 shrink-0",
				className,
				"forced-colors:text-[color:CanvasText]",
			)}
		/>
	);
}
