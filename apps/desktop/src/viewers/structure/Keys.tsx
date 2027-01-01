// The keys of a record's views, and what the pointer does there (docs/design/workspace-interaction.md, section 1): behind a button
// beside "Go to", and behind `?`. What everybody tries by themselves is not among them, or nobody would find the rest: that a drag
// moves a drawing and turns a model, that a wheel or a pinch brings it closer, and what the arrows, Home, End, Esc and "select all" do
// everywhere.
import { Keyboard } from "lucide-react";
import { Kbd } from "@/components/ui/kbd";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { detectPlatform, formatShortcut } from "@/design-system/shortcuts";
import { Tool } from "./Tool";

const [MOD, ALT] = detectPlatform() === "mac" ? ["⌘", "⌥"] : ["Ctrl", "Alt"];
const k = (text: string) => formatShortcut(text);
const KEYS: readonly (readonly [string, string])[] = [
	["← →", "The base before, the base after"],
	["Page Up, Page Down", "Ten bases back or on"],
	["Shift with one of these", "Select from here to there"],
	[`N, ${k("Shift+N")}`, "The next stem or loop, the one before"],
	["G", "Go to a position, a range, a name, or several with commas"],
	["T", "Go to selection, or to the base that you are on"],
	["Enter", "Select this base alone"],
	["Space", "Add this base, or take it out"],
	["Space, then Shift", "Select from here to there, beside what is selected"],
	[`S, ${k("Shift+S")}`, "Select the stem or loop; add it, or take it out"],
	["P", "Add the bases that the selected ones are paired with"],
	[`${k("Mod+Z")}, ${k("Mod+Shift+Z")}`, "The selection before, and on again"],
	[k("Mod+C"), "Copy the selected sequence"],
	["+  −  0", "Closer, further away, all of it"],
];
const CLICK = "Click";
const TWICE = "Double click";
const POINTER: readonly (readonly [string, string])[] = [
	[CLICK, "Select a base; on a name, on an arc or in a loop, all of it"],
	[TWICE, "Select the stem or loop"],
	["Shift and click", "Select from the last base to this one"],
	[`${MOD} and click`, "Add a base, or take it out"],
	["Drag along the tracks or an arc diagram", "Select from here to there"],
	[`Pinch, or ${MOD} and the wheel`, "Closer, or further away"],
];
const DRAWING: readonly (readonly [string, string])[] = [
	["↑ ↓", "To the base it is paired with, and back"],
	[`${ALT} with an arrow`, "Move the drawing that way"],
];
/** In the tracks there is another row below, and not the partner. */
const TRACKS: readonly (readonly [string, string])[] = [
	["↑ ↓", "The track above, the track below"],
	[`${ALT} with ← →`, "Move along the sequence"],
];
/** What the hand and the keyboard do in the 3D model and nowhere else. */
const MODEL: readonly (readonly [string, string])[] = [
	["Shift and drag, or the right button", "Move it"],
	[
		"Click on a ligand, an ion or protein",
		"Select it, and measure to the bases within 4 Å",
	],
	["Double click on it", "Bring it to the middle"],
	[
		`${MOD} and click a second base, ligand or ion`,
		"The distance between the two, also from copy to copy",
	],
	[`${k("Mod+C")} on a ligand`, "Copy its distances as a table"],
	["T", "Go to selection; again: the next copy of it"],
	["G, then B:110", "Residue 110 of chain B, in the numbering of the file"],
	["G, then MG 202, or chain P", "A ligand, an ion or protein"],
	["G, then BNZ, 24, or A:133, B:165", "How far apart these two are"],
	[`${ALT} with an arrow`, "Turn it that way; with Shift too, move it"],
	["0 again", "Back to how it was turned at first"],
];
/** Where the 3D view is a table. Its rows go down, so other arrows lead to the partner. */
const TABLE: readonly (readonly [string, string])[] = [
	["↑ ↓", "The row above, the row below"],
	["← →", "To the base it is paired with, and back"],
	[k("Mod+C"), "Copy the selected bases as a table"],
];
const SIGNS: readonly (readonly [string, string])[] = [
	["Dotted edge, or dots on the model", "No value was measured for this base"],
	["Dot on a pair", "A G–U pair"],
	["Ring on a pair", "Another pair that is not a standard one"],
	["Curved lines, dashed in an arc diagram", "The pairs of a pseudoknot"],
	["Atoms in the model", "N blue, O red, P orange, S yellow, metals violet"],
];
/** What a drawing shows of the 3D model beside it. */
const FROM_MODEL: readonly (readonly [string, string])[] = [
	["Triangle on a base", "Another base in the model, or not matched there"],
	["Faint base", "It is missing in the model"],
];

