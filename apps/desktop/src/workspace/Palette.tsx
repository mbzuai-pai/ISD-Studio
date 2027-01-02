// The palette (docs/design/design-system.md, section 4; docs/design/workspace-interaction.md, section 11): one field over the
// workspace that filters resources, tools, commands and sessions as the person types. The frame brings the field, the list and its
// own commands, so that no action of the frame depends on a key; the host gives the rest.
import type { LucideIcon } from "lucide-react";
import { useEffect, useEffectEvent, useReducer, useRef, useState } from "react";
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
import { cn } from "@/lib/utils";
import { FileName } from "./FileName";
import { hasWords, matchOf } from "./matching";

/** The heading of what is done and not opened. */
export const COMMANDS = "Commands";
/** Nobody has typed for so long, in ms: then it is looked for. */
const RESTS = 120;
/** So many of each kind are offered before somebody types: all kinds are in sight then. The commands are all there. */
const AT_FIRST = 5;
/** Before this stands the path of what the service has found, which is matched in another way. */
const FOUND = "\u0000";
/** Behind this stands the address of any other row, which tells it from others of its name: nobody looks for it by that. */
const ADDRESS = "\u0001";
/** The path of such a row, without its place. */
const foundAt = (value: string) =>
	value.startsWith(FOUND) ? value.slice(value.indexOf(" ") + 1) : "";

export type PaletteEntry = {
	id: string;
	/** The heading it stands under: "Commands", "Data". */
	group: string;
	label: string;
	/** Something else that it is found by, in quieter words after its label: what a session was called before it had a name. */
	also?: string;
	/** And what it is found by without being seen: the number of a session, or what other programs call a command. */
	unseen?: string;
	/** It is a file's name: where it is cut, its end stays. */
	isFile?: boolean;
	icon?: LucideIcon;
	/** One quiet value at the end: "412 records". */
	value?: string;
	/** In the document's notation (`Mod+B`). */
	shortcut?: string;
	onSelect: () => void;
	/** It opens in the canvas: the person goes to it. */
	opens?: boolean;
	/** It leads into the agent panel: the frame opens it with the person at this place (`data-agent-spot`). */
	leadsTo?: string;
};
/** What the service finds, with the path that it is found by. */
export type FoundEntry = PaletteEntry & { path: string };
export type Found = {
	/** The best first. */
	entries: readonly FoundEntry[];
	/** How many there are, where that is more than these. */
	total?: number;
	/** What is not true of them: that they are all. */
	note?: string;
	/** Nothing could be looked for. */
	hasFailed?: boolean;
};
/** Where that failed it is tried again after so long, in ms. */
const AGAIN = 3000;
/** What came of it is told once somebody has stopped typing for so long, in ms. */
const SAYS = 400;

const number = new Intl.NumberFormat("en");
const NOTHING: Found & { of: string } = { of: "", entries: [] };

