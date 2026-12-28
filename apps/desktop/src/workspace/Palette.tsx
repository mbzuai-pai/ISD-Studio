// The palette (docs/design/design-system.md, section 4; docs/design/workspace-interaction.md, section 11): one field over the
// workspace that filters resources, tools, commands and sessions as the person types. The frame brings the field, the list and its
// own commands, so that no action of the frame depends on a key; the host gives the rest.
import type { LucideIcon } from "lucide-react";
import { useRef } from "react";
import {
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandShortcut,
} from "@/components/ui/command";
import { hasGoneOn } from "@/design-system/focus";
import { formatShortcut } from "@/design-system/shortcuts";
import { matchOf } from "./matching";

/** The heading of what is done and not opened. */
export const COMMANDS = "Commands";

export type PaletteEntry = {
	id: string;
	/** The heading it stands under: "Commands", "Data". */
	group: string;
	label: string;
	/** Something else that it is found by, in quieter words after its label: what a session was called before it had a name. */
	also?: string;
	icon?: LucideIcon;
	/** One quiet value at the end: "412 records". */
	value?: string;
	/** In the document's notation (`Mod+B`). */
	shortcut?: string;
	onSelect: () => void;
	/** It leads into the agent panel: the frame opens it with the person at this place (`data-agent-spot`). */
	leadsTo?: string;
};

export function Palette({
	open,
	onOpenChange,
	entries,
	onClosed,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	entries: readonly PaletteEntry[];
	/**
	 * It has gone: focus goes back to where the person was, unless they have gone on somewhere by then, and then what they chose is
	 * done.
	 */
	onClosed: (chosen: PaletteEntry | null, goneOn: boolean) => void;
}) {
	const chosen = useRef<PaletteEntry | null>(null);
	const groups = [...new Set(entries.map((entry) => entry.group))];
	return (
		<CommandDialog
			open={open}
			onOpenChange={onOpenChange}
			title="Search and commands"
			// The name of the field: cmdk names it by its label, whatever `aria-label` says.
			commandProps={{
				label: "Search commands, data and sessions",
				filter: matchOf,
			}}
			className="w-[min(560px,calc(100vw-32px))]"
			onCloseAutoFocus={(event) => {
				event.preventDefault();
				const entry = chosen.current;
				chosen.current = null;
				onClosed(entry, hasGoneOn());
			}}
		>
			<CommandInput
				wrapperClassName="border-b-0"
				placeholder="Search commands, data and sessions"
			/>
			<CommandList className="max-h-[min(420px,calc(72vh-60px))] pb-1.5">
				<CommandEmpty>Nothing matches.</CommandEmpty>
				{groups.map((group) => (
					<CommandGroup key={group} heading={group}>
						{entries
							.filter((entry) => entry.group === group)
							.map((entry) => (
								<CommandItem
									key={entry.id}
									value={[entry.label, entry.also, entry.id]
										.filter(Boolean)
										.join(" ")}
									onSelect={() => {
										chosen.current = entry;
										onOpenChange(false);
									}}
								>
									{entry.icon && <entry.icon aria-hidden />}
									<span className="min-w-0 truncate">
										{entry.label}
										{entry.also && (
											<span className="ml-2 text-quiet">{entry.also}</span>
										)}
									</span>
									{(entry.shortcut || entry.value) && (
										<CommandShortcut>
											{entry.shortcut
												? formatShortcut(entry.shortcut)
												: entry.value}
										</CommandShortcut>
									)}
								</CommandItem>
							))}
					</CommandGroup>
				))}
			</CommandList>
		</CommandDialog>
	);
}