/** What goes by pairs, stems and loops. */
const BY_PAIRS = [`N, ${k("Shift+N")}`, `S, ${k("Shift+S")}`, "P"];
/** In the table it is these that lead to the partner. */
const TO_PARTNER = "← →";

const List = ({
	title,
	rows,
	isKeys = true,
}: {
	title: string;
	rows: readonly (readonly [string, string])[];
	/** Else the first of each is a word like any other. */
	isKeys?: boolean;
}) => (
	<section aria-label={title}>
		<h3 className="pb-1 text-sm font-semibold">{title}</h3>
		<dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-sm">
			{rows.map(([keys, does]) => (
				<div key={keys} className="contents">
					<dt>
						{isKeys ? <Kbd className="whitespace-pre">{keys}</Kbd> : keys}
					</dt>
					<dd className="leading-5">{does}</dd>
				</div>
			))}
		</dl>
	</section>
);

export function Keys({
	isOpen,
	onOpenChange,
	onClosed,
	withModel,
	withPairs,
	withTracks,
}: {
	isOpen: boolean;
	onOpenChange: (isOpen: boolean) => void;
	/** It has gone. True where it has said itself where the person goes on; else they are on its button. */
	onClosed: () => boolean;
	/** The record has a 3D model too. */
	withModel: boolean;
	/** Its secondary structure is known, so there is a drawing of it. */
	withPairs: boolean;
	/** Something was measured at its bases. */
	withTracks: boolean;
}) {
	return (
		<Popover open={isOpen} onOpenChange={onOpenChange}>
			<PopoverTrigger asChild>
				<Tool label="Keys" shortcut="?">
					<Keyboard aria-hidden />
				</Tool>
			</PopoverTrigger>
			<PopoverContent
				align="end"
				collisionPadding={8}
				aria-label="Keys"
				// It scrolls where the window is low, and then the arrows are for that.
				tabIndex={0}
				onCloseAutoFocus={(event) => {
					if (onClosed()) event.preventDefault();
				}}
				onKeyDown={(event) => {
					if (event.key !== "?") return;
					event.preventDefault();
					onOpenChange(false);
				}}
				// Beside each other in a wide window, which is often a low one.
				className="max-h-(--radix-popover-content-available-height) w-max max-w-(--radix-popover-content-available-width) overflow-y-auto p-3 pb-0"
			>
				<div className="flex flex-col gap-x-8 gap-y-4 lg:flex-row">
					<div className="grid content-start gap-4">
						<List
							title="Keys"
							rows={KEYS.filter(
								([key]) => withPairs || !BY_PAIRS.includes(key),
							)}
						/>
						{withPairs && (
							<List
								title="In the drawing"
								rows={withModel ? [...SIGNS, ...FROM_MODEL] : SIGNS}
								isKeys={false}
							/>
						)}
					</div>
					<div className="grid content-start gap-4">
						<List
							title="With the pointer"
							rows={POINTER.filter(
								([how]) => withPairs || ![CLICK, TWICE].includes(how),
							)}
						/>
						<List
							title="In the tracks"
							rows={TRACKS.slice(withTracks ? 0 : 1)}
						/>
						{withPairs && (
							<List
								title={withModel ? "In 2D and 3D" : "In 2D"}
								rows={DRAWING}
							/>
						)}
						{withModel && <List title="In the 3D model" rows={MODEL} />}
						{withModel && (
							<List
								title="In its table"
								rows={TABLE.filter(([key]) => withPairs || key !== TO_PARTNER)}
							/>
						)}
					</div>
				</div>
				{/* What goes on below the edge fades there; at the end this lies over nothing. */}
				<div
					aria-hidden
					data-slot="more"
					className="pointer-events-none sticky bottom-0 -mx-3 h-8 bg-linear-to-t from-ink-2 to-transparent forced-colors:hidden"
				/>
			</PopoverContent>
		</Popover>
	);
}
