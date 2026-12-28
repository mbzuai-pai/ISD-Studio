// Every key of a record's views, and what the pointer does there (docs/design/workspace-interaction.md, section 1): behind a button
// beside "Go to", and behind `?`.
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
	["↑ ↓", "To the base it is paired with, and back"],
	[`N, ${k("Shift+N")}`, "The next stem or loop, the one before"],
	["Page Up, Page Down", "Ten bases back or on"],
	["Home, End", "The first and the last base"],
	["G", "Go to a position, a range, a name, or several with commas"],
	["T", "Go to what is selected"],
	["Enter", "Select this base alone"],
	["Space", "Add this base, or take it out"],
	["Shift with the above", "Select from here to there"],
	["Space, then Shift", "The same, beside what is selected"],
	[`S, ${k("Shift+S")}`, "Select the stem or loop, or add it"],
	["P", "Add the bases that the selected ones are paired with"],
	[k("Mod+A"), "Select everything"],
	["Esc", "Clear the selection"],
	[k("Mod+Z"), "Back to the selection before this one"],
	[k("Mod+Shift+Z"), "On again to the one after it"],
	[k("Mod+C"), "Copy the selected sequence"],
	["+  −  0", "Closer, further away, all of it"],
	[`${ALT} with an arrow`, "Move the view that way"],
];
const POINTER: readonly (readonly [string, string])[] = [
	["Click", "Select a base; on a name, on an arc or in a loop, all of it"],
	["Double click", "Select the stem or loop"],
	["Shift and click", "Select from the last base to this one"],
	[`${MOD} and click`, "Add a base, or take it out"],
	["Drag", "Move the drawing"],
	["Drag along the line of an arc diagram", "Select from here to there"],
	[`Pinch, or ${MOD} and the wheel`, "Closer, or further away"],
];
const SIGNS: readonly (readonly [string, string])[] = [
	["Dotted edge", "This base was not measured"],
	["Dot on a pair", "A G–U pair"],
	["Ring on a pair", "Another pair that is not a standard one"],
	["Curved lines, dashed in an arc diagram", "The pairs of a pseudoknot"],
];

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
}: {
	isOpen: boolean;
	onOpenChange: (isOpen: boolean) => void;
	/** It has gone. True where it has said itself where the person goes on; else they are on its button. */
	onClosed: () => boolean;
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
				className="flex max-h-(--radix-popover-content-available-height) w-max max-w-(--radix-popover-content-available-width) flex-col gap-x-8 gap-y-4 overflow-y-auto p-3 lg:flex-row"
			>
				<List title="Keys" rows={KEYS} />
				<div className="grid content-start gap-4">
					<List title="With the pointer" rows={POINTER} />
					<List title="In the drawing" rows={SIGNS} isKeys={false} />
				</div>
			</PopoverContent>
		</Popover>
	);
}