export function Palette({
	open,
	onOpenChange,
	entries,
	find,
	onClosed,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	entries: readonly PaletteEntry[];
	/** What else there is for these words: it is looked for while somebody types. */
	find?: (words: string) => Promise<Found>;
	/**
	 * It has gone: focus goes back to where the person was, unless they have gone on somewhere by then, and then what they chose is
	 * done.
	 */
	onClosed: (chosen: PaletteEntry | null, goneOn: boolean) => void;
}) {
	const chosen = useRef<PaletteEntry | null>(null);
	const [typed, setTyped] = useState("");
	const words = open ? typed.trim() : "";
	const [found, setFound] = useState<Found & { of: string }>(NOTHING);
	const looks = useEffectEvent(
		async (): Promise<Found> =>
			(await find?.(words).catch((error: Error) => ({
				entries: [],
				note: error.message,
				hasFailed: true,
			}))) ?? NOTHING,
	);
	const [nth, again] = useReducer((n: number) => n + 1, 0);
	const [at, setAt] = useState("");
	const [heard, setHeard] = useState("");
	const list = useRef<HTMLDivElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `nth` says that it is tried again
	useEffect(() => {
		if (!words) return setFound(NOTHING);
		let isLate = false;
		let timer = setTimeout(async () => {
			const found = await looks();
			if (isLate) return;
			setFound({ ...found, of: words });
			if (found.hasFailed) timer = setTimeout(again, AGAIN);
		}, RESTS);
		return () => {
			isLate = true;
			clearTimeout(timer);
		};
	}, [words, nth]);
	/** What the service finds comes after the words: the row that was chosen may have another place by then, or be gone. */
	const keepsAt = useEffectEvent(() => {
		const rows = [...(list.current?.querySelectorAll("[cmdk-item]") ?? [])];
		const values = rows.map((row) => row.getAttribute("data-value") ?? "");
		if (values.includes(at)) return;
		const path = foundAt(at);
		setAt(
			values.find((value) => path && foundAt(value) === path) ??
				values[0] ??
				"",
		);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: it is for what has come
	useEffect(() => {
		keepsAt();
		if (!words) return setHeard("");
		// Of a list that changes under a field nobody hears anything.
		const timer = setTimeout(() => {
			const rows = [...(list.current?.querySelectorAll("[cmdk-item]") ?? [])];
			const first = rows.find(
				(row) => row.getAttribute("aria-selected") === "true",
			);
			setHeard(first ? `${rows.length} found: ${first.textContent}` : "");
		}, SAYS);
		return () => clearTimeout(timer);
	}, [found, words]);
	const isLooking = find !== undefined && found.of !== words;
	const all = [
		...entries.map((entry) => ({
			entry,
			value: `${[entry.label, entry.also, entry.unseen].filter(Boolean).join(" ")}${ADDRESS}${entry.id}`,
		})),
		...found.entries.map((entry, i) => ({
			entry,
			value: `${FOUND}${i} ${entry.path}`,
		})),
	];
	const groups = [...new Set(all.map(({ entry }) => entry.group))];
	return (
		<CommandDialog
			open={open}
			onOpenChange={onOpenChange}
			title="Search and commands"
			// The name of the field: cmdk names it by its label, whatever `aria-label` says.
			commandProps={{
				value: at,
				onValueChange: setAt,
				label: "Search data, files, sessions and commands",
				filter: (value, typed) => {
					const path = foundAt(value);
					if (!path) return matchOf(value.split(ADDRESS)[0], typed);
					// In the order of the service, and after what begins with the words.
					return hasWords(path, typed.trim())
						? 0.79 - Number(value.slice(1, value.indexOf(" "))) / 1000
						: 0;
				},
			}}
			className="w-[min(560px,calc(100vw-32px))]"
			onCloseAutoFocus={(event) => {
				event.preventDefault();
				const entry = chosen.current;
				chosen.current = null;
				setTyped("");
				onClosed(entry, hasGoneOn());
			}}
		>
			<CommandInput
				wrapperClassName="border-b-0"
				placeholder="Search data, files, sessions and commands"
				value={typed}
				onValueChange={setTyped}
			/>
			<CommandList
				ref={list}
				className="max-h-[min(420px,calc(72vh-60px))] pb-1.5"
			>
				<CommandEmpty>
					{isLooking || found.note ? "" : "Nothing matches."}
				</CommandEmpty>
				{groups.map((group) => (
					<CommandGroup
						key={group}
						heading={
							<span className="flex justify-between">
								{group}
								{group === found.entries[0]?.group && found.total && (
									<span>
										<span className="sr-only">, </span>
										{found.entries.length} of {number.format(found.total)}
									</span>
								)}
							</span>
						}
					>
						{all
							.filter(({ entry }) => entry.group === group)
							.filter((_, i) => words || group === COMMANDS || i < AT_FIRST)
							.map(({ entry, value }) => (
								<CommandItem
									key={entry.id}
									value={value}
									onSelect={() => {
										chosen.current = entry;
										onOpenChange(false);
									}}
								>
									{entry.icon && <entry.icon aria-hidden />}
									<span
										className={cn(
											"min-w-0",
											entry.isFile ? "flex" : "truncate",
										)}
									>
										{entry.isFile ? (
											<FileName name={entry.label} />
										) : (
											entry.label
										)}
										{entry.also && (
											<span className="ml-2 truncate text-quiet">
												<span className="sr-only">, </span>
												{entry.also}
											</span>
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
			{/* Said where nothing was found and where something was: what is missing may be there. */}
			<p role="status" className="px-4 pb-3 text-sm text-warning empty:hidden">
				{!isLooking && found.note}
			</p>
			<p role="status" className="sr-only">
				{heard}
			</p>
		</CommandDialog>
	);
}
